const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {guestDatabase}=require('../support/course-guest-db.cjs');
const {createCourseGuestPayments}=require('../../payment-api/course-guest-payments.cjs');
const {createCourseInvitations}=require('../../payment-api/course-invitations.cjs');
const {mountCoursePaymentRoutes}=require('../../payment-api/course-payments.cjs');
const secret=()=>crypto.randomBytes(32).toString('hex');

async function serviceFixture() {
  const f=await guestDatabase(),routes={},bank=new Map(),mail=[];let authCreates=0,authFails=false,bankUnknown=false;
  const origin='http://localhost:3000';
  const deps={rpc:f.rpc,storefrontOrigin:origin,resumeSecret:'test-resume-secret-with-at-least-32-bytes',rateLimit:async()=>true,
    authenticate:async req=>req.user||null,
    authAdmin:async(_action,body)=>{
      if(authFails)throw Error('Temporary auth failure');authCreates++;
      const id=await f.member(body.email,'consumer',false);
      await f.db.exec('reset role');await f.query("update auth.users set raw_app_meta_data='{\"course_invitation_signup\":true}' where id=$1",[id]);
    },
    sendResume:async(job,url)=>{mail.push({job,url});return 'accepted';},
    sendAdminAlert:async()=> 'accepted',
    buildCreateBody:args=>({...args,OrderNo:args.orderNo,Amount:args.amount*100,PayType:args.payType}),
    callOrderApi:async(_action,inner)=>{
      const n=inner.OrderNo,tx='tx-'+n;assert.equal(bank.has(n),false,'Never create a bank payment twice');
      bank.set(n,{inner,tx,status:'pending'});
      const data={Status:'S',TSNo:tx};
      if(inner.PayType==='A')data.ATMParam={WebAtmURL:'https://bank.example.test/atm/'+n,AtmPayNo:'12345678901234'};
      else if(inner.PayType==='C')data.CardParam={CardPayURL:'https://bank.example.test/card/'+n};
      else data.MobileParam={MobilePayURL:'https://bank.example.test/mobile/'+n};
      return {data};
    },
    requireCreatedPayment:(data,inner)=>assert.equal(data.TSNo,'tx-'+inner.OrderNo),
    requireBankPaymentAmount:(payment,target)=>{
      assert.equal(payment.raw.orderQuery.OrderList[0].Amount,target.total*100);
      if(target.provider_transaction_no)assert.equal(payment.tsNo,target.provider_transaction_no);
    },
    formatSinopacDeadline:expires=>({expireDate:new Date(expires).toISOString().slice(0,10).replaceAll('-',''),expireTime:'1200'}),
    coursePaymentAbsent:async provider=>!bank.has(provider),
    resolvePayment:async body=>{
      if(bankUnknown)throw Error('Bank unavailable');const n=body.OrderNo||body.orderNo,b=bank.get(n);if(!b)throw Error('Bank not created');
      const type=b.inner.PayType,status=b.status==='paid'?`1${type}400`:b.status==='expired'?`1${type}250`:`1${type}100`;
      return {orderNo:n,payType:type,payStatus:status,payFlag:status,tsNo:b.tx,
        raw:{orderQuery:{OrderList:[{OrderNo:n,Amount:b.inner.Amount}]},payQuery:{}}};
    },
    requirePaymentOrderHints:()=>{},
  };
  const app={post:(path,fn)=>{routes['POST '+path]=fn;},get:(path,fn)=>{routes['GET '+path]=fn;}};
  const guest=createCourseGuestPayments(deps);guest.mount(app);
  const invitations=createCourseInvitations({...deps,guestDraftPayments:guest});invitations.mount(app);
  mountCoursePaymentRoutes(app,{...deps,guestDraftPayments:guest,authenticateGuest:invitations.guest});
  async function request(path,body,token,user){let status=200,payload;const res={set(){},status(n){status=n;return this;},json(data){payload=data;return this;},redirect(n,url){status=n;payload={url};}};
    if(path==='/api/courses/invitations/register'&&!Object.hasOwn(body,'guestPaymentFlow'))body={...body,guestPaymentFlow:'draft-v1'};
    await routes['POST '+path]({body,headers:{...(token?{'x-course-guest-token':token}:{}),...(user?{authorization:'Bearer signed'}:{})},user},res);return {status,payload};}
  return {...f,guest,deps,bank,mail,request,authCreates:()=>authCreates,setAuthFailure:v=>authFails=v,setBankUnknown:v=>bankUnknown=v};
}

test('an old cached invitation page is told to refresh before creating any draft, member or payment',{skip:!process.env.PGLITE_MODULE},async()=>{
 const f=await serviceFixture();try{
  const c=await f.course();const r=await f.request('/api/courses/invitations/register',{code:c.code,name:'學生',email:'cached@example.test',requestId:crypto.randomUUID(),guestToken:secret(),guestPaymentFlow:null});
  assert.equal(r.status,409);assert.match(r.payload.error,/重新整理/);assert.equal(f.authCreates(),0);assert.equal(f.bank.size,0);
  await f.db.exec('reset role');assert.equal((await f.query('select count(*) n from course_guest_payment_drafts'))[0].n,0);
  assert.equal((await f.query('select count(*) n from course_orders'))[0].n,0);
 }finally{await f.db.close();}
});

test('four payment methods: no account/roster before payment, repeated entry recovers one draft, bank callback creates one registration',{skip:!process.env.PGLITE_MODULE},async()=>{
  const f=await serviceFixture();try{
    for(const method of ['atm','card','apple','google']){
      const c=await f.course(),token=secret(),email=method+'@example.test';
      const body={code:c.code,name:'測試學員',email,guestToken:token,requestId:crypto.randomUUID()};
      const prepared=await f.request('/api/courses/invitations/register',body);assert.equal(prepared.status,200);assert.ok(prepared.payload.draft);
      const draft=prepared.payload.draft;
      assert.equal(f.authCreates(),['atm','card','apple','google'].indexOf(method));
      const start=await f.request('/api/courses/invitations/draft/start',{draftId:draft.id,paymentMethod:method},token);
      assert.equal(start.status,200);assert.equal(start.payload.paymentMethod,method);
      const provider=[...f.bank.keys()].at(-1);assert.ok(start.payload.paymentLink);
      const again=await f.request('/api/courses/invitations/draft/start',{draftId:draft.id,paymentMethod:method},token);
      assert.equal(again.payload.paymentLink,start.payload.paymentLink,'Reuse active bank payment');
      const duplicate=await f.request('/api/courses/invitations/register',{...body,guestToken:secret(),requestId:crypto.randomUUID()});
      assert.equal(duplicate.status,202);assert.deepEqual(duplicate.payload,{recovery_required:true,guest:true});
      const letter=f.mail.at(-1);assert.equal(letter.job.email,email);assert.equal(new URL(letter.url).searchParams.has('resume'),false,'Token belongs in fragment, not HTTP logs');
      const recovered=await f.request('/api/courses/invitations/resume/exchange',{token:new URLSearchParams(new URL(letter.url).hash.slice(1)).get('resume')});
      assert.equal(recovered.status,200);assert.equal(recovered.payload.target.id,draft.id);
      const wrong=await f.request('/api/courses/invitations/draft/status',{draftId:draft.id},secret());assert.equal(wrong.status,401);
      f.bank.get(provider).status='paid';
      const callback=await f.request('/api/courses/payment-notify',{OrderNo:provider});assert.equal(callback.status,200);
      await f.request('/api/courses/payment-notify',{OrderNo:provider});
      const status=await f.request('/api/courses/invitations/draft/status',{draftId:draft.id},recovered.payload.guestToken);
      assert.equal(status.payload.draft.status,'paid');
      await f.db.exec('reset role');
      assert.equal((await f.query('select count(*) n from course_orders where course_id=$1',[c.id]))[0].n,1);
      assert.equal((await f.query('select count(*) n from course_registrations where course_id=$1',[c.id]))[0].n,1);
    }
    assert.equal(f.authCreates(),4);
  }finally{await f.db.close();}
});

test('paid auth outage remains durable and visible; retry reuses a member created meanwhile through LINE',{skip:!process.env.PGLITE_MODULE},async()=>{
  const f=await serviceFixture();try{
    const c=await f.course(),token=secret();
    const r=await f.request('/api/courses/invitations/register',{code:c.code,name:'學生',email:'later@example.test',guestToken:token,requestId:crypto.randomUUID()});
    await f.request('/api/courses/invitations/draft/start',{draftId:r.payload.draft.id,paymentMethod:'card'},token);
    const provider=[...f.bank.keys()][0];f.bank.get(provider).status='paid';f.setAuthFailure(true);
    assert.equal((await f.request('/api/courses/payment-notify',{OrderNo:provider})).status,200,'Receipt is acknowledged after durable storage even if auth is down');
    const status=await f.request('/api/courses/invitations/draft/status',{draftId:r.payload.draft.id},token);assert.equal(status.payload.draft.status,'processing');
    await f.as(f.admin);const issues=await f.scalar('select get_admin_course_guest_payment_issues($1) value',[c.id]);assert.equal(issues.length,1);
    const uid=await f.member('later@example.test','pro');await f.db.exec('reset role');await f.query("update profiles set line_user_id='existing-line' where id=$1",[uid]);
    f.setAuthFailure(false);await f.as(f.admin);await f.scalar('select retry_course_guest_fulfillment($1) value',[r.payload.draft.id]);
    const result=await f.guest.fulfill();assert.ok(result.order_id);assert.equal(f.authCreates(),0);
    await f.db.exec('reset role');const profile=(await f.query('select role,line_user_id from profiles where id=$1',[uid]))[0];assert.deepEqual(profile,{role:'pro',line_user_id:'existing-line'});
  }finally{await f.db.close();}
});

test('expired credit-card attempt is renewed only after bank proof, with the original method and complete attempt audit',{skip:!process.env.PGLITE_MODULE},async()=>{
  const f=await serviceFixture();try{
    const c=await f.course(),token=secret();const result=await f.request('/api/courses/invitations/register',{
      code:c.code,name:'學生',email:'renew@example.test',guestToken:token,requestId:crypto.randomUUID()});const id=result.payload.draft.id;
    await f.request('/api/courses/invitations/draft/start',{draftId:id,paymentMethod:'card'},token);const original=[...f.bank.keys()][0];
    await f.db.exec('reset role');await f.query("update course_guest_payment_attempts set link_expires_at=now()-interval '1 minute' where draft_id=$1",[id]);
    f.setBankUnknown(true);assert.equal((await f.request('/api/courses/invitations/draft/start',{draftId:id,paymentMethod:'atm'},token)).status,503);assert.equal(f.bank.size,1);
    f.setBankUnknown(false);assert.equal((await f.request('/api/courses/invitations/draft/start',{draftId:id,paymentMethod:'atm'},token)).status,409);assert.equal(f.bank.size,1);
    f.bank.get(original).status='expired';const renewed=await f.request('/api/courses/invitations/draft/start',{draftId:id,paymentMethod:'atm'},token);
    assert.equal(renewed.status,200);assert.equal(renewed.payload.paymentMethod,'card');assert.equal(f.bank.size,2);
    f.bank.get([...f.bank.keys()][1]).status='paid';await f.request('/api/courses/payment-notify',{OrderNo:[...f.bank.keys()][1]});
    await f.db.exec('reset role');assert.equal((await f.query('select count(*) n from course_payment_attempts'))[0].n,2);
    // Even after promotion copied both attempts into the member audit, an old
    // attempt receiving money must use the draft's duplicate-payment handling.
    f.bank.get(original).status='paid';
    assert.equal((await f.request('/api/courses/payment-notify',{OrderNo:original})).status,200);
    await f.as(f.admin);const issues=await f.scalar('select get_admin_course_guest_payment_issues($1) value',[c.id]);
    assert.equal(issues[0].reason,'duplicate_payment');
    await f.db.exec('reset role');assert.equal((await f.query('select count(*) n from course_registrations'))[0].n,1);
  }finally{await f.db.close();}
});

test('legacy passwordless unpaid enrollment is recovered through email without another registration or account',{skip:!process.env.PGLITE_MODULE},async()=>{
  const f=await serviceFixture();try{
    const c=await f.course(),uid=await f.member('old-guest@example.test','consumer',false);
    const legacy=await f.rpc('create_invited_course_registration',{p_code:c.code,p_member_id:uid,p_name:'舊版學員',p_request_id:crypto.randomUUID(),p_secret_hash:secret()});
    const response=await f.request('/api/courses/invitations/register',{code:c.code,name:'重新輸入',email:'old-guest@example.test',guestToken:secret(),requestId:crypto.randomUUID()});
    assert.equal(response.status,202);assert.equal(f.authCreates(),0);
    const token=new URLSearchParams(new URL(f.mail[0].url).hash.slice(1)).get('resume');
    const recovery=await f.request('/api/courses/invitations/resume/exchange',{token});assert.equal(recovery.payload.kind,'order');assert.equal(recovery.payload.target.id,legacy.id);
    const payment=await f.request('/api/courses/payment/start',{orderId:legacy.id,paymentMethod:'card'},recovery.payload.guestToken);
    assert.equal(payment.status,200);assert.equal(payment.payload.paymentMethod,'card');
    await f.db.exec('reset role');assert.equal((await f.query('select count(*) n from course_orders'))[0].n,1);
    assert.equal((await f.query('select count(*) n from course_guest_payment_drafts'))[0].n,0);
  }finally{await f.db.close();}
});

test('cutoff and late captured payment go to manual review without creating an account; cleanup preserves paid and ambiguous attempts',{skip:!process.env.PGLITE_MODULE},async()=>{
  const f=await serviceFixture();try{
    const c=await f.course(),token=secret();const response=await f.request('/api/courses/invitations/register',{
      code:c.code,name:'學生',email:'late@example.test',guestToken:token,requestId:crypto.randomUUID()});const id=response.payload.draft.id;
    await f.request('/api/courses/invitations/draft/start',{draftId:id,paymentMethod:'atm'},token);const provider=[...f.bank.keys()][0];
    await f.db.exec('reset role');await f.query("update courses set starts_at=now()+interval '29 minutes',ends_at=now()+interval '149 minutes' where id=$1",[c.id]);
    assert.equal((await f.request('/api/courses/invitations/draft/start',{draftId:id},token)).status,409);
    f.bank.get(provider).status='paid';assert.equal((await f.request('/api/courses/payment-notify',{OrderNo:provider})).status,200);
    assert.equal(f.authCreates(),0);const status=await f.request('/api/courses/invitations/draft/status',{draftId:id},token);assert.equal(status.payload.draft.status,'review');
    await f.as(f.admin);assert.equal((await f.scalar('select get_admin_course_guest_payment_issues($1) value',[c.id]))[0].reason,'late_payment');
    await f.db.exec('reset role');await f.query("update course_guest_payment_drafts set created_at=now()-interval '60 days' where id=$1",[id]);
    assert.equal(await f.rpc('cleanup_course_guest_payment_drafts',{}),0);
    await f.db.exec('reset role');assert.equal((await f.query('select email from course_guest_payment_drafts where id=$1',[id]))[0].email,'late@example.test');
  }finally{await f.db.close();}
});

test('verified LINE account joins its pending draft without changing ownership or opening another bank payment',{skip:!process.env.PGLITE_MODULE},async()=>{
  const f=await serviceFixture();try{
    const c=await f.course(),token=secret(),body={code:c.code,name:'學生',email:'line-during@example.test',guestToken:token,requestId:crypto.randomUUID()};
    const first=await f.request('/api/courses/invitations/register',body);
    await f.request('/api/courses/invitations/draft/start',{draftId:first.payload.draft.id,paymentMethod:'atm'},token);
    const uid=await f.member(body.email,'consumer',true),newToken=secret();
    const attached=await f.request('/api/courses/invitations/register',{...body,email:'ignored@example.test',guestToken:newToken},null,{id:uid,email:body.email});
    assert.equal(attached.status,200);assert.equal(attached.payload.draft.id,first.payload.draft.id);
    const bank=await f.request('/api/courses/invitations/draft/start',{draftId:attached.payload.draft.id,paymentMethod:'card'},newToken);
    assert.equal(bank.payload.paymentMethod,'atm');assert.equal(f.bank.size,1);
    await f.db.exec('reset role');assert.equal((await f.query('select count(*) n from course_orders'))[0].n,0);
  }finally{await f.db.close();}
});
module.exports={serviceFixture};
