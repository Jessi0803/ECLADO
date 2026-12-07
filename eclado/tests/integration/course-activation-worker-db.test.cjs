const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {run}=require('../../payment-api/course-activation-worker.cjs');
test('TEST activation queue: background recovery, retry delay, parallel leases, cap, unknown and unpaid isolation',{skip:process.env.RUN_COURSE_ACTIVATION_TEST_DB!=='1'},async()=>{
 const env=process.env,base='https://qqlgqasbmbicnmvnlqbr.supabase.co';
 assert.equal(env.ECLADO_ENV,'test');assert.equal(env.SUPABASE_URL,base);assert.equal(env.COURSE_ACTIVATION_PROJECT_REF,'qqlgqasbmbicnmvnlqbr');
 const headers={apikey:env.SUPABASE_SERVICE_ROLE_KEY,Authorization:`Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,'Content-Type':'application/json',Prefer:'return=representation'};
 async function rest(path,method='GET',body){const r=await fetch(base+'/rest/v1/'+path,{method,headers,...(body?{body:JSON.stringify(body)}:{})});assert.ok(r.ok,`TEST REST ${r.status}: ${path.split('?')[0]}`);return r.status===204?null:r.json();}
 const existing=await rest('course_guest_signups?select=activation_state,activation_retryable,activation_next_at,course_orders(status)');
 assert.equal(existing.some(g=>g.course_orders.status==='paid'&&(['pending','waiting','sending'].includes(g.activation_state)||(g.activation_retryable&&Date.parse(g.activation_next_at)<=Date.now()))),false,'Other due jobs must not be touched by integration test');
 const source=(await rest('course_orders?id=eq.'+env.COURSE_ACTIVATION_FIXTURE_ORDER_ID+'&select=course_id,payer_id,payer_role,course_name,unit_price_twd,payment_due_at'))[0];assert.ok(source);
 const id=crypto.randomUUID();let created=false;
 const patch=body=>rest('course_guest_signups?order_id=eq.'+id,'PATCH',body);
 const get=async()=> (await rest('course_guest_signups?order_id=eq.'+id+'&select=*'))[0];
 let mailCalls=0,responseStatus=200;
 const fetchImpl=async(url,init)=>{if(String(url).startsWith(base+'/auth/v1/otp?')){mailCalls++;assert.equal(JSON.parse(init.body).create_user,false);return new Response(JSON.stringify(responseStatus===200?{}:{code:responseStatus===429?'over_email_send_rate_limit':responseStatus===422?'email_address_invalid':'unexpected_failure'}),{status:responseStatus});}return fetch(url,init);};
 const worker=()=>run({env,fetchImpl,limit:1});
 const reset=()=>patch({activation_state:'pending',activation_attempts:0,activation_retryable:false,activation_next_at:null,activation_lease:null});
 try{
  await rest('course_orders','POST',{...source,id,payer_name:'TEST disposable activation-worker fixture',request_id:crypto.randomUUID(),request_payload:{test:'activation-worker'},paid_seats:1,total_twd:source.unit_price_twd,status:'pending'});created=true;
  await rest('course_guest_signups','POST',{order_id:id,secret_hash:crypto.randomBytes(32).toString('hex'),activation_state:'pending'});
  assert.equal((await worker()).sent,0);assert.equal(mailCalls,0,'Unpaid skipped');
  await rest('course_orders?id=eq.'+id,'PATCH',{status:'paid',paid_at:new Date().toISOString()});
  await patch({activation_state:'waiting'}); // Simulate missed immediate dispatch.
  responseStatus=429;assert.equal((await worker()).failed,1);let row=await get();assert.equal(row.activation_attempts,1);assert.equal(row.activation_retryable,true);assert.ok(Date.parse(row.activation_next_at)>Date.now()+40000);
  await worker();assert.equal(mailCalls,1,'No retry before next due time');
  await patch({activation_next_at:new Date(Date.now()-1000).toISOString()});responseStatus=200;
  const results=await Promise.all([worker(),worker()]);assert.equal(results.reduce((s,r)=>s+r.sent,0),1);assert.equal(mailCalls,2);assert.equal((await get()).activation_state,'sent');await worker();assert.equal(mailCalls,2,'Sent never resent');
  await reset();responseStatus=429;
  for(let n=1;n<=5;n++){assert.equal((await worker()).failed,1);row=await get();assert.equal(row.activation_attempts,n);if(n<5)await patch({activation_next_at:new Date(Date.now()-1000).toISOString()});}
  assert.equal(row.activation_retryable,false);assert.equal(row.activation_next_at,null);const cappedCalls=mailCalls;await worker();assert.equal(mailCalls,cappedCalls,'Retry cap enforced');
  assert.equal(await rest('rpc/requeue_failed_course_activation','POST',{p_order_id:id,p_reason:'retry_limit_reviewed'}),true);
  assert.equal((await get()).activation_retry_history.length,1);responseStatus=200;assert.equal((await worker()).sent,1);
  assert.equal(await rest('rpc/requeue_failed_course_activation','POST',{p_order_id:id,p_reason:'configuration_fixed'}),false,'Sent cannot be manually resent');
  await reset();responseStatus=422;await worker();assert.equal((await get()).activation_retryable,false);const permanentCalls=mailCalls;await worker();assert.equal(mailCalls,permanentCalls);
  await reset();responseStatus=500;await worker();assert.equal((await get()).activation_state,'unknown');assert.equal(await rest('rpc/requeue_failed_course_activation','POST',{p_order_id:id,p_reason:'configuration_fixed'}),false,'Unknown cannot be blindly reset');const unknownCalls=mailCalls;await worker();assert.equal(mailCalls,unknownCalls,'Ambiguous 5xx not resent');
  await reset();const job=await rest('rpc/claim_course_activation','POST',{});assert.equal(job.order_id,id);
  await patch({activation_at:new Date(Date.now()-360000).toISOString()});await worker();assert.equal((await get()).activation_state,'unknown');
  assert.equal(await rest('rpc/complete_course_activation_attempt','POST',{p_order_id:id,p_lease:job.lease,p_result:'sent'}),false,'Stale lease cannot overwrite unknown');
  console.log('TEST queue verified; SMTP simulated, no recipient emails sent; disposable order removed in finally.');
 }finally{if(created){await rest('course_guest_signups?order_id=eq.'+id,'DELETE');await rest('course_orders?id=eq.'+id,'DELETE');}}
});
