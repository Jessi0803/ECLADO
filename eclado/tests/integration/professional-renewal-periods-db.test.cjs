const assert = require('node:assert/strict');
const { test } = require('node:test');
const { randomUUID } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = name => readFileSync(join(__dirname, '../..', name), 'utf8');
const base = read('supabase-professional-renewals.sql');
const migration = read('supabase-professional-renewal-periods.sql');
const exceptionMigration = read('supabase-professional-renewal-exceptions.sql');
const teacher = randomUUID();
const hold = randomUUID();
const distributor = randomUUID();
const admin = randomUUID();
const applicationId = randomUUID();
const distributorAppId = randomUUID();
const teacherMembership = randomUUID();
const historicalMembership = randomUUID();
const holdMembership = randomUUID();
const distributorMembership = randomUUID();
const submittedAt = '2026-12-17T08:30:00+00:00';
const statusDates = [
  ['2026-10-01', 'approved'],
  ['2026-12-31', 'pending'],
  ['2027-01-01', 'pending'],
  ['2027-04-15', 'pending'],
  ['2027-09-30', 'pending'],
  ['2027-10-01', 'approved'],
  ['2026-09-30', 'approved'],
];

async function seed(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema storage;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('fixture.actor', true), '')::uuid $$;
    create function auth.role() returns text language sql stable as
      $$ select coalesce(nullif(current_setting('fixture.jwt_role', true), ''), current_user::text) $$;
    create table auth.users (id uuid primary key);
    create table public.profiles (id uuid primary key, role text, name text, email text, created_at timestamptz default now());
    create table public.professional_memberships (
      id uuid primary key default gen_random_uuid(), user_id uuid, role text, started_on date, ended_on date,
      distributor_plan text, change_reason text, created_by uuid, created_at timestamptz default now()
    );
    create unique index one_open_membership on public.professional_memberships(user_id) where ended_on is null;
    create table public.professional_sales_adjustments (membership_id uuid, quarter_start date, amount numeric, note text);
    create table public.orders (
      user_id uuid, status text, paid_at timestamptz, subtotal numeric, discount numeric, total numeric,
      items jsonb, pricing_snapshot jsonb, id uuid default gen_random_uuid()
    );
    create table storage.buckets (id text primary key, name text, public boolean, file_size_limit int, allowed_mime_types text[]);
    create table storage.objects (bucket_id text, name text);
    create function storage.foldername(text) returns text[] language sql immutable as $$ select string_to_array($1,'/') $$;
    create function public.set_updated_at() returns trigger language plpgsql as
      $$ begin new.updated_at := now(); return new; end $$;
    create function public.has_backoffice_permission(text) returns boolean language sql stable as
      $$ select auth.uid() = '${admin}'::uuid and $1 in ('members.read','members.write') $$;
    create function public.record_professional_sales_audit(text,text,text,jsonb,jsonb)
      returns void language plpgsql as $$ begin return; end $$;
    insert into auth.users values ('${teacher}'), ('${hold}'), ('${distributor}'), ('${admin}');
    insert into public.profiles(id,role,name) values
      ('${teacher}','instructor','測試師資'), ('${hold}','instructor','測試人工保留師資'),
      ('${distributor}','distributor','測試經銷'), ('${admin}','admin','測試管理員');
    insert into public.professional_memberships(id,user_id,role,started_on,distributor_plan) values
      ('${teacherMembership}','${teacher}','instructor','2026-10-05',null),
      ('${holdMembership}','${hold}','instructor','2026-09-22',null),
      ('${distributorMembership}','${distributor}','distributor','2026-08-01','mixed');
    insert into public.professional_memberships(id,user_id,role,started_on,ended_on)
      values ('${historicalMembership}','${teacher}','distributor','2026-09-19','2026-09-22');
  `);
  const sales = read('supabase-member-quarterly-sales.sql');
  const first = sales.indexOf('create or replace function public.order_net_merchandise_amount(');
  await db.exec(sales.slice(first, sales.indexOf('\n$$;', first) + 4));
  function readFunction(source, name) {
    const start = source.indexOf('create or replace function public.' + name + '(');
    return source.slice(start, source.indexOf('\n$$;', start) + 4);
  }
  await db.exec(readFunction(read('supabase-professional-sales-calendar-quarters.sql'), 'get_professional_sales_payload'));
  await db.exec(readFunction(sales, 'get_my_professional_sales'));
  await db.exec(readFunction(sales, 'get_admin_professional_sales'));
  await db.exec('revoke all on function public.get_my_professional_sales(), public.get_admin_professional_sales() from public, anon; grant execute on function public.get_my_professional_sales(), public.get_admin_professional_sales() to authenticated');
  await db.exec(base);
  await db.exec(read('supabase-professional-renewals-manual-processing.sql'));
  await db.exec(read('supabase-professional-renewals-submit-fix.sql'));
  await db.exec(read('supabase-professional-renewals-award-entry.sql'));
  await db.query(`
    insert into public.professional_renewal_applications (id,user_id,membership_id,assessment_year,renewal_year,role,submitted_at)
    values ($1,$2,$3,2026,2027,'instructor',$4), ($5,$6,$7,2026,2027,'distributor',$4)
  `, [applicationId, teacher, teacherMembership, submittedAt, distributorAppId, distributor, distributorMembership]);
  for (const [completed, status] of statusDates) {
    await db.query(`
      insert into public.professional_award_evidence
        (user_id,membership_id,assessment_year,student_name,completed_on,storage_path,original_name,mime_type,file_size,
         consent_acknowledged_at,status)
      values ($1,$2,extract(year from $3::date),'學員 '||$3,$3,$3||'/award.jpg','award.jpg','image/jpeg',100,now(),$4)
    `, [teacher, teacherMembership, completed, status]);
  }
  await db.query(`
    insert into public.orders (user_id, status, paid_at, subtotal, discount, total, items, pricing_snapshot) values
      ($1,'paid','2026-10-04T15:59:59Z',90000,0,90000,'[]','{}'),
      ($1,'paid','2026-10-04T16:00:00Z',1200,0,1200,'[]','{}'),
      ($2,'paid','2026-12-26T16:00:00Z',200,0,200,'[]','{}'),
      ($2,'paid','2026-12-28T15:59:59Z',5000,0,5000,'[]','{}'),
      ($2,'paid','2026-12-28T16:00:00Z',90000,0,90000,'[]','{}'),
      ($3,'paid','2026-11-10T00:00:00Z',35000,0,35000,'[]','{}'),
      ($3,'paid','2027-02-10T00:00:00Z',35000,0,35000,'[]','{}'),
      ($3,'paid','2027-05-10T00:00:00Z',35000,0,35000,'[]','{}'),
      ($3,'paid','2027-08-10T00:00:00Z',35000,0,35000,'[]','{}')
  `, [teacher, hold, distributor]);
  await db.query(`insert into public.professional_sales_adjustments (membership_id, quarter_start, amount)
    values ($1, '2026-10-01', 1000), ($2, '2026-07-01', 100000)`, [holdMembership, historicalMembership]);
}

test('period cutover preserves submitted applications, matches cross-year awards and keeps the exception role',
  { skip:!process.env.PGLITE_MODULE, timeout:60000 }, async () => {
    const { PGlite } = require(process.env.PGLITE_MODULE);
    const db = new PGlite();
    const get = async (sql, values = []) => (await db.query(sql, values)).rows[0].value;
    const actor = id => db.query("select set_config('fixture.actor', $1, false)", [id || '']);
    const today = date => db.query("select set_config('fixture.today', $1, false)", [date]);
    const myRenewal = () => get('select public.get_my_professional_renewal() as value');
    const roster = async () => (await get('select public.get_admin_professional_renewal_roster(2027) as value')).rows;
    try {
      await seed(db);
      await assert.rejects(db.exec(migration), /verified instructor before cutover/);
      await db.exec('rollback');
      await db.query("select set_config('app.professional_renewal_hold_member_id', $1, false)", [hold]);
      await db.exec(migration);
      await db.exec(migration);
      await db.exec(exceptionMigration);
      await db.exec(`create or replace function public.professional_renewal_today() returns date language sql stable
        set search_path = '' as $$ select current_setting('fixture.today')::date $$;`);
      await today('2026-12-30');
      await actor(teacher);
      await db.exec('set role authenticated');
      await assert.rejects(roster(), { code:'42501' });
      await assert.rejects(get('select public.professional_renewal_period_evidence($1,$2,$3) as value', [teacher,'2026-10-01','2027-10-01']), { code:'42501' });
      const member = await myRenewal();
      assert.equal(member.period.period_start, '2026-10-01');
      assert.equal(member.period.period_end_exclusive, '2027-10-01');
      assert.equal(member.period.application_open_on, '2027-07-01');
      assert.equal(member.application_window_open, false);
      assert.equal(member.current_application.id, applicationId);
      assert.equal(Date.parse(member.current_application.submitted_at), Date.parse(submittedAt));
      const pending2027 = member.current_evidence.filter(award => award.completed_on.startsWith('2027'));
      assert.deepEqual(pending2027.map(award => award.completed_on), ['2027-09-30','2027-04-15','2027-01-01']);
      assert.ok(pending2027.every(award => award.status === 'pending'));
      assert.equal(member.current_assessment.student_provisional_count, 5);
      assert.equal(member.current_assessment.student_approved_count, 1);
      assert.equal(member.current_assessment.annual_sales_amount, 1200);
      const memberPurchases = await get('select public.get_my_professional_sales() as value');
      assert.deepEqual(memberPurchases.renewal_purchase.segments, member.current_assessment.quarters);
      assert.equal(memberPurchases.quarters.find(quarter=>quarter.quarter_start === '2026-07-01').offline_sales_amount, 100000);
      assert.equal(memberPurchases.renewal_purchase.segments[0].offline_sales_amount, 0);
      assert.equal(member.current_assessment.quarters[0].period_start, '2026-10-05');
      assert.equal(member.current_assessment.quarters[0].period_end_exclusive, '2026-12-31');
      await assert.rejects(get("select public.review_professional_award_evidence($1,'approved',null) as value", [pending2027[0].id]), { code:'42501' });

      await actor(admin);
      const adminRows = await roster();
      const teacherRow = adminRows.find(row => row.user_id === teacher);
      const adminPurchases = await get(`select item as value from jsonb_array_elements(public.get_admin_professional_sales()) item
        where item ->> 'member_id' = $1`, [teacher]);
      assert.deepEqual(adminPurchases.renewal_purchase.segments, teacherRow.assessment.quarters);
      assert.equal(teacherRow.can_finalize, false);
      assert.equal(teacherRow.b_approved_count, 1);
      assert.deepEqual(teacherRow.evidence.map(award => award.completed_on), ['2026-10-01','2026-12-31','2027-01-01','2027-04-15','2027-09-30']);
      const holdRow = adminRows.find(row => row.user_id === hold);
      assert.equal(holdRow.status, 'manual_review');
      assert.equal(holdRow.can_downgrade, false);
      assert.equal(holdRow.paused_purchase_notice_segment_start, '2026-09-27');
      assert.equal(holdRow.period_start, '2025-12-27');
      assert.equal(holdRow.period_end_exclusive, '2026-12-29');
      assert.equal(holdRow.assessment.annual_sales_amount, 5200);
      assert.equal(holdRow.assessment.unallocated_offline_amount, 1000);
      assert.equal(holdRow.assessment.annual_threshold, 120000);
      assert.deepEqual(holdRow.assessment.quarters.map(segment=>[segment.period_start,segment.period_end_exclusive]), [
        ['2025-12-27','2026-03-27'], ['2026-03-27','2026-06-27'], ['2026-06-27','2026-09-27'], ['2026-09-27','2026-12-29'],
      ]);
      const fourth = holdRow.assessment.quarters[3];
      assert.equal(fourth.effective_days, 93);
      assert.equal(fourth.threshold_effective_days, 91);
      assert.equal(fourth.threshold_amount, 30000);
      assert.equal(fourth.order_count, 2);
      assert.equal(fourth.online_sales_amount, 5200);
      await assert.rejects(get("select public.finalize_professional_renewal_application($1) as value", [applicationId]), /not ready/);

      for (const [index, award] of pending2027.entries()) {
        await get("select public.review_professional_award_evidence($1,'approved',null) as value", [award.id]);
        const updated = (await roster()).find(row => row.user_id === teacher);
        assert.equal(updated.b_approved_count, index + 2);
      }
      await actor(teacher);
      assert.equal((await myRenewal()).current_assessment.student_approved_count, 4);
      await actor(hold);
      const heldMember = await myRenewal();
      assert.equal(heldMember.period.manual_review, true);
      await assert.rejects(get('select public.submit_professional_renewal_application() as value'), /closed/);
      await actor(admin);
      await today('2026-12-28');
      assert.equal((await get('select public.prepare_due_professional_renewal_notices() as value')).inserted_count, 0);
      await today('2026-12-29');
      assert.equal((await get('select public.prepare_due_professional_renewal_notices() as value')).inserted_count, 0);
      await today('2027-01-01');
      assert.equal((await roster()).find(row => row.user_id === teacher).can_finalize, false);
      await db.exec('reset role');
      const upload = randomUUID();
      const uploadPath = teacher + '/' + upload + '/award.jpg';
      await db.query("insert into storage.objects values ('professional-renewal-evidence',$1)", [uploadPath]);
      await db.exec('set role authenticated');
      const uploadEvidence = () => get(
        "select public.save_professional_award_evidence(null,'跨年補件','2026-12-20',$1,'award.jpg','image/jpeg',100,true) as value",
        [uploadPath]
      );
      await actor(teacher);
      assert.equal((await uploadEvidence()).completed_on, '2026-12-20');
      await actor(admin);
      const prepared = await get("select public.prepare_professional_quarterly_notices('2026-10-01') as value");
      assert.equal(prepared.inserted_count, 2);
      assert.equal((await get("select public.prepare_professional_quarterly_notices('2026-10-01') as value")).inserted_count, 0);
      await assert.rejects(get("select public.create_professional_quarterly_notice_correction($1,'2026-09-27','日期核對') as value", [hold]), /自動採購通知已暫停/);

      await db.exec('reset role');
      assert.equal(await get('select count(*)::int as value from public.professional_quarterly_notices where user_id=$1', [hold]), 0);
      const heldNotice = randomUUID();
      const heldRetry = randomUUID();
      assert.equal(await get("select public.professional_purchase_notice_paused($1,'2026-06-27') as value", [hold]), false);
      assert.equal(await get("select public.professional_purchase_notice_paused($1,'2026-09-27') as value", [hold]), true);
      await db.query(`insert into public.professional_quarterly_notices(id,user_id,quarter_start,status,attempt_count,snapshot)
        values ($1,$3,'2026-09-27','pending',0,'{}'), ($2,$3,'2026-10-01','failed',1,'{}')`, [heldNotice,heldRetry,hold]);
      await db.query("select set_config('fixture.jwt_role', 'service_role', false)");
      await db.exec('set role service_role');
      const claimed = await get('select jsonb_agg(to_jsonb(notice)) as value from public.claim_professional_quarterly_notices(100) notice');
      assert.deepEqual(claimed.map(notice=>notice.user_id).sort(), [teacher,distributor].sort());
      for (const notice of claimed) {
        assert.equal(notice.quarter_start,'2026-10-01');
        assert.equal(notice.snapshot.notice_quarter.period_end_exclusive,'2027-01-01');
        assert.equal(notice.status,'sending');
      }
      assert.equal(await get('select count(*)::integer as value from public.claim_professional_quarterly_notices(100)'), 0);
      await db.exec('reset role');
      assert.equal(await get('select status as value from public.professional_quarterly_notices where id=$1', [heldNotice]), 'pending');
      assert.equal(await get('select attempt_count as value from public.professional_quarterly_notices where id=$1', [heldRetry]), 1);
      await db.query("select set_config('fixture.jwt_role', '', false)");
      await db.exec('set role authenticated');

      await today('2027-10-01');
      await actor(teacher);
      await assert.rejects(uploadEvidence(), /renewal period is closed/);
      await actor(admin);
      const supplementalWindow = await get("select public.open_professional_period_evidence_window($1,2027,now()+interval '1 day','補件') as value", [teacher]);
      assert.equal(supplementalWindow.period_start, '2026-10-01');
      assert.equal(supplementalWindow.period_end_exclusive, '2027-10-01');
      await assert.rejects(get("select public.downgrade_professional_renewal_nonapplicant($1,2027,'人工保留') as value", [hold]), /not eligible/);
      await get("select public.finalize_professional_renewal_application($1) as value", [applicationId]);
      await assert.rejects(get("select public.review_professional_renewal_application($1,'approved','核對後') as value", [applicationId]), /Neither renewal condition/);
      await get("select public.finalize_professional_renewal_application($1) as value", [distributorAppId]);
      const reviewed = await get("select public.review_professional_renewal_application($1,'approved','核對後') as value", [distributorAppId]);
      assert.equal(reviewed.status, 'approved');

      await db.exec('reset role');
      assert.equal(await get('select role as value from public.profiles where id=$1', [hold]), 'instructor');
      assert.equal(await get('select started_on::text as value from public.professional_memberships where id=$1', [holdMembership]), '2026-09-22');
      assert.equal(await get('select ended_on as value from public.professional_memberships where id=$1', [holdMembership]), null);
      assert.equal(await get('select distributor_plan as value from public.professional_memberships where user_id=$1 and ended_on is null', [distributor]), 'mixed');
      assert.equal(await get('select started_on::text as value from public.professional_memberships where user_id=$1 and ended_on is null', [distributor]), '2027-10-01');
    } finally {
      await db.close();
    }
  });

test('an authorized exception starts a custom cycle without releasing the paused notice',
  { skip:!process.env.PGLITE_MODULE, timeout:60000 }, async () => {
    const { PGlite } = require(process.env.PGLITE_MODULE);
    const db = new PGlite();
    const get = async (sql, values = []) => (await db.query(sql, values)).rows[0].value;
    const actor = id => db.query("select set_config('fixture.actor', $1, false)", [id]);
    const today = date => db.query("select set_config('fixture.today', $1, false)", [date]);
    const approve = (member = hold, reason = '經主管評估同意例外續約', start = '2027-01-03', end = '2027-12-28') => get(
      'select public.approve_professional_renewal_exception($1,2027,$2,$3,$4) as value', [member, reason, start, end]);
    const roster = async year => (await get('select public.get_admin_professional_renewal_roster($1) as value', [year])).rows;
    try {
      await seed(db);
      await db.query("select set_config('app.professional_renewal_hold_member_id', $1, false)", [hold]);
      await db.exec(migration);
      await db.exec(exceptionMigration);
      await db.exec(exceptionMigration);
      await db.exec(`create or replace function public.professional_renewal_today() returns date language sql stable
        set search_path = '' as $$ select current_setting('fixture.today')::date $$;`);
      await today('2026-12-28');
      await actor(admin);
      await db.exec('set role authenticated');
      assert.equal((await roster(2027)).find(row => row.user_id === hold).can_approve_exception, false);
      await assert.rejects(approve(), /已到期/);
      await today('2026-12-30');
      await actor(teacher);
      await assert.rejects(approve(), { code:'42501' });
      await actor(admin);
      assert.equal((await roster(2027)).find(row => row.user_id === hold).can_approve_exception, true);
      await assert.rejects(approve(teacher), /找不到待人工/);
      await assert.rejects(approve(hold, ' '), /核准理由/);
      await assert.rejects(approve(hold, '日期錯誤', '2026-12-28'), /本期結束之後/);
      await assert.rejects(approve(hold, '日期錯誤', '2027-01-03', '2027-01-02'), /有效的下一輪起迄日/);
      assert.deepEqual(await approve(), { changed:true, status:'exception_approved' });
      assert.equal((await approve()).changed, false);
      await assert.rejects(approve(hold, '不同理由'), /此期已核准/);
      const historical = (await roster(2027)).find(row => row.user_id === hold);
      assert.equal(historical.status, 'exception_approved');
      assert.equal(historical.can_approve_exception, false);
      assert.equal(historical.submitted_at, null);
      assert.equal(historical.decision_reason, '經主管評估同意例外續約');
      assert.equal(historical.assessment.a_qualified, false);
      assert.equal(historical.assessment.quarters[3].threshold_amount, 30000);
      assert.equal(historical.paused_purchase_notice_segment_start, '2026-09-27');
      assert.deepEqual(historical.next_period, {
        renewal_year:2028, period_start:'2027-01-03', period_end_exclusive:'2027-12-29',
      });
      assert.equal((await roster(2028)).find(row => row.user_id === hold).period_start, '2027-01-03');

      await actor(hold);
      const myRenewal = () => get('select public.get_my_professional_renewal() as value');
      const currentSales = () => get('select public.get_my_professional_sales() as value');
      assert.equal((await myRenewal()).period.manual_review, false);
      assert.equal((await myRenewal()).period.period_start, '2027-01-03');
      assert.equal((await currentSales()).renewal_purchase.period_start, '2027-01-03');
      assert.equal((await myRenewal()).application_window_open, false);
      await today('2027-09-29');
      assert.equal((await myRenewal()).application_window_open, true);
      await today('2027-12-29');
      assert.equal((await myRenewal()).period.period_start, '2027-12-29');
      assert.equal((await myRenewal()).period.period_end_exclusive, '2028-12-29');

      await actor(admin);
      await today('2027-01-01');
      assert.equal((await get('select public.prepare_due_professional_renewal_notices() as value')).inserted_count, 2);
      await today('2027-04-03');
      assert.equal((await get('select public.prepare_due_professional_renewal_notices() as value')).inserted_count, 3);
      await assert.rejects(get("select public.create_professional_quarterly_notice_correction($1,'2026-09-27','請重送') as value", [hold]), /自動採購通知已暫停/);
      await db.exec('reset role');
      assert.equal(await get('select role as value from public.profiles where id=$1', [hold]), 'instructor');
      assert.equal(await get('select ended_on as value from public.professional_memberships where id=$1', [holdMembership]), null);
      assert.equal(await get('select count(*)::int as value from public.professional_renewal_applications where user_id=$1', [hold]), 0);
      assert.equal(await get('select exception_approved_by as value from public.professional_renewal_period_overrides where user_id=$1 and renewal_year=2027', [hold]), admin);
      assert.equal(await get('select quarter_start::text as value from public.professional_quarterly_notices where user_id=$1', [hold]), '2027-01-03');
      await db.query(`insert into public.professional_quarterly_notices(user_id, quarter_start, status, snapshot)
        values ($1,'2026-09-27','pending','{}'), ($1,'2026-10-01','failed','{}')`, [hold]);
      await db.query("select set_config('fixture.jwt_role', 'service_role', false)");
      await db.exec('set role service_role');
      assert.deepEqual(await get('select jsonb_agg(quarter_start) as value from public.claim_professional_quarterly_notices(100) where user_id=$1', [hold]), ['2027-01-03']);
    } finally {
      await db.close();
    }
  });

if (process.env.ECLADO_RENEWAL_REPLAY_FILE) {
  test('replays the five anonymized in-period awards, including all three 2027 rows', { timeout:60000 }, async () => {
    const { PGlite } = require(process.env.PGLITE_MODULE);
    const db = new PGlite();
    const personIds = new Map();
    const membershipIds = new Map();
    const evidenceIds = new Map();
    const records = JSON.parse(readFileSync(process.env.ECLADO_RENEWAL_REPLAY_FILE, 'utf8'));
    const get = async (sql, values = []) => (await db.query(sql, values)).rows[0].value;
    const actor = id => db.query("select set_config('fixture.actor', $1, false)", [id]);
    const counts = async () => {
      const roster = await get('select public.get_admin_professional_renewal_roster(2027) as value');
      return roster.rows.filter(row => Array.from(personIds.values()).includes(row.user_id));
    };
    try {
      await seed(db);
      await db.query("select set_config('app.professional_renewal_hold_member_id', $1, false)", [hold]);
      await db.exec(migration);
      await db.exec("create or replace function public.professional_renewal_today() returns date language sql stable as $$ select date '2026-12-30' $$;");
      for (const record of records) {
        if (!personIds.has(record.member)) {
          const person = randomUUID();
          personIds.set(record.member, person);
          await db.query('insert into public.profiles (id,role,name) values ($1,$2,$3)', [person,record.membership.role,'測試會員 ' + record.member]);
        }
        const person = personIds.get(record.member);
        const membershipKey = JSON.stringify([record.member, record.membership]);
        if (!membershipIds.has(membershipKey)) {
          const membership = randomUUID();
          membershipIds.set(membershipKey, membership);
          await db.query('insert into public.professional_memberships (id,user_id,role,started_on,ended_on) values ($1,$2,$3,$4,$5)',
            [membership,person,record.membership.role,record.membership.started_on,record.membership.ended_on]);
        }
        const id = randomUUID();
        evidenceIds.set(record, id);
        await db.query(`insert into public.professional_award_evidence
          (id,user_id,membership_id,assessment_year,student_name,completed_on,storage_path,original_name,mime_type,file_size,
          consent_acknowledged_at,status) values ($1,$2,$3,$4,$5,$6,$7,'fixture.jpg','image/jpeg',100,now(),$8)`,
          [id,person,membershipIds.get(membershipKey),record.assessment_year,'測試學員 ' + record.student,record.completed_on,id + '/fixture.jpg',record.status]);
      }
      await actor(admin);
      const before = await counts();
      const from2027 = records.filter(record => record.completed_on.startsWith('2027'));
      assert.equal(from2027.length, 3);
      assert.equal(before.reduce((sum, row) => sum + row.evidence.length, 0), 5);
      assert.equal(before.reduce((sum, row) => sum + row.b_approved_count, 0), 1);
      for (const record of from2027) {
        const person = personIds.get(record.member);
        const id = evidenceIds.get(record);
        assert.equal(before.find(row => row.user_id === person)?.evidence.find(award => award.id === id)?.status, 'pending');
        await actor(person);
        assert.equal((await get('select public.get_my_professional_renewal() as value')).current_evidence.find(award => award.id === id)?.status, 'pending');
        await actor(admin);
      }
      const approvedStudents = new Set(records.filter(record => record.status === 'approved').map(record => record.student));
      for (const record of from2027) {
        await get("select public.review_professional_award_evidence($1,'approved',null) as value", [evidenceIds.get(record)]);
        approvedStudents.add(record.student);
        const updated = await counts();
        const row = updated.find(item => item.user_id === personIds.get(record.member));
        assert.equal(row.evidence.find(award => award.id === evidenceIds.get(record))?.status, 'approved');
        assert.equal(updated.reduce((sum, item) => sum + item.b_approved_count, 0), approvedStudents.size);
      }
      assert.equal((await counts()).reduce((sum, row) => sum + row.evidence.length, 0), 5);
    } finally {
      await db.close();
    }
  });
}
