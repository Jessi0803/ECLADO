const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

test('manual credit queues once and only falls back from a definite LINE failure', {
  skip: !process.env.PGLITE_MODULE,
}, async () => {
  const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
  const db = new PGlite();
  const member = randomUUID();
  const admin = randomUUID();
  const item = async (sql, args) => (await db.query(sql, args)).rows[0];
  const claim = async () => (await item("select public.claim_shopping_credit_notification(true,'sender@example.test') as job")).job;
  const complete = async (job, result) => (await item('select public.complete_shopping_credit_notification($1,$2,$3) as ok',
    [job.id, job.lease_token, result])).ok;
  const ready = () => db.exec("update public.shopping_credit_notifications set next_attempt_at = now() where status in ('retry','sending')");
  const count = async () => (await item('select count(*)::int as count from public.shopping_credit_notifications')).count;
  const adjust = async (amount, key, expiry = null, direction = 'grant') => (await item(`select public.adjust_member_shopping_credit(
    $1,$2,$3,'other','內部備註',$4,$5) as result`, [member, direction, amount, key, expiry])).result;

  try {
    await db.exec(`create role anon; create role authenticated; create role service_role;
      create schema auth;
      create function auth.uid() returns uuid language sql stable as $$ select '${admin}'::uuid $$;
      create function auth.jwt() returns jsonb language sql stable as $$ select '{}'::jsonb $$;
      create function public.has_backoffice_permission(text) returns boolean language sql stable as $$ select true $$;
      create table public.admin_users (user_id uuid primary key, role text, active boolean);
      create table public.backoffice_role_permissions (role text, permission text, primary key (role, permission));
      create table public.profiles (id uuid primary key, line_user_id text, email text);
      create table public.course_orders (id uuid primary key, course_name text);`);
    await db.query('insert into public.profiles values ($1,$2,$3)', [member, 'mock-line', 'member@example.test']);
    for (const file of ['supabase-shopping-credit-foundation.sql', 'supabase-shopping-credit-expiration.sql']) {
      await db.exec(readFileSync(resolve(__dirname, '../..', file), 'utf8'));
    }
    await adjust(500, randomUUID());
    await db.exec(readFileSync(resolve(__dirname, '../../supabase-shopping-credit-notifications.sql'), 'utf8'));
    assert.equal(await count(), 0);
    await db.exec('set role authenticated');
    await assert.rejects(claim(), { code: '42501' });
    await db.exec('reset role; set role service_role');
    await assert.rejects(count(), { code: '42501' });
    await db.exec('reset role');

    const { expiry } = await item("select (public.shopping_credit_taipei_date(now()) + 30)::text as expiry");
    const request = randomUUID();
    await adjust(1000, request, expiry);
    assert.equal((await adjust(1000, request, expiry)).already_processed, true);
    assert.equal(await count(), 1);
    const line = await claim();
    assert.equal(line.channel, 'line');
    assert.equal(line.target, 'mock-line');
    assert.deepEqual(line.payload, { kind: 'shopping_credit', template_version: 1, source: 'manual', amount: 1000,
      available_balance: 1500, expires_on: expiry, course_name: null, order_id: null });
    assert.equal(await claim(), null);
    assert.equal(await complete(line, 'line_rejected'), true);
    await ready();
    const email = await claim();
    assert.equal(email.channel, 'email');
    assert.equal(email.target, 'member@example.test');
    assert.equal(await complete(line, 'accepted'), false);
    assert.equal(await complete(email, 'accepted'), true);
    assert.equal(await claim(), null);

    await adjust(200, randomUUID());
    const uncertain = await claim();
    assert.equal(await complete(uncertain, 'ambiguous'), true);
    await adjust(100, randomUUID(), null, 'debit');
    assert.equal(await count(), 2);
    await ready();
    const retry = await claim();
    assert.equal(retry.channel, 'line');
    assert.equal(retry.key, uncertain.key);
    assert.deepEqual(retry.payload, uncertain.payload);
    assert.equal(await complete(retry, 'accepted'), true);

    await db.query('update public.profiles set line_user_id = null where id = $1', [member]);
    await adjust(200, randomUUID());
    const unbound = await claim();
    assert.equal(unbound.channel, 'email');
    assert.equal(unbound.payload.available_balance, 1800);
    assert.equal(await complete(unbound, 'accepted'), true);

    await db.query("update public.profiles set email = 'line.synthetic@ecladotaiwan.com' where id = $1", [member]);
    await adjust(200, randomUUID());
    assert.equal(await claim(), null);
    assert.deepEqual(await item("select status,result from public.shopping_credit_notifications where result = 'no_channel'"),
      { status: 'failed', result: 'no_channel' });
  } finally {
    await db.close();
  }
});
