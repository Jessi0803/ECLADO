const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { randomUUID } = require('node:crypto');

test('award entry accepts future dates without a number and preserves legacy evidence and submission checks',
  { skip:!process.env.PGLITE_MODULE }, async () => {
    const { PGlite } = require(process.env.PGLITE_MODULE);
    const db = new PGlite();
    const readSql = name => readFileSync(join(__dirname, '../../', name), 'utf8');
    const base = readSql('supabase-professional-renewals.sql');
    const member = randomUUID();
    try {
      await db.exec(`
        create role anon;
        create role authenticated;
        create schema auth;
        create schema storage;
        create function auth.uid() returns uuid language sql stable as
          $$ select nullif(current_setting('test.member_id', true), '')::uuid $$;
        create table auth.users (id uuid primary key);
        create table public.profiles (id uuid primary key);
        create table public.professional_memberships (
          id uuid primary key, user_id uuid, role text, started_on date, ended_on date
        );
        create table storage.objects (bucket_id text, name text);
      `);
      for (const table of ['professional_award_evidence', 'professional_evidence_entry_windows']) {
        const start = base.indexOf(`create table if not exists public.${table} (`);
        const end = base.indexOf('\n);', start) + 3;
        await db.exec(base.slice(start, end));
      }
      await db.query('insert into auth.users values ($1)', [member]);
      await db.query('insert into public.profiles values ($1)', [member]);
      await db.query("insert into public.professional_memberships values ($1, $2, 'instructor', '2020-01-01', null)", [randomUUID(), member]);
      await db.query("select set_config('test.member_id', $1, false)", [member]);
      const [{ year, today }] = (await db.query(`
        select extract(year from now() at time zone 'Asia/Taipei')::integer as year,
          (now() at time zone 'Asia/Taipei')::date::text as today
      `)).rows;
      const future = `${year + 1}-01-21`;
      const past = `${year - 1}-10-01`;

      async function prepareUpload(id = randomUUID()) {
        const path = `${member}/${id}/award.jpg`;
        await db.query("insert into storage.objects values ('professional-renewal-evidence', $1)", [path]);
        return { id, path };
      }

      async function save(path, date, { id = null, name = '測試學員', consent = true, number } = {}) {
        const parameters = [id, name, date, path, 'award.jpg', 'image/jpeg', 1024, consent];
        const sql = number === undefined
          ? 'select public.save_professional_award_evidence($1,$2,$3,$4,$5,$6,$7,$8) as award'
          : 'select public.save_professional_award_evidence($1,$2,$3,$9,$4,$5,$6,$7,$8) as award';
        if (number !== undefined) parameters.push(number);
        return (await db.query(sql, parameters)).rows[0].award;
      }

      await db.exec(readSql('supabase-professional-renewals-evidence-fix.sql'));
      const legacy = await prepareUpload();
      await save(legacy.path, today, { number:'TEST-001' });
      const migration = readSql('supabase-professional-renewals-award-entry.sql');
      await db.exec(migration);
      await db.exec(migration);
      const first = await prepareUpload();
      const second = await prepareUpload();
      await db.exec('set role anon');
      await assert.rejects(save(first.path, future), { code:'42501' });
      await db.exec('reset role; set role authenticated');
      for (const { id, path } of [first, second]) {
        const saved = await save(path, future);
        assert.equal(saved.id, id);
        assert.equal(saved.completed_on, future);
        assert.equal(saved.assessment_year, year + 1);
        assert.equal(saved.status, 'pending');
        assert.equal(saved.award_number, null);
        assert.equal(saved.award_number_key, null);
      }
      assert.equal((await save(legacy.path, today, { id:legacy.id })).award_number, 'TEST-001');
      await db.exec('reset role');
      const late = await prepareUpload();
      await db.exec('set role authenticated');
      await assert.rejects(save(late.path, null), /Student name and completion date are required/);
      await assert.rejects(save(late.path, today, { name:' ' }), /Student name and completion date are required/);
      await assert.rejects(save(late.path, today, { consent:false }), /Privacy acknowledgement is required/);
      await assert.rejects(save(late.path, today, { number:' test-001 ' }), { code:'23505' });
      await assert.rejects(save(late.path, past), /Evidence entry for this year is closed/);
      await db.exec('reset role');
      await db.query(`
        insert into public.professional_evidence_entry_windows (user_id, assessment_year, opened_until, reason, created_by)
        values ($1, $2, now() + interval '1 day', 'test entry window', $1)
      `, [member, year - 1]);
      await db.exec('set role authenticated');
      assert.equal((await save(late.path, past)).assessment_year, year - 1);
    } finally {
      await db.close();
    }
  });
