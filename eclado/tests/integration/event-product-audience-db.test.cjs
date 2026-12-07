const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runStudentPricingDatabaseScenario } = require('../fixtures/student-pricing-db.cjs');

test('event product audience is saved atomically and enforced in the catalog, quote, and order', {
  skip: !process.env.PGLITE_MODULE && !process.env.EMBEDDED_POSTGRES_MODULE,
  timeout: 180000,
}, () => runStudentPricingDatabaseScenario(async ({ db, read, fn, one, actor, student, teacher, ordinaryQuote, ordinaryCreate }) => {
  const admin = '11111111-1111-4111-8111-111111111111';
  await actor(admin);
  await db.exec(`
    create sequence public.event_test_product_id start 10;
    alter table public.products alter column id set default nextval('public.event_test_product_id'),
      add column asset_key uuid, add column subtitle text, add column min_stock integer, add column image_urls jsonb,
      add column description text, add column skin_type text, add column ingredients text, add column features jsonb,
      add column source_folder_name text, add column imported_from_drive boolean, add column product_list_image_scale numeric,
      add column size text, add column price numeric, add column pro_price numeric, add column variants jsonb, add column updated_at timestamptz;
    create sequence public.event_test_variant_id start 10;
    alter table public.product_variants alter column id set default nextval('public.event_test_variant_id'),
      add column gift_min_stock integer, add column procurement_unit_cost_usd numeric, add column updated_at timestamptz;
    alter table public.product_images add column alt_text text;
    alter table public.promotions add column description text;
  `);
  for (const name of ['get_event_catalog', 'get_storefront_catalog']) {
    await db.exec(fn('supabase-internal-staff-member.sql', name));
  }
  await db.exec(fn('supabase-backoffice-permissions.sql', 'get_admin_catalog'));
  await db.exec(fn('supabase-save-product-with-variants.sql', 'save_product_with_variants'));
  await db.exec(fn('supabase-promotion-gifts-engine.sql', 'save_discount_promotion'));
  await db.exec(read('supabase-automatic-promotion-audience.sql'));
  await db.exec(read('supabase-buy-x-get-y.sql'));
  await db.exec(read('supabase-promotion-multi-gifts.sql'));
  await db.exec(read('supabase-storefront-promotion-gifts.sql'));
  await db.exec(read('supabase-automatic-price-allocation.sql'));
  await db.exec(fn('supabase-member-pricing.sql', 'member_pricing_defaults'));
  const memberCatalogWrappers = read('supabase-member-pricing.sql').split('-- Catalog wrappers')[1].split('-- Wrap the installed projection')[0];
  await db.exec(memberCatalogWrappers.slice(memberCatalogWrappers.indexOf('do $migration$')));

  const migration = read('supabase-event-product-audience.sql');
  await db.exec(migration);
  await db.exec(migration);
  const rules = await one(read('supabase-automatic-price-allocation-verify.sql'));
  assert.ok(Object.values(rules).every(value => value === true));

  const product = { name: 'Instructor Set', name_zh: '師資限定組', category: '其他', publication_status: 'event_only' };
  const variant = { sku: 'EVENT-TEACHER', size: '單組', price: 9000, pro_price: 8000, stock: 20, active: true, is_default: true };
  const save = async (row, variants = [variant]) => (await one(
    'select public.save_product_with_variants($1::jsonb,$2::jsonb) as result', [JSON.stringify(row), JSON.stringify(variants)],
  )).result;
  await assert.rejects(save({ ...product, event_allowed_roles: [] }), /有效的活動商品適用身分/);
  await assert.rejects(save({ ...product, event_allowed_roles: ['pending'] }), /有效的活動商品適用身分/);
  await assert.rejects(save({ ...product, event_allowed_roles: 'instructor' }), /格式錯誤/);
  const { product_id: id, default_variant_id: variantId } = await save({ ...product, event_allowed_roles: ['instructor'] });
  const { product_id: openId } = await save({ ...product, name: 'Open Event' }, [{ ...variant, sku: 'EVENT-OPEN' }]);
  await db.query("insert into public.product_images(id,product_id,storage_path,active,is_primary,sort_order) values(99,$1,'products/event.webp',true,true,0)", [id]);
  await save({ ...product, id }, [{ ...variant, id: variantId }]); // Older clients omit the new field.
  await assert.rejects(save({ ...product, id, event_allowed_roles: null, expected_event_allowed_roles: null },
    [{ ...variant, id: variantId }]), /活動商品適用身分已變更/);
  const adminCatalog = (await one('select public.get_admin_catalog() as data')).data;
  assert.equal(adminCatalog.event_audience_supported, true);
  assert.deepEqual(adminCatalog.products.find(row => row.id === id).event_allowed_roles, ['instructor']);

  const catalog = async () => (await one('select public.get_event_catalog() as data')).data;
  const items = [{ product_id: id, variant_id: variantId, qty: 1 }];
  for (const allocationEnabled of [false, true]) {
    await db.query('update public.automatic_price_allocation_settings set enabled=$1', [allocationEnabled]);
    await actor('');
    const guestCatalog = await catalog();
    assert.deepEqual(guestCatalog.products.map(row => row.id), [openId]);
    assert.ok(!guestCatalog.variants.some(row => row.product_id === id));
    assert.ok(!guestCatalog.images.some(row => row.product_id === id));
    await assert.rejects(ordinaryQuote(items), /無法購買的活動商品/);

    await actor(student);
    await db.query("update public.profiles set role='pro' where id=$1", [student]);
    assert.ok(!(await catalog()).products.some(row => row.id === id));
    await assert.rejects(ordinaryQuote(items), /無法購買的活動商品/);

    await db.query("update public.profiles set role='instructor' where id=$1", [student]);
    const authorizedCatalog = await catalog();
    assert.deepEqual(authorizedCatalog.products.map(row => row.id), [id, openId]);
    assert.ok(!Object.hasOwn(authorizedCatalog.products[0], 'event_allowed_roles'));
    assert.ok(authorizedCatalog.variants.some(row => row.product_id === id));
    assert.ok(authorizedCatalog.images.some(row => row.product_id === id));
    const confirmed = await ordinaryQuote(items);
    assert.equal(confirmed.items[0].unit_price, 5600);
    if (allocationEnabled) {
      const order = await ordinaryCreate(items, confirmed);
      const saved = await one('select items from public.orders where id=$1', [order.order_id]);
      assert.ok(saved.items.some(row => row.product_id === id));
    }

    const before = await one('select count(*)::int n from public.orders');
    await db.query("update public.profiles set role='pro' where id=$1", [student]);
    await assert.rejects(ordinaryCreate(items, confirmed), /無法購買的活動商品/);
    assert.deepEqual(await one('select count(*)::int n from public.orders'), before);
  }

  await actor(admin);
  await db.query("select public.save_instructor_student_binding($1,$2,null,'bind')", [student, teacher]);
  await actor(student);
  await db.exec('update public.student_pricing_feature_settings set enabled=true');
  const studentPrices = (await one('select public.get_my_student_product_prices() as data')).data;
  assert.equal(studentPrices.enabled, true);
  assert.ok(!studentPrices.prices.some(row => row.product_id === id));
  assert.ok(studentPrices.prices.some(row => row.product_id === openId));

  const promotionId = '10000000-0000-4000-8000-000000000002';
  await db.query('update public.product_variants set gift_enabled=true, gift_stock=5 where id=$1', [variantId]);
  await db.query('update public.promotion_gift_rewards set variant_id=$1 where promotion_id=$2', [variantId, promotionId]);
  await db.query('update public.promotions set active=true where id=$1', [promotionId]);
  const giftListing = async () => (await db.query('select product_id from public.get_storefront_promotion_gifts()')).rows;
  const regularItems = [{ product_id: 1, variant_id: 1, qty: 10 }];
  assert.deepEqual(await giftListing(), []);
  assert.ok(!(await ordinaryQuote(regularItems)).gifts.some(row => row.product_id === id));
  await actor(teacher);
  assert.deepEqual(await giftListing(), [{ product_id: id }]);
  assert.ok((await ordinaryQuote(regularItems)).gifts.some(row => row.product_id === id));
  await db.query('update public.promotions set active=false where id=$1', [promotionId]);

  await actor(admin);
  await save({ ...product, id, publication_status: 'active' }, [{ ...variant, id: variantId }]);
  const regularCatalog = (await one('select public.get_storefront_catalog() as data')).data;
  assert.ok(regularCatalog.products.some(row => row.id === id && !Object.hasOwn(row, 'event_allowed_roles')));
  await save({ ...product, id, event_allowed_roles: null, expected_event_allowed_roles: ['instructor'] }, [{ ...variant, id: variantId }]);
  await actor('');
  assert.ok((await catalog()).products.some(row => row.id === id));
}));
