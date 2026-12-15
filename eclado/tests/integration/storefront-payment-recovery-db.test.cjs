const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { isolatedDb } = require('../fixtures/student-pricing-db.cjs');
const { runRewardCheckoutDatabaseScenario } = require('../fixtures/instructor-reward-checkout-db.cjs');

const read = name => fs.readFileSync(path.resolve(__dirname, '../..', name), 'utf8');

function definition(file, declaration) {
  const source = read(file);
  const start = source.indexOf(declaration);
  assert.ok(start >= 0, declaration);
  return source.slice(start, source.indexOf('$$;', start) + 3);
}

Object.assign(process.env, {
  SUPABASE_URL:'https://recovery-db.test', SUPABASE_SERVICE_ROLE_KEY:'isolated-key',
  SINOPAC_API_BASE_URL:'https://recovery-bank.test/api', SINOPAC_X_KEY:'isolated-bank-key',
  SINOPAC_SHOP_NO:'ISOLATED', SINOPAC_A1:'65960834240E44B7', SINOPAC_A2:'2831076A098E49E7',
  SINOPAC_B1:'CB1AFFBF915A492B', SINOPAC_B2:'7F242C0AA612454F',
  GUEST_LOOKUP_SECRET:'isolated-guest-secret', PAYMENT_NOTIFY_SECRET:'isolated-notification-secret',
  ORDER_EMAIL_URL:'https://recovery-email.test/order-email',
  PAYMENT_NOTIFY_FORWARD_URL:'https://recovery-email.test/payment-confirmed',
  STOREFRONT_REVIEW_EMAIL_URL:'https://recovery-email.test/order-email', ORDER_CLEANUP_KEY:'isolated-cleanup',
  STOREFRONT_EXCEPTION_RETRY_METHODS:'card,apple,google,atm',
});
const server = require('../../payment-api/server.js');

test('storefront recovery uses signed bank fixtures and fenced SQL handoff', {
  skip: !process.env.EMBEDDED_POSTGRES_MODULE && !process.env.PGLITE_MODULE, timeout:60000,
}, async t => {
  const db = await isolatedDb();
  const originalFetch = global.fetch;
  const listener = http.createServer(server.app);
  await new Promise((resolve, reject) => listener.once('error', reject).listen(0, '127.0.0.1', resolve));
  const one = async (sql, args) => (await db.query(sql, args)).rows[0];
  const queries = [], creations = [], emails = [], paidNotices = [];
  const scenarios = new Map();
  const issued = new Map();
  const paid = new Set();
  const missing = new Set();
  const terminated = new Set();
  const bankRefunds = new Map();
  const bankRefundSummaries = new Map();
  let failNextNonce = false;

  function signed(bankBody, nonce) {
    const key = server.getAesKey();
    return Response.json({
      Nonce:nonce, Message:server.encryptMessage(key, JSON.stringify(bankBody), nonce),
      Sign:server.generateSign(bankBody, key, nonce),
    });
  }

  async function bank(url, body) {
    if (url.pathname.endsWith('/Nonce')) {
      if (failNextNonce) {
        failNextNonce = false;
        return new Response(null,{ status:503 });
      }
      return Response.json({Nonce:'1234567890ABCDEF'});
    }
    assert.equal(url.pathname, '/api/Order');
    const inner = JSON.parse(server.decryptMessage(server.getAesKey(), body.Message, body.Nonce));
    const number = inner.OrderNo;
    if (body.APIService === 'OrderQuery') {
      queries.push(number);
      const existing = issued.get(number);
      return signed(existing && !missing.has(number) ? { Status:'S', ShopNo:'ISOLATED', OrderList:[{
        OrderNo:number, Amount:existing.Amount, PayType:existing.PayType,
        PayStatus:`1${existing.PayType}${paid.has(number) ? '400' : terminated.has(number) ? '250' : '200'}`,
        CardPayURL:existing.CardParam.CardPayURL, MobilePayURL:existing.MobileParam.MobilePayURL,
        AtmPayNo:existing.ATMParam.AtmPayNo, RefundList:bankRefunds.get(number), RefundStatus:bankRefundSummaries.get(number),
      }] } : { Status:'S', Description:'S0001', OrderList:[] }, body.Nonce);
    }
    assert.equal(body.APIService, 'OrderCreate');
    creations.push(inner);
    const scenario = scenarios.get(number);
    if (scenario?.networkError) throw new TypeError('fetch failed');
    if (scenario?.barrier) {
      scenario.entered();
      await scenario.barrier;
    }
    const result = {
      Status:'S', ShopNo:'ISOLATED', OrderNo:number, Amount:inner.Amount, PayType:inner.PayType,
      TSNo:'TEST-' + String(creations.length),
      CardParam:{ CardPayURL:'https://recovery-bank.test/card/' + number },
      MobileParam:{ MobilePayURL:'https://recovery-bank.test/mobile/' + number },
      ATMParam:{ AtmPayNo:number.endsWith('-R2') ? '80712345678922' : '80712345678911',
        WebAtmURL:'https://recovery-bank.test/atm/' + number },
    };
    issued.set(number, result);
    if (scenario?.wireLost) throw new TypeError('reply lost after bank accepted the order');
    return signed(result, body.Nonce);
  }

  let clients = [db];
  let nextClient = 0;
  const rpcParameters = {
    authorize_order_payment_access:['p_order_id','p_payment_token'],
    claim_order_payment:['p_order_id','p_payment_token'],
    claim_storefront_payment_attempt:['p_order_id','p_payment_token','p_method'],
    complete_order_payment_claim:['p_order_id','p_payment_token','p_success'],
    write_storefront_payment_attempt:['p_order_id','p_provider_order_no','p_payment_token','p_method','p_delivery_state','p_details'],
    begin_verified_order_payment_retry:['p_order_id','p_provider_order_no','p_bank_pay_status'],
    settle_storefront_bank_receipt:['p_order_id','p_provider_order_no','p_amount_cents','p_proof_kind','p_provider_status'],
    storefront_payment_review:['p_order_id','p_report'], storefront_exception_candidate:['p_order_id'],
    claim_storefront_payment_checks:[], finish_storefront_payment_check:['p_provider','p_lease','p_state'],
    claim_storefront_payment_notices:[], finish_storefront_payment_notice:['p_provider','p_kind','p_lease','p_sent'],
    claim_storefront_refund_checks:[], finish_storefront_refund_check:['p_provider','p_lease','p_state','p_observation'],
    begin_storefront_exception_retry:['p_order_id','p_provider','p_method'],
    link_storefront_payment_replacement:['p_order_id','p_replacement','p_provider','p_method'],
  };
  let loseReleaseResponse = '';
  let loseClaimResponse = '';
  global.fetch = async (target, options = {}) => {
    const url = new URL(target);
    const body = options.body ? JSON.parse(options.body) : {};
    if (url.hostname === 'recovery-bank.test') return bank(url, body);
    if (url.hostname === 'recovery-email.test') {
      (url.pathname==='/payment-confirmed' ? paidNotices : emails).push(body);
      return Response.json({ ok:true });
    }
    assert.equal(url.hostname, 'recovery-db.test', 'External network is blocked in this test');
    const client = clients[nextClient++ % clients.length];
    if (url.pathname.includes('/rpc/')) {
      const name = url.pathname.split('/').at(-1);
      if (name === 'consume_service_rate_limit') return Response.json(true);
      if (name === 'record_verified_reward_wallet_payment') return Response.json({ applicable:false });
      const fields = name === 'begin_verified_order_payment_retry' && body.p_storefront_handoff
        ? [...rpcParameters[name], 'p_storefront_handoff'] : rpcParameters[name];
      assert.ok(fields, name);
      try {
        const result = await client.query(`select public.${name}(${fields.map((_, index) => '$' + (index + 1)).join(',')}) as result`,
          fields.map(field => body[field]));
        if (name === 'write_storefront_payment_attempt' && body.p_delivery_state === 'released' && body.p_order_id === loseReleaseResponse) {
          loseReleaseResponse = '';
          throw new TypeError('database response interrupted after commit');
        }
        if (name === 'claim_storefront_payment_attempt' && body.p_order_id === loseClaimResponse) {
          loseClaimResponse = '';
          throw new TypeError('claim response lost after database commit');
        }
        return Response.json(result.rows[0].result ?? null);
      } catch (error) {
        if (!error.code) throw error;
        return Response.json({code:error.code,message:error.message}, {status:400});
      }
    }
    if (url.pathname.endsWith('/order_payment_diagnostics')) return Response.json([]);
    if (url.pathname.endsWith('/orders')) {
      const id = url.searchParams.get('id').slice(3);
      return Response.json((await client.query('select * from public.orders where id=$1', [id])).rows);
    }
    const isInstruction = url.pathname.endsWith('/order_payment_instructions');
    assert.ok(isInstruction || url.pathname.endsWith('/order_payment_attempts'), url.pathname);
    const table = isInstruction ? 'order_payment_instructions' : 'order_payment_attempts';
    if (options.method === 'PATCH') return Response.json([]);
    if (url.searchParams.has('receipt_state')) {
      return Response.json((await client.query("select * from public.order_payment_attempts where order_id=$1 and receipt_state in ('pending','review') order by bank_paid_at",
        [url.searchParams.get('order_id').slice(3)])).rows);
    }
    const filter = isInstruction ? 'order_id' : 'provider_order_no';
    return Response.json((await client.query(`select * from public.${table} where ${filter}=$1`,
      [url.searchParams.get(filter).slice(3)])).rows);
  };

  const request = async (id, endpoint, extra = {}) => {
    const response = await originalFetch(`http://127.0.0.1:${listener.address().port}/api/sinopac/${endpoint}`, {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ orderNo:id, paymentToken:'token-' + id, ...extra }),
    });
    return { status:response.status, ...await response.json() };
  };
  const followup = async (endpoint, body = {}, key = '') => {
    const response = await originalFetch(`http://127.0.0.1:${listener.address().port}/api/orders/${endpoint}`, {
      method:'POST',headers:{'Content-Type':'application/json','X-Cleanup-Key':key},body:JSON.stringify(body),
    });
    return { status:response.status,...await response.json() };
  };
  async function seed(id, method, { legacy = false } = {}) {
    await db.query(`insert into public.orders(id,status,order_source,total,payment_amount,payment_due_at)
      values($1,$2,'online',100,100,now()+interval '2 days')`, [id, method === 'atm' ? 'awaiting_confirm' : 'unpaid']);
    await db.query(`insert into public.order_payment_authorizations(order_id,token_hash,provider_order_no)
      values($1,encode(extensions.digest($2,'sha256'),'hex'),$1)`, [id, 'token-' + id]);
    if (legacy) await db.query(`insert into public.order_payment_instructions
      (order_id,provider_order_no,attempt_no,payment_method,payment_state,payment_due_at)
      values($1,$1,1,$2,'initiated',now()+interval '2 days')`, [id, method]);
  }

  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema extensions; create extension pgcrypto with schema extensions;
      create schema auth;
      create function auth.uid() returns uuid language sql as $$select nullif(current_setting('test.uid',true),'')::uuid$$;
      create function public.has_backoffice_permission(requested_permission text) returns boolean language sql as $$
        select current_setting('test.admin',true)='yes' and (requested_permission='orders.read'
          or (requested_permission='orders.write' and current_setting('test.read_only',true) is distinct from 'yes'))$$;
      create table public.admin_users(user_id uuid,active boolean,role text);
      create table public.orders(id text primary key,user_id uuid,status text,order_source text,
        email text,phone text,member text,public_lookup_code text,total numeric,shopping_credit_amount numeric default 0,
        reward_credit_amount numeric default 0,payment_amount numeric,items jsonb default '[]',payment_due_at timestamptz);
      create table public.order_payment_authorizations(order_id text primary key,token_hash text not null,
        provider_order_no text,attempt_no integer default 1,claimed_at timestamptz,gateway_created_at timestamptz);
    `);
    for (const [file, declaration] of [
      ['supabase-order-payment-instructions.sql', 'create table if not exists public.order_payment_instructions ('],
      ['supabase-payment-retry.sql', 'create table if not exists public.order_payment_attempts ('],
    ]) {
      const sql = read(file);
      const start = sql.indexOf(declaration);
      assert.ok(start >= 0);
      await db.exec(sql.slice(start, sql.indexOf('\n);', start) + 3));
    }
    const createFunction = 'create or replace function public.';
    for (const name of ['claim_order_payment','begin_order_payment_retry']) {
      await db.exec(definition('supabase-payment-retry.sql', createFunction + name + '('));
    }
    await db.exec(definition('supabase-authoritative-pricing.sql', createFunction + 'complete_order_payment_claim('));
    await db.exec(read('supabase-payment-link-renewal.sql'));
    await db.exec(read('supabase-storefront-payment-recovery.sql'));
    await db.exec(read('supabase-storefront-payment-recovery.sql'));
    await db.exec(read('supabase-storefront-payment-settlement.sql'));
    await db.exec(read('supabase-storefront-payment-settlement.sql'));
    await db.exec(read('supabase-storefront-payment-followup.sql'));
    await db.exec(read('supabase-storefront-payment-exception.sql'));
    await db.exec(read('supabase-storefront-payment-followup.sql'));
    await db.exec(read('supabase-storefront-payment-exception.sql'));
    for (const role of ['anon','authenticated']) {
      await db.exec('set role ' + role);
      try {
        await assert.rejects(db.query("select public.write_storefront_payment_attempt('ECL-X','ECL-X','bad','atm','released','{}')"),
          error => error.code === '42501');
        await assert.rejects(db.query("select public.begin_verified_order_payment_retry('ECL-X','ECL-X','NOT_DELIVERED')"),
          error => error.code === '42501');
        await assert.rejects(db.query("select public.begin_verified_order_payment_retry('ECL-X','ECL-X','NOT_DELIVERED',true)"),
          error => error.code === '42501');
        await assert.rejects(db.query("select public.claim_storefront_payment_attempt('ECL-X','bad','atm')"),
          error => error.code === '42501');
        await assert.rejects(db.query("select public.settle_storefront_bank_receipt('ECL-X','ECL-X',10000,'order_query','1A400')"),
          error => error.code === '42501');
      } finally {
        await db.exec('reset role');
      }
    }
    if (db.connect) clients = [await db.connect(), await db.connect()];

    await t.test('a failed Nonce does not send OrderCreate, and retry keeps the original storefront order', async () => {
      const id = 'ECL-NONCE-UNAVAILABLE';
      await seed(id,'card');
      failNextNonce = true;
      const failed = await request(id,'create-payment',{payType:'C'});
      assert.equal(failed.code,'PAYMENT_RETRY_AVAILABLE');
      assert.equal(failed.paymentLink,undefined);
      assert.equal(creations.some(call => call.OrderNo.startsWith(id)),false);
      const retry = await request(id,'retry-payment',{attemptNo:1});
      assert.equal(retry.ok,true,JSON.stringify(retry));
      assert.equal(retry.order.id,id);
      assert.deepEqual(creations.filter(call => call.OrderNo.startsWith(id)).map(call => call.OrderNo),[id+'-R2']);
      assert.equal(queries.some(provider => provider.startsWith(id)),false);
    });

    for (const [method, input] of [
      ['card',{payType:'C'}], ['apple',{payType:'M',choosePay:'A'}],
      ['google',{payType:'M',choosePay:'G'}], ['atm',{payType:'A'}],
    ]) {
      await t.test(method + ' uses the same order after a network error and double click', async () => {
        const id = 'ECL-RECOVERY-' + method;
        await seed(id, method);
        scenarios.set(id,{networkError:true});
        const start = await request(id, 'create-payment', input);
        assert.equal(start.status, 400);
        assert.equal(start.code, 'PAYMENT_RETRY_AVAILABLE');
        assert.equal(start.attemptNo, 1);
        assert.equal(start.paymentLink, undefined);
        const status = await request(id, 'query-payment');
        assert.equal(status.paymentState, 'retry_available');
        assert.equal(status.instruction.attempt_no, 1);
        assert.equal(status.instruction.payment_url, undefined);
        assert.equal(status.instruction.atm_account, undefined);
        assert.equal(queries.includes(id), false);

        const results = await Promise.all([request(id,'retry-payment',{attemptNo:1}),request(id,'retry-payment',{attemptNo:1})]);
        const success = results.filter(result => result.ok);
        assert.equal(success.length, 1, JSON.stringify(results));
        assert.equal(success[0].order.id, id);
        assert.equal(success[0].attemptNo, 2);
        const path = method === 'atm' ? 'atm' : method === 'card' ? 'card' : 'mobile';
        assert.equal(success[0].paymentLink, `https://recovery-bank.test/${path}/${id}-R2`);
        assert.equal(Boolean(success[0].response.CardParam), method === 'card');
        assert.equal(Boolean(success[0].response.MobileParam), ['apple','google'].includes(method));
        assert.equal(Boolean(success[0].response.ATMParam), method === 'atm');
        if (method === 'atm') assert.equal(success[0].response.ATMParam.AtmPayNo,'80712345678922');
        assert.equal((await request(id, 'retry-payment', {attemptNo:1})).ok, false);
        assert.equal((await one('select count(*)::int as count from public.orders where id=$1',[id])).count, 1);
        const bankCalls = creations.filter(call => call.OrderNo === id || call.OrderNo === id + '-R2');
        assert.equal(bankCalls.length, 2);
        assert.equal(bankCalls[1].Amount, bankCalls[0].Amount);
        assert.equal(bankCalls[1].PayType, input.payType);
        assert.equal(bankCalls[1].MobileParam?.ChoosePay, input.choosePay);
        const previous = await one('select superseded_at,payment_state,provider_status from public.order_payment_attempts where provider_order_no=$1',[id]);
        assert.ok(previous.superseded_at);
        assert.equal(previous.payment_state,'initiated');
        assert.equal(previous.provider_status,null);
        const current = await request(id,'query-payment');
        assert.equal(current.instruction.attempt_no, 2);
        assert.equal(current.response.OrderList[0].MobilePayURL, undefined);
        assert.equal(current.response.OrderList[0].AtmPayNo, undefined);
        assert.equal(current.instruction.payment_url, success[0].paymentLink);
      });
    }

    for (const [method, input] of [
      ['card',{payType:'C'}], ['apple',{payType:'M',choosePay:'A'}],
      ['google',{payType:'M',choosePay:'G'}], ['atm',{payType:'A'}],
    ]) {
      await t.test(method + ' discards a late bank success after losing the rotation race', async () => {
        const id = 'ECL-LATE-' + method;
        await seed(id, method);
        let entered, release;
        const started = new Promise(resolve => { entered = resolve; });
        const barrier = new Promise(resolve => { release = resolve; });
        scenarios.set(id,{entered,barrier});
        const first = request(id,'create-payment',input);
        try {
          await Promise.race([started, first.then(result => assert.fail(JSON.stringify(result)))]);
          assert.equal((await request(id,'query-payment')).paymentState,'initiated');
          assert.equal((await request(id,'retry-payment',{attemptNo:1})).ok,false);
          await db.query("update public.order_payment_instructions set gateway_created_at=now()-interval '31 seconds' where order_id=$1",[id]);
          const second = await request(id,'retry-payment',{attemptNo:1});
          assert.equal(second.ok,true,JSON.stringify(second));
          assert.equal(second.attemptNo,2);
          release();
          const stale = await first;
          assert.equal(stale.ok,false);
          assert.equal(stale.response,undefined);
          assert.equal(stale.paymentLink,undefined);
          const instruction = await one('select provider_order_no,payment_url,atm_account from public.order_payment_instructions where order_id=$1',[id]);
          assert.equal(instruction.provider_order_no,id+'-R2');
          assert.equal(instruction.payment_url,second.paymentLink);
          if (method === 'atm') assert.equal(instruction.atm_account,'80712345678922');
        } finally {
          release();
          await first;
        }
      });
    }

    await t.test('committed handoff survives a lost reply, and a legacy S0001 cannot authorize rotation', async () => {
      const id = 'ECL-SENT';
      await seed(id, 'apple');
      loseReleaseResponse = id;
      assert.equal((await request(id,'create-payment',{payType:'M',choosePay:'A'})).code,'PAYMENT_CONFIRMING');
      const status = await request(id,'query-payment');
      assert.equal(status.paymentState,'pending');
      assert.ok(status.instruction.payment_url.endsWith('/' + id));
      assert.equal((await request(id,'retry-payment',{attemptNo:1})).ok,false);
      assert.equal(creations.filter(call => call.OrderNo.startsWith(id)).length,1);

      const legacy = 'ECL-LEGACY-NO-REPLY';
      await seed(legacy,'apple',{legacy:true});
      assert.equal((await request(legacy,'query-payment')).paymentState,'payment_unverified');
      assert.equal((await request(legacy,'retry-payment',{attemptNo:1})).ok,false);
      assert.ok(queries.includes(legacy));
      assert.equal(creations.some(call => call.OrderNo.startsWith(legacy)),false);
    });

    await t.test('atomic first claim survives a lost SQL response before any bank request', async () => {
      const id='ECL-CLAIM-INTERRUPTED';
      await seed(id,'card');
      loseClaimResponse=id;
      assert.equal((await request(id,'create-payment',{payType:'C'})).code,'PAYMENT_CONFIRMING');
      assert.equal(creations.some(call=>call.OrderNo===id),false);
      assert.equal((await request(id,'query-payment')).paymentState,'initiated');
      await db.query("update public.order_payment_instructions set gateway_created_at=now()-interval '31 seconds' where order_id=$1", [id]);
      assert.equal((await request(id,'query-payment')).paymentState,'retry_available');
      assert.equal((await request(id,'retry-payment',{attemptNo:1})).order.id,id);
    });

    await t.test('historical ATM can retry after a verified rejection plus absence, but an ambiguous code cannot', async () => {
      for (const [code,retryable] of [['E0602',true],['E0304',false]]) {
        const id='ECL-LEGACY-'+code;
        await seed(id,'atm',{legacy:true});
        await db.query("update public.order_payment_instructions set payment_state='failed',provider_status='F',provider_description=$2 where order_id=$1",[id,code]);
        const query=await request(id,'query-payment');
        assert.equal(query.paymentState,retryable ? 'retry_available' : 'payment_unverified');
        assert.equal((await request(id,'retry-payment',{attemptNo:1})).ok,retryable);
      }
    });

    await t.test('the first released guest payment sends the lookup code without payment instructions', async () => {
      const id = 'ECL-GUEST-RECOVERY';
      await seed(id,'atm');
      await db.query("update public.orders set email='guest@example.test',public_lookup_code='ABCDE-12345' where id=$1",[id]);
      scenarios.set(id,{networkError:true});
      assert.equal((await request(id,'create-payment',{payType:'A'})).code,'PAYMENT_RETRY_AVAILABLE');
      assert.equal(emails.length,0);
      const results = await Promise.all([request(id,'retry-payment',{attemptNo:1}),request(id,'retry-payment',{attemptNo:1})]);
      const success = results.find(result => result.ok);
      assert.equal(success?.orderEmailSent,true);
      assert.equal(emails.length,1);
      assert.equal(emails[0].orderId,id);
      assert.equal(emails[0].lookupCode,'ABCDE-12345');
      assert.equal(emails[0].paymentLink,undefined);
      assert.equal(emails[0].atmAccount,undefined);
    });

    await t.test('a payment review stays quiet until an open original order can resume', async () => {
      const id = 'ECL-REVIEW-NOTICE';
      await seed(id,'card');
      assert.equal((await request(id,'create-payment',{payType:'C'})).ok,true);
      await db.query("update public.orders set email='test@example.test' where id=$1",[id]);
      const access = { orderNo:id,paymentToken:'token-'+id,report:'unsure' };
      assert.equal((await followup('payment-review',access)).review.reported,'unsure');
      await db.query('update public.storefront_payment_followups set review_at=now(),next_check_at=now() where order_id=$1',[id]);
      assert.equal((await followup('review-payment-followups',{},'isolated-cleanup')).ok,true);
      assert.equal((await one('select count(*)::int n from public.storefront_payment_notices where provider_order_no=$1',[id])).n,0);

      await db.query("insert into public.storefront_payment_notices(provider_order_no,kind) values($1,'review')",[id]);
      terminated.add(id);
      await db.query('update public.storefront_payment_followups set next_check_at=now() where order_id=$1',[id]);
      for (let i=0;i<2;i++) assert.equal((await followup('review-payment-followups',{},'isolated-cleanup')).ok,true);
      assert.equal((await followup('payment-review',access)).review.canResume,true);
      assert.deepEqual(emails.filter(email=>email.orderId===id).map(email=>email.type),['payment_followup_resume']);
      assert.equal((await one("select first_attempt_at from public.storefront_payment_notices where provider_order_no=$1 and kind='review'",[id])).first_attempt_at,null);

      const expired = 'ECL-REVIEW-NOTICE-EXPIRED';
      await seed(expired,'card');
      assert.equal((await request(expired,'create-payment',{payType:'C'})).ok,true);
      await db.query("update public.orders set email='test@example.test',payment_due_at=now()-interval '1 minute' where id=$1",[expired]);
      const expiredAccess = { orderNo:expired,paymentToken:'token-'+expired,report:'unsure' };
      assert.equal((await followup('payment-review',expiredAccess)).review.reported,'unsure');
      terminated.add(expired);
      assert.equal((await followup('review-payment-followups',{},'isolated-cleanup')).ok,true);
      assert.equal((await followup('payment-review',expiredAccess)).review.canResume,false);
      assert.equal(emails.some(email=>email.orderId===expired),false);
    });

    for (const [method,input] of [
      ['card',{payType:'C'}], ['apple',{payType:'M',choosePay:'A'}],
      ['google',{payType:'M',choosePay:'G'}], ['atm',{payType:'A'}],
    ]) {
      await t.test(method + ' reconciles a released bank attempt in the background with no browser or webhook', async () => {
        const id='ECL-BACKGROUND-'+method;
        await seed(id,method);
        assert.equal((await request(id,'create-payment',input)).ok,true);
        await db.query('update public.storefront_payment_followups set next_check_at=now() where order_id=$1',[id]);
        paid.add(id);
        assert.equal((await followup('review-payment-followups')).status,401);
        const concurrent = await Promise.all([
          followup('review-payment-followups',{},'isolated-cleanup'), followup('review-payment-followups',{},'isolated-cleanup'),
        ]);
        assert.ok(concurrent.every(result => result.ok));
        assert.equal(queries.filter(provider => provider===id).length,1);
        assert.equal((await one('select status from public.orders where id=$1',[id])).status,'paid');
        assert.equal(paidNotices.filter(notice => notice.OrderNo===id).length,1);
      });

      await t.test(method + ' allows one explicit replacement for a reviewed missing attempt and tracks a second receipt', async () => {
        const id='ECL-EXCEPTION-'+method;
        await seed(id,method);
        await db.query('update public.orders set email=$2 where id=$1',[id,'test@example.test']);
        assert.equal((await request(id,'create-payment',input)).ok,true);
        missing.add(id);
        const access = { orderNo:id,paymentToken:'token-'+id,report:'unpaid' };
        assert.equal((await followup('payment-review',access)).review.canException,false);
        await db.query('update public.storefront_payment_followups set review_at=now(),next_check_at=now() where order_id=$1',[id]);
        await db.query("update public.order_payment_instructions set link_expires_at=now()-interval '1 second' where order_id=$1",[id]);
        assert.equal((await followup('review-payment-followups',{},'isolated-cleanup')).ok,true);
        assert.equal(emails.some(email => email.orderId===id && email.type==='payment_followup_review'),false);
        assert.equal((await followup('payment-review',access)).review.canException,true);
        const submissions=await Promise.all(Array.from({ length:2 }, () => request(id,'retry-payment',{ attemptNo:1,exceptionConsent:true })));
        assert.equal(submissions.filter(result => result.ok).length,1,JSON.stringify(submissions));
        assert.equal(creations.filter(call => call.OrderNo===id+'-R2').length,1);
        assert.equal((await one('select payment_state from public.order_payment_attempts where provider_order_no=$1',[id])).payment_state,'pending');
        const orderPaidFirst = method==='card' || method==='atm' ? id : id+'-R2';
        const orderPaidSecond = orderPaidFirst===id ? id+'-R2' : id;
        missing.delete(id);
        paid.add(orderPaidFirst);
        assert.equal((await request(orderPaidFirst,'notify')).Status,'S');
        paid.add(orderPaidSecond);
        assert.equal((await request(orderPaidSecond,'notify')).Status,'S');
        assert.equal((await request(orderPaidSecond,'notify')).Status,'S');
        const refund=await one('select provider_order_no,state,amount_cents from public.storefront_payment_refunds where order_id=$1',[id]);
        assert.equal(refund.provider_order_no,orderPaidSecond);
        assert.equal(refund.state,'pending');
        assert.equal(Number(refund.amount_cents),10000);
        assert.equal(paidNotices.filter(notice => notice.OrderNo===id).length,1);
        if (method === 'atm') {
          await db.query(`update public.storefront_payment_refunds set state='submitted',refund_reference='ATM-REFUND-UAT',
            next_check_at=now(),check_until=now()+interval '1 day' where provider_order_no=$1`,[orderPaidSecond]);
          bankRefunds.set(orderPaidSecond,[{ RefundNo:'ATM-REFUND-UAT',RefundAmount:10000,RefundStatus:'2A260' }]);
          await followup('review-payment-followups',{},'isolated-cleanup');
          assert.equal((await one('select state from public.storefront_payment_refunds where provider_order_no=$1',[orderPaidSecond])).state,'returning');
          assert.equal(emails.some(email=>email.orderId===id && email.type==='payment_followup_refund_complete'),false);
          bankRefunds.delete(orderPaidSecond);
          bankRefundSummaries.set(orderPaidSecond,'2A290');
          await db.query('update public.storefront_payment_refunds set next_check_at=now() where provider_order_no=$1',[orderPaidSecond]);
          await followup('review-payment-followups',{},'isolated-cleanup');
          assert.deepEqual(await one('select state,bank_observation from public.storefront_payment_refunds where provider_order_no=$1',[orderPaidSecond]),
            {state:'returning',bank_observation:'2A290'});
          assert.equal(emails.some(email=>email.orderId===id && email.type==='payment_followup_refund_complete'),false);
          bankRefunds.set(orderPaidSecond,[{ RefundNo:'ATM-REFUND-UAT',RefundAmount:10000,RefundStatus:'2A290' }]);
          await db.query('update public.storefront_payment_refunds set next_check_at=now() where provider_order_no=$1',[orderPaidSecond]);
          await followup('review-payment-followups',{},'isolated-cleanup');
          assert.deepEqual(await one('select state,bank_observation from public.storefront_payment_refunds where provider_order_no=$1',[orderPaidSecond]),
            {state:'failed',bank_observation:null});
        }
        const reference = 'TEST-REFUND-'+method;
        const refundComplete = { card:'2C900',apple:'2M900',google:'2M900',atm:'2A900' }[method];
        await db.query(`update public.storefront_payment_refunds set state='submitted',refund_reference=$2,
          next_check_at=now(),check_until=now()+interval '1 day' where provider_order_no=$1`,[orderPaidSecond,reference]);
        bankRefunds.set(orderPaidSecond,[{ RefundNo:reference,RefundAmount:10000,RefundStatus:method === 'atm' ? '2C900' : '2A900' }]);
        assert.equal((await followup('review-payment-followups',{},'isolated-cleanup')).ok,true);
        assert.equal((await one('select state from public.storefront_payment_refunds where provider_order_no=$1',[orderPaidSecond])).state,'submitted');
        assert.equal(emails.some(email=>email.orderId===id && email.type==='payment_followup_refund_complete'),false);
        bankRefunds.set(orderPaidSecond,[{ RefundNo:reference,RefundAmount:10000,RefundStatus:refundComplete }]);
        await db.query('update public.storefront_payment_refunds set next_check_at=now() where provider_order_no=$1',[orderPaidSecond]);
        assert.equal((await followup('review-payment-followups',{},'isolated-cleanup')).ok,true);
        assert.equal((await one('select state from public.storefront_payment_refunds where provider_order_no=$1',[orderPaidSecond])).state,'complete');
        assert.equal((await one('select status from public.orders where id=$1',[id])).status,'paid');
        assert.equal(emails.some(email=>email.orderId===id && email.type==='payment_followup_refund_complete'),false);
      });

      await t.test(method + ' resumes stored instructions and reconciles query and callback once', async () => {
        const id='ECL-RECEIPT-'+method;
        await seed(id,method);
        assert.equal((await request(id,'create-payment',input)).ok,true);
        const lookups=queries.length;
        const resume=await request(id,'query-payment',{resume:true});
        assert.equal(resume.paymentState,'pending');
        assert.ok(resume.instruction.payment_url);
        assert.equal(queries.length,lookups);
        paid.add(id);
        const [query,callback]=await Promise.all([request(id,'query-payment'),request(id,'notify')]);
        assert.equal(query.paymentState,'paid');
        assert.equal(query.order.status,'paid');
        assert.equal(query.instruction,undefined);
        assert.equal(callback.Status,'S');
        assert.equal((await one('select status from public.orders where id=$1',[id])).status,'paid');
        assert.equal((await one('select receipt_state from public.order_payment_attempts where provider_order_no=$1',[id])).receipt_state,'applied');
        assert.equal(paidNotices.filter(message=>message.OrderNo===id).length,1);
        assert.equal((await one('select count(*)::int n from public.storefront_payment_refunds where order_id=$1',[id])).n,0);
        assert.equal((await one("select count(*)::int n from public.storefront_payment_notices where provider_order_no=$1 and kind='refund_complete'",[id])).n,0);
      });
    }

    await t.test('a cancelled purchase can attach one newly priced online order and safely track its late old receipt', async () => {
      const old='ECL-EXPIRED-ORIGINAL', next='ECL-EXPIRED-REPLACEMENT', other='ECL-EXPIRED-OTHER';
      for (const id of [old,next,other]) await seed(id,'card');
      await db.query("update public.orders set email='test@example.test',phone='0912345678',items='[{\"product_id\":1,\"variant_id\":\"1\",\"qty\":1}]'::jsonb where id=any($1)",[[old,next,other]]);
      await request(old,'create-payment',{ payType:'C' });
      await db.query("update public.orders set status='cancelled',payment_due_at=now()-interval '1 minute' where id=$1",[old]);
      await db.query("update public.order_payment_instructions set link_expires_at=now()-interval '1 minute' where order_id=$1",[old]);
      missing.add(old);
      const access={orderNo:old,paymentToken:'token-'+old,report:'unpaid'};
      await followup('payment-review',access);
      await db.query('update public.storefront_payment_followups set review_at=now(),next_check_at=now() where order_id=$1',[old]);
      await followup('review-payment-followups',{},'isolated-cleanup');
      const prepared=await followup('payment-review',{ ...access,replacementConsent:true });
      assert.equal(prepared.review.canReplaceOrder,true);
      const results=await Promise.all([next,other].map(id => request(id,'create-payment',{payType:'C',replacement:prepared.replacement})));
      assert.equal(results.filter(result => result.ok).length,1,JSON.stringify(results));
      const newOrder=results.find(result => result.ok).order.id;
      paid.add(newOrder);
      assert.equal((await request(newOrder,'notify')).Status,'S');
      missing.delete(old);
      paid.add(old);
      assert.equal((await request(old,'notify')).updated,'payment_review');
      assert.equal((await one('select status from public.orders where id=$1',[old])).status,'cancelled');
      assert.equal((await one('select state from public.storefront_payment_refunds where provider_order_no=$1',[old])).state,'pending');

      await db.exec("select set_config('test.uid','11111111-1111-4111-8111-111111111111',false); select set_config('test.admin','yes',false)");
      await assert.rejects(db.query("select public.record_storefront_payment_refund($1,'submitted','REFUND-A')",[old]),error=>error.code==='42501');
      await db.exec("insert into public.admin_users values('11111111-1111-4111-8111-111111111111',true,'admin')");
      const scoped = async id => (await one('select public.get_admin_storefront_payment_followups($1) as records',[id])).records;
      for (const id of [old,newOrder]) {
        const records=await scoped(id);
        assert.equal(records.retained.provider_order_no,newOrder);
        assert.deepEqual(records.refunds.map(refund=>[refund.order_id,refund.provider_order_no]),[[old,old]]);
      }
      const unrelated=await scoped(newOrder===next ? other : next);
      assert.deepEqual(unrelated.refunds,[]);
      assert.equal(unrelated.retained,null);
      await db.exec("select set_config('test.read_only','yes',false)");
      assert.equal((await scoped(old)).refunds.length,1);
      await assert.rejects(db.query("select public.record_storefront_payment_refund($1,'submitted','REFUND-A')",[old]),error=>error.code==='42501');
      await db.exec("select set_config('test.read_only','no',false)");
      await assert.rejects(db.query("select public.record_storefront_payment_refund($1,'submitted','REFUND-RETAINED')",[newOrder]),error=>error.code==='P0002');
      assert.equal((await one("select public.record_storefront_payment_refund($1,'submitted','REFUND-A') as saved",[old])).saved,true);
      const { checks }=await one('select public.claim_storefront_refund_checks() as checks');
      const stale = checks.find(row=>row.provider_order_no===old);
      assert.ok(stale,'initial refund check is leased');
      for (const [state,ref] of [['failed','REFUND-A'],['submitted','REFUND-B']]) {
        assert.equal((await one('select public.record_storefront_payment_refund($1,$2,$3) as saved',[old,state,ref])).saved,true);
      }
      assert.equal((await one("select public.finish_storefront_refund_check($1,$2,'complete') as updated",[old,stale.check_lease])).updated,false);
      bankRefunds.set(old,[{ RefundNo:'REFUND-A',RefundAmount:10000,RefundStatus:'2C900' }]);
      await followup('review-payment-followups',{},'isolated-cleanup');
      assert.equal((await one('select state from public.storefront_payment_refunds where provider_order_no=$1',[old])).state,'submitted');
      bankRefunds.set(old,[{ RefundNo:'REFUND-B',RefundAmount:9999,RefundStatus:'2C900' }]);
      await db.query('update public.storefront_payment_refunds set next_check_at=now() where provider_order_no=$1',[old]);
      await followup('review-payment-followups',{},'isolated-cleanup');
      assert.equal((await one('select state from public.storefront_payment_refunds where provider_order_no=$1',[old])).state,'submitted');
      bankRefunds.set(old,[{ RefundNo:'REFUND-B',RefundAmount:'10000',RefundStatus:'2C900' }]);
      await db.query('update public.storefront_payment_refunds set next_check_at=now() where provider_order_no=$1',[old]);
      await followup('review-payment-followups',{},'isolated-cleanup');
      assert.equal((await one('select state from public.storefront_payment_refunds where provider_order_no=$1',[old])).state,'complete');
      assert.equal((await one('select status from public.orders where id=$1',[newOrder])).status,'paid');
      assert.deepEqual((await db.query('select provider_order_no,receipt_state from public.order_payment_attempts where order_id in ($1,$2) order by receipt_state',[old,newOrder])).rows,
        [{provider_order_no:newOrder,receipt_state:'applied'},{provider_order_no:old,receipt_state:'review'}]);
      assert.equal((await one("select public.record_storefront_payment_refund($1,'complete','REFUND-B') as saved",[old])).saved,true);
      await assert.rejects(db.query("select public.record_storefront_payment_refund($1,'failed','REFUND-B')",[old]),error=>error.code==='55000');
      assert.equal((await one("select count(*)::int n from public.storefront_payment_notices where provider_order_no=$1 and kind='refund_complete'",[old])).n,0);
      await db.query("insert into public.storefront_payment_notices(provider_order_no,kind) values($1,'refund_complete')",[old]);
      await followup('review-payment-followups',{},'isolated-cleanup');
      assert.equal(emails.some(email=>email.orderId===old && email.type==='payment_followup_refund_complete'),false);
      assert.deepEqual(await one("select first_attempt_at,sent_at from public.storefront_payment_notices where provider_order_no=$1 and kind='refund_complete'",[old]),
        {first_attempt_at:null,sent_at:null});
    });

    await t.test('a reported charge cannot be replaced by a self-report to unlock exception payment', async () => {
      const id='ECL-CUSTOMER-CHARGED';
      await seed(id,'card');
      await request(id,'create-payment',{ payType:'C' });
      missing.add(id);
      const access={orderNo:id,paymentToken:'token-'+id};
      await followup('payment-review',{ ...access,report:'charged' });
      await db.query('update public.storefront_payment_followups set review_at=now(),next_check_at=now() where order_id=$1',[id]);
      await db.query("update public.order_payment_instructions set link_expires_at=now()-interval '1 second' where order_id=$1",[id]);
      await followup('review-payment-followups',{},'isolated-cleanup');
      const { review }=await followup('payment-review',{ ...access,report:'unpaid' });
      assert.equal(review.reported,'charged');
      assert.equal(review.canException,false);
      assert.equal((await request(id,'retry-payment',{ attemptNo:1,exceptionConsent:true })).ok,false);
    });

    await t.test('a deferred order write preserves bank evidence, blocks retry and expiry, then reconciles', async () => {
      const id='ECL-WRITE-INTERRUPTED';
      await seed(id,'card');
      assert.equal((await request(id,'create-payment',{payType:'C'})).ok,true);
      await db.exec(`create function public.test_defer_payment() returns trigger language plpgsql as $$begin
        if new.id='ECL-WRITE-INTERRUPTED' and new.status='paid' then raise exception 'temporary write failure' using errcode='40001'; end if;
        return new; end $$;
        create trigger test_defer_payment before update on public.orders for each row execute function public.test_defer_payment()`);
      paid.add(id);
      assert.equal((await request(id,'query-payment')).paymentState,'settling');
      assert.equal((await one('select status from public.orders where id=$1',[id])).status,'unpaid');
      assert.equal((await one('select receipt_state from public.order_payment_attempts where provider_order_no=$1',[id])).receipt_state,'pending');
      assert.equal((await request(id,'retry-payment',{attemptNo:1})).ok,false);
      const blockedExpiry=await db.query(`with settings as materialized (select set_config('request.headers','{"x-eclado-audit-source":"cancel-expired-orders"}',true))
        update public.orders set status='cancelled' from settings where id=$1 returning id`,[id]);
      assert.equal(blockedExpiry.rowCount,0);
      await db.exec('drop trigger test_defer_payment on public.orders');
      const checkCount=queries.length;
      const resumed=await request(id,'query-payment',{resume:true});
      assert.equal(resumed.paymentState,'paid');
      assert.equal(resumed.order.status,'paid');
      assert.equal(queries.length,checkCount);
      assert.equal(paidNotices.filter(message=>message.OrderNo===id).length,1);
    });

    await t.test('verified receipts on replaced and duplicate attempts produce one alert per bank attempt', async () => {
      const id='ECL-LATE-RECEIPT';
      await seed(id,'apple');
      scenarios.set(id,{wireLost:true});
      assert.equal((await request(id,'create-payment',{payType:'M',choosePay:'A'})).code,'PAYMENT_RETRY_AVAILABLE');
      assert.equal((await request(id,'retry-payment',{attemptNo:1})).ok,true);
      assert.equal((await one('select count(*)::int n from public.order_payment_attempts where order_id=$1 and receipt_issue is not null',[id])).n,0);
      paid.add(id);
      assert.equal((await request(id,'notify')).Status,'S');
      const next=id+'-R2';
      paid.add(next);
      for (let replay=0;replay<2;replay++) assert.equal((await request(next,'notify')).Status,'S');
      const receipts=(await db.query('select receipt_state,receipt_issue from public.order_payment_attempts where order_id=$1 order by attempt_no',[id])).rows;
      assert.deepEqual(receipts,[{receipt_state:'applied',receipt_issue:'superseded_payment'},
        {receipt_state:'review',receipt_issue:'duplicate_payment'}]);
      assert.deepEqual((await db.query('select provider_order_no,state from public.storefront_payment_refunds where order_id=$1',[id])).rows,
        [{provider_order_no:next,state:'pending'}]);
      assert.equal(paidNotices.filter(message=>message.OrderNo===id).length,1);
    });

    await t.test('late receipt does not reopen a cancelled order', async () => {
      const id='ECL-TERMINATED';
      await seed(id,'atm');
      assert.equal((await request(id,'create-payment',{payType:'A'})).ok,true);
      await db.query("update public.orders set status='cancelled' where id=$1",[id]);
      paid.add(id);
      assert.equal((await request(id,'query-payment')).paymentState,'payment_review');
      assert.equal((await request(id,'notify')).updated,'payment_review');
      assert.equal((await one('select status from public.orders where id=$1',[id])).status,'cancelled');
      assert.equal((await request(id,'query-payment')).paymentState,'payment_review');
      assert.equal((await one('select receipt_issue from public.order_payment_attempts where provider_order_no=$1',[id])).receipt_issue,'late_payment');
      assert.equal((await one('select count(*)::int as n from public.storefront_payment_refunds where order_id=$1',[id])).n,0);
      assert.equal(paidNotices.some(message=>message.OrderNo===id),false);
    });

    await t.test('accounting alerts require orders.read and exclude ordinary successful receipts', async () => {
      await db.exec('set role authenticated');
      try {
        await db.exec("select set_config('test.uid','11111111-1111-4111-8111-111111111111',false)");
        await db.exec("select set_config('test.admin','no',false)");
        await assert.rejects(db.query('select * from public.get_admin_storefront_payment_issues()'), error=>error.code==='42501');
        await assert.rejects(db.query('select public.get_admin_storefront_payment_followups($1)',['ECL-TERMINATED']), error=>error.code==='42501');
        await db.exec("select set_config('test.admin','yes',false)");
        const issues=(await db.query('select order_id,issue from public.get_admin_storefront_payment_issues() order by issue')).rows;
        assert.deepEqual(issues.filter(row=>['ECL-LATE-RECEIPT','ECL-TERMINATED'].includes(row.order_id))
          .map(row=>row.issue),['duplicate_payment','late_payment','superseded_payment']);
        assert.equal(issues.some(row=>/^ECL-(BACKGROUND|RECEIPT)-/.test(row.order_id)),false);
      } finally {
        await db.exec('reset role');
      }
    });
  } finally {
    global.fetch = originalFetch;
    await new Promise(resolve => listener.close(resolve));
    await db.close();
  }
});

test('storefront rotation and duplicate refunds preserve the original dual-wallet and inventory settlement', {
  skip: !process.env.EMBEDDED_POSTGRES_MODULE && !process.env.PGLITE_MODULE, timeout:180000,
}, () => runRewardCheckoutDatabaseScenario(async ({
  db, fn, one, create, walletQuote, consistent, actor, student, teacher, admin, ordinaryQuote, ordinaryCreate, status,
}) => {
  await db.exec(`
    alter table public.order_payment_instructions add column provider_transaction_no text,
      add column provider_status text,add column provider_description text,add column atm_bank_code text,
      add column atm_account text,add column payment_url text,add column payment_due_at timestamptz,
      add column gateway_created_at timestamptz,add column updated_at timestamptz;
    alter table public.order_payment_attempts add column provider_transaction_no text,
      add column provider_status text,add column provider_description text,add column payment_url text,
      add column updated_at timestamptz;
  `);
  await db.exec(fn('supabase-authoritative-pricing.sql','complete_order_payment_claim'));
  await db.exec(read('supabase-payment-link-renewal.sql'));
  await db.exec(read('supabase-storefront-payment-recovery.sql'));
  await db.exec(read('supabase-storefront-payment-settlement.sql'));
  await db.exec(read('supabase-storefront-payment-followup.sql'));
  await db.exec(read('supabase-storefront-payment-exception.sql'));
  await db.exec('update public.student_pricing_feature_settings set enabled=true');
  await actor(student);
  const items = [{ product_id:1, variant_id:1, qty:30 }];
  const studentOrder = await ordinaryCreate(items, await ordinaryQuote(items));
  await actor(admin);
  await db.query('select public.confirm_admin_instructor_reward_payment($1,true)', [studentOrder.order_id]);
  await status(studentOrder.order_id,'delivered');
  await actor(teacher);
  const order = await create(100,300,await walletQuote(100,300));
  const id = order.order_id;
  const token = order.payment_token;
  const snapshot = () => one(`select
    (select payment_amount from public.orders where id=$1) as bank_amount,
    (select jsonb_agg(a order by to_jsonb(a)) from public.order_inventory_allocations a where order_id=$1) as inventory,
    (select to_jsonb(s) from public.shopping_credit_order_reservations s where order_id=$1) as shopping,
    (select to_jsonb(r)-'provider_order_no'-'updated_at' from public.instructor_reward_reservations r where order_id=$1) as reward,
    (select count(*) from public.instructor_reward_ledger) as ledger_count`, [id]);
  const before = await snapshot();
  assert.equal(before.reward.status,'reserved');
  await db.exec("select set_config('test.role','service_role',false)");
  await db.query('select public.claim_order_payment($1,$2)', [id,token]);
  for (const state of ['preparing','retryable']) {
    await db.query("select public.write_storefront_payment_attempt($1,$1,$2,'card',$3,'{}')", [id,token,state]);
  }
  await assert.rejects(db.query("select public.begin_verified_order_payment_retry($1,$1,'NOT_DELIVERED')", [id]),
    error => error.code==='55000');
  const next = (await one("select public.begin_verified_order_payment_retry($1,$1,'NOT_DELIVERED',true) as next", [id])).next;
  assert.equal(next.order_id,id);
  assert.equal(next.attempt_no,2);
  assert.deepEqual(await snapshot(),before);
  await assert.rejects(db.query('select public.claim_order_payment($1,$2)', [id,token]), error => error.code==='42501');
  assert.equal((await one('select public.authorize_order_payment_access($1,$2) as allowed',[id,token])).allowed,true);
  assert.equal(Number((await one('select public.claim_order_payment($1,$2) as claim', [id,next.payment_token])).claim.total),
    Number(order.payment_amount));
  const reservation = await one('select provider_order_no from public.instructor_reward_reservations where order_id=$1',[id]);
  assert.equal(reservation.provider_order_no,next.provider_order_no);
  const settle = providerOrderNo => one("select public.settle_storefront_bank_receipt($1,$2,$3,'order_query','1C400') as result",
    [id,providerOrderNo,Number(order.payment_amount)*100]);
  assert.equal((await settle(id)).result.outcome,'applied');
  const after = await snapshot();
  assert.equal(after.reward.status,'consumed');
  assert.equal((await settle(id)).result.outcome,'applied');
  assert.equal((await settle(next.provider_order_no)).result.outcome,'review');
  assert.deepEqual(await snapshot(),after);
  await actor(admin);
  const refund = await one('select provider_order_no,amount_cents,state from public.storefront_payment_refunds where order_id=$1',[id]);
  assert.equal(refund.provider_order_no,next.provider_order_no);
  assert.equal(Number(refund.amount_cents),Number(order.payment_amount)*100);
  for (const state of ['submitted','complete']) {
    assert.equal((await one('select public.record_storefront_payment_refund($1,$2,$3) as saved',
      [next.provider_order_no,state,'DUAL-WALLET-REFUND'])).saved,true);
    assert.deepEqual(await snapshot(),after);
  }
  assert.equal((await one('select state from public.storefront_payment_refunds where provider_order_no=$1',[next.provider_order_no])).state,'complete');
  assert.equal((await one("select count(*)::int n from public.storefront_payment_notices where provider_order_no=$1 and kind='refund_complete'",[next.provider_order_no])).n,0);
  assert.equal((await one('select status from public.orders where id=$1',[id])).status,'paid');
  await consistent();
}));
