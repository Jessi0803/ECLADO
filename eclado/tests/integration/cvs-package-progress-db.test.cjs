const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { runRewardCheckoutDatabaseScenario } = require('../fixtures/instructor-reward-checkout-db.cjs');

const token = () => randomBytes(32).toString('hex');

test('per-box progress gates pickup completion and leaves returned parcels for staff inspection', {
  skip: !process.env.PGLITE_MODULE && !process.env.EMBEDDED_POSTGRES_MODULE, timeout: 180000,
}, () => runRewardCheckoutDatabaseScenario(async ({ db, read, one, actor, student, admin }) => {
  const scalar = async (sql, params = []) => (await one(sql, params)).value;
  await db.exec(`alter table public.orders add column shipping_carrier text, add column tracking text, add column shipped_at timestamptz,
    add constraint orders_fulfillment_method_check check (fulfillment_method in ('delivery','onsite_pickup'));
    create table public.audit_logs(id bigint, entity_type text, entity_id text, created_at timestamptz, before_data jsonb, after_data jsonb);
    create table public.storefront_payment_followups(provider_order_no text primary key);
    update public.student_pricing_feature_settings set enabled=true;`);
  const refunds = read('supabase-storefront-payment-exception.sql');
  await db.exec(refunds.slice(refunds.indexOf('create table'), refunds.indexOf('create or replace function')));
  for (const migration of ['checkout-order-idempotency', 'cvs-pickup-test', 'cvs-ecpay-uat',
    'cvs-ecpay-box-guard-uat', 'cvs-ecpay-status-uat', 'admin-order-status-history']) {
    await db.exec(read(`supabase-${migration}.sql`));
  }

  let logisticsNo = 9420000;
  async function checkout(carrier, boxCount, verifyPayment = true, useSenderSettings = false) {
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
      const { tradeNo, senderName, senderPhone } = await scalar(useSenderSettings
        ? 'select public.cvs_reserve_ecpay_shipment_with_sender_test($1,$2,$3) value'
        : "select public.cvs_ecpay_shipment($1,$2,'reserve',$3,null) value", [admin, id, box]);
      const logisticsId = String(++logisticsNo);
      await scalar("select public.cvs_ecpay_shipment($1,$2,'record',$3,$4) value", [admin, id, box, {
        tradeNo, logisticsId, paymentNo: `TEST${box}`, validationNo: '',
      }]);
      boxes.push({ tradeNo, logisticsId, senderName, senderPhone });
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
  const returnsPending = (...orders) => scalar('select public.get_admin_cvs_returns_pending($1::text[]) value', [orders.map(({ id }) => id)]);
  const dispatch = (...orders) => scalar('select public.get_admin_cvs_dispatch_summary($1::text[]) value', [orders.map(({ id }) => id)]);
  const customerProgress = async ({ id }) => {
    await actor(student);
    try { return await scalar('select public.cvs_public_shipment($1) value', [id]); }
    finally { await actor(admin); }
  };

  const order = await checkout('7eleven', 2);
  assert.equal(await notify(order, 0, 2068, -80), true);
  await db.exec(read('supabase-cvs-package-progress-uat.sql'));
  await db.exec(read('supabase-cvs-package-progress-uat.sql'));
  await db.exec(read('supabase-cvs-return-pending-uat.sql'));
  const oldManual = await checkout('7eleven', 1);
  await db.query("update public.orders set status='shipped',shipped_at=now() where id=$1", [oldManual.id]);
  await db.exec(read('supabase-cvs-verified-dispatch-uat.sql'));
  await db.exec(read('supabase-cvs-verified-dispatch-uat.sql'));
  assert.equal(await orderStatus(oldManual), 'shipped');
  assert.equal((await customerProgress(oldManual)).packages[0].status, 'pending');
  assert.equal((await customerProgress(oldManual)).packages[0].tracking, null);
  assert.equal((await progress(oldManual))[0].updatedAt, null);

  const split = await checkout('7eleven', 2);
  const markShipped = () => db.query("update public.orders set status='shipped',shipped_at=now() where id=$1", [split.id]);
  for (const status of ['shipped', 'delivered']) {
    await assert.rejects(db.query('update public.orders set status=$2 where id=$1', [split.id, status]), /綠界交寄回傳/);
  }
  await assert.rejects(db.query('update public.orders set shipped_at=now() where id=$1', [split.id]), /綠界交寄回傳/);
  assert.deepEqual((await customerProgress(split)).packages.map(box => [box.status, box.tracking]),
    [['pending', null], ['pending', null]]);
  await notify(split, 0, 2068, -115);
  assert.equal(await orderStatus(split), 'paid');
  await assert.rejects(markShipped(), /綠界交寄回傳/);
  assert.equal((await dispatch(split))[split.id].shippedCount, 1);
  const partial = await customerProgress(split);
  assert.equal(partial.shippedCount, 1);
  assert.deepEqual(partial.packages.map(box => box.status), ['shipped', 'pending']);
  assert.equal(partial.packages[1].tracking, null);
  await notify(split, 1, 2068, -114);
  assert.equal(await orderStatus(split), 'shipped');
  assert.equal((await dispatch(split))[split.id].shippedCount, 2);
  assert.deepEqual((await customerProgress(split)).packages.map(box => box.status), ['shipped', 'shipped']);
  await notify(split, 0, 2070, -113);
  await notify(split, 1, 9999, -112);
  assert.deepEqual((await dispatch(split))[split.id], { boxCount: 2, shippedCount: 2, returnedCount: 1, returnPending: false, hasException: true });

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
  await notify(returned, 0, 3032, -36);
  await notify(returned, 1, 3019, -30);
  assert.equal(await orderStatus(returned), 'shipped');
  assert.deepEqual((await progress(returned)).map(box => box.status), ['shipped', 'returned']);
  assert.deepEqual(await returnsPending(order, returned), {});
  assert.deepEqual(await rewardEvents(returned), [['pending', 0]]);
  await notify(returned, 0, 3019, -28);
  assert.deepEqual(await returnsPending(order, returned), { [returned.id]: 2 });
  assert.equal((await dispatch(returned))[returned.id].returnPending, true);
  assert.equal(await orderStatus(returned), 'shipped');
  assert.deepEqual(await rewardEvents(returned), [['pending', 0]]);

  // This order has already credited the instructor. Check a return callback
  // with actual deductions, an original receipt and paid shipping charges.
  await db.exec('update public.product_variants set stock=100 where id=1');
  const creditedReturn = await checkout('7eleven', 2);
  await notify(creditedReturn, 0, 2067, -24);
  await notify(creditedReturn, 1, 2067, -23);
  const stock = () => scalar('select stock value from public.product_variants where id=1');
  const deducted = await scalar('select sum(stock_deducted_qty)::int value from public.order_inventory_allocations where order_id=$1', [creditedReturn.id]);
  assert.ok(deducted > 0);
  const beforeReturnStock = await stock();
  await db.query("insert into public.order_payment_instructions(order_id,payment_method,payment_state,provider_order_no) values($1,'atm','paid',$1)", [creditedReturn.id]);
  const financialState = () => one(`select
    (select to_jsonb(p) from public.order_payment_instructions p where p.order_id=$1) instruction,
    (select to_jsonb(r) from public.instructor_reward_payment_receipts r where r.order_id=$1) reward_proof,
    (select to_jsonb(s) from public.order_shipping_receipts s where s.order_id=$1 and s.disposition='applied') shipping_receipt,
    (select count(*)::int from public.storefront_payment_refunds where order_id=$1) refunds,
    (select count(*)::int from public.shopping_credit_ledger where order_id=$1 and event_type='refund') credit_refunds`, [creditedReturn.id]);
  const beforeReturnFinancial = await financialState();
  assert.ok(beforeReturnFinancial.reward_proof);
  assert.ok(beforeReturnFinancial.shipping_receipt);
  assert.deepEqual(await rewardEvents(creditedReturn), [['pending', 0], ['credit', creditedReturn.reward]]);
  await notify(creditedReturn, 0, 2053, -21);
  await notify(creditedReturn, 0, 2070, -20);
  assert.deepEqual(await returnsPending(creditedReturn), {});
  assert.equal(await stock(), beforeReturnStock);
  assert.deepEqual(await financialState(), beforeReturnFinancial);
  await notify(creditedReturn, 1, 2053, -19);
  await notify(creditedReturn, 1, 2070, -18);
  await notify(creditedReturn, 1, 2070, -17);
  assert.deepEqual(await returnsPending(creditedReturn), { [creditedReturn.id]: 2 });
  assert.equal(await orderStatus(creditedReturn), 'delivered');
  assert.equal(await stock(), beforeReturnStock);
  assert.deepEqual(await financialState(), beforeReturnFinancial);
  assert.deepEqual(await rewardEvents(creditedReturn), [['pending', 0], ['credit', creditedReturn.reward]]);
  await db.query("update public.orders set status='returned' where id=$1", [creditedReturn.id]);
  await db.query("update public.orders set status='returned' where id=$1", [creditedReturn.id]);
  assert.deepEqual(await returnsPending(creditedReturn), {});
  assert.equal(await stock(), beforeReturnStock + deducted);
  assert.deepEqual(await financialState(), beforeReturnFinancial);
  assert.deepEqual(await rewardEvents(creditedReturn), [['pending', 0], ['credit', creditedReturn.reward], ['reverse', -creditedReturn.reward]]);

  const onlyBox = await checkout('7eleven', 1);
  await notify(onlyBox, 0, 2068, -33);
  await notify(onlyBox, 0, 2070, -32);
  assert.deepEqual(await returnsPending(onlyBox), { [onlyBox.id]: 1 });
  assert.equal(await orderStatus(onlyBox), 'shipped');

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

  await db.exec('alter table public.profiles add column if not exists line_user_id text');
  await db.query('update public.profiles set line_user_id=$1 where id=$2', ['U00000000000000000000000000000001', student]);
  for (let run = 0; run < 2; run++) await db.exec(read('supabase-cvs-shipment-notices-uat.sql'));
  await db.exec(read('supabase-cvs-shipment-notice-receipts-uat.sql'));
  const queue = async () => (await db.query(`select order_id,box,channel,state,attempts,line_result
    from public.cvs_shipment_notices_test order by order_id,box`)).rows;
  const claim = () => scalar('select public.cvs_claim_shipment_notice_test() value');
  const finish = (job, result) => scalar('select public.cvs_finish_shipment_notice_test($1,$2,$3) value', [job.key, job.lease, result]);
  const noticeOrder = await checkout('family', 2);
  assert.deepEqual(await queue(), [], 'No historical backfill or label-only notice');
  await assert.rejects(db.query("update public.orders set status='shipped' where id=$1", [noticeOrder.id]), /綠界交寄回傳/);
  await notify(noticeOrder, 0, 300, -8);
  assert.deepEqual(await queue(), []);
  await notify(noticeOrder, 0, 3032, -7);
  await notify(noticeOrder, 0, 3032, -6);
  assert.equal(await orderStatus(noticeOrder), 'paid');
  assert.deepEqual((await queue()).map(row => row.box), [1]);
  const firstNotice = await claim();
  assert.equal(firstNotice.channel, 'line');
  assert.equal(firstNotice.payload.carrier, 'family');
  assert.equal(await claim(), null);
  assert.equal(await finish(firstNotice, 'line_rejected'), true);
  const fallback = await claim();
  assert.equal(fallback.channel, 'email');
  assert.equal(fallback.key, firstNotice.key);
  assert.equal(await finish(firstNotice, 'accepted'), false, 'Expired lease cannot finish a different attempt');
  assert.equal(await finish(fallback, 'simulated'), true);
  await notify(noticeOrder, 1, 3032, -4);
  await notify(noticeOrder, 1, 3032, -3);
  assert.equal(await orderStatus(noticeOrder), 'shipped');
  const secondNotice = await claim();
  assert.equal(secondNotice.payload.box, 2);
  assert.equal(await finish(secondNotice, 'ambiguous'), true);
  assert.equal(await claim(), null, 'An uncertain LINE response waits before retrying');
  await db.query('update public.cvs_shipment_notices_test set next_run_at=now() where box=2');
  const retried = await claim();
  assert.equal(retried.channel, 'line');
  assert.equal(retried.key, secondNotice.key);
  assert.equal(await scalar('select public.cvs_finish_shipment_notice_with_receipt_test($1,$2,$3,$4) value',
    [retried.key, retried.lease, 'accepted', 'test-provider-receipt']), true);
  assert.equal(await scalar('select provider_request_id value from public.cvs_shipment_notices_test where message_key=$1',
    [retried.key]), 'test-provider-receipt');
  assert.deepEqual((await queue()).map(row => [row.box,row.channel,row.state,row.line_result]),
    [[1,'email','simulated','line_rejected'],[2,'line','sent',null]]);
  assert.equal(await claim(), null);

  for (let run = 0; run < 2; run++) await db.exec(read('supabase-cvs-sender-settings-uat.sql'));
  const senderSettings = () => scalar('select public.cvs_sender_settings_test() value');
  const saveSender = (name, phone, version) => scalar('select public.cvs_sender_settings_test($1,$2,$3) value', [name, phone, version]);
  const defaults = await senderSettings();
  assert.equal(defaults.name, '昭澄');
  await assert.rejects(saveSender('昭澄國際貿易有限公司', '0900000001', defaults.version), { code: '22023' });
  await assert.rejects(saveSender('昭澄', '0800000001', defaults.version), { code: '22023' });
  const edited = await saveSender('昭澄', '0900000001', defaults.version);
  assert.equal(edited.phone, '0900000001');
  await assert.rejects(saveSender('昭澄', '0900000002', defaults.version), { code: '40001' });
  const carriers = [await checkout('7eleven', 1, true, true), await checkout('family', 1, true, true)];
  for (const shipment of carriers) {
    assert.equal(shipment.boxes[0].senderName, edited.name);
    assert.equal(shipment.boxes[0].senderPhone, edited.phone);
    const printed = await scalar("select public.cvs_ecpay_shipment($1,$2,'print',1,null) value", [admin, shipment.id]);
    assert.equal(printed.senderPhone, undefined);
  }
  await saveSender('昭澄物流', '0900000002', edited.version);
  const existing = await scalar('select public.cvs_reserve_ecpay_shipment_with_sender_test($1,$2,1) value', [admin, carriers[0].id]);
  assert.equal(existing.fresh, false);
  assert.equal(existing.logisticsId, carriers[0].boxes[0].logisticsId);
  const snapshot = await one('select sender_name,sender_phone from public.cvs_ecpay_label_test where order_id=$1', [carriers[0].id]);
  assert.deepEqual(snapshot, { sender_name: edited.name, sender_phone: edited.phone });
  assert.equal(await scalar("select has_function_privilege('authenticated','public.cvs_reserve_ecpay_shipment_with_sender_test(uuid,text,integer)','execute') value"), false);

  await actor(student);
  await assert.rejects(senderSettings(), { code: '42501' });
  await assert.rejects(progress(order), { code: '42501' });
  await assert.rejects(returnsPending(returned), { code: '42501' });
  await assert.rejects(dispatch(returned), { code: '42501' });
}));
