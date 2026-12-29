const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { once } = require('node:events');
const { mountCvsRoutes } = require('./cvs-pickup.cjs');

test('CVS shipping routes bind the map callback, server amount and settlement to the stored attempt', async () => {
  const app = express();
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  const token = 'a'.repeat(64);
  const provider = 'CSF' + '1'.repeat(32);
  const deadline = new Date(Date.now() + 48 * 3600000).toISOString();
  const writes = [];
  let selection;
  let attempt;
  let sent;
  const rpc = async (name, args) => {
    switch (name) {
      case 'cvs_map_selection':
        if (args.p_action === 'start') { selection = { ...args }; return {}; }
        if (args.p_action === 'callback' && args.p_callback === selection.p_callback && !selection.store) {
          selection.store = args.p_store;
          return { store: selection.store };
        }
        if (args.p_action === 'result' && args.p_token === selection.p_token && args.p_owner === selection.p_owner) return { store: selection.store };
        return null;
      case 'cvs_payment_access': {
        if (args.p_token !== token) return null;
        const allocated = Boolean(args.p_method && !attempt);
        if (allocated) attempt = { provider_order_no: provider, method: args.p_method, state: 'creating',
          expires_at: deadline, updated_at: new Date().toISOString() };
        return { number: 'SF-TEST', state: 'open', amount: 120, expiresAt: deadline, allocated, attempt };
      }
      case 'cvs_bank_target': return { ...attempt, amount: 120 };
      case 'cvs_claim_reconcile': return 'lease';
      case 'cvs_finish_reconcile': return { opened: false, resolved: false };
      case 'cvs_bank_pending': return [provider];
      case 'cvs_begin_bank_check': return true;
      case 'cvs_bank_record':
        writes.push(args);
        attempt = { ...attempt, state: args.p_state, instructions: args.p_instructions, provider_transaction_no: args.p_transaction };
        return args.p_state;
      default: throw new Error('Unexpected RPC');
    }
  };
  const routes = mountCvsRoutes(app, {
    rpc, authenticate: async () => ({ id: 'member' }), rateLimit: async () => true,
    storefrontOrigin: 'http://127.0.0.1:34990', publicOrigin: 'http://127.0.0.1:34991',
    shopNo: 'TEST', validCleanup: key => key === 'mock', terminal: { atm: ['1A250'] },
    requireCreatedPayment: (response, input) => assert.equal(response.OrderNo, input.orderNo),
    requireBankPaymentAmount: (payment, order) => assert.equal(payment.raw.orderQuery.OrderList[0].Amount, order.payment_amount * 100),
    formatSinopacDeadline: () => ({ expireDate: '20990101', expireTime: '1200' }),
    buildCreateBody: input => input,
    callOrderApi: async (name, body) => {
      assert.equal(name, 'OrderCreate');
      sent = body;
      return { data: { OrderNo: body.orderNo, TSNo: 'TS-ONE',
        ATMParam: { AtmPayNo: '12345678901234', WebAtmURL: 'https://bank.example.test/pay' } } };
    },
    queryOrder: async () => ({ Status: 'S', Description: 'S0001', OrderList: [] }),
    bankQueryFoundNoOrder: result => !result.OrderList.length,
  });
  const listener = app.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const base = `http://127.0.0.1:${listener.address().port}`;
  const post = (path, body, headers = {}) => fetch(base + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  try {
    const auth = { Authorization: 'Bearer test' };
    const started = await (await post('/api/cvs-pickup/start', { carrier: '7eleven' }, auth)).json();
    const map = new URL(started.map);
    assert.equal(map.origin + map.pathname, 'https://emap.presco.com.tw/c2cemap.ashx');
    assert.equal(map.searchParams.has('eshopid'), false);
    const callback = new URL(map.searchParams.get('url')).pathname;
    const body = new URLSearchParams({ storeid: '012345', storename: '測試門市', storeaddress: '測試路 1 號' });
    assert.equal((await fetch(base + callback, { method: 'POST', body })).status, 200);
    assert.equal((await fetch(base + callback, { method: 'POST', body })).status, 410);
    assert.equal((await post('/api/cvs-pickup/result', { token: started.token })).status, 404);
    assert.equal((await (await post('/api/cvs-pickup/result', { token: started.token }, auth)).json()).store.code, '012345');

    assert.equal((await post('/api/shipping-payment/start', { token, method: 'apple' })).status, 400);
    assert.equal((await post('/api/shipping-payment/start', { token, method: 'google' })).status, 400);
    const result = await (await post('/api/shipping-payment/start', { token, method: 'atm', amount: 1 })).json();
    assert.deepEqual(result.methods, ['atm', 'card']);
    assert.equal(sent.amount, 120);
    assert.equal(sent.payType, 'A');
    assert.equal(sent.expireDate, '20990101');
    assert.match(sent.returnUrl, /\/return\?shipping=1$/);
    assert.equal(result.attempt.instructions.account, '12345678901234');
    assert.equal(result.attempt.provider_order_no, undefined);
    const workerResult = await post('/api/shipping-payment/reconcile', {}, { 'X-Cleanup-Key': 'mock' });
    assert.deepEqual(await workerResult.json(), { checked: 1, errors: 1, unavailable: false });
    assert.equal(writes.length, 1);

    const payment = { orderNo: provider, tsNo: 'TS-ONE', payType: 'A', payStatus: '1A400' };
    const fakeEvidence = amount => ({ ...payment, raw: { orderQuery: { OrderList: [{ Amount: amount }] } } });
    await assert.rejects(routes.reconcile(fakeEvidence(100)));
    assert.equal(writes.length, 1);
    await routes.reconcile(fakeEvidence(12000));
    assert.equal(writes.at(-1).p_state, 'paid');
  } finally {
    listener.closeAllConnections();
    await new Promise(resolve => listener.close(resolve));
  }
});

test('CVS wallet enablement uses the correct bank selector for both wallets', async () => {
  const app = express();
  app.use(express.json());
  const attempts = new Map();
  const deadline = new Date(Date.now() + 900_000).toISOString();
  const tokens = { apple: 'a'.repeat(64), google: 'b'.repeat(64) };
  const choices = [];
  mountCvsRoutes(app, {
    allowWallets: true, rateLimit: async () => true, publicOrigin: 'https://checkout.example.test',
    formatSinopacDeadline: () => ({ expireDate: '20990101', expireTime: '1200' }),
    buildCreateBody: input => input, requireCreatedPayment: (data, body) => assert.equal(data.OrderNo, body.orderNo),
    callOrderApi: async (name, body) => {
      assert.equal(name, 'OrderCreate');
      assert.equal(body.payType, 'M');
      assert.equal(body.amount, 60);
      choices.push(body.choosePay);
      return { data: { OrderNo: body.orderNo, TSNo: 'SANDBOX-TEST',
        MobileParam: { MobilePayURL: 'https://bank.example.test/mobile/' + body.choosePay } } };
    },
    rpc: async (name, args) => {
      if (name === 'cvs_payment_access') {
        let attempt = attempts.get(args.p_token);
        const allocated = !attempt && Boolean(args.p_method);
        if (allocated) {
          attempt = { provider_order_no: args.p_token, method: args.p_method, state: 'creating',
            expires_at: deadline, updated_at: new Date().toISOString() };
          attempts.set(args.p_token, attempt);
        }
        return { number: 'SF-WALLET', state: 'open', amount: 60, expiresAt: deadline, allocated, attempt };
      }
      if (name !== 'cvs_bank_record') throw Error('Unexpected wallet RPC');
      const attempt = attempts.get(args.p_provider_order_no);
      Object.assign(attempt, { state: args.p_state, instructions: args.p_instructions });
      return attempt.state;
    },
  });
  const listener = app.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  try {
    for (const [method, selector] of [['apple', 'A'], ['google', 'G']]) {
      const res = await fetch(`http://127.0.0.1:${listener.address().port}/api/shipping-payment/start`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: tokens[method], method }),
      });
      assert.equal(res.status, 200);
      const value = await res.json();
      assert.deepEqual(value.methods, ['atm', 'card', 'apple', 'google']);
      assert.equal(value.attempt.method, method);
      assert.equal(value.attempt.instructions.url, 'https://bank.example.test/mobile/' + selector);
    }
    assert.deepEqual(choices, ['A', 'G']);
  } finally {
    listener.closeAllConnections();
    await new Promise(resolve => listener.close(resolve));
  }
});
