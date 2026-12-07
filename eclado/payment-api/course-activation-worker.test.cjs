const {test}=require('node:test'),assert=require('node:assert/strict');
const {run}=require('./course-activation-worker.cjs');const {invitationAuthClients,createCourseInvitations}=require('./course-invitations.cjs');
const env={COURSE_ACTIVATION_WORKER_ENABLED:'true',COURSE_ACTIVATION_PROJECT_REF:'qqlgqasbmbicnmvnlqbr',SUPABASE_URL:'https://qqlgqasbmbicnmvnlqbr.supabase.co',SUPABASE_SERVICE_ROLE_KEY:'test-key',COURSE_STOREFRONT_ORIGIN:'http://localhost:3000',ECLADO_ENV:'test'};
test('worker defaults disabled without credentials or network; config check is read only',async()=>{const fetchImpl=()=>{throw Error('Network forbidden');};assert.deepEqual(await run({env:{},fetchImpl}),{status:'disabled'});assert.equal((await run({env,fetchImpl,action:'check'})).networkRequests,0);await assert.rejects(run({env:{...env,SUPABASE_URL:'https://wrong.supabase.co'},fetchImpl}));await assert.rejects(run({env:{...env,COURSE_STOREFRONT_ORIGIN:'http://untrusted.test'},fetchImpl}));});
for(const [status,code,expected] of [
 [429,'over_email_send_rate_limit',{state:'failed',retryable:true,reason:'rate_limited'}],
 [400,'over_email_send_rate_limit',{state:'failed',retryable:true,reason:'rate_limited'}],
 [403,'bad_jwt',{state:'failed',retryable:false,reason:'configuration'}],
 [422,'email_address_invalid',{state:'failed',retryable:false,reason:'rejected'}],
 [500,'unexpected_failure',{state:'unknown',retryable:false,reason:'provider_unconfirmed'}],
])test(`SMTP response ${status}/${code} classified safely`,async()=>{const client=invitationAuthClients({url:env.SUPABASE_URL,key:'test',fetchImpl:async()=>({ok:false,status,json:async()=>({code})})});assert.deepEqual(await client.sendActivation({email:'fixture@example.test',redirectTo:'http://localhost:3000'}),expected);});
test('transport timeout stays unknown instead of being retried',async()=>{const c=invitationAuthClients({url:env.SUPABASE_URL,key:'test',fetchImpl:async()=>{throw Error('timeout');}});assert.equal((await c.sendActivation({})).state,'unknown');});
test('bounded worker records results via lease, only calls activation RPCs, logs no PII',async()=>{let n=0;const completions=[];const fetchImpl=async(url,init)=>{if(url.endsWith('/claim_course_activation'))return {ok:true,json:async()=>++n<=2?{order_id:'test-order',lease:'test-lease',course_id:'test-course',email:'private@example.test',existing_member:false}:null};assert.ok(url.endsWith('/complete_course_activation_attempt'));completions.push(JSON.parse(init.body));return {ok:true,json:async()=>true};};let sends=0;const result=await run({env,fetchImpl,sendActivation:async job=>{assert.match(job.redirectTo,/reset-password/);return ++sends===1?{state:'failed',retryable:true,reason:'rate_limited'}:'sent';}});assert.deepEqual(result,{status:'complete',sent:1,failed:1,unknown:0});assert.equal(completions[0].p_retryable,true);assert.equal(completions[1].p_retryable,false);assert.equal(JSON.stringify(result).includes('private'),false);});
test('failed completion or rejected stale lease aborts rather than sending another job',async()=>{let sends=0;const service=createCourseInvitations({storefrontOrigin:'https://example.test',rpc:async name=>name==='claim_course_activation'?{course_id:'test'}:false,sendActivation:async()=>{sends++;return 'sent';}});await assert.rejects(service.dispatchActivation(),/lease/);assert.equal(sends,1);});
test('guest maintenance uses only the configured API with a cleanup credential, never bank credentials or arbitrary origins',async()=>{
 const configured={...env,COURSE_GUEST_DRAFTS_ENABLED:'true',COURSE_GUEST_PAYMENT_API_URL:'http://127.0.0.1:4297',COURSE_GUEST_PAYMENT_CLEANUP_KEY:'test-cleanup'};
 const calls=[];const fetchImpl=async(url,init)=>{calls.push([url,init]);return url.includes('guest-maintenance')?{ok:true,json:async()=>({status:'complete',bank_checked:1,fulfilled:1})}:{ok:true,json:async()=>null};};
 const result=await run({env:configured,fetchImpl});assert.equal(result.guest.fulfilled,1);
 assert.equal(calls[0][0],'http://127.0.0.1:4297/api/courses/invitations/guest-maintenance/run');
 assert.equal(calls[0][1].headers['X-Cleanup-Key'],'test-cleanup');assert.equal(calls[0][1].headers.Authorization,undefined);
 await assert.rejects(run({env:{...configured,COURSE_GUEST_PAYMENT_API_URL:'https://untrusted.example.test'},fetchImpl}));
 assert.equal((await run({env:configured,action:'check',fetchImpl:()=>{throw Error('No network');}})).networkRequests,0);
});
