const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runStudentPricingDatabaseScenario } = require('../fixtures/student-pricing-db.cjs');

const admin = '11111111-1111-4111-8111-111111111111';
const newMembership = '48e1f0a3-ec7a-4f9f-8422-49782028d083';
const assistedKey = '849d23c5-efe7-4b86-98a8-1e1cb78745c2';
const line = (qty, variant_id = 1) => ({ product_id:1, variant_id, qty });

test('distributor contract: legacy fallback, SKU minimum, shared assisted threshold, old orders, returns and carryover', {
  skip: !process.env.PGLITE_MODULE && !process.env.EMBEDDED_POSTGRES_MODULE,
  timeout: 180000,
}, () => runStudentPricingDatabaseScenario(async ({db, read, fn, one, actor, base, quote, create, student, ordinaryQuote, ordinaryCreate}) => {
  await db.exec(`alter table public.orders add column paid_at timestamptz;
    create table public.professional_memberships (
      id uuid primary key, user_id uuid not null references public.profiles(id), role text not null,
      started_on date not null, ended_on date, change_reason text
    );
    update public.promotions set active=false;
    update public.product_variants set stock=10000;`);
  await db.exec(fn('supabase-member-quarterly-sales.sql','set_order_first_paid_at'));
  await db.exec('create trigger test_first_paid_at before insert or update of status on public.orders for each row execute function public.set_order_first_paid_at()');
  const shippingSql = read('supabase-professional-shipping-groups.sql');
  await db.exec(shippingSql.slice(shippingSql.indexOf('create table if not exists public.shipping_groups'), shippingSql.indexOf('alter table public.orders')));
  for (const name of ['is_professional_shipping_role','is_shipping_group_valid_order_status','assign_shipping_group_to_additional_order','quote_order_pricing_discount_v2']) {
    await db.exec(fn('supabase-professional-shipping-groups.sql',name));
  }
  await db.exec('create trigger trg_assign_shipping_group_to_additional_order before insert on public.orders for each row execute function public.assign_shipping_group_to_additional_order()');
  await db.exec(read('supabase-professional-shipping-groups-legacy-quote-fix.sql'));
  await db.exec('alter table public.promotions add column description text, add column updated_at timestamptz default now()');
  await db.exec(fn('supabase-promotion-gifts-engine.sql','save_discount_promotion'));
  for (const file of ['supabase-automatic-promotion-audience.sql','supabase-buy-x-get-y.sql','supabase-automatic-price-allocation.sql']) {
    await db.exec(read(file));
  }
  await db.exec(read('supabase-distributor-contracts.sql'));
  await db.exec(read('supabase-distributor-contracts.sql'));
  await db.query("update public.profiles set role='distributor' where id=$1",[student]);
  await db.query(`insert into public.professional_memberships(id,user_id,role,started_on)
    values($1,$2,'distributor', (date_trunc('quarter',now() at time zone 'Asia/Taipei')-interval '3 months')::date)`,[newMembership,student]);

  await db.query(`insert into public.orders(id,user_id,type,order_source,status,paid_at,items,subtotal,discount)
    values ('OLD-Q',$1,'distributor','online','paid',date_trunc('quarter',now() at time zone 'Asia/Taipei')::timestamp at time zone 'Asia/Taipei','[]',32000,0),
      ('OLD-PREV',$1,'distributor','online','paid',(date_trunc('quarter',now() at time zone 'Asia/Taipei')-interval '1 second') at time zone 'Asia/Taipei','[]',33000,0)`,[student]);

  await actor(student);
  assert.equal((await ordinaryQuote([line(10)])).items[0].unit_price,520);
  await db.exec("update public.membership_tiers set professional_price_multiplier=0.60 where role='distributor'");
  await db.exec('update public.product_variants set pro_price=840 where id=1');
  assert.equal((await ordinaryQuote([line(10)])).items[0].unit_price,504);
  await db.exec('update public.product_variants set pro_price=800 where id=1');
  const contract = async () => (await one('select public.get_my_distributor_contract() c')).c;
  assert.equal((await contract()).plan,null);
  await actor(admin);
  const setPlan = plan => one('select public.save_admin_distributor_plan($1,$2) c',[newMembership,plan]);
  await setPlan('wholesale');
  await actor(student);
  await assert.rejects(ordinaryQuote([line(10),line(10,2)]),/同一規格須滿 20/);
  await assert.rejects(ordinaryQuote([line(19)]),/目前最多 19 件/);
  assert.equal((await ordinaryQuote([line(20)])).items[0].unit_price,520);
  await db.query(`insert into public.shipping_groups(id,user_id,original_order_id)
    values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',$1,'OLD-Q')`,[student]);
  await db.exec("update public.orders set shipping_group_id='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' where id='OLD-Q'");
  const showShippingGroup = () => db.exec("create or replace function public.get_my_appendable_shipping_group() returns jsonb language sql as $$select '{\"id\":\"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\",\"effective_total\":7000}'::jsonb$$");
  const hideShippingGroup = () => db.exec('create or replace function public.get_my_appendable_shipping_group() returns jsonb language sql as $$select null::jsonb$$');
  await showShippingGroup();
  const wholesaleAppend = await ordinaryQuote([line(1)]);
  assert.equal(wholesaleAppend.is_additional_order,true);
  assert.equal(wholesaleAppend.items[0].unit_price,520);
  await hideShippingGroup();
  await actor(admin);
  await setPlan('mixed');
  await actor(student);
  await db.exec(`insert into public.products(id,name_zh,stock,distributor_price_multiplier) values (2,'另議儀器',10,.8);
    insert into public.product_variants(id,product_id,sku,size,stock,is_default,price,pro_price) values (3,2,'DEVICE','標準',10,true,15000,10000);`);
  const equipment = { product_id:2, variant_id:3, qty:1 };
  await assert.rejects(ordinaryQuote([line(9)]),/尚差 1 件/);
  await assert.rejects(ordinaryQuote([line(9),equipment]),/尚差 1 件/);
  assert.equal((await ordinaryQuote([line(5),line(5,2)])).items[0].unit_price,600);
  await db.exec('update public.automatic_price_allocation_settings set enabled=true');
  assert.equal((await ordinaryQuote([line(10)])).items[0].unit_price,600);
  await db.exec('update public.product_variants set pro_price=600 where id=1');
  await assert.rejects(ordinaryQuote([line(10)]),/5,000|5000/);
  await db.exec('update public.product_variants set pro_price=666 where id=1');
  assert.equal((await ordinaryQuote([line(10)])).subtotal,5000);
  await db.exec('update public.product_variants set pro_price=800 where id=1');
  await showShippingGroup();
  const addQuote=await ordinaryQuote([line(1)]);
  assert.equal(addQuote.is_additional_order,true);
  const appendOrder=await ordinaryCreate([line(1)],addQuote);
  assert.equal((await one('select shipping_group_id from public.orders where id=$1',[appendOrder.order_id || appendOrder.id])).shipping_group_id,'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
  await hideShippingGroup();

  await actor(admin);
  const importOld = (id, amount) => one('select public.import_distributor_order_purchase($1,$2,$3)',[student,id,amount]);
  await importOld('OLD-Q',41999);
  await importOld('OLD-Q',41999);
  const assisted = { ...base, apply_automatic:false, items:[{...line(10),unit_price:1,price_mode:'MANUAL'},
    {...equipment,unit_price:1,price_mode:'AUTO'}] };
  await assert.rejects(quote({...assisted,items:[{...assisted.items[0],qty:1}]}),/須滿 10/);
  const assistedQuote=await quote(assisted);
  assert.equal(assistedQuote.items[0].unit_price,600);
  assert.equal(assistedQuote.items[1].unit_price,8000);
  const assistedOrder=await create(assistedKey,{...assisted,expected_quote:assistedQuote.confirmation});
  await actor(student);
  assert.equal((await contract()).quarter_total,41999);
  assert.equal((await ordinaryQuote([line(10)])).items[0].unit_price,600);
  await db.query("update public.orders set status='paid' where id=$1",[assistedOrder.order_id]);
  assert.equal((await contract()).quarter_total,49999);
  const before = await ordinaryQuote([line(10)]);
  assert.equal(before.items[0].unit_price,600);
  await actor(admin);
  await importOld('OLD-Q',42000);
  await actor(student);
  assert.equal((await contract()).quarter_total,50000);
  const after=await ordinaryQuote([line(10)]);
  assert.equal(after.items[0].unit_price,520);
  await assert.rejects(ordinaryCreate([line(10)],before),/已變動|已更新/);
  const newOrder=await ordinaryCreate([line(10)],after);
  assert.equal(newOrder.pricing_snapshot.distributor_contract.plan,'mixed');
  assert.equal(Number((await one('select amount from public.distributor_order_purchases where order_id=$1',[newOrder.order_id || newOrder.id])).amount),8000);
  await db.query("update public.orders set status='returned' where id='OLD-Q'");
  assert.equal((await contract()).quarter_total,8000);
  assert.equal((await ordinaryQuote([line(10)])).items[0].unit_price,600);
  await db.query("update public.orders set status='paid' where id=$1",[appendOrder.order_id || appendOrder.id]);
  assert.equal((await contract()).quarter_total,8800);
  await db.query("update public.orders set status='cancelled' where id=$1",[appendOrder.order_id || appendOrder.id]);
  assert.equal((await contract()).quarter_total,8000);
  await actor(admin);
  await importOld('OLD-PREV',49999);
  await actor(student);
  assert.equal((await contract()).carryover,false);
  await actor(admin);
  await importOld('OLD-PREV',51000);
  await actor(student);
  assert.equal((await contract()).carryover,true);
  await db.exec("update public.orders set status='returned' where id='OLD-PREV'");
  assert.equal((await ordinaryQuote([line(10)])).items[0].unit_price,520);
  assert.equal((await one("select has_table_privilege('authenticated','public.distributor_order_purchases','SELECT') ok")).ok,false);
  assert.equal((await one("select has_function_privilege('anon','public.get_my_distributor_contract()','EXECUTE') ok")).ok,false);
}));
