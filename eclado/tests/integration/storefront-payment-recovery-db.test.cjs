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
  const queries = [], creations = [], emails = [];
  const scenarios = new Map();
  const issued = new Map();

  function signed(bankBody, nonce) {
    const key = server.getAesKey();
    return Response.json({
      Nonce:nonce, Message:server.encryptMessage(key, JSON.stringify(bankBody), nonce),
      Sign:server.generateSign(bankBody, key, nonce),
    });
  }

  async function bank(url, body) {
    if (url.pathname.endsWith('/Nonce')) return Response.json({Nonce:'1234567890ABCDEF'});
    assert.equal(url.pathname, '/api/Order');
    const inner = JSON.parse(server.decryptMessage(server.getAesKey(), body.Message, body.Nonce));
    const number = inner.OrderNo;
    if (body.APIService === 'OrderQuery') {
      queries.push(number);
      const existing = issued.get(number);
      return signed(existing ? { Status:'S', ShopNo:'ISOLATED', OrderList:[{
        OrderNo:number, PayStatus:existing.PayType === 'A' ? '1A200' : existing.PayType === 'C' ? '1C200' : '1M200',
        CardPayURL:existing.CardParam.CardPayURL, MobilePayURL:existing.MobileParam.MobilePayURL,
        AtmPayNo:existing.ATMParam.AtmPayNo,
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
    return signed(result, body.Nonce);
  }

  let clients = [db];
  let nextClient = 0;
  const rpcParameters = {
    authorize_order_payment_access:['p_order_id','p_payment_token'],
    claim_order_payment:['p_order_id','p_payment_token'],
    complete_order_payment_claim:['p_order_id','p_payment_token','p_success'],
    write_storefront_payment_attempt:['p_order_id','p_provider_order_no','p_payment_token','p_method','p_delivery_state','p_details'],
    begin_verified_order_payment_retry:['p_order_id','p_provider_order_no','p_bank_pay_status'],
  };
  let loseReleaseResponse = '';
  global.fetch = async (target, options = {}) => {
    const url = new URL(target);
    const body = options.body ? JSON.parse(options.body) : {};
    if (url.hostname === 'recovery-bank.test') return bank(url, body);
    if (url.hostname === 'recovery-email.test') {
      emails.push(body);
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
      create table public.orders(id text primary key,user_id uuid,status text,order_source text,
        email text,member text,public_lookup_code text,total numeric,shopping_credit_amount numeric default 0,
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
    for (const role of ['anon','authenticated']) {
      await db.exec('set role ' + role);
      try {
        await assert.rejects(db.query("select public.write_storefront_payment_attempt('ECL-X','ECL-X','bad','atm','released','{}')"),
          error => error.code === '42501');
        await assert.rejects(db.query("select public.begin_verified_order_payment_retry('ECL-X','ECL-X','NOT_DELIVERED')"),
          error => error.code === '42501');
        await assert.rejects(db.query("select public.begin_verified_order_payment_retry('ECL-X','ECL-X','NOT_DELIVERED',true)"),
          error => error.code === '42501');
      } finally {
        await db.exec('reset role');
      }
    }
    if (db.connect) clients = [await db.connect(), await db.connect()];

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
      assert.equal((await request(legacy,'query-payment')).status,400);
      assert.equal((await request(legacy,'retry-payment',{attemptNo:1})).ok,false);
      assert.ok(queries.includes(legacy));
      assert.equal(creations.some(call => call.OrderNo.startsWith(legacy)),false);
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
  } finally {
    global.fetch = originalFetch;
    await new Promise(resolve => listener.close(resolve));
    await db.close();
  }
});

test('storefront rotation preserves the original dual-wallet and inventory reservations', {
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
  await consistent();
}));
