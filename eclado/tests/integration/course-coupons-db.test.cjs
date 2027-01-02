const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {fixture}=require('../support/course-coupon-db.cjs');

test('distributor: free self, paid guests, coupon allocation and instructor-only student rights',
  { skip: !process.env.PGLITE_MODULE }, async () => {
    const f = await fixture();
    try {
      const distributor = await f.member('distributor@example.test', 'distributor');
      const student = await f.member('student@example.test', 'pro');
      const binding = randomUUID();
      await f.db.exec('reset role');
      await f.query('insert into instructor_student_bindings(id,student_id,instructor_id) values($1,$2,$3)',
        [binding, student, distributor]);
      const course = await f.course();
      await assert.rejects(f.register(distributor, course, null, 0, { self: false }), { code: '22023' });
      await assert.rejects(f.register(distributor, course, null, 1200, { people: [{ binding_id: binding }] }), { code: '42501' });
      await assert.rejects(f.register(distributor, course, null, 0, {
        people: [{ full_name: '參加者', benefit_free: true }],
      }), { code: '42501' });
      await assert.rejects(f.scalar('select get_my_course_students($1) value', [course.id]), { code: '42501' });

      const coupon = await f.coupon(course, { campaign: { audience_roles: ['distributor'] } });
      await f.as(distributor);
      assert.equal((await f.scalar('select quote_course_coupon($1,2,$2) value', [course.id, coupon.code])).total_twd, 2200);
      const people = [{ full_name: '王同學' }, { full_name: '陳同學' }];
      const requestId = randomUUID();
      const order = await f.register(distributor, course, coupon.code, 2200, { people, requestId });
      assert.equal(order.payer_role, 'distributor');
      assert.equal(order.status, 'pending');
      assert.equal(order.total_twd, 2200);
      assert.equal((await f.register(distributor, course, coupon.code, 2200, { people, requestId })).id, order.id);
      const own = order.registrations.find(registration => registration.kind === 'instructor_self');
      assert.equal(own.status, 'active');
      assert.equal(own.net_amount_twd, 0);
      const guests = order.registrations.filter(registration => registration.kind === 'delegated');
      assert.deepEqual(guests.map(registration => [registration.net_amount_twd, registration.status]), [[1100, 'pending'], [1100, 'pending']]);
      await assert.rejects(f.register(distributor, course, null, 0), { code: '23505' });

      await f.db.exec('reset role');
      assert.deepEqual(await f.query('select registration_id from course_notice_recipients where course_id=$1', [course.id]),
        [{ registration_id: own.id }]);
      await f.as(f.admin);
      const roster = await f.scalar('select get_admin_course_roster($1) value', [course.id]);
      assert.equal(roster.registrations.find(registration => registration.id === own.id).payment_status, 'free');
      assert.ok(roster.registrations.every(registration => registration.payer_role === 'distributor'));
      assert.ok(roster.registrations.every(registration => registration.paid_payment_method === null));

      const payment = await f.rpc('claim_course_payment', {
        p_order_id: order.id, p_payer_id: distributor, p_create: true, p_method: 'card',
      });
      assert.equal(payment.summary.total_twd, 2200);
      const paid = await f.rpc('confirm_course_payment', {
        p_provider_order_no: payment.provider_order_no, p_amount_cents: 220000, p_transaction_no: 'distributor-payment',
      });
      assert.ok(paid.registrations.every(registration => registration.status === 'active'));
      await f.db.exec('reset role');
      const duplicateProvider = `CRS${randomUUID().replaceAll('-', '')}`;
      await f.query(`insert into course_payment_attempts(order_id,attempt_no,provider_order_no,state,payment_method,link_expires_at)
        values($1,2,$2,'pending','google',now()+interval '1 hour')`, [order.id, duplicateProvider]);
      await f.rpc('confirm_course_payment', {
        p_provider_order_no: duplicateProvider, p_amount_cents: 220000, p_transaction_no: 'duplicate-payment',
      });
      await f.as(f.admin);
      const paidRoster = await f.scalar('select get_admin_course_roster($1) value', [course.id]);
      assert.equal(paidRoster.registrations.find(registration => registration.id === own.id).paid_payment_method, null);
      assert.deepEqual(paidRoster.registrations.filter(registration => registration.kind === 'delegated')
        .map(registration => registration.paid_payment_method), ['card', 'card']);
      await f.as(distributor);
      await assert.rejects(f.scalar('select get_admin_course_roster($1) value', [course.id]), { code: '42501' });
      await f.db.exec('reset role');
      assert.equal(await f.scalar('select count(*)::int value from course_notice_recipients where course_id=$1', [course.id]), 3);
      const credits = await f.query('select payer_id, credit_amount, reason_code from pending_course_shopping_credit where order_id=$1', [order.id]);
      assert.deepEqual(credits, Array.from({ length: 2 }, () => ({
        payer_id: distributor, credit_amount: 1100, reason_code: 'course_delegated_grant',
      })));
      await f.as(f.admin);
      await f.scalar('select cancel_course_registration($1,$2) value', [own.id, '依本人要求取消']);
      const afterCancel = await f.scalar('select get_admin_course_roster($1) value', [course.id]);
      assert.equal(afterCancel.registrations.find(registration => registration.id === own.id).status, 'cancelled');
      assert.ok(afterCancel.registrations.filter(registration => registration.kind === 'delegated')
        .every(registration => registration.status === 'active'));
      assert.ok(!afterCancel.cases.some(item => item.registration_id === own.id));

      const closeToClass = await f.course(10);
      await assert.rejects(f.register(distributor, closeToClass, null, 1200, { people }), /付款截止/);
      const free = await f.register(distributor, closeToClass, null, 0);
      assert.equal(free.status, 'free');
      assert.ok(free.registrations.every(registration => registration.status === 'active'));

      const delegatedOnly = await f.register(distributor, course, null, 2400, {
        self: false, people: [{ full_name: '另一位參加者' }, { full_name: '第二位參加者' }],
      });
      assert.equal(delegatedOnly.total_twd, 2400);
      assert.ok(delegatedOnly.registrations.every(registration => registration.kind === 'delegated'));
      await f.db.exec('reset role');
      await f.query("update courses set starts_at=now()-interval '2 hours',ends_at=now()-interval '1 hour' where id=$1", [course.id]);
      assert.equal((await f.rpc('grant_finished_course_shopping_credit')).granted, 2);
      assert.equal((await f.rpc('grant_finished_course_shopping_credit')).granted, 0);
      await f.db.exec('reset role');
      assert.equal(await f.scalar('select available_balance value from shopping_credit_accounts where user_id=$1', [distributor]), 2200);
    } finally {
      await f.db.close();
    }
  });

test('distributor: invitation codes work for members and guest drafts; records stay with their inviter',
  { skip: !process.env.PGLITE_MODULE }, async () => {
    const f = await fixture();
    try {
      const distributor = await f.member('inviter@example.test', 'distributor');
      const other = await f.member('other-inviter@example.test', 'distributor');
      const participant = await f.member('invitee@example.test', 'consumer');
      const course = await f.course();
      const getCode = () => f.scalar('select get_or_create_course_invitation($1) value', [course.id]);
      const records = () => f.scalar('select get_my_course_invitation_records($1) value', [course.id]);
      await f.as(distributor);
      const invite = await getCode();
      assert.deepEqual(await getCode(), invite);
      assert.notEqual(invite.code, course.code);
      await f.as(other);
      assert.notEqual((await getCode()).code, invite.code);
      await f.as(participant);
      await assert.rejects(getCode(), { code: '42501' });
      await assert.rejects(records(), { code: '42501' });
      assert.equal((await f.scalar('select get_course_invitation($1) value', [invite.code])).course_id, course.id);
      const draft = await f.rpc('prepare_course_guest_payment', {
        p_code: invite.code, p_name: '測試訪客', p_email: 'invitee-guest@example.test', p_session_hash: 'a'.repeat(64),
      });
      assert.equal(draft.draft.total_twd, 1200);
      const order = await f.rpc('create_invited_course_registration', {
        p_code: invite.code, p_member_id: participant, p_name: '測試學員', p_request_id: randomUUID(),
      });
      assert.equal(order.total_twd, 1200);
      await f.as(distributor);
      const list = await records();
      assert.equal(list.total, 1);
      assert.equal(list.rows[0].name, '測試學員');
      assert.equal(list.rows[0].payment_status, 'pending');
      assert.deepEqual(Object.keys(list.rows[0]).sort(), ['name', 'payment_status', 'registered_at']);
      await f.as(other);
      assert.deepEqual(await records(), { total: 0, rows: [] });

      await f.db.exec('reset role');
      await f.query("update profiles set role='distributor' where id=$1", [f.teacher]);
      await f.as(f.teacher);
      assert.equal((await getCode()).code, course.code);
      await f.db.exec('reset role');
      await f.query("update profiles set role='consumer' where id=$1", [distributor]);
      await f.as(distributor);
      assert.equal(await f.scalar('select get_course_invitation($1) value', [invite.code]), null);
      await assert.rejects(records(), { code: '42501' });
    } finally {
      await f.db.close();
    }
  });

test('course coupon: server quote, atomic reservation, request replay and stale totals',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await fixture();try{
  const c=await f.course(),p=await f.member('buyer@example.test','pro'),q=await f.coupon(c,{campaign:{total_usage_limit:1}});
  await f.as(p);const quote=await f.scalar('select quote_course_coupon($1,1,$2) value',[c.id,q.code.toLowerCase()]);
  assert.equal(quote.original_twd,1200);assert.equal(quote.total_twd,1000);
  await assert.rejects(f.register(p,c,q.code,999),/重新套用/);
  await f.db.exec('reset role');assert.equal((await f.query('select count(*) n from course_orders'))[0].n,0,'Stale quote rolls back enrollment and quota together');
  const requestId=randomUUID(),order=await f.register(p,c,q.code,1000,{requestId});
  assert.equal(order.total_twd,1000);assert.equal(order.discount_twd,200);assert.equal(order.original_twd,1200);
  assert.equal(order.registrations[0].net_amount_twd,1000);
  assert.equal((await f.register(p,c,q.code,1000,{requestId})).id,order.id);
  const other=await f.member('other@example.test','pro');await assert.rejects(f.register(other,c,q.code,1000),/使用上限/);
  await f.db.exec('reset role');assert.equal((await f.query('select count(*) n from course_coupon_redemptions'))[0].n,1);
 }finally{await f.db.close();}
});

test('course coupon: full discount differs from instructor benefits; deterministic multi-seat allocation',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await fixture();try{
  const c=await f.course(),q=await f.coupon(c,{activity:{discount_amount:1}});
  const mixed=await f.register(f.teacher,c,q.code,2399,{people:[{full_name:'學生甲'},{full_name:'學生乙'}]});
  assert.equal(mixed.registrations.filter(r=>r.kind==='instructor_self').length,1);
  assert.deepEqual(mixed.registrations.filter(r=>r.kind==='delegated').map(r=>r.net_amount_twd).sort(),[1199,1200]);
  assert.equal(mixed.registrations.reduce((n,r)=>n+r.net_amount_twd,0),2399);
  const benefitCourse=await f.course(),student=await f.member('own-student-coupon@example.test'),binding=randomUUID();
  await f.db.exec('reset role');await f.query('insert into instructor_student_bindings(id,student_id,instructor_id) values($1,$2,$3)',[binding,student,f.teacher]);
  const benefitCoupon=await f.coupon(benefitCourse),benefit=await f.register(f.teacher,benefitCourse,benefitCoupon.code,1000,{people:[{binding_id:binding,benefit_free:true},{full_name:'付費學生'}]});
  assert.equal(benefit.original_twd,1200);assert.equal(benefit.total_twd,1000);
  assert.equal(benefit.registrations.find(r=>r.benefit_free).net_amount_twd,0);
  assert.equal(benefit.registrations.find(r=>r.kind==='delegated'&&!r.benefit_free).net_amount_twd,1000);
  const c2=await f.course(),p=await f.member('full@example.test','pro'),full=await f.coupon(c2,{activity:{benefit_type:'percentage_discount',discount_rate:0,discount_amount:0}});
  const free=await f.register(p,c2,full.code,0);
  assert.equal(free.status,'free');assert.equal(free.full_discount,true);assert.equal(free.registrations[0].status,'active');assert.equal(free.registrations[0].net_amount_twd,0);
  await f.db.exec('reset role');assert.equal((await f.query('select count(*) n from course_payment_attempts'))[0].n,0);
  await f.query('insert into course_meeting_details(course_id,zoom_url) values($1,$2)',[c2.id,'https://zoom.us/j/coupon-test']);
  await f.as(p);assert.equal((await f.scalar('select get_my_course_orders($1) value',[c2.id])).zoom_url,'https://zoom.us/j/coupon-test');
  await f.as(f.admin);const roster=await f.scalar('select get_admin_course_roster($1) value',[c2.id]);
  assert.equal(roster.registrations[0].full_discount,true);assert.equal(roster.registrations[0].coupon.code,full.code);
  assert.equal(roster.registrations[0].paid_payment_method,null);
  assert.equal(await f.scalar('select queue_manual_course_notification($1,$2,$3,$4) value',[c2.id,randomUUID(),[free.registrations[0].id],'全額折抵同樣取得上課通知']),1);
 }finally{await f.db.close();}
});

test('course coupon: role/member restrictions, guest privacy and management RLS',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await fixture();try{
  const c=await f.course(),p=await f.member('selected@example.test','pro'),other=await f.member('outsider@example.test','pro');
  const q=await f.coupon(c,{campaign:{audience_mode:'members',audience_roles:[],allow_guest:false,member_ids:[p]}});
  await assert.rejects(f.rpc('quote_invited_course_coupon',{p_code:c.code,p_coupon_code:q.code,p_email:'selected@example.test'}),/此身分/);
  await f.as(other);await assert.rejects(f.scalar('select quote_course_coupon($1,1,$2) value',[c.id,q.code]),/此身分/);
  await assert.rejects(f.scalar('select get_admin_course_discounts() value'),/權限不足/);
  assert.equal((await f.query('select * from course_discount_coupons')).length,0);
  await assert.rejects(f.query('select * from course_coupon_redemptions'),/permission denied/);
  await f.as(p);assert.equal((await f.scalar('select quote_course_coupon($1,1,$2) value',[c.id,q.code])).total_twd,1000);
 }finally{await f.db.close();}
});

test('course coupon: cancellation releases pending quota; cutoff retains enrollment and releases reservation',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await fixture();try{
  const c=await f.course(),q=await f.coupon(c,{campaign:{total_usage_limit:1}}),p=await f.member('cancel-coupon@example.test','pro');
  const order=await f.register(p,c,q.code,1000);
  await f.as(f.admin);await f.scalar('select cancel_course_registration($1,$2) value',[order.registrations[0].id,'客人要求取消']);
  await f.db.exec('reset role');assert.equal((await f.query('select state from course_coupon_redemptions where order_id=$1',[order.id]))[0].state,'released');
  const p2=await f.member('retained-coupon@example.test','pro'),second=await f.register(p2,c,q.code,1000);
  await f.db.exec('reset role');await f.query("update course_orders set payment_due_at=now()-interval '1 minute' where id=$1",[second.id]);
  await f.query("update course_coupon_redemptions set expires_at=now()-interval '1 minute' where order_id=$1",[second.id]);
  assert.equal(await f.rpc('release_expired_course_coupon_redemptions'),1);
  await f.db.exec('reset role');assert.equal((await f.query('select status from course_orders where id=$1',[second.id]))[0].status,'pending');
  assert.equal((await f.query('select status from course_registrations where order_id=$1',[second.id]))[0].status,'pending');
  await f.as(p2);assert.equal((await f.scalar('select get_my_course_orders($1) value',[c.id])).orders[0].status,'expired');
 }finally{await f.db.close();}
});

test('course coupon: seat refunds cannot exceed net paid amount; instructor free receives no refund',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await fixture();try{
  const c=await f.course(),q=await f.coupon(c),o=await f.register(f.teacher,c,q.code,2200,{people:[{full_name:'學生甲'},{full_name:'學生乙'}]});
  await f.db.exec('reset role');await f.query("update course_orders set status='paid',paid_at=now() where id=$1",[o.id]);
  const seat=o.registrations.find(r=>r.kind==='delegated');assert.equal(seat.net_amount_twd,1100);
  await f.as(f.admin);await f.scalar('select cancel_course_registration($1,$2) value',[seat.id,'要求取消退款']);
  await f.db.exec('reset role');const item=(await f.query('select id from course_manual_cases where registration_id=$1',[seat.id]))[0];
  await f.as(f.admin);await assert.rejects(f.scalar('select resolve_course_case_and_record_refund($1,$2,$3) value',[item.id,'實際退費',1101]),/實付金額/);
  await f.scalar('select resolve_course_case_and_record_refund($1,$2,$3) value',[item.id,'實際退費',1100]);
  await f.db.exec('reset role');assert.equal((await f.query('select refund_twd from course_manual_cases where id=$1',[item.id]))[0].refund_twd,1100);
  assert.equal((await f.query('select state from course_coupon_redemptions where order_id=$1',[o.id]))[0].state,'redeemed','Settled coupon is not reusable after a refund');
  const own=o.registrations.find(r=>r.kind==='instructor_self');
  await assert.rejects(f.query("insert into course_manual_cases(order_id,registration_id,kind,reason,refund_twd) values($1,$2,'cancelled_paid_registration','測試',1)",[o.id,own.id]),/實付金額/);
 }finally{await f.db.close();}
});

test('course coupon: ordered activities, time and course scope, member and guest identity share quota',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await fixture();try{
  const c=await f.course(),other=await f.course(),p=await f.member('shared-coupon@example.test','pro');
  const a=await f.coupon(c,{activity:{benefit_type:'percentage_discount',discount_rate:0.833,discount_amount:0},campaign:{per_member_limit:1}});
  const b=await f.coupon(c,{activity:{discount_amount:101}});
  await f.db.exec('reset role');await f.query('update course_discount_coupons set promotion_ids=$1 where id=$2',[[a.activity,b.activity],a.id]);
  await f.as(p);const quote=await f.scalar('select quote_course_coupon($1,1,$2) value',[c.id,a.code]);
  assert.equal(quote.total_twd,899);assert.deepEqual(quote.adjustments.map(x=>x.discount_twd),[200,101]);
  await assert.rejects(f.scalar('select quote_course_coupon($1,1,$2) value',[other.id,a.code]),/不適用/);
  await f.db.exec('reset role');await f.query("update course_discount_coupons set start_at=now()+interval '1 hour' where id=$1",[a.id]);
  await f.as(p);await assert.rejects(f.scalar('select quote_course_coupon($1,1,$2) value',[c.id,a.code]),/目前無法使用/);
  await f.db.exec('reset role');await f.query('update course_discount_coupons set start_at=null where id=$1',[a.id]);
  await f.register(p,c,a.code,899);
  await assert.rejects(f.rpc('quote_invited_course_coupon',{p_code:c.code,p_coupon_code:a.code,p_email:'  SHARED-COUPON@example.test  '}),/有效的 Email/);
  await assert.rejects(f.rpc('quote_invited_course_coupon',{p_code:c.code,p_coupon_code:a.code,p_email:'SHARED-COUPON@example.test'}),/使用上限/);
 }finally{await f.db.close();}
});

test('course coupon migrations preserve existing non-coupon price, notices and shopping credit',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await fixture();try{
  const c=await f.course(),p=await f.member('legacy-price@example.test','pro');
  await f.as(p);const o=await f.scalar('select create_course_registration($1,$2,true,$3,1200) value',[c.id,randomUUID(),[]]);
  assert.equal(o.total_twd,1200);assert.equal(o.discount_twd,0);assert.equal(o.coupon,null);
  await f.db.exec('reset role');await f.query("update course_orders set status='paid',paid_at=now() where id=$1",[o.id]);
  await f.query("update course_registrations set status='active',confirmed_at=now() where order_id=$1",[o.id]);
  assert.equal((await f.query('select credit_amount from pending_course_shopping_credit where order_id=$1',[o.id]))[0].credit_amount,1200);
  assert.equal((await f.query('select count(*) n from course_notice_recipients where course_id=$1',[c.id]))[0].n,1);
  assert.equal((await f.query('select count(*) n from course_coupon_redemptions'))[0].n,0);
  await f.as(f.admin);
  const [row]=(await f.scalar('select get_admin_course_roster($1) value',[c.id])).registrations;
  assert.equal(row.payment_status,'paid');assert.equal(row.paid_payment_method,null);
 }finally{await f.db.close();}
});

test('course roster uses the confirmed guest transaction when another attempt also shows a receipt',
  { skip: !process.env.PGLITE_MODULE }, async () => {
    const f = await fixture();
    try {
      const course = await f.course();
      const email = 'guest-roster@example.test';
      const session = 'a'.repeat(64);
      const { draft } = await f.rpc('prepare_course_guest_payment', {
        p_code: course.code, p_name: '受邀學員', p_email: email, p_session_hash: session,
      });
      const attempt = await f.rpc('create_course_guest_payment_attempt', {
        p_id: draft.id, p_session_hash: session, p_method: 'atm',
      });
      await f.rpc('store_course_guest_payment_link', {
        p_provider: attempt.provider_order_no, p_url: 'https://bank.example.test/pay',
        p_transaction: 'guest-payment', p_atm: '12345678901234',
      });
      await f.rpc('confirm_course_guest_payment', {
        p_provider: attempt.provider_order_no, p_amount_cents: 120000, p_transaction: 'guest-payment',
      });
      await f.db.exec('reset role');
      const secondProvider = `CRS${randomUUID().replaceAll('-', '')}`;
      await f.query(`insert into course_guest_payment_attempts(draft_id,attempt_no,provider_order_no,state,payment_method,
        provider_transaction_no,link_expires_at) values($1,2,$2,'paid','apple','other-receipt',now()+interval '1 hour')`,
      [draft.id, secondProvider]);
      const job = await f.rpc('claim_course_guest_fulfillment', { p_id: draft.id });
      const member = await f.member(email);
      await f.rpc('complete_course_guest_fulfillment', { p_id: draft.id, p_lease: job.lease, p_member_id: member });

      await f.as(f.admin);
      const [row] = (await f.scalar('select get_admin_course_roster($1) value', [course.id])).registrations;
      assert.equal(row.payment_status, 'paid');
      assert.equal(row.paid_payment_method, 'atm');
      for (const key of ['atm_account', 'payment_url', 'provider_order_no', 'provider_transaction_no']) {
        assert.equal(Object.hasOwn(row, key), false);
      }
    } finally {
      await f.db.close();
    }
  });

test('course coupon: member payment validates net amount and redeems once, zero order cannot claim bank payment',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await fixture();try{
  const c=await f.course(),p=await f.member('bank-net@example.test','pro'),q=await f.coupon(c),o=await f.register(p,c,q.code,1000);
  const claim=await f.rpc('claim_course_payment',{p_order_id:o.id,p_payer_id:p,p_create:true,p_method:'card'});
  assert.equal(claim.create_attempt,true);assert.equal(claim.summary.total_twd,1000);
  await assert.rejects(f.rpc('confirm_course_payment',{p_provider_order_no:claim.provider_order_no,p_amount_cents:120000,p_transaction_no:'coupon-bank'}),/evidence mismatch/);
  const paid=await f.rpc('confirm_course_payment',{p_provider_order_no:claim.provider_order_no,p_amount_cents:100000,p_transaction_no:'coupon-bank'});
  assert.equal(paid.status,'paid');assert.equal(paid.registrations[0].status,'active');
  assert.equal((await f.rpc('confirm_course_payment',{p_provider_order_no:claim.provider_order_no,p_amount_cents:100000,p_transaction_no:'coupon-bank'})).id,o.id);
  await f.db.exec('reset role');assert.equal((await f.query('select state from course_coupon_redemptions where order_id=$1',[o.id]))[0].state,'redeemed');
  assert.equal((await f.query('select credit_amount from pending_course_shopping_credit where order_id=$1',[o.id]))[0].credit_amount,1000);
  const c2=await f.course(),q2=await f.coupon(c2,{activity:{discount_amount:1200}}),zero=await f.register(p,c2,q2.code,0);
  const blocked=await f.rpc('claim_course_payment',{p_order_id:zero.id,p_payer_id:p,p_create:true,p_method:'card'});
  assert.equal(blocked.create_attempt,false);assert.equal(blocked.eligible,false);
 }finally{await f.db.close();}
});
