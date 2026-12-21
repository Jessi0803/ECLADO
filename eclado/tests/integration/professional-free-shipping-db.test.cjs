const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runStudentPricingDatabaseScenario } = require('../fixtures/student-pricing-db.cjs');

test('professional free shipping applies at NT$10,000 after discounts and refunds combined shipping once', {
  skip: !process.env.PGLITE_MODULE && !process.env.EMBEDDED_POSTGRES_MODULE,
}, async () => {
  await runStudentPricingDatabaseScenario(async ({ db, read, fn, base, create, quote, ordinaryQuote, one, actor, student }) => {
    const admin = '11111111-1111-4111-8111-111111111111';
    const shippingFile = 'supabase-professional-shipping-groups.sql';
    const shipping = read(shippingFile);
    await db.exec(shipping.slice(shipping.indexOf('create table if not exists public.shipping_groups'),
      shipping.indexOf('alter table public.orders')));
    for (const name of ['is_professional_shipping_role', 'is_shipping_group_valid_order_status',
      'shipping_group_effective_amount', 'refund_shipping_group_fee', 'get_admin_shipping_groups',
      'sync_shipping_group_from_order_status']) {
      await db.exec(fn(shippingFile, name));
    }
    await db.exec(read('supabase-professional-shipping-groups-role-fix.sql'));
    const adminDetail = read('supabase-admin-order-pagination.sql');
    await db.exec(adminDetail.slice(adminDetail.indexOf('create or replace function public.get_admin_order_detail('),
      adminDetail.indexOf('revoke all on function public._admin_order_quantity')));
    await db.exec(`create unique index on public.shopping_credit_ledger ((metadata ->> 'shipping_group_id'))
      where reason_code = 'shipping_refund' and metadata ? 'shipping_group_id';
      create trigger shipping_refund after update of status on public.orders
        for each row execute function public.sync_shipping_group_from_order_status();`);

    const allocationFile = 'supabase-automatic-price-allocation.sql';
    const allocation = read(allocationFile);
    await db.exec(allocation.slice(allocation.indexOf('create table if not exists public.automatic_price_allocation_settings'),
      allocation.indexOf('create or replace function public.automatic_price_allocation_enabled')));
    const baseSignature = 'public.quote_order_pricing_internal_20260916(jsonb,text)';
    const source = (await one(`select pg_get_functiondef('${baseSignature}'::regprocedure) as definition`)).definition;
    await db.exec(source.replace('public.quote_order_pricing_internal_20260916(', 'public.quote_order_pricing_allocation_base('));
    await db.exec(fn(allocationFile, 'automatic_price_allocation_enabled'));
    await db.exec(`update public.automatic_price_allocation_settings set enabled=true,
      base_source_hash=md5(pg_get_functiondef('${baseSignature}'::regprocedure));`);

    const item = [{ product_id: 1, variant_id: 1, qty: 1 }];
    const assisted = { ...base, apply_automatic: true, shopping_credit_amount: 100,
      items: [{ ...item[0], unit_price: 10100, price_mode: 'MANUAL' }] };
    await db.exec(`update public.product_variants set pro_price=10100,price=10100 where id=1;
      update public.promotions set active=true,benefit_type='fixed_discount',discount_amount=100
      where id='10000000-0000-4000-8000-000000000001';`);
    await actor(student);
    assert.equal((await ordinaryQuote(item)).shipping, 120);

    const migration = read('supabase-professional-free-shipping-threshold.sql');
    await db.exec(migration);
    await db.exec(migration);
    await db.exec(read('supabase-shopping-credit-notifications.sql'));
    assert.equal((await one('select public.automatic_price_allocation_enabled() as enabled')).enabled, true);
    assert.equal((await one(`select public.quote_order_pricing_allocation_base($1,'delivery')
      #>> '{pricing_snapshot,shipping_rule,professional_free_shipping_threshold}' as threshold`, [JSON.stringify(item)])).threshold, '10000');

    for (const [discount, expectedShipping] of [[101, 120], [100, 0]]) {
      await db.query('update public.promotions set discount_amount=$1 where active', [discount]);
      await actor(student);
      const storefront = await ordinaryQuote(item);
      assert.equal(storefront.subtotal - storefront.discount, 10100 - discount);
      assert.equal(storefront.shipping, expectedShipping);
      await actor(admin);
      const assistedQuote = await quote(assisted);
      assert.equal(assistedQuote.subtotal - assistedQuote.discount, 10100 - discount);
      assert.equal(assistedQuote.shipping, expectedShipping);
      assert.equal(assistedQuote.payment_amount, assistedQuote.total - 100);
    }

    const assistedOrder = await create('00000000-0000-4000-8000-000000010000', assisted);
    assert.equal((await one("select pricing_snapshot->>'shipping' as shipping from public.orders where id=$1",
      [assistedOrder.order_id])).shipping, '0');
    for (const [role, expectedShipping] of [['consumer', 120], ['pending', 120], ['staff', 0]]) {
      await db.query('update public.profiles set role=$1 where id=$2', [role, student]);
      await actor(student);
      assert.equal((await ordinaryQuote(item)).shipping, expectedShipping);
    }
    await db.query("update public.profiles set role='pro' where id=$1", [student]);

    const groupId = '00000000-0000-4000-8000-000000010001';
    await db.query(`insert into public.shipping_groups (id,user_id,original_order_id,original_shipping_amount)
      values ($1,$2,'SHIPPING-FIRST',120)`, [groupId, student]);
    await db.query(`insert into public.orders (id,user_id,type,status,fulfillment_method,shipping_group_id,subtotal,discount,total,items)
      values ('SHIPPING-FIRST',$2,'pro','paid','delivery',$1,10099,100,10119,$3),
        ('SHIPPING-APPEND',$2,'pro','awaiting_confirm','delivery',$1,1,0,1,$3)`, [groupId, student, JSON.stringify(item)]);
    const group = async () => (await one('select public.get_my_appendable_shipping_group() as result')).result;
    assert.equal((await group()).effective_total, 9999);
    assert.equal((await group()).free_shipping, false);
    assert.equal((await one('select public.refund_shipping_group_fee($1) as result', [groupId])).result.amount, 0);

    await db.exec("update public.orders set status='paid' where id='SHIPPING-APPEND'");
    const qualified = await group();
    assert.equal(qualified.effective_total, 10000);
    assert.equal(qualified.free_shipping, true);
    assert.equal(qualified.shipping_refunded, true);
    assert.equal((await one('select public.refund_shipping_group_fee($1) as result', [groupId])).result.already_processed, true);

    await actor(admin);
    const adminGroup = async () => (await one("select shipping_group from public.get_admin_shipping_groups() where order_id='SHIPPING-FIRST'")).shipping_group;
    assert.equal((await adminGroup()).free_shipping, true);
    await db.exec("update public.orders set status='cancelled' where id='SHIPPING-APPEND'");
    const cancelled = await adminGroup();
    assert.equal(cancelled.free_shipping, false);
    assert.equal(cancelled.requires_manual_review, true);
    const refund = await one(`select count(*)::int as count,sum(amount)::int as amount from public.shopping_credit_ledger
      where reason_code='shipping_refund' and metadata->>'shipping_group_id'=$1`, [groupId]);
    assert.deepEqual(refund, { count: 1, amount: 120 });
    const notifications = await one(`select count(*)::int as count, min(entry.order_id) as order_id
      from public.shopping_credit_notifications notice join public.shopping_credit_ledger entry on entry.id = notice.ledger_id`);
    assert.deepEqual(notifications, { count: 1, order_id: 'SHIPPING-FIRST' });
  });
});
