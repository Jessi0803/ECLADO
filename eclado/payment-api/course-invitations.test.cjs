const {test}=require('node:test');const assert=require('node:assert/strict');const {createCourseInvitations,invitationAuthClients}=require('./course-invitations.cjs');
const uid='10000000-0000-4000-8000-000000000001',oid='10000000-0000-4000-8000-000000000002',code='a'.repeat(32),secret='b'.repeat(64),rid='10000000-0000-4000-8000-000000000003';
function fixture({signed=false,known=false,authInvalid=false,duplicate=false,existingMember=true}={}){
 const routes={},calls=[];let member=known?{id:uid,role:'pro'}:null,queued=false,sent=0;
 const service=createCourseInvitations({storefrontOrigin:'http://127.0.0.1:4196',rateLimit:async()=>true,
 authenticate:async()=>authInvalid?null:signed?{id:uid}:null,
 authAdmin:async(_action,args)=>{calls.push(['auth',args]);member={id:uid,role:'consumer'};},
 rpc:async(name,args)=>{calls.push([name,args]);switch(name){
 case 'get_course_invitation':return {course_id:uid,payment_due_at:'2035-01-01T00:00:00Z'};
 case 'find_course_invitee':return member;
 case 'ensure_course_invitee_profile':return null;
 case 'create_invited_course_registration':if(duplicate)throw {code:'23505'};return {id:oid,status:'pending',total_twd:1200};
 case 'get_course_guest_payer':return args.p_order_id===oid&&args.p_secret_hash===require('node:crypto').createHash('sha256').update(secret).digest('hex')?uid:null;
 case 'claim_course_activation':if(!queued)return null;queued=false;return {order_id:oid,course_id:uid,email:'student@example.test',lease:rid,existing_member:existingMember};
 case 'complete_course_activation_attempt':return true;default:throw Error('Unexpected RPC '+name);}},
 sendActivation:async job=>{sent++;assert.equal(job.redirectTo,'http://127.0.0.1:4196/'+(existingMember?'login':'reset-password')+'?course_activation='+uid);return 'sent';}});
 service.mount({post:(path,handler)=>routes[path]=handler});
 async function request(body={},headers={}){let status=200,result;const res={set(){},status(n){status=n;return this;},json(v){result=v;return this;}};await routes['/api/courses/invitations/register']({body:{code,name:'學生本人',email:'student@example.test',requestId:rid,guestToken:secret,...body},headers},res);return {status,result};}
 return {service,calls,request,queue:()=>queued=true,sent:()=>sent};
}
test('new guest gets an unconfirmed account and only order-bound access, no login tokens',async()=>{const f=fixture();const r=await f.request();assert.equal(r.status,200);assert.equal(r.result.guest,true);assert.equal(f.calls.filter(c=>c[0]==='auth').length,1);const payload=f.calls.find(c=>c[0]==='create_invited_course_registration')[1];assert.equal(payload.p_member_id,uid);assert.notEqual(payload.p_secret_hash,secret);assert.equal(JSON.stringify(r.result).includes('access_token'),false);assert.equal(f.sent(),0);});
test('existing email reuses the member without recreating auth or changing role/name/password',async()=>{const f=fixture({known:true});await f.request();assert.equal(f.calls.some(c=>c[0]==='auth'),false);assert.equal(f.calls.some(c=>/update|password/.test(c[0])),false);assert.equal(f.calls.find(c=>c[0]==='create_invited_course_registration')[1].p_member_id,uid);});
test('signed-in member identity wins over submitted email and no activation is queued',async()=>{const f=fixture({signed:true});const r=await f.request({email:'someone-else@example.test'},{authorization:'Bearer member'});assert.equal(r.result.guest,false);assert.equal(f.calls.some(c=>c[0]==='find_course_invitee'),false);assert.equal(f.calls.find(c=>c[0]==='create_invited_course_registration')[1].p_secret_hash,null);});
test('invalid login never falls back to unauthenticated signup',async()=>{const f=fixture({authInvalid:true});assert.equal((await f.request({},{authorization:'Bearer invalid'})).status,401);assert.equal(f.calls.length,0);});
test('guest capability is restricted to that single order; guessing another order is denied',async()=>{const f=fixture();assert.deepEqual(await f.service.guest({headers:{'x-course-guest-token':secret}},oid),{id:uid});assert.equal(await f.service.guest({headers:{'x-course-guest-token':secret}},uid),null);assert.equal(await f.service.guest({headers:{'x-course-guest-token':'c'.repeat(64)}},oid),null);});
test('no activation before captured payment; durable mail is not sent twice',async()=>{const f=fixture();assert.equal(await f.service.dispatchActivation(),null);f.queue();assert.deepEqual(await f.service.dispatchActivation(),{state:'sent'});assert.equal(await f.service.dispatchActivation(),null);assert.equal(f.sent(),1);});
test('duplicate response does not expose the existing order or profile',async()=>{const f=fixture({known:true,duplicate:true});const r=await f.request();assert.equal(r.status,409);assert.equal(r.result.order,undefined);assert.equal(JSON.stringify(r.result).includes(uid),false);});

test('new passwordless guest receives first-password setup return, existing member keeps direct course login',async()=>{for(const existingMember of [false,true]){const f=fixture({existingMember});f.queue();assert.deepEqual(await f.service.dispatchActivation(),{state:'sent'});assert.equal(f.sent(),1);}});

test('new guest marker is server-owned app metadata and creation never assigns a password or verified email',async()=>{let body;const clients=invitationAuthClients({url:'https://test.example',key:'test',fetchImpl:async(_url,init)=>{body=JSON.parse(init.body);return {ok:true,json:async()=>({id:uid})};}});await clients.authAdmin('create',{email:'student@example.test',name:'學生'});assert.deepEqual(body,{email:'student@example.test',email_confirm:false,app_metadata:{course_invitation_signup:true},user_metadata:{name:'學生'}});});

test('coupon validation displays only the business message; database and gateway diagnostics remain private',async()=>{
 for(const failure of [
  {rpcCode:'22023',rpcMessage:'優惠碼無效或目前無法使用',message:'Supabase quote failed: private diagnostics'},
  {rpcCode:'42501',rpcMessage:'private permission details',message:'internal error'},
  {message:'Gateway network failure with private details'},
 ]){
  const routes={};createCourseInvitations({courseCouponsEnabled:true,rateLimit:async()=>true,
   rpc:async()=>{throw failure;},authenticate:async()=>null}).mount({post:(path,handler)=>routes[path]=handler});
  let status=200,result;const res={set(){},status(n){status=n;return this;},json(v){result=v;return this;}};
  await routes['/api/courses/invitations/quote']({body:{code,couponCode:'LACAL200',email:'student@example.test'},headers:{}},res);
  assert.equal(status,failure.rpcCode==='22023'?400:503);
  assert.equal(result.error,failure.rpcCode==='22023'?'優惠碼無效或目前無法使用':'暫時無法確認優惠碼，請稍後再試。');
  assert.doesNotMatch(JSON.stringify(result),/private|Supabase|Gateway/);
 }
});
