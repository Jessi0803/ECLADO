const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { runRewardCheckoutDatabaseScenario } = require('../fixtures/instructor-reward-checkout-db.cjs');

test('bank settlement keeps historical quotes and records actual debit, optional fee and receipt once',
  { skip: !process.env.PGLITE_MODULE && !process.env.EMBEDDED_POSTGRES_MODULE, timeout: 180000 },
  () => runRewardCheckoutDatabaseScenario(async c => {
    const { db, read, one, actor, teacher, student, admin, account } = c;
    for (const migration of ['withdrawals', 'notifications', 'reconciliation', 'withdrawal-operations',
      'withdrawal-deductions', 'withdrawal-partial']) {
      await db.exec(read(`supabase-instructor-reward-${migration}.sql`));
    }
    await db.exec("insert into public.backoffice_role_permissions(role,permission) values('admin','orders.write'),('super_admin','orders.write') on conflict do nothing");
    await db.exec(c.fn('supabase-backoffice-permissions.sql', 'has_backoffice_permission').replaceAll('requested_permission', 'p'));
    await db.exec('update public.student_pricing_feature_settings set enabled=true');

    for (let i = 0; i < 8 && Number((await account())?.balance ?? 0) < 60000; i++) {
      await actor(student);
      const items = [{ product_id: 1, variant_id: 1, qty: 99 }];
      const order = await c.ordinaryCreate(items, await c.ordinaryQuote(items));
      await actor(admin);
      await db.query('select public.confirm_admin_instructor_reward_payment($1,true)', [order.order_id]);
      await c.status(order.order_id, 'delivered');
    }
    assert.ok(Number((await account()).balance) >= 60000);
    const cipher = { kid: 'test', iv: 'encrypted', tag: 'encrypted', data: 'cipher-only' };
    const bank = { bank_code: '807', bank_name: '測試銀行', branch: '隔離分行', holder: '師*', account: '******1234' };
    await db.query("select set_config('test.role','service_role',false)");
    await db.query('select public.save_reward_bank_profile($1,$2::jsonb,$3::jsonb,0)', [teacher, JSON.stringify(cipher), JSON.stringify(bank)]);
    await db.query("select set_config('test.role','authenticated',false)");

    const rpcResult = async (sql, values) => (await one(sql + ' q', values)).q;
    const quote = amount => rpcResult('select public.quote_my_reward_withdrawal($1::bigint)', [amount]);
    const request = q => rpcResult('select public.request_my_reward_withdrawal($1,$2::jsonb)', [randomUUID(), JSON.stringify(q)]);
    const manage = (id, action, version, details = {}, key = randomUUID()) =>
      rpcResult('select public.manage_reward_withdrawal($1,$2,$3,$4,$5::jsonb)', [id, key, action, version, JSON.stringify(details)]);
    const row = id => one('select * from public.instructor_reward_withdrawals where id=$1', [id]);
    const findings = async () => (await db.query("select * from public.reward_financial_checks() order by rule,source")).rows;
    const shiftedSchedule = c.fn('supabase-instructor-reward-nominal-batch-schedule.sql', 'reward_withdrawal_schedule');
    const nextBatch = months => db.exec(shiftedSchedule.replace('local_at timestamp:=p_at',
      `local_at timestamp:=(p_at+interval '${months} month')`));
    const bankResult = (ref, debit, optional = {}) => ({
      transfer_date: '2026-10-18', reference: ref, bank_debit_amount: debit, ...optional,
    });

    await actor(teacher);
    const previous = await request(await quote(1000));
    await actor(admin);
    await manage(previous.id, 'claim', 1);
    await manage(previous.id, 'paid', 2, { transfer_date: '2026-10-18', reference: 'MOCK-OLD', amount: 985 });
    const previousPaid = await row(previous.id);

    await nextBatch(1);
    await actor(teacher);
    const originalQuote = await quote(17630);
    const open = await request(originalQuote);
    await actor(admin);
    await manage(open.id, 'claim', 1);
    const before = await row(open.id);
    const baselineFindings = await findings();
    const migration = read('supabase-instructor-reward-withdrawal-bank-settlement.sql');
    await db.exec(migration);
    await db.exec(migration);
    for (const [key, value] of Object.entries(previousPaid)) assert.deepEqual((await row(previous.id))[key], value, key);
    for (const [key, value] of Object.entries(before)) assert.deepEqual((await row(open.id))[key], value, key);
    assert.equal(originalQuote.net_amount, 17615);

    const list = await rpcResult('select public.get_admin_reward_withdrawal_queue(0,$1::date)', [originalQuote.batch_date]);
    assert.equal(list.batch_summary.planned_bank_debit, 17630);
    await db.query("select set_config('test.role','service_role',false)");
    const exported = await rpcResult('select public.export_reward_withdrawal_batch($1,$2::date)', [admin, originalQuote.batch_date]);
    assert.equal(exported.planned_bank_debit, '17630');
    assert.equal(exported.rows[0].planned_bank_debit, '17630');
    assert.equal(exported.rows[0].net_amount, '17615');
    await db.query("select set_config('test.role','authenticated',false)");

    const noFee = bankResult('MOCK-ZERO', 17630, { bank_fee_amount: 0 });
    await actor(student, 'none');
    await assert.rejects(manage(open.id, 'paid', 2, noFee), error => error.code === '42501');
    await actor(admin);
    await assert.rejects(manage(open.id, 'paid', 2, bankResult('MOCK-SHORT', 17615)), error => error.code === '22023');
    await assert.rejects(manage(open.id, 'paid', 2, { ...noFee, received_amount: 17615 }), error => error.code === '22023');
    const event = randomUUID();
    const result = await manage(open.id, 'paid', 2, noFee, event);
    assert.deepEqual(await manage(open.id, 'paid', 2, noFee, event), result);
    assert.equal(result.status, 'paid');
    const closed = await row(open.id);
    assert.deepEqual([closed.bank_debit_amount, closed.bank_fee_amount, closed.transferred_amount, closed.fee_charged].map(Number),
      [17630, 0, 17630, 0]);
    assert.equal(Number(closed.net_amount), 17615);
    assert.equal(Number((await account()).withdrawal_reserved_balance), 0);
    assert.equal(Number((await one("select count(*) n from public.instructor_reward_ledger where withdrawal_id=$1 and event_type='withdraw_complete'", [open.id])).n), 1);
    const notice = await one("select payload from public.instructor_reward_notification_outbox where withdrawal_id=$1 and event_type='paid'", [open.id]);
    assert.equal(notice.payload.transferred_amount, 17630);
    assert.equal(notice.payload.bank_fee_amount, 0);
    await assert.rejects(db.query('update public.instructor_reward_withdrawals set bank_fee_amount=15 where id=$1', [open.id]),
      error => error.code === '42501');

    await nextBatch(2);
    await actor(teacher);
    const taxed = await quote(20001);
    assert.deepEqual([taxed.fee, taxed.income_tax, taxed.supplementary_premium, taxed.net_amount], [0, 2000, 422, 17579]);
    const charged = await request(taxed);
    await actor(admin);
    await manage(charged.id, 'claim', 1);
    await manage(charged.id, 'paid', 2, bankResult('MOCK-INNER', 17579, { received_amount: 17564 }));
    const chargedRow = await row(charged.id);
    assert.equal(Number(chargedRow.bank_fee_amount), 15);
    assert.equal(Number(chargedRow.transferred_amount), 17564);

    await nextBatch(3);
    await actor(teacher);
    const unspecified = await request(await quote(1000));
    await actor(admin);
    await manage(unspecified.id, 'claim', 1);
    await manage(unspecified.id, 'paid', 2, bankResult('MOCK-DEBIT', 1000));
    const unspecifiedRow = await row(unspecified.id);
    assert.equal(unspecifiedRow.transferred_amount, null);
    assert.equal(unspecifiedRow.bank_fee_amount, null);
    assert.deepEqual(await findings(), baselineFindings);
  }));
