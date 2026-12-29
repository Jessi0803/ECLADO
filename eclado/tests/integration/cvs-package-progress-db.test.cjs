const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { runRewardCheckoutDatabaseScenario } = require('../fixtures/instructor-reward-checkout-db.cjs');

const token = () => randomBytes(32).toString('hex');

test('per-box progress completes a CVS reward order only after every box is picked up', {
  skip: !process.env.PGLITE_MODULE && !process.env.EMBEDDED_POSTGRES_MODULE, timeout: 180000,
}, () => runRewardCheckoutDatabaseScenario(async ({ db, read, one, actor, student, admin }) => {
  const scalar = async (sql, params = []) => (await one(sql, params)).value;
  await db.exec(`alter table public.orders add column shipping_carrier text, add column tracking text, add column shipped_at timestamptz,
    add constraint orders_fulfillment_method_check check (fulfillment_method in ('delivery','onsite_pickup'));
    create table public.audit_logs(id bigint, entity_type text, entity_id text, created_at timestamptz, before_data jsonb, after_data jsonb);
    update public.student_pricing_feature_settings set enabled=true;`);
  for (const migration of ['checkout-order-idempotency', 'cvs-pickup-test', 'cvs-ecpay-uat',
    'cvs-ecpay-box-guard-uat', 'cvs-ecpay-status-uat', 'admin-order-status-history']) {
    await db.exec(read(`supabase-${migration}.sql`));
  }

  let logisticsNo = 9420000;
  async function checkout(carrier, boxCount, verifyPayment = true) {
    await actor(student);
    const selection = token();
    const callback = token();
    const store = { carrier, provider: 'ecpay', code: '002816', name: '測試門市', address: '測試地址 1 號' };
    await scalar("select public.cvs_map_selection('start',$1,$2,$3,$4) value", [selection, callback, student, store]);
    await scalar("select public.cvs_map_selection('callback',null,$1,null,$2) value", [callback, store]);
    const items = [{ product_id: 1, variant_id: 1, qty: 10 }];
    const quote = await scalar("select public.quote_order_with_wallets($1,'cvs_pickup','','pickup@example.test',0,0) value", [JSON.stringify(items)]);
    const order = await scalar('select public.create_cvs_checkout_order($1,$2,$3,$4,$5) value', [randomUUID(), token(), student, {
      items, member: '測試會員', phone: '0912345678', email: 'pickup@example.test', payment_method: 'atm',
      wallet_pricing: true, shopping_credit_amount: 0, reward_credit_amount: 0,
      invoice_type: 'personal', expected_quote: quote,
    }, selection]);
    const id = order.order_id;
    const reward = await one('select status,amount from public.instructor_reward_order_states where order_id=$1', [id]);
    assert.equal(reward?.status, 'pending');
    assert.ok(Number(reward.amount) > 0);
    await actor(admin);
    if (verifyPayment) await scalar('select public.confirm_admin_instructor_reward_payment($1,true) value', [id]);
    await db.query("update public.orders set status='paid' where id=$1", [id]);
    await scalar("select public.cvs_manage_shipment($1,'save',$2,null) value", [id, JSON.stringify(Array(boxCount).fill(null))]);
    if (boxCount > 1) {
      const secret = token();
      await scalar("select public.cvs_manage_shipment($1,'issue',null,$2) value", [id, secret]);
      const { attempt } = await scalar("select public.cvs_payment_access($1,'atm') value", [secret]);
      assert.equal(await scalar("select public.cvs_bank_record($1,'paid',$2,null) value", [attempt.provider_order_no, `TEST-${logisticsNo}`]), 'applied');
    }
    const boxes = [];
    for (let box = 1; box <= boxCount; box += 1) {
      const { tradeNo } = await scalar("select public.cvs_ecpay_shipment($1,$2,'reserve',$3,null) value", [admin, id, box]);
      const logisticsId = String(++logisticsNo);
      await scalar("select public.cvs_ecpay_shipment($1,$2,'record',$3,$4) value", [admin, id, box, {
        tradeNo, logisticsId, paymentNo: `TEST${box}`, validationNo: '',
      }]);
      boxes.push({ tradeNo, logisticsId });
    }
    return { id, carrier, boxes, reward: Number(reward.amount) };
  }

  const notify = (order, index, code, seconds, client = db) => {
    const { tradeNo, logisticsId } = order.boxes[index];
    return client.query("select public.cvs_record_ecpay_status_test($1,$2,$3,$4,now()+$5::integer*interval '1 second') value",
      [tradeNo, logisticsId, order.carrier === 'family' ? 'FAMIC2C' : 'UNIMARTC2C', code, seconds]).then(r => r.rows[0].value);
  };
  const orderStatus = ({ id }) => scalar('select status value from public.orders where id=$1', [id]);
  const rewardEvents = ({ id }) => db.query('select event_type,balance_delta from public.instructor_reward_ledger where order_id=$1 order by id', [id])
    .then(r => r.rows.map(row => [row.event_type, Number(row.balance_delta)]));
  const progress = ({ id }) => scalar('select public.get_admin_cvs_package_progress($1) value', [id]);

  const order = await checkout('7eleven', 2);
  assert.equal(await notify(order, 0, 2068, -80), true);
  await db.exec(read('supabase-cvs-package-progress-uat.sql'));
  await db.exec(read('supabase-cvs-package-progress-uat.sql'));
  assert.equal(await orderStatus(order), 'paid');
  assert.deepEqual((await progress(order)).map(box => [box.status, box.events.length]), [['shipped', 1], ['pending', 0]]);
  await notify(order, 1, 2068, -75);
  await notify(order, 0, 2030, -70);
  await notify(order, 0, 2073, -65);
  await notify(order, 0, 2067, -60);
  await notify(order, 1, 2073, -55);
  assert.equal(await orderStatus(order), 'shipped');
  assert.deepEqual(await rewardEvents(order), [['pending', 0]]);
  await notify(order, 1, 2067, -50);
  // Later retry and delayed lower-progress events must not add history or credits.
  await notify(order, 1, 2067, -40);
  await notify(order, 0, 2030, -45);
  await notify(order, 1, 2073, -60);
  assert.equal(await orderStatus(order), 'delivered');
  assert.deepEqual(await rewardEvents(order), [['pending', 0], ['credit', order.reward]]);
  assert.deepEqual((await progress(order)).map(box => box.events.map(event => event.status)),
    [['shipped', 'in_transit', 'at_store', 'picked_up'], ['shipped', 'at_store', 'picked_up']]);
  const history = await scalar('select public.get_admin_order_status_history($1) value', [order.id]);
  assert.equal(history.filter(event => event.to_status === 'delivered').length, 1);
  assert.deepEqual(history.slice(-2).map(event => event.to_status), ['shipped', 'delivered']);

  const returned = await checkout('family', 2);
  await notify(returned, 0, 3022, -35);
  await notify(returned, 1, 3019, -30);
  assert.equal(await orderStatus(returned), 'shipped');
  assert.deepEqual((await progress(returned)).map(box => box.status), ['picked_up', 'returned']);
  assert.deepEqual(await rewardEvents(returned), [['pending', 0]]);

  const noProof = await checkout('family', 1, false);
  await notify(noProof, 0, 3022, -25);
  assert.equal(await orderStatus(noProof), 'delivered');
  assert.deepEqual(await rewardEvents(noProof), [['pending', 0]]);
  await scalar('select public.confirm_admin_instructor_reward_payment($1,true) value', [noProof.id]);
  await notify(noProof, 0, 3022, -20);
  assert.deepEqual(await rewardEvents(noProof), [['pending', 0], ['credit', noProof.reward]]);

  if (db.connect) {
    const race = await checkout('family', 2);
    const left = await db.connect();
    const right = await db.connect();
    await Promise.all([notify(race, 0, 3022, -15, left), notify(race, 1, 3022, -15, right)]);
    assert.equal(await orderStatus(race), 'delivered');
    assert.deepEqual(await rewardEvents(race), [['pending', 0], ['credit', race.reward]]);
  }

  await actor(student);
  await assert.rejects(progress(order), { code: '42501' });
}));
