const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {guestDatabase}=require('../support/course-guest-db.cjs');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const cap=()=>crypto.randomBytes(32).toString('hex');

test('guest draft lifecycle preserves identity, bank history, recovery privacy, paid fulfillment and credits',{skip:!process.env.PGLITE_MODULE},async()=>{
  const f=await guestDatabase(),{db,rpc,query,scalar,as,admin}=f;
  try {
    await db.exec(readFileSync(resolve(__dirname,'../../supabase-course-after-class-notifications.sql'),'utf8'));
    const c=await f.course(),session=cap(),other=cap();
    const prepare=(email='student@example.test',token=session)=>rpc('prepare_course_guest_payment',{
      p_code:c.code,p_name:'上課學員',p_email:email,p_session_hash:token});
    const first=await prepare(' Student@example.test '),id=first.draft.id;
    await db.exec('reset role');assert.equal((await query('select count(*) n from auth.users'))[0].n,0);
    assert.equal((await query('select count(*) n from course_orders'))[0].n,0);
    await as(admin);
    assert.deepEqual((await scalar('select get_admin_course_roster($1) value',[c.id])).registrations,[]);
    assert.equal(await scalar("select queue_manual_course_notification($1,$2,$3,'報名通知',null,false,true,true) value",
      [c.id,crypto.randomUUID(),[id]]),0,'A payment draft does not become a manual notification recipient');
    assert.equal((await prepare()).draft.id,id);
    assert.deepEqual(await prepare('student@example.test',other),{recovery_required:true});
    assert.equal((await rpc('get_course_guest_draft',{p_id:id,p_session_hash:other})),null);
    const mail=await rpc('claim_course_guest_resume_mail',{});assert.ok(mail.id);
    const token=cap();await rpc('store_course_guest_resume_token',{p_id:mail.id,p_lease:mail.lease,p_hash:token});
    assert.equal(await rpc('exchange_course_guest_resume',{p_token_hash:cap(),p_session_hash:other}),null);
    await db.exec('reset role');await query('update course_invitations set enabled=false where course_id=$1',[c.id]);
    const recovered=await rpc('exchange_course_guest_resume',{p_token_hash:token,p_session_hash:other});assert.equal(recovered.target.id,id);
    assert.equal(recovered.course.course_id,c.id,'Mailbox proof can recover private context when the public invite is disabled');
    await db.exec('reset role');await query('update course_invitations set enabled=true where course_id=$1',[c.id]);
    assert.equal(await rpc('exchange_course_guest_resume',{p_token_hash:token,p_session_hash:cap()}),null);
    const a=await rpc('create_course_guest_payment_attempt',{p_id:id,p_session_hash:session,p_method:'atm'});assert.equal(a.create_attempt,true);
    assert.deepEqual(await rpc('create_course_guest_payment_attempt',{p_id:id,p_session_hash:other,p_method:'card'}),{blocked:true});
    await rpc('store_course_guest_payment_link',{p_provider:a.provider_order_no,p_url:'https://bank.example.test/pay',p_transaction:'bank-tx',p_atm:'12345678901234'});
    assert.equal(await rpc('close_course_guest_payment_attempt',{p_provider:a.provider_order_no,p_bank_status:'1A250'}),false,'A live ATM account must never be replaced');
    await assert.rejects(rpc('confirm_course_guest_payment',{p_provider:a.provider_order_no,p_amount_cents:1,p_transaction:'bank-tx'}));
    const paid=await rpc('confirm_course_guest_payment',{p_provider:a.provider_order_no,p_amount_cents:120000,p_transaction:'bank-tx'});assert.equal(paid.status,'processing');
    const job=await rpc('claim_course_guest_fulfillment',{p_id:id});assert.equal(job.email,'student@example.test');
    assert.equal(await rpc('claim_course_guest_fulfillment',{p_id:id}),null,'Another worker cannot claim the same job');
    await db.exec('reset role');await query("update course_guest_payment_drafts set fulfillment_at=now()-interval '3 minutes',fulfillment_attempts=5 where id=$1",[id]);
    assert.equal(await rpc('claim_course_guest_fulfillment',{p_id:id}),null,'A crash at the retry limit must stop automatic work');
    await as(admin);assert.equal((await scalar('select get_admin_course_guest_payment_issues($1) value',[c.id])).length,1);
    assert.deepEqual((await scalar('select get_admin_course_roster($1) value',[c.id])).registrations,[]);
    assert.equal(await scalar('select retry_course_guest_fulfillment($1) value',[id]),true);
    const job2=await rpc('claim_course_guest_fulfillment',{p_id:id});
    const uid=await f.member('student@example.test','consumer',false);
    const done=await rpc('complete_course_guest_fulfillment',{p_id:id,p_lease:job2.lease,p_member_id:uid});assert.ok(done.order_id);
    assert.deepEqual(await rpc('complete_course_guest_fulfillment',{p_id:id,p_lease:job2.lease,p_member_id:uid}),done,'Completion is idempotent');
    await db.exec('reset role');assert.equal((await query('select count(*) n from course_orders'))[0].n,1);
    assert.equal((await query('select count(*) n from course_registrations'))[0].n,1);
    assert.equal((await query('select provider_order_no from course_payment_attempts'))[0].provider_order_no,a.provider_order_no);
    assert.equal((await query('select activation_state from course_guest_signups'))[0].activation_state,'pending');
    await as(uid);assert.equal((await scalar('select get_my_course_orders(null) value')).courses.length,1,'Consumer member center includes paid invitation');
    await as(admin);assert.equal((await scalar('select get_admin_course_guest_payment_issues($1) value',[c.id])).length,0);
    await db.exec('reset role');await query("update courses set starts_at=now()-interval '2 hours',ends_at=now()-interval '1 hour' where id=$1",[c.id]);
    await as(admin);
    const [registration]=(await scalar('select get_admin_course_roster($1) value',[c.id])).registrations;
    assert.equal(registration.kind,'invited_self');assert.equal(registration.payment_status,'paid');
    assert.equal(await scalar("select queue_manual_course_notification($1,$2,$3,'課後通知',null,true,true) value",
      [c.id,crypto.randomUUID(),[registration.id]]),1);
    const manual=await rpc('claim_course_notification',{p_line_available:true,p_email_from:'sender@example.test'});
    assert.equal(manual.channel,'email');assert.equal(manual.target,'student@example.test');
    assert.equal(await rpc('complete_course_notification',{p_id:manual.id,p_token:manual.lease_token,p_result:'accepted'}),true);
    await db.exec('set role service_role');assert.equal((await scalar('select grant_finished_course_shopping_credit() value')).granted,1);
    assert.equal((await scalar('select grant_finished_course_shopping_credit() value')).granted,0);
    await db.exec('reset role');assert.equal((await query('select user_id from shopping_credit_ledger'))[0].user_id,uid);
    await db.exec('set role anon');await assert.rejects(query('select * from course_guest_payment_drafts'),{code:'42501'});
    await assert.rejects(query('select prepare_course_guest_payment($1,$2,$3,$4)',[c.code,'x','x@example.test',cap()]),{code:'42501'});
  } finally {await db.close();}
});

test('course payment migration allows member and guest virtual accounts above NT$30,000',
  { skip: !process.env.PGLITE_MODULE }, async () => {
    const f = await guestDatabase();
    const { db, query, scalar, as, rpc } = f;
    try {
      const course = await f.course();
      await db.exec('reset role');
      await query('update courses set price_twd=40000 where id=$1', [course.id]);
      const payer = await f.member('member-atm@example.test', 'pro');
      await as(payer);
      const order = await scalar("select public.create_course_registration($1,$2,true,'[]',40000) value",
        [course.id, crypto.randomUUID()]);
      const session = cap();
      const { draft } = await rpc('prepare_course_guest_payment', {
        p_code: course.code, p_name: '訪客學員', p_email: 'guest-atm@example.test', p_session_hash: session,
      });
      const memberAttempt = method => rpc('claim_course_payment', {
        p_order_id: order.id, p_payer_id: payer, p_create: true, p_method: method,
      });
      const guestAttempt = hash => rpc('create_course_guest_payment_attempt', {
        p_id: draft.id, p_session_hash: hash, p_method: 'atm',
      });
      assert.deepEqual(await memberAttempt('atm'), { method_unavailable: true });
      assert.deepEqual(await guestAttempt(session), { method_unavailable: true });

      const migration = readFileSync(resolve(__dirname, '../../supabase-course-virtual-account-order-limit.sql'), 'utf8');
      await db.exec('reset role');
      await db.exec(migration);
      await db.exec(migration);
      await as(payer);
      await assert.rejects(scalar('select public.claim_course_payment($1,$2,true,\'atm\') value', [order.id, payer]), { code: '42501' });
      assert.deepEqual(await memberAttempt('invalid'), { method_unavailable: true });
      assert.equal(await guestAttempt(cap()), null);
      for (const attempt of [await memberAttempt('atm'), await guestAttempt(session)]) {
        assert.equal(attempt.create_attempt, true);
        assert.equal(attempt.payment_method, 'atm');
        assert.equal(attempt.summary.total_twd, 40000);
      }
      assert.equal((await memberAttempt('atm')).create_attempt, false);
      assert.deepEqual(await guestAttempt(session), { blocked: true });
    } finally {
      await db.close();
    }
  });
