const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {readFileSync}=require('node:fs');
const {resolve}=require('node:path');
const {fixture}=require('../support/course-coupon-db.cjs');
const {createCourseGuestPayments}=require('../../payment-api/course-guest-payments.cjs');
const {createCourseInvitations}=require('../../payment-api/course-invitations.cjs');
const cap=()=>crypto.randomBytes(32).toString('hex');

async function service(){
 const f=await fixture(),routes={},activation=[],bank=[];let users=0,authFailure=false,invitations;
 const deps={rpc:f.rpc,courseCouponsEnabled:true,authenticate:async req=>req.user||null,rateLimit:async()=>true,
  storefrontOrigin:'http://localhost:3000',resumeSecret:'isolated-coupon-resume-secret-long-enough',
  authAdmin:async(_action,body)=>{if(authFailure)throw Error('Auth offline');users++;const uid=await f.member(body.email,'consumer',false);
   await f.db.exec('reset role');await f.query("update auth.users set raw_app_meta_data='{\"course_invitation_signup\":true}' where id=$1",[uid]);},
  sendResume:async()=> 'accepted',sendActivation:async job=>{activation.push(job);return 'sent';},
  onFulfilled:()=>invitations.dispatchActivation(),
  buildCreateBody:x=>({...x,OrderNo:x.orderNo,Amount:x.amount*100}),
  callOrderApi:async(_action,inner)=>{bank.push(inner);return {data:{Status:'S',TSNo:'bank-'+inner.OrderNo,
   CardParam:{CardPayURL:'https://bank.example.test/pay'},MobileParam:{MobilePayURL:'https://bank.example.test/pay'},
   ATMParam:{WebAtmURL:'https://bank.example.test/pay',AtmPayNo:'85410190000038'}}};},
  requireCreatedPayment:()=>{},formatSinopacDeadline:()=>({}),
 };
 const app={post:(path,fn)=>{routes[path]=fn;}};
 const guest=createCourseGuestPayments(deps);guest.mount(app);invitations=createCourseInvitations({...deps,guestDraftPayments:guest});invitations.mount(app);
 async function request(path,body,token,user,hasAuth=Boolean(user)){let status=200,result;const res={set(){},status(x){status=x;return this;},json(x){result=x;return this;}};
  await routes[path]({body,headers:{...(token?{'x-course-guest-token':token}:{}),...(hasAuth?{authorization:'Bearer test'}:{})},user},res);return {status,result};}
 return {...f,guest,invitations,request,activation,bank,users:()=>users,setAuthFailure:x=>{authFailure=x;}};
}

test('full discount: direct guest enrollment, one account and activation, no bank or prior email verification',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await service();try{
  await f.db.exec(readFileSync(resolve(__dirname,'../../supabase-course-after-class-notifications.sql'),'utf8'));
  const c=await f.course(),q=await f.coupon(c,{activity:{discount_amount:1200}}),token=cap();
  const body={code:c.code,name:'全額學生',email:'zero@example.test',guestToken:token,requestId:crypto.randomUUID(),guestPaymentFlow:'draft-v1',couponCode:q.code,expectedTotal:0};
  const first=await f.request('/api/courses/invitations/register',body);
  assert.equal(first.status,200);assert.equal(first.result.draft.status,'free');assert.equal(first.result.draft.full_discount,true);
  assert.equal(f.bank.length,0);assert.equal(f.users(),1);assert.equal(f.activation.length,1);
  assert.match(f.activation[0].redirectTo,/reset-password\?course_activation=/);
  await f.db.exec('reset role');const record=(await f.query('select * from course_orders'))[0];
  assert.equal(record.status,'free');assert.equal(record.paid_at,null);assert.equal(record.unit_price_twd,1200);assert.equal(record.discount_twd,1200);assert.equal(record.total_twd,0);
  await f.request('/api/courses/invitations/register',body);
  assert.equal(f.users(),1);assert.equal(f.activation.length,1);
  await f.as(record.payer_id);const own=await f.scalar('select get_my_course_orders(null) value');
  assert.equal(own.courses[0].orders[0].full_discount,true);
  assert.equal(own.courses[0].orders[0].total_twd,0);
  await f.as(f.admin);
  const [registration]=(await f.scalar('select get_admin_course_roster($1) value',[c.id])).registrations;
  assert.equal(registration.kind,'invited_self');assert.equal(registration.full_discount,true);
  assert.equal(await f.scalar("select queue_manual_course_notification($1,$2,$3,'簡易報名通知',null,false,true) value",
   [c.id,crypto.randomUUID(),[registration.id]]),1);
  const manual=await f.rpc('claim_course_notification',{p_line_available:true,p_email_from:'sender@example.test'});
  assert.equal(manual.channel,'email');assert.equal(manual.target,'zero@example.test');
  await f.db.exec('reset role');assert.equal((await f.query('select * from pending_course_shopping_credit')).length,0);
  assert.equal((await f.query('select * from course_coupon_redemptions'))[0].state,'redeemed');
 }finally{await f.db.close();}
});

test('partial guest discount: all four methods receive net amount; full discount never starts a bank attempt',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await service();try{
  for(const [method,payType,choosePay] of [['atm','A',undefined],['card','C',undefined],['apple','M','A'],['google','M','G']]){
   const c=await f.course(),q=await f.coupon(c),token=cap();
   const r=await f.request('/api/courses/invitations/register',{code:c.code,name:'四種付款',email:method+'@example.test',guestToken:token,requestId:crypto.randomUUID(),guestPaymentFlow:'draft-v1',couponCode:q.code,expectedTotal:1000});
   const started=await f.request('/api/courses/invitations/draft/start',{draftId:r.result.draft.id,paymentMethod:method},token);
   assert.equal(started.status,200);assert.equal(started.result.paymentMethod,method);
   const sent=f.bank.at(-1);assert.equal(sent.Amount,100000);assert.equal(sent.payType,payType);assert.equal(sent.choosePay,choosePay);
  }
  const c=await f.course(),q=await f.coupon(c,{activity:{discount_amount:1200}}),token=cap();
  const r=await f.request('/api/courses/invitations/register',{code:c.code,name:'零元',email:'no-bank@example.test',guestToken:token,requestId:crypto.randomUUID(),guestPaymentFlow:'draft-v1',couponCode:q.code,expectedTotal:0});
  for(const method of ['atm','card','apple','google']){
   const started=await f.request('/api/courses/invitations/draft/start',{draftId:r.result.draft.id,paymentMethod:method},token);
   assert.equal(started.status,200);assert.equal(started.result.draft.status,'free');
  }
  assert.equal(f.bank.length,4);
 }finally{await f.db.close();}
});

test('signed-in invited member: coupon uses verified identity, stale quote rolls back, request replay is stable',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await service();try{
  await f.db.exec(readFileSync(resolve(__dirname,'../../supabase-course-after-class-notifications.sql'),'utf8'));
  const c=await f.course(),id=await f.member('line-coupon@example.test','consumer');
  const q=await f.coupon(c,{campaign:{audience_mode:'members',member_ids:[id],audience_roles:[],allow_guest:false}});
  const quoteBody={code:c.code,couponCode:q.code,email:'line-coupon@example.test'};
  assert.equal((await f.request('/api/courses/invitations/quote',quoteBody,null,null,true)).status,401,'Invalid supplied auth must not become a guest quote');
  assert.equal((await f.request('/api/courses/invitations/quote',quoteBody)).status,400,'Typing a selected member email grants no rights');
  const quoted=await f.request('/api/courses/invitations/quote',quoteBody,null,{id,email:'line-coupon@example.test'});
  assert.equal(quoted.status,200);assert.equal(quoted.result.quote.total_twd,1000);
  const body={code:c.code,name:'LINE 學生',email:'other-person@example.test',guestToken:cap(),requestId:crypto.randomUUID(),guestPaymentFlow:'draft-v1',couponCode:q.code,expectedTotal:999};
  assert.equal((await f.request('/api/courses/invitations/register',body,null,{id,email:'line-coupon@example.test'})).status,400);
  await f.db.exec('reset role');assert.equal((await f.query('select count(*) n from course_orders'))[0].n,0);
  body.expectedTotal=1000;
  const r=await f.request('/api/courses/invitations/register',body,null,{id,email:'line-coupon@example.test'});
  assert.equal(r.status,200);assert.equal(r.result.order.total_twd,1000);assert.equal(r.result.guest,false);
  const replay=await f.request('/api/courses/invitations/register',body,null,{id,email:'line-coupon@example.test'});
  assert.equal(replay.status,409,'Existing enrollment is shown instead of a second order');
  await f.db.exec('reset role');assert.equal((await f.query('select count(*) n from course_orders'))[0].n,1);assert.equal(f.users(),0);
  await f.query("update profiles set line_user_id='test-line-id' where id=$1",[id]);
  await f.query("update course_orders set payment_due_at=now()-interval '1 minute' where id=$1",[r.result.order.id]);
  await f.as(f.admin);
  const [registration]=(await f.scalar('select get_admin_course_roster($1) value',[c.id])).registrations;
  assert.equal(registration.kind,'invited_self');assert.equal(registration.payment_status,'expired');
  assert.equal(await f.scalar("select queue_manual_course_notification($1,$2,$3,'付款提醒',null,false,true) value",
   [c.id,crypto.randomUUID(),[registration.id]]),0);
  const claim=()=>f.rpc('claim_course_notification',{p_line_available:true,p_email_from:'sender@example.test'});
  assert.equal(await claim(),null,'Unpaid invitations do not get an automatic class reminder');
  const queue=()=>f.scalar("select queue_manual_course_notification($1,$2,$3,'報名通知',null,false,true,true) value",
   [c.id,crypto.randomUUID(),[registration.id]]);
  await f.as(f.admin);assert.equal(await queue(),1);
  const notice=await claim();
  assert.equal(notice.channel,'line');assert.equal(notice.target,'test-line-id');assert.equal(notice.payload.without_zoom,true);
  await f.as(f.admin);assert.equal(await queue(),1);
  await f.scalar('select cancel_course_registration($1,$2) value',[registration.id,'學員要求取消']);
  assert.equal(await claim(),null,'A cancellation before dispatch suppresses a queued notice');
 }finally{await f.db.close();}
});

test('full discount: auth outage is durable, manual retry preserves zero enrollment and existing member role',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await service();try{
  const c=await f.course(),q=await f.coupon(c,{activity:{discount_amount:1200}});f.setAuthFailure(true);
  const r=await f.request('/api/courses/invitations/register',{code:c.code,name:'等候建檔',email:'later-zero@example.test',guestToken:cap(),requestId:crypto.randomUUID(),guestPaymentFlow:'draft-v1',couponCode:q.code,expectedTotal:0});
  assert.equal(r.status,200);assert.equal(r.result.draft.status,'processing');assert.equal(f.bank.length,0);
  await f.as(f.admin);const issues=await f.scalar('select get_admin_course_guest_payment_issues($1) value',[c.id]);
  assert.equal(issues.length,1);assert.equal(issues[0].amount_twd,0);
  const existing=await f.member('later-zero@example.test','pro');f.setAuthFailure(false);
  await f.as(f.admin);assert.equal(await f.scalar('select retry_course_guest_fulfillment($1) value',[r.result.draft.id]),true);
  await f.guest.fulfill(r.result.draft.id);
  await f.db.exec('reset role');const o=(await f.query('select * from course_orders'))[0];assert.equal(o.payer_id,existing);assert.equal(o.status,'free');
  assert.equal((await f.query('select role from profiles where id=$1',[existing]))[0].role,'pro');assert.equal(f.users(),0);
 }finally{await f.db.close();}
});

test('partial guest discount: bank receives net amount, draft snapshot survives coupon changes',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await service();try{
  const c=await f.course(),q=await f.coupon(c),token=cap();
  const r=await f.request('/api/courses/invitations/register',{code:c.code,name:'付費學生',email:'paid-coupon@example.test',guestToken:token,requestId:crypto.randomUUID(),guestPaymentFlow:'draft-v1',couponCode:q.code,expectedTotal:1000});
  assert.equal(r.result.draft.total_twd,1000);assert.equal(f.users(),0);
  const start=await f.request('/api/courses/invitations/draft/start',{draftId:r.result.draft.id,paymentMethod:'card'},token);
  assert.equal(start.status,200);assert.equal(f.bank[0].amount,1000);assert.equal(f.bank[0].Amount,100000);
  await f.db.exec('reset role');await f.query('update course_discount_activities set discount_amount=900,active=false where id=$1',[q.activity]);
  const prepared=await f.request('/api/courses/invitations/register',{code:c.code,name:'付費學生',email:'paid-coupon@example.test',guestToken:token,requestId:crypto.randomUUID(),guestPaymentFlow:'draft-v1',couponCode:q.code,expectedTotal:300});
  assert.equal(prepared.result.pricing_locked,true);assert.equal(prepared.result.draft.total_twd,1000);assert.equal(f.bank.length,1);
  const provider=f.bank[0].OrderNo;
  await f.rpc('confirm_course_guest_payment',{p_provider:provider,p_amount_cents:100000,p_transaction:'bank-'+provider});
  await f.guest.fulfill(r.result.draft.id);
  await f.db.exec('reset role');const o=(await f.query('select * from course_orders'))[0];
  assert.equal(o.total_twd,1000);assert.equal(o.unit_price_twd,1200);assert.equal(o.discount_twd,200);
  await f.query("update courses set starts_at=now()-interval '2 hours',ends_at=now()-interval '1 hour' where id=$1",[c.id]);
  const first=await f.rpc('grant_finished_course_shopping_credit',{}),again=await f.rpc('grant_finished_course_shopping_credit',{});
  await f.db.exec('reset role');const grants=await f.query("select amount from shopping_credit_ledger where reason_code='course_pro_grant'");
  assert.equal(grants.length,1);assert.equal(grants[0].amount,1000);assert.notDeepEqual(first,again);
 }finally{await f.db.close();}
});
