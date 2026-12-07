const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runRewardCheckoutDatabaseScenario } = require('../fixtures/instructor-reward-checkout-db.cjs');

test('4: double wallet pricing, lifecycle and authoritative gateway contracts',{skip:!process.env.PGLITE_MODULE&&!process.env.EMBEDDED_POSTGRES_MODULE,timeout:180000},()=>runRewardCheckoutDatabaseScenario());

test('shopping credit expiry is enforced through real storefront, assisted and order lifecycle RPCs',
  {skip:!process.env.PGLITE_MODULE&&!process.env.EMBEDDED_POSTGRES_MODULE,timeout:180000},
  () => runRewardCheckoutDatabaseScenario(async ({
    db, read, fn, one, actor, teacher, admin, walletQuote, create, status, bank, base,
  }) => {
    const { randomUUID } = require('node:crypto');
    await actor(teacher);
    const legacyHold = await create(20,0,await walletQuote(20,0));
    const legacyPaid = await create(30,0,await walletQuote(30,0));
    await bank(legacyPaid.order_id);
    await status(legacyPaid.order_id,'paid');
    await actor(admin);
    for (const name of [
      'get_my_shopping_credit', 'get_member_shopping_credit',
      'prepare_member_shopping_credit_deletion', 'reconcile_member_shopping_credit',
    ]) {
      await db.exec(fn('supabase-shopping-credit-foundation.sql', name));
    }
    await db.exec(read('supabase-shopping-credit-expiration.sql'));

    const boundary = await one(`select
      public.shopping_credit_taipei_date('2027-04-30 15:59:59+00')::text as before,
      public.shopping_credit_taipei_date('2027-04-30 16:00:00+00')::text as after`);
    assert.deepEqual(boundary, { before:'2027-04-30', after:'2027-05-01' });

    // Freeze only the Taiwan-day helper in this isolated database.
    await db.exec(`
      create or replace function public.shopping_credit_taipei_date(p_at timestamptz)
      returns date language sql stable strict set search_path = '' as
      $$ select current_setting('test.credit_day')::date $$;
      set test.credit_day = '2027-04-30';
    `);
    const snapshot = async () => (await one('select public.get_my_shopping_credit() as wallet')).wallet;
    const grant = async (amount, date, request = randomUUID()) => (await one(
      "select public.adjust_member_shopping_credit($1,'grant',$2,'campaign_grant',null,$3,$4) as result",
      [teacher, amount, request, date],
    )).result;
    const remaining = async order => (await db.query(`
      select a.amount, l.expires_on::text as expiry, l.grant_entry_id
      from public.shopping_credit_order_allocations a
      join public.shopping_credit_lots l on l.id = a.lot_id where a.order_id = $1
      order by l.expires_on nulls last, l.issued_at, l.id
    `, [order.order_id])).rows.map(row => [Number(row.amount), row.expiry, row.grant_entry_id]);
    const returned = async order => (await one(`
      select event_type, available_delta::int as returned, (amount - available_delta)::int as expired
      from public.shopping_credit_ledger where order_id = $1 and event_type in ('release','refund')
    `, [order.order_id]));
    assert.ok((await remaining(legacyHold)).every(([, expiry]) => expiry === null));
    assert.ok((await remaining(legacyPaid)).every(([, expiry]) => expiry === null));
    await status(legacyHold.order_id,'cancelled');
    await status(legacyPaid.order_id,'returned');
    assert.deepEqual(await returned(legacyHold), {event_type:'release', returned:20, expired:0});
    assert.deepEqual(await returned(legacyPaid), {event_type:'refund', returned:30, expired:0});
    const previous = Number((await one(
      'select public.available_shopping_credit($1) balance', [teacher],
    )).balance);
    assert.ok(previous > 0);

    const later = await grant(90,'2027-05-31');
    const idempotencyKey = randomUUID();
    const earlyA = await grant(100,'2027-04-30',idempotencyKey);
    const earlyB = await grant(100,'2027-04-30');
    assert.equal((await grant(100,'2027-04-30',idempotencyKey)).already_processed, true);
    await assert.rejects(grant(100,'2027-05-01',idempotencyKey), /reused with different data/);
    await assert.rejects(grant(10,'2027-04-29'), /不可早於今天/);
    await assert.rejects(db.exec('set role authenticated; select public.expire_shopping_credit()'), {code:'42501'});
    await db.exec('reset role');

    await actor(teacher);
    const payday = await create(150,0,await walletQuote(150,0));
    assert.deepEqual(await remaining(payday), [
      [100, '2027-04-30', earlyA.entry_id], [50, '2027-04-30', earlyB.entry_id],
    ]);
    const cancel = await create(200,0,await walletQuote(200,0));
    assert.deepEqual(await remaining(cancel), [
      [50, '2027-04-30', earlyB.entry_id], [90, '2027-05-31', later.entry_id], [60, null, null],
    ]);
    const beforeMidnight = await snapshot();
    assert.equal(beforeMidnight.available_balance, previous - 60);
    assert.equal(beforeMidnight.lots[0].expires_on, null);

    await actor(admin);
    await grant(70,'2027-04-30');
    await db.exec("set test.credit_day = '2027-05-01'");
    await actor(teacher);
    assert.equal((await snapshot()).available_balance, previous - 60);
    await assert.rejects(walletQuote(previous - 59,0), /可用購物金不足/);

    await actor(admin);
    const assisted = {...base, customer_type:'member', member_id:teacher, shopping_credit_amount:0};
    const [assistedQuote] = (await db.query('select public.quote_assisted_order($1::text::jsonb) quote', [JSON.stringify(assisted)])).rows;
    assert.equal(Number(assistedQuote.quote.available_credit), previous - 60);
    // A new reservation cannot spend the expired balance even if the expiry
    // worker has yet to post its accounting entry.
    await assert.rejects(db.query(`
      select public.adjust_member_shopping_credit($1,'debit',$2,'wrong_account_correction',null,$3,null)
    `, [teacher, previous - 59, randomUUID()]), {code:'22003'});
    const manual = await db.query(`
      select public.adjust_member_shopping_credit($1,'debit',1,'wrong_account_correction',null,$2,null) as result
    `, [teacher, randomUUID()]);
    assert.equal(manual.rows[0].result.available_balance, previous - 61);

    await bank(payday.order_id);
    await status(payday.order_id,'paid');
    await status(payday.order_id,'returned');
    await status(payday.order_id,'returned');
    assert.deepEqual(await returned(payday), {event_type:'refund', returned:0, expired:150});
    await status(cancel.order_id,'cancelled');
    await status(cancel.order_id,'cancelled');
    assert.deepEqual(await returned(cancel), {event_type:'release', returned:150, expired:50});
    await actor(teacher);
    assert.equal((await snapshot()).available_balance, previous + 89);
    assert.deepEqual(await one(`select available_balance::int as available, reserved_balance::int as reserved
      from public.shopping_credit_accounts where user_id=$1`, [teacher]), { available:previous + 159, reserved:0 });
    await db.exec('set role service_role');
    assert.deepEqual((await one('select public.expire_shopping_credit() as result')).result, {members:1, amount:70});
    assert.deepEqual((await one('select public.expire_shopping_credit() as result')).result, {members:0, amount:0});
    await db.exec('reset role');
    await actor(admin);
    const assistedPayload = {...assisted, shopping_credit_amount:95};
    const { confirmation } = (await one('select public.quote_assisted_order($1::text::jsonb) quote',
      [JSON.stringify(assistedPayload)])).quote;
    const assistedOrder = (await one('select public.create_assisted_order($1,$2::text::jsonb) result',
      [randomUUID(), JSON.stringify({...assistedPayload, expected_quote:confirmation})])).result;
    assert.deepEqual(await remaining(assistedOrder), [[90, '2027-05-31', later.entry_id], [5, null, null]]);
    await status(assistedOrder.order_id,'cancelled');
    assert.deepEqual(await returned(assistedOrder), {event_type:'release', returned:95, expired:0});

    if (db.connect) {
      await actor(teacher);
      const amount = previous + 89;
      const quote = await walletQuote(amount,0);
      const clients = await Promise.all([db.connect(), db.connect()]);
      for (const client of clients) {
        await client.query(`select set_config('test.uid',$1,false),set_config('test.credit_day','2027-05-01',false)`, [teacher]);
      }
      const contenders = await Promise.allSettled(clients.map(client => client.query(`
        select public.create_order_with_wallets($1::jsonb,'老師','隔離地址','0900000000','teacher@example.test',
          '','card','delivery','','personal',null,null,$2::bigint,0,$3::jsonb) as result
      `, [JSON.stringify([{product_id:1,variant_id:1,qty:10}]), amount, JSON.stringify(quote)])));
      const winners = contenders.filter(result => result.status === 'fulfilled');
      assert.equal(winners.length,1);
      assert.equal(contenders.find(result => result.status === 'rejected').reason.code,'22003');
      const winner = winners[0].value.rows[0].result;
      assert.deepEqual(await remaining(winner), [[90, '2027-05-31', later.entry_id], [previous - 1, null, null]]);
      await status(winner.order_id,'cancelled');
      await actor(admin);
    }

    const reconciliation = await one('select public.reconcile_member_shopping_credit($1) result', [teacher]);
    assert.equal(reconciliation.result.matches,true);
    assert.equal(reconciliation.result.ledger_available,previous + 89);
    assert.equal(reconciliation.result.lot_available,previous + 89);
    assert.equal(reconciliation.result.allocation_reserved,0);
  }));
