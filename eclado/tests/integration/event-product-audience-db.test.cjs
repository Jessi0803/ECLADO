const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runStudentPricingDatabaseScenario } = require('../fixtures/student-pricing-db.cjs');

test('event and storefront member audiences are preserved and enforced in catalog, quotes, and orders', {
  skip: !process.env.PGLITE_MODULE && !process.env.EMBEDDED_POSTGRES_MODULE,
  timeout: 180000,
}, () => runStudentPricingDatabaseScenario(async ({ db, read, fn, one, actor, student, teacher, base, quote, ordinaryQuote, ordinaryCreate }) => {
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

  await actor(admin);
  await save({ ...product, id, event_allowed_roles: ['instructor'] }, [{ ...variant, id: variantId }]);
  await db.exec("update public.products set event_allowed_roles=array['instructor'] where id=1");
  const sharedMigration = read('supabase-product-member-audience.sql');
  await db.exec(sharedMigration);
  await db.exec(sharedMigration);
  assert.ok(Object.values(await one(read('supabase-automatic-price-allocation-verify.sql'))).every(value => value));
  const migrated = (await one('select public.get_admin_catalog() as data')).data;
  assert.equal(migrated.member_audience_supported, true);
  assert.deepEqual(migrated.products.find(row => row.id === id).member_allowed_roles, ['instructor']);
  assert.equal(migrated.products.find(row => row.id === 1).member_allowed_roles, null);

  const draft = { ...product, name: 'Member Cleanser', name_zh: '師資潔顏品', publication_status: 'draft' };
  const memberVariant = { ...variant, sku: 'MEMBER-CLEANSER' };
  await assert.rejects(save({ ...draft, member_allowed_roles: [] }, [memberVariant]), /有效的商品適用會員身分/);
  const { product_id: memberProductId, default_variant_id: memberVariantId } = await save(
    { ...draft, member_allowed_roles: ['instructor'] }, [memberVariant],
  );
  await save({ ...draft, id: memberProductId, publication_status: 'active' }, [{ ...memberVariant, id: memberVariantId }]);
  await db.query("insert into public.product_images(id,product_id,storage_path,active,is_primary,sort_order) values(100,$1,'products/member.webp',true,true,0)", [memberProductId]);
  await assert.rejects(save({ ...draft, id: memberProductId, publication_status: 'active', member_allowed_roles: null, expected_member_allowed_roles: null },
    [{ ...memberVariant, id: memberVariantId }]), /商品適用會員身分已變更/);

  const storefront = async () => (await one('select public.get_storefront_catalog() as data')).data;
  const memberItems = [{ product_id: memberProductId, variant_id: memberVariantId, qty: 1 }];
  for (const allocationEnabled of [false, true]) {
    await db.query('update public.automatic_price_allocation_settings set enabled=$1', [allocationEnabled]);
    for (const identity of ['', student]) {
      await actor(identity);
      const publicCatalog = await storefront();
      assert.ok(publicCatalog.products.some(row => row.id === 1));
      assert.ok(!publicCatalog.products.some(row => row.id === memberProductId));
      assert.ok(!publicCatalog.variants.some(row => row.product_id === memberProductId));
      assert.ok(!publicCatalog.images.some(row => row.product_id === memberProductId));
      assert.ok(!(await catalog()).products.some(row => row.id === id));
      await assert.rejects(ordinaryQuote(memberItems), /無法購買的限定商品/);
    }
    await actor(teacher);
    const memberCatalog = await storefront();
    const exclusive = memberCatalog.products.find(row => row.id === memberProductId);
    assert.equal(exclusive.member_only, true);
    assert.ok(!Object.hasOwn(exclusive, 'member_allowed_roles'));
    assert.ok(!Object.hasOwn(exclusive, 'event_allowed_roles'));
    assert.ok(memberCatalog.variants.some(row => row.product_id === memberProductId));
    assert.ok(memberCatalog.images.some(row => row.product_id === memberProductId));
    assert.ok((await catalog()).products.some(row => row.id === id));
    const approved = await ordinaryQuote(memberItems);
    assert.equal(approved.items[0].unit_price, 5600);
    if (allocationEnabled) {
      const order = await ordinaryCreate(memberItems, approved);
      const saved = await one('select items from public.orders where id=$1', [order.order_id]);
      assert.ok(saved.items.some(row => row.product_id === memberProductId));
    }
    await actor(student);
    await assert.rejects(ordinaryCreate(memberItems, approved), /無法購買的限定商品/);
  }

  await actor(admin);
  const assisted = { ...base, items: [{ ...memberItems[0], unit_price: 6000 }] };
  await assert.rejects(quote(assisted), /此商品限指定會員身分購買/);
  assert.equal((await quote({ ...assisted, member_id: teacher })).items[0].product_id, memberProductId);

  // A previous backoffice build can still edit event audiences.
  await save({ ...product, id, event_allowed_roles: ['instructor', 'pro'], expected_event_allowed_roles: ['instructor'] },
    [{ ...variant, id: variantId }]);
  await actor(student);
  assert.ok((await catalog()).products.some(row => row.id === id && !Object.hasOwn(row, 'member_allowed_roles')));

  // Storefront catalog data and authenticated object reads enforce the same
  // rules for existing description images, including event and member-only items.
  await db.exec(`
    create or replace function public.has_backoffice_permission(p text)
      returns boolean language sql as $$ select current_setting('test.access', true) = 'admin' $$;
    create schema storage;
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit integer, allowed_mime_types text[]);
    create table storage.objects (bucket_id text, name text);
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon, authenticated;
    grant select, insert on storage.objects to anon, authenticated;
  `);
  await db.exec(read('supabase-product-description-image.sql'));
  const descriptionImages = new Map();
  for (const productId of [1, id, openId, memberProductId]) {
    const assetKey = '11111111-1111-1111-1111-111111111111';
    const storage_path = `products/${assetKey}/00000000-0000-0000-0000-${String(productId).padStart(12, '0')}.png`;
    const image = { storage_path, width: 900, height: 1800 };
    descriptionImages.set(productId, image);
    await db.query('update public.products set asset_key=$2, description_image=$3 where id=$1',
      [productId, assetKey, JSON.stringify(image)]);
  }
  await db.query('update public.products set is_pro_only=true, price=9000, pro_price=8000 where id=$1', [openId]);
  const imageMigration = read('supabase-product-description-image-access.sql');
  await db.exec(imageMigration);
  await db.exec(imageMigration);
  assert.equal((await one("select public from storage.buckets where id='product-description-images'")).public, false);
  await assert.rejects(db.query("update public.products set description_image=description_image || '{\"width\": 901}' where id=$1", [openId]),
    /商品介紹長圖尚未上傳/);
  for (const { storage_path } of descriptionImages.values()) {
    await db.query("insert into storage.objects values ('product-description-images',$1)", [storage_path]);
  }
  const slicesMigration = read('supabase-product-description-image-slices.sql');
  await db.exec(slicesMigration);
  await db.exec(slicesMigration);
  const slices = new Map();
  for (const productId of [id, openId, memberProductId]) {
    const first = descriptionImages.get(productId);
    const second = { ...first, storage_path: first.storage_path.replace('/00000000', '/00000001'), width: 1200 };
    await assert.rejects(db.query('update public.products set description_image=$2 where id=$1',
      [productId, JSON.stringify([second, first])]), /商品介紹圖片尚未上傳/);
    assert.deepEqual((await one('select description_image from public.products where id=$1', [productId])).description_image, first);
    await db.query("insert into storage.objects values ('product-description-images',$1)", [second.storage_path]);
    const images = [second, first];
    await db.query('update public.products set description_image=$2 where id=$1', [productId, JSON.stringify(images)]);
    slices.set(productId, images);
  }
  const openImages = slices.get(openId);
  await assert.rejects(db.query('update public.products set description_image=$2 where id=$1',
    [openId, JSON.stringify([openImages[0], openImages[0]])]), /products_description_image_format/);
  const openVariant = await one('select id, sku from public.product_variants where product_id=$1', [openId]);
  const reordered = [...openImages].reverse();
  await save({ ...product, id: openId, name: 'Open Event', description_image: reordered }, [{ ...variant, ...openVariant }]);
  slices.set(openId, reordered);
  await db.query('update public.products set is_pro_only=true, price=9000, pro_price=8000 where id=$1', [openId]);

  const canReadImage = async storagePath => {
    const result = await one('select count(*)::int as count from storage.objects where name=$1',
      [storagePath]);
    return result.count === 1;
  };
  for (const role of ['guest', 'consumer', 'pending', 'pro', 'instructor', 'distributor', 'staff']) {
    const isProfessional = ['pro', 'instructor', 'distributor', 'staff'].includes(role);
    await db.query('update public.profiles set role=$1 where id=$2', [role, student]);
    await actor(role === 'guest' ? '' : student);
    await db.exec(`set test.access = 'member'; set role ${role === 'guest' ? 'anon' : 'authenticated'}`);
    const publicRows = await storefront();
    const eventRows = await catalog();
    const proEvent = eventRows.products.find(row => row.id === openId);
    const proVariant = eventRows.variants.find(row => row.product_id === openId);
    assert.deepEqual(publicRows.products.find(row => row.id === 1).description_image, descriptionImages.get(1), role);
    assert.deepEqual(proEvent.description_image, isProfessional ? slices.get(openId) : null, role);
    assert.equal(proEvent.price, isProfessional ? 9000 : null, role);
    assert.equal(proVariant.price, isProfessional ? 9000 : null, role);
    assert.equal(proVariant.pro_price, isProfessional ? 8000 : null, role);
    assert.equal(await canReadImage(descriptionImages.get(1).storage_path), true, role);
    for (const [productId, allowed] of [[openId, isProfessional], [id, ['pro', 'instructor'].includes(role)], [memberProductId, role === 'instructor']]) {
      for (const image of slices.get(productId)) assert.equal(await canReadImage(image.storage_path), allowed, role);
    }
    await db.exec('reset role');
  }
  await actor(admin);
  await db.query("update public.products set publication_status='archived' where id=$1", [openId]);
  await db.exec("set test.access = 'admin'; set role authenticated");
  for (const image of openImages) assert.equal(await canReadImage(image.storage_path), true);
  await db.exec("set test.access = 'member'");
  for (const image of openImages) assert.equal(await canReadImage(image.storage_path), false);
  await db.exec('reset role');
}));
