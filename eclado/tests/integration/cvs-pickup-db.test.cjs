const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID, randomBytes } = require('node:crypto');
const { runRewardCheckoutDatabaseScenario } = require('../fixtures/instructor-reward-checkout-db.cjs');
const token = () => randomBytes(32).toString('hex');

test('isolated CVS checkout and supplement lifecycle on ECLADO pricing and wallet schema', {
  skip: !process.env.PGLITE_MODULE && !process.env.EMBEDDED_POSTGRES_MODULE, timeout: 180000,
}, () => runRewardCheckoutDatabaseScenario(async ({ db, read, one, actor, student, admin }) => {
  const scalar = async (sql, params = []) => (await one(sql, params)).value;
  await db.exec(`alter table public.orders add column shipping_carrier text,add column tracking text,add column shipped_at timestamptz,
    add constraint orders_fulfillment_method_check check (fulfillment_method in ('delivery','onsite_pickup'))`);
  await db.exec(read('supabase-checkout-order-idempotency.sql'));
  await db.exec(read('supabase-cvs-pickup-test.sql'));
  await db.exec(read('supabase-cvs-reconcile-test.sql'));
  await db.exec(read('supabase-cvs-reconcile-test.sql'));

  const items = [{ product_id: 1, variant_id: 1, qty: 8 }];
  const quote = method => scalar("select public.quote_order_pricing($1::jsonb,$2,'','pickup@example.test') value", [JSON.stringify(items), method]);
  const map = (action, checkout, callback, owner, store) => scalar('select public.cvs_map_selection($1,$2,$3,$4,$5::jsonb) value',
    [action, checkout, callback, owner, store ? JSON.stringify(store) : null]);
  const manage = (order, action, boxes = null, secret = null) => scalar('select public.cvs_manage_shipment($1,$2,$3::jsonb,$4) value',
    [order, action, boxes ? JSON.stringify(boxes) : null, secret]);
  const pay = (secret, method = null) => scalar('select public.cvs_payment_access($1,$2) value', [secret, method]);
  const bank = (provider, state, transaction = null) => scalar('select public.cvs_bank_record($1,$2,$3,null) value', [provider, state, transaction]);
  const store = { code: '012345', name: '測試門市', address: '台北市測試路 1 號', carrier: '7eleven' };

  async function checkout(owner, expectedShipping) {
    await actor(owner);
    assert.equal((await quote('cvs_pickup')).shipping, expectedShipping);
    const selection = token();
    const callback = token();
    await map('start', selection, callback, owner);
    assert.equal(await map('result', selection, null, owner === null ? student : null), null);
    assert.deepEqual((await map('callback', null, callback, null, store)).store, store);
    assert.equal(await map('callback', null, callback, null, store), null);
    const payload = {
      items, member: '測試收件人', address: '不可覆寫門市地址', phone: '0912345678', email: 'pickup@example.test',
      payment_method: 'card', wallet_pricing: Boolean(owner), shopping_credit_amount: 0, reward_credit_amount: 0,
      invoice_type: 'personal', expected_quote: await quote('cvs_pickup'),
    };
    if (owner) payload.expected_quote = await scalar("select public.quote_order_with_wallets($1::jsonb,'cvs_pickup','','pickup@example.test',0,0) value",
      [JSON.stringify(items)]);
    const create = args => scalar('select public.create_cvs_checkout_order($1,$2,$3,$4::jsonb,$5) value', args);
    const args = [randomUUID(), token(), owner, JSON.stringify(payload), selection];
    const order = await create(args);
    assert.deepEqual(order.cvs_store, store);
    assert.deepEqual(await create(args), order);
    assert.deepEqual((await scalar('select public.recover_checkout_order($1,$2) value', args.slice(0, 2))).cvs_store, store);
    await assert.rejects(create([randomUUID(), ...args.slice(1)]), /重新選擇/);
    return order.order_id;
  }

  await actor(null);
  assert.equal((await quote('delivery')).shipping, 120);
  const guest = await checkout(null, 60);
  await db.query("update public.profiles set role='staff' where id=$1", [student]);
  const member = await checkout(student, 0);

  await actor(admin);
  for (const id of [guest, member]) {
    await db.query("update public.orders set status='paid' where id=$1", [id]);
    const before = await one('select total,payment_amount,pricing_snapshot,status from public.orders where id=$1', [id]);
    const saved = await manage(id, 'save', ['TRACK-001', 'TRACK-002', 'TRACK-003']);
    assert.equal(saved.balance, 120);
    assert.equal(saved.firstBoxShipping, id === guest ? 60 : 0);
    await assert.rejects(db.query("update public.orders set status='shipped' where id=$1", [id]), /完成補款/);
    const secret = token();
    const issued = await manage(id, 'issue', null, secret);
    assert.equal(issued.adjustment.amount, 120);
    const hours = await scalar('select extract(epoch from expires_at-created_at)/3600 value from public.order_shipping_adjustments where id=$1', [issued.adjustment.id]);
    assert.equal(Number(hours), 48);
    const initial = await pay(secret, id === guest ? 'atm' : 'card');
    assert.equal(initial.allocated, true);
    assert.equal((await pay(secret, 'card')).attempt.provider_order_no, initial.attempt.provider_order_no);
    assert.equal((await pay(secret, 'card')).allocated, false);
    await assert.rejects(manage(id, 'issue', null, token()), /舊付款單/);
    const provider = initial.attempt.provider_order_no;
    assert.equal(await bank(provider, 'paid', 'PAID-' + (id === guest ? 'G' : 'M')), 'applied');
    assert.equal(await bank(provider, 'paid', 'PAID-' + (id === guest ? 'G' : 'M')), 'applied');
    assert.equal(await bank(provider, 'paid', 'DUP-' + (id === guest ? 'G' : 'M')), 'duplicate');
    assert.equal((await pay(secret)).state, 'paid');
    const details = await manage(id, 'read');
    assert.equal(details.balance, 0);
    assert.equal(details.exceptions.length, 1);
    assert.equal(details.exceptions[0].state, 'duplicate');
    assert.equal(details.exceptions[0].providerOrderNo, provider);
    assert.ok(details.exceptions[0].receivedAt);
    assert.deepEqual(await one('select total,payment_amount,pricing_snapshot,status from public.orders where id=$1', [id]), before);
    await assert.rejects(manage(id, 'save', ['TRACK-001']), /交由財務/);
    assert.equal((await manage(id, 'save', ['TRACK-001', 'TRACK-002', 'TRACK-003', 'TRACK-004'])).balance, 60);
    assert.equal((await manage(id, 'save', ['TRACK-001', 'TRACK-002', null])).balance, 0);
    await assert.rejects(db.query("update public.orders set status='shipped' where id=$1", [id]), /填寫每箱物流單號/);
    assert.equal((await manage(id, 'save', ['TRACK-001', 'TRACK-002', 'TRACK-003'])).balance, 0);
    await db.query("update public.orders set status='shipped' where id=$1", [id]);
    await assert.rejects(manage(id, 'save', ['TRACK-001']), /尚未出貨/);
  }

  await actor(student);
  const summary = await scalar('select public.cvs_public_shipment($1) value', [member]);
  assert.deepEqual(summary.boxes, ['TRACK-001', 'TRACK-002', 'TRACK-003']);
  assert.equal(await scalar('select public.cvs_public_shipment($1) value', [guest]), null);
  await db.exec('set role authenticated');
  try {
    await assert.rejects(db.query('select * from public.order_shipping_receipts'), { code: '42501' });
    await assert.rejects(pay(token(), 'card'), { code: '42501' });
  } finally { await db.exec('reset role'); }

  const laterGuest = await checkout(null, 60);
  await actor(admin);
  await db.query("update public.orders set status='paid' where id=$1", [laterGuest]);
  await manage(laterGuest, 'save', ['BOX-1','BOX-2']);
  const oldLink = token();
  await manage(laterGuest, 'issue', null, oldLink);
  const oldProvider = (await pay(oldLink, 'atm')).attempt.provider_order_no;
  await manage(laterGuest, 'save', ['BOX-1','BOX-2','BOX-3']);
  assert.equal((await pay(oldLink, 'card')).state, 'revoked');
  assert.equal(await bank(oldProvider, 'paid', 'LATE-OLD'), 'late');
  const late = await manage(laterGuest, 'read');
  assert.equal(late.balance, 120);
  assert.equal(late.exceptions[0].state, 'late');
  assert.equal(late.exceptions[0].transaction, 'LATE-OLD');
  const expiryLink = token();
  const expiring = await manage(laterGuest, 'issue', null, expiryLink);
  const expiredProvider = (await pay(expiryLink, 'card')).attempt.provider_order_no;
  await db.query("update public.order_shipping_adjustments set expires_at=now()-interval '1 second' where id=$1", [expiring.adjustment.id]);
  assert.equal((await pay(expiryLink, 'card')).state, 'expired');
  await assert.rejects(manage(laterGuest, 'issue', null, token()), /舊付款單/);
  assert.equal(await bank(expiredProvider, 'paid', 'AFTER-EXPIRY'), 'late');
  const fresh = token();
  await manage(laterGuest, 'issue', null, fresh);
  assert.equal((await pay(fresh)).state, 'open');
  assert.equal((await pay(expiryLink, 'card')).state, 'revoked');
  assert.equal((await manage(laterGuest, 'save', ['BOX-1'])).balance, 0);
  await assert.rejects(manage(laterGuest, 'issue', null, token()), /無法建立/);
  await db.query("update public.orders set status='shipped' where id=$1", [laterGuest]);

  const claim = () => scalar('select public.cvs_claim_reconcile() value');
  const finish = (lease, checked, errors) => scalar('select public.cvs_finish_reconcile($1,$2,$3) value', [lease, checked, errors]);
  const health = () => scalar('select public.cvs_reconcile_health() value');
  assert.equal(await health(), null);
  const first = await claim();
  assert.equal(await claim(), null);
  assert.equal(await finish(randomUUID(), 0, 0), null);
  assert.deepEqual(await finish(first, 1, 1), { failures: 1, opened: false, resolved: false });
  assert.equal((await finish(await claim(), 0, 0)).failures, 1);
  assert.equal((await finish(await claim(), 1, 1)).opened, false);
  assert.equal((await finish(await claim(), 1, 1)).opened, true);
  const failed = await health();
  assert.equal(failed.failures, 3);
  assert.ok(failed.alertOpenedAt);
  assert.equal((await finish(await claim(), 1, 1)).opened, false);
  assert.equal((await health()).alertOpenedAt, failed.alertOpenedAt);
  assert.equal((await finish(await claim(), 1, 0)).resolved, true);
  assert.equal((await health()).alertOpenedAt, null);
  await db.exec("update public.cvs_reconcile_monitor set last_finished_at=now()-interval '11 minutes'");
  assert.equal((await health()).stalled, true);
  await db.exec('set role authenticated');
  try {
    await assert.rejects(claim(), { code: '42501' });
    assert.equal((await health()).stalled, true);
    await actor(student);
    await assert.rejects(health(), { code: '42501' });
  } finally { await db.exec('reset role'); }
}));
