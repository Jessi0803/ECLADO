const {test}=require('node:test'),assert=require('node:assert/strict');
const {resumeMessage,createGuestCourseMailer,createGuestCourseAdminMailer}=require('./course-guest-email.cjs');
const job={id:'job-one',email:'student@example.test',expires_at:'2035-01-01T12:00:00Z'};
const env={RESEND_API_KEY:'test-key',ORDER_EMAIL_FROM:'ECLADO <test@example.test>'};
test('recovery email is Chinese branded and never calls auth or creates a member',async()=>{
  let request;const send=createGuestCourseMailer({env,fetchImpl:async(url,init)=>{assert.equal(url,'https://api.resend.com/emails');request=init;return {ok:true};}});
  assert.equal(await send(job,'https://example.test/course-invitation?invite=abc#resume=secret'),'accepted');
  assert.equal(request.headers['Idempotency-Key'],'course-resume/job-one');
  const body=JSON.parse(request.body);assert.deepEqual(body.to,[job.email]);assert.match(body.html,/ECLADO/);assert.match(body.text,/不會提前建立會員帳號/);
  assert.equal(resumeMessage(job,'https://example.test/?x="<script>').html.includes('<script>'),false);
});
for(const [status,name,expected] of [[429,'rate_limit_exceeded','retry'],[500,'server_error','retry'],[409,'concurrent_idempotent_requests','retry'],[409,'invalid_idempotent_request','permanent'],[422,'validation_error','permanent']]){
  test(`recovery mail ${status}/${name} stays within one deterministic delivery`,async()=>{
    const send=createGuestCourseMailer({env,fetchImpl:async()=>({ok:false,status,json:async()=>({name})})});assert.equal(await send(job,'https://example.test'),expected);
  });
}
test('missing credentials never sends; transport timeout retains the same provider deduplication key',async()=>{
  assert.equal(await createGuestCourseMailer({env:{},fetchImpl:()=>{throw Error('No network');}})(job,'https://example.test'),'permanent');
  const keys=[];const send=createGuestCourseMailer({env,fetchImpl:async(_url,init)=>{keys.push(init.headers['Idempotency-Key']);throw Error('timeout');}});
  assert.equal(await send(job,'https://example.test'),'retry');assert.equal(await send(job,'https://example.test'),'retry');assert.equal(keys[0],keys[1]);
});
test('admin alert recipients are explicit and notifications do not contain the student email or guest token',async()=>{
  let message;const send=createGuestCourseAdminMailer({env:{...env,COURSE_GUEST_ADMIN_ALERT_EMAILS:'admin@example.test'},fetchImpl:async(_url,init)=>{message=JSON.parse(init.body);return {ok:true};}});
  assert.equal(await send({id:'issue',draft_id:'draft',course_name:'課程',amount_twd:1200,reason:'fulfillment_failed',email:'private@example.test'}),'accepted');
  assert.equal(JSON.stringify(message).includes('private@example.test'),false);assert.deepEqual(message.to,['admin@example.test']);
});
