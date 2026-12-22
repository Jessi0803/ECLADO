const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

test('beautician dashboard counts only dated role periods and protects member drill-down', { skip: !process.env.PGLITE_MODULE }, async () => {
  const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
  const db = new PGlite();
  const migration = fs.readFileSync(path.resolve(__dirname, '../../supabase-admin-beautician-orders.sql'), 'utf8');
  try {
    await db.exec(`
      create role anon; create role authenticated; create schema auth;
      create function auth.uid() returns uuid language sql as $$ select nullif(current_setting('test.actor', true), '')::uuid $$;
      create function public.is_eclado_admin() returns boolean language sql as $$ select auth.uid() is not null $$;
      create function public.has_backoffice_permission(text) returns boolean language sql as $$
        select $1 = 'orders.read' or ($1 = 'members.read' and current_setting('test.member_access',true) = 'true')
      $$;
      create table public.profiles(id uuid primary key, name text, role text);
      create table public.audit_logs(id bigint generated always as identity, entity_type text, entity_id text,
        action text, created_at timestamptz, before_data jsonb, after_data jsonb);
      create table public.orders(user_id uuid, date text, created_at timestamptz, status text, order_source text);
      set timezone to 'Asia/Taipei';
      create function fixture_id(int) returns uuid language sql as $$
        select ('00000000-0000-0000-0000-' || lpad($1::text,12,'0'))::uuid
      $$;
      create function fixture_role(int, text, text, timestamptz) returns void language sql as $$
        insert into public.audit_logs(entity_type,entity_id,action,created_at,before_data,after_data)
        values ('profiles', fixture_id($1)::text, 'profiles.update', $4,
          jsonb_build_object('role',$2), jsonb_build_object('role',$3))
      $$;
      insert into public.profiles
      select fixture_id(n), ('Member ' || n), case when n=6 then 'instructor' else 'pro' end
      from generate_series(1,8) n;
      create temp table dates as select date_trunc('month', current_date)::date as month;
      select fixture_role(1,'consumer','pro',month - interval '1 month'),
        fixture_role(2,'consumer','pro',current_date),
        fixture_role(3,'consumer','pro',month - interval '3 months'),
        fixture_role(4,'pending','pro',month - interval '3 months'),
        fixture_role(5,'consumer','pro',month - interval '4 months'),
        fixture_role(5,'pro','consumer',month - interval '3 months'),
        fixture_role(5,'consumer','pro',current_date),
        fixture_role(6,'consumer','pro',month - interval '2 months'),
        fixture_role(6,'pro','instructor',month - interval '1 month'),
        fixture_role(7,'pro','pro',current_date),
        fixture_role(8,'consumer','pro',month - interval '3 months')
      from dates;
      insert into public.orders(user_id,date,created_at,status,order_source)
      select fixture_id(n), ordered_on::text, now(), status, source from dates cross join lateral (values
        (1,(month - interval '1 month')::date - 1,'paid','online'),
        (1,current_date,'cancelled','online'),
        (1,current_date,'unpaid','online'),
        (1,current_date,'delivered','historical_manual'),
        (1,current_date + 1,'paid','online'),
        (2,current_date,'preparing','admin_assisted'),
        (2,current_date - 1,'paid','online'),
        (3,current_date - 29,'ready_for_pickup','online'),
        (3,current_date - 30,'picked_up','online'),
        (5,(month - interval '4 months')::date,'shipped','online'),
        (5,(month - interval '2 months')::date,'paid','online'),
        (6,(month - interval '2 months')::date,'paid','online'),
        (7,current_date,'paid','online'),
        (8,current_date - 40,'paid','online'),
        (8,current_date - 30,'returned','online')
      ) records(n,ordered_on,status,source);
      insert into public.orders
      select fixture_id(4), null, now(), status, null
      from unnest(array['paid','preparing','ready_for_pickup','picked_up','shipped','delivered']) status;
      insert into public.orders values
        (fixture_id(2), (current_date::timestamp - interval '1 minute') at time zone 'Asia/Taipei', now(), 'paid', 'online'),
        (fixture_id(2), 'bad-date', now(), 'paid', 'online'),
        (null, current_date::text, now(), 'paid', 'online');
    `);
    await db.exec(migration);
    const call = async (period = 'all', bucket = null, page = 1) =>
      (await db.query('select public.get_admin_beautician_orders($1,$2,$3) as result', [period, bucket, page])).rows[0].result;
    const expectAccessDenied = work => assert.rejects(work, { code: '42501' });
    await db.exec('set role anon');
    await expectAccessDenied(call());
    await db.exec("set role authenticated; set test.member_access = 'true'");
    await expectAccessDenied(call());
    await db.exec("set test.actor = '00000000-0000-0000-0000-000000000099'; set test.member_access = 'false'");
    await expectAccessDenied(call());
    await expectAccessDenied(call('all', 0));
    await expectAccessDenied(call('30days', -2));
    await db.exec("set test.member_access = 'true'");
    await assert.rejects(call('all', 5), { code: '22023' });
    await assert.rejects(call('all', 0, 0), { code: '22023' });
    await assert.rejects(call('all', -1), { code: '22023' });
    await assert.rejects(call('all', -2), { code: '22023' });

    const summary = await call();
    assert.equal(summary.totalMembers, 6);
    assert.equal(summary.unknownStartMembers, 1);
    assert.deepEqual(summary.groups, [
      { bucket: 0, all: 2, recent: 3 }, { bucket: 1, all: 2, recent: 2 },
      { bucket: 2, all: 1, recent: 0 }, { bucket: 6, all: 1, recent: 1 },
    ]);
    assert.deepEqual(summary.recentZeroGroups, { neverOrdered: 2, previouslyOrdered: 1 });
    assert.equal(summary.months.length, 6);
    assert.equal(summary.months[0].eligibleMembers, 0);
    assert.equal(summary.months[1].eligibleMembers, 1);
    assert.equal(summary.months[1].orderingMembers, 1);
    assert.equal(summary.months.at(-1).eligibleMembers, 6);
    assert.ok(summary.months.every(month => month.orderingMembers <= month.eligibleMembers));
    assert.deepEqual((await call('all', 0)).members.map(m => m.name), ['Member 1', 'Member 5']);
    const never = await call('30days', -1);
    const previous = await call('30days', -2);
    assert.deepEqual(never.members.map(m => [m.name, m.lastOrderOn]), [['Member 1', null], ['Member 5', null]]);
    const { date: priorDate } = (await db.query('select (current_date - 40)::text as date')).rows[0];
    assert.deepEqual(previous.members.map(m => [m.name, m.orderCount, m.lastOrderOn]), [['Member 8', 0, priorDate]]);
    assert.equal((await call('30days', 0)).total, never.total + previous.total);
    assert.deepEqual((await call('30days', 1)).members.map(m => [m.name, m.orderCount]), [['Member 2', 1], ['Member 3', 1]]);
    assert.equal((await call('all', 2)).members[0].lastOrderOn, summary.recentStartsOn);
    const frequent = (await call('all', 6)).members[0];
    assert.equal(frequent.orderCount, 6);
    assert.equal(frequent.lastOrderOn, summary.asOf);
    assert.deepEqual(await call('30days', 2), { total: 0, pageSize: 25, members: [] });
    assert.ok(!JSON.stringify(summary).includes('Member 1'));

    await db.exec(`reset role;
      insert into public.profiles select fixture_id(n), ('Member ' || n), 'pro' from generate_series(10,35) n;
      select fixture_role(n,'consumer','pro',current_date) from generate_series(10,35) n;
      set role authenticated;`);
    const first = await call('all', 0);
    const second = await call('all', 0, 2);
    assert.equal(first.total, 28);
    assert.equal(first.members.length, 25);
    assert.equal(second.members.length, 3);
    assert.equal(new Set([...first.members, ...second.members].map(m => m.id)).size, 28);
  } finally {
    await db.close();
  }
});
