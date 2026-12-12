const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const read = name => fs.readFileSync(path.resolve(__dirname, '../..', name), 'utf8');
const admin = '00000000-0000-0000-0000-000000000001';
const restrictedAdmin = '00000000-0000-0000-0000-000000000002';
const customer = '00000000-0000-0000-0000-000000000003';

test('order history reuses legacy audit events and records each committed transition once', { skip: !process.env.PGLITE_MODULE }, async () => {
  const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      grant usage on schema auth to anon, authenticated, service_role;
      create function auth.uid() returns uuid language sql as
        $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
      create function auth.role() returns text language sql as
        $$select current_setting('request.jwt.claim.role',true)$$;
      create function auth.jwt() returns jsonb language sql as
        $$select '{"email":"internal@example.test"}'::jsonb$$;
      create table public.admin_users(user_id uuid,role text,active boolean);
      create table public.backoffice_roles(role text,active boolean);
      create table public.backoffice_role_permissions(role text,permission text);
      create table public.orders(id text primary key, status text not null, tracking text,
        created_at timestamptz not null default now());
      create table public.products(id integer);
      create table public.product_variants(id integer);
      create table public.product_images(id integer);
      create table public.profiles(id integer);
      create table public.professional_applications(id integer);
      create table public.promotions(id integer);
      create table public.order_payment_authorizations(order_id text);
      insert into public.admin_users values ('${admin}','super_admin',true), ('${restrictedAdmin}','admin',true);
      insert into public.backoffice_roles values ('super_admin',true), ('admin',true);
      insert into public.backoffice_role_permissions values ('super_admin','orders.read');
      insert into public.orders values
        ('delivery','unpaid',null,'2026-06-01T00:00:00Z'),
        ('pickup','preparing',null,'2026-06-01T00:00:00Z'),
        ('expired','unpaid',null,'2026-06-01T00:00:00Z'),
        ('other','paid',null,'2026-06-01T00:00:00Z');
    `);
    const access = read('supabase-backoffice-permissions.sql');
    await db.exec(access.slice(
      access.indexOf('create or replace function public.is_eclado_backoffice_user('),
      access.indexOf('create or replace function public.get_my_backoffice_access('),
    ));
    await db.exec(read('supabase-admin-audit-logs.sql'));
    await db.exec(read('supabase-system-audit-logs.sql'));
    const actor = async (id, role) => db.query(`
      select set_config('request.jwt.claim.sub',$1,false), set_config('request.jwt.claim.role',$2,false)
    `, [id, role]);
    const history = async id => (await db.query(
      'select public.get_admin_order_status_history($1) as history', [id],
    )).rows[0].history;

    await actor('', 'service_role');
    await db.exec("update public.orders set status='paid' where id='delivery'");
    await actor(admin, 'authenticated');
    await db.exec("update public.orders set status='preparing', tracking='PRIVATE_TRACKING' where id='delivery'");

    const migration = read('supabase-admin-order-status-history.sql');
    await db.exec(migration);
    await db.exec(migration);
    await db.exec(`
      begin;
      update public.orders set status='shipped' where id='delivery';
      update public.orders set tracking='REVISED_TRACKING', status='shipped' where id='delivery';
      update public.orders set status='delivered' where id='delivery';
      update public.orders set status='shipped', tracking='DIRECT_SHIPPING' where id='other';
      update public.orders set status='ready_for_pickup' where id='pickup';
      update public.orders set status='picked_up' where id='pickup';
      commit;
      begin;
      update public.orders set status='returned' where id='delivery';
      rollback;
    `);
    await actor(customer, 'authenticated');
    await db.exec("update public.orders set status='returned' where id='delivery'");
    await actor('', 'service_role');
    await db.exec("update public.orders set status='cancelled' where id='expired'");

    await db.exec('set role authenticated');
    for (const id of ['', customer, restrictedAdmin]) {
      await actor(id, 'authenticated');
      await assert.rejects(history('delivery'), { code: '42501' });
    }
    await actor(admin, 'authenticated');
    const delivery = await history('delivery');
    assert.deepEqual(delivery.map(event => [event.from_status, event.to_status]), [
      ['unpaid', 'paid'], ['paid', 'preparing'], ['preparing', 'shipped'],
      ['shipped', 'delivered'], ['delivered', 'returned'],
    ]);
    assert.ok(delivery.every(event => Number.isFinite(Date.parse(event.changed_at))));
    assert.deepEqual(Object.keys(delivery[0]).sort(), ['changed_at', 'from_status', 'to_status']);
    assert.deepEqual((await history('other')).map(event => [event.from_status, event.to_status]), [['paid', 'shipped']]);
    assert.deepEqual((await history('pickup')).map(event => event.to_status), ['ready_for_pickup', 'picked_up']);
    assert.deepEqual((await history('expired')).map(event => event.to_status), ['cancelled']);
    await assert.rejects(history('missing'), { code: 'P0002' });
    await assert.rejects(db.query('select * from public.order_status_history'), { code: '42501' });
    await db.exec('reset role; set role anon;');
    await assert.rejects(history('delivery'), { code: '42501' });
    await db.exec("reset role; delete from public.orders where id='expired';");
    assert.equal((await db.query("select count(*)::int as count from public.order_status_history where order_id='expired'")).rows[0].count, 0);
  } finally {
    await db.close();
  }
});
