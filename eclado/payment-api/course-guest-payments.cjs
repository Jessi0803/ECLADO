const crypto=require('node:crypto');
const {methods,isCapturedCoursePayment}=require('./course-payments.cjs');
const {isAmbiguousGatewayFailure}=require('./assisted-orders');
const CODE=/^[a-f0-9]{32}$/,UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i,TOKEN=/^[a-f0-9]{64}$/;
const hash=s=>crypto.createHash('sha256').update(s).digest('hex');

function createCourseGuestPayments(deps) {
  const {rpc,authenticate,rateLimit,authAdmin,storefrontOrigin,resumeSecret,sendResume,sendAdminAlert,onFulfilled,
    buildCreateBody,callOrderApi,requireCreatedPayment,resolvePayment,coursePaymentAbsent,requireBankPaymentAmount,formatSinopacDeadline}=deps;
  if(typeof resumeSecret!=='string'||Buffer.byteLength(resumeSecret)<32)throw Error('Guest payment recovery secret is required');
  const origin=new URL(storefrontOrigin).origin;
  async function prepare(body,user=null) {
    if(!TOKEN.test(body.guestToken||''))throw Error('Invalid guest capability');
    const coupon=typeof body.couponCode==='string'&&body.couponCode.trim();
    if(coupon&&!deps.courseCouponsEnabled)throw Error('課程優惠碼尚未開放');
    const result=await rpc(coupon?'prepare_course_guest_payment_with_coupon':'prepare_course_guest_payment',{
      p_code:body.code,p_name:body.name.trim(),p_email:user?.email||String(body.email||'').trim().toLowerCase(),
      p_session_hash:hash(body.guestToken),p_member_id:user?.id||null,
      ...(coupon?{p_coupon_code:coupon,p_expected_total:body.expectedTotal}:{}),
    });
    if(result?.recovery_required){
      // Queue is durable. A failed delivery must not create a user or a second payment draft.
      try{await dispatchResume();}catch{/* Worker continues the durable job. */}
    }
    if(result?.draft?.full_discount&&result.draft.total_twd===0){
      await fulfill(result.draft.id);
      result.draft=await rpc('get_course_guest_draft',{p_id:result.draft.id,p_session_hash:hash(body.guestToken)});
    }
    return result;
  }
  async function fulfill(id=null) {
    const job=await rpc('claim_course_guest_fulfillment',{p_id:id});if(!job)return null;
    try {
      let member=await rpc('find_course_invitee',{p_email:job.email});
      if(!member){
        try{await authAdmin('create',{email:job.email,name:job.name});}catch{/* A parallel LINE/email signup may have won. */}
        member=await rpc('find_course_invitee',{p_email:job.email});
      }
      if(!member?.id)throw Error('Member unavailable');
      await rpc('ensure_course_invitee_profile',{p_member_id:member.id});
      const result=await rpc('complete_course_guest_fulfillment',{p_id:job.id,p_lease:job.lease,p_member_id:member.id});
      if(result?.order_id&&onFulfilled){try{await onFulfilled();}catch{/* Existing activation queue remains pending. */}}
      return result;
    }catch{
      await rpc('fail_course_guest_fulfillment',{p_id:job.id,p_lease:job.lease});
      return {processing:true};
    }
  }
  async function reconcileIfKnown(payment) {
    const target=await rpc('get_course_guest_payment_target',{p_provider:payment.orderNo});
    return target?reconcile(payment,target):null;
  }
  async function reconcile(payment,knownTarget) {
    const target=knownTarget||await rpc('get_course_guest_payment_target',{p_provider:payment.orderNo});
    const method=methods[target?.payment_method];
    if(!target||!method||method.payType!==payment.payType)throw Error('Unknown guest course payment');
    if(!isCapturedCoursePayment(payment,method))return {target};
    requireBankPaymentAmount({...payment,paid:true},target);
    const summary=await rpc('confirm_course_guest_payment',{p_provider:payment.orderNo,
      p_amount_cents:Number(payment.raw.orderQuery.OrderList[0].Amount),p_transaction:payment.tsNo});
    if(summary?.status==='processing')await fulfill(target.id);
    return {target,summary};
  }
  async function closeVerifiedAttempt(claim) {
    if(!claim.provider_order_no||Date.parse(claim.link_expires_at)>Date.now())return false;
    let status;
    if(claim.attempt_state==='creating'&&coursePaymentAbsent&&await coursePaymentAbsent(claim.provider_order_no))status='NOT_CREATED';
    else{
      const payment=await resolvePayment({OrderNo:claim.provider_order_no});
      const verified=await reconcile(payment);if(verified.summary)return false;
      requireBankPaymentAmount({...payment,paid:true},verified.target);
      const terminal=claim.payment_method==='atm'?['1A250']:claim.payment_method==='card'?['1C250','1C350','1C351']:['1M250','1M350','1M351'];
      if(!terminal.includes(payment.payStatus)||(payment.payFlag&&!terminal.includes(payment.payFlag)))return false;
      status=payment.payStatus;
    }
    return rpc('close_course_guest_payment_attempt',{p_provider:claim.provider_order_no,p_bank_status:status});
  }
  async function authorized(req,id) {
    const token=String(req.headers?.['x-course-guest-token']||'');
    if(!TOKEN.test(token)||!UUID.test(id||''))return null;
    if(req.headers?.authorization){const user=await authenticate(req).catch(()=>null);if(!user)return null;}
    const sessionHash=hash(token),draft=await rpc('get_course_guest_draft',{p_id:id,p_session_hash:sessionHash});
    return draft?{draft,sessionHash}:null;
  }
  function mount(app) {
    app.post('/api/courses/invitations/resume/request',async(req,res)=>{
      res.set('Cache-Control','no-store');
      if(!await rateLimit(req,res,'course-guest-resume',6))return;
      const {code}=req.body||{},email=String(req.body?.email||'').trim().toLowerCase();
      if(!CODE.test(code||'')||email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email))return res.status(400).json({error:'請確認邀請連結與 Email。'});
      try{
        await rpc('request_course_guest_resume',{p_code:code,p_email:email});
        try{await dispatchResume();}catch{/* Safe generic response, durable delivery. */}
        return res.status(202).json({recovery_required:true});
      }catch{return res.status(503).json({error:'暫時無法處理，請稍後再試。'});}
    });
    app.post('/api/courses/invitations/resume/exchange',async(req,res)=>{
      res.set('Cache-Control','no-store');
      if(!await rateLimit(req,res,'course-guest-exchange',12))return;
      const token=req.body?.token;
      if(!TOKEN.test(token||''))return res.status(400).json({error:'續付連結已失效，請重新索取。'});
      try{
        const session=crypto.randomBytes(32).toString('hex');
        const result=await rpc('exchange_course_guest_resume',{p_token_hash:hash(token),p_session_hash:hash(session)});
        if(!result)return res.status(410).json({error:'續付連結已使用或到期，請重新索取。'});
        return res.json({...result,guestToken:session});
      }catch{return res.status(503).json({error:'暫時無法開啟付款資料，請稍後再試。'});}
    });
    for(const action of ['start','status'])app.post('/api/courses/invitations/draft/'+action,async(req,res)=>{
      res.set('Cache-Control','no-store');
      if(!UUID.test(req.body?.draftId||''))return res.status(400).json({error:'付款申請編號有誤'});
      const requested=req.body.paymentMethod||'card';
      if(action==='start'&&(typeof requested!=='string'||!Object.hasOwn(methods,requested)))return res.status(400).json({error:'請選擇有效的付款方式'});
      if(!await rateLimit(req,res,'course-guest-payment:'+action,action==='start'?20:45))return;
      try{
        const access=await authorized(req,req.body.draftId);if(!access)return res.status(401).json({error:'付款存取已到期，請透過 Email 索取續付連結。'});
        if(access.draft.full_discount&&access.draft.total_twd===0){
          await fulfill(access.draft.id);
          return res.json({draft:await rpc('get_course_guest_draft',{p_id:access.draft.id,p_session_hash:access.sessionHash})});
        }
        let claim=await rpc('claim_course_guest_payment',{p_id:access.draft.id,p_session_hash:access.sessionHash,p_create:action==='start'});
        if(!claim)return res.status(404).json({error:'找不到付款申請'});
        if(['paid','processing'].includes(claim.summary.status)){
          await fulfill(access.draft.id);
          return res.json({draft:await rpc('get_course_guest_draft',{p_id:access.draft.id,p_session_hash:access.sessionHash})});
        }
        if(['review','closed'].includes(claim.summary.status))return res.json({draft:claim.summary});
        if(action==='status'){
          if(claim.provider_order_no){await reconcile(await resolvePayment({OrderNo:claim.provider_order_no}));}
          return res.json({draft:await rpc('get_course_guest_draft',{p_id:access.draft.id,p_session_hash:access.sessionHash})});
        }
        if(!claim.eligible)return res.status(409).json({error:'付款已於開課前 30 分鐘截止。如仍希望參加，請主動聯繫客服。'});
        if(claim.payment_url)return res.json({paymentMethod:claim.payment_method,paymentLink:claim.payment_url,
          atmAccount:claim.summary.atm_account,atmDueAt:claim.summary.atm_due_at,linkExpiresAt:claim.link_expires_at});
        if(claim.provider_order_no){
          const closed=await closeVerifiedAttempt(claim);
          if(!closed){
            const latest=await rpc('get_course_guest_draft',{p_id:access.draft.id,p_session_hash:access.sessionHash});
            if(latest.status!=='pending')return res.json({draft:latest});
            return res.status(409).json({error:'銀行付款結果仍在確認中，請稍後查詢；請勿重複付款。'});
          }
        }
        claim=await rpc('create_course_guest_payment_attempt',{p_id:access.draft.id,p_session_hash:access.sessionHash,p_method:requested});
        if(claim?.method_unavailable)return res.status(409).json({error:'虛擬帳號匯款單筆上限為 NT$ 30,000，請選擇其他付款方式。'});
        if(!claim?.create_attempt)return res.status(409).json({error:'付款處理中，請稍後查詢原付款狀態。'});
        const method=methods[claim.payment_method],publicOrigin=deps.paymentPublicOrigin||'https://pay.ecladotaiwan.com';
        const inner=buildCreateBody({orderNo:claim.provider_order_no,amount:claim.summary.total_twd,payType:method.payType,
          choosePay:method.choosePay,...(method.payType==='A'?formatSinopacDeadline(claim.link_expires_at):{}),expMinutes:claim.minutes,
          returnUrl:new URL('/courses/payment-return',publicOrigin).href});
        inner.BackendURL=new URL('/api/courses/payment-notify',publicOrigin).href;inner.PrdtName='ECLADO專業課程';
        const {data}=await callOrderApi('OrderCreate',inner);
        if(data?.Status==='F'&&!isAmbiguousGatewayFailure(data))return res.status(409).json({error:'銀行未建立付款，請稍後查詢付款狀態。'});
        requireCreatedPayment(data,inner);
        const url=new URL(data[method.field][method.link]);if(url.protocol!=='https:'||url.username||url.password)throw Error('Invalid bank URL');
        const account=method.payType==='A'?String(data.ATMParam.AtmPayNo):null;
        const stored=await rpc('store_course_guest_payment_link',{p_provider:claim.provider_order_no,p_url:url.href,p_transaction:data.TSNo,p_atm:account});
        if(!stored)throw Error('Bank link persistence uncertain');
        const latest=await rpc('get_course_guest_draft',{p_id:access.draft.id,p_session_hash:access.sessionHash});
        if(latest?.status!=='pending')return res.json({draft:latest});
        return res.json({paymentLink:url.href,paymentMethod:claim.payment_method,atmAccount:account,
          atmDueAt:account?claim.link_expires_at:null,linkExpiresAt:claim.link_expires_at});
      }catch{return res.status(503).json({error:'暫時無法確認付款，請保留此頁或透過 Email 找回原付款，請勿重複付款。'});}
    });
  }
  async function dispatchResume() {
    const job=await rpc('claim_course_guest_resume_mail',{});if(!job)return null;
    const token=crypto.createHmac('sha256',resumeSecret).update('course-resume:'+job.id+':'+job.nonce).digest('hex');
    if(!await rpc('store_course_guest_resume_token',{p_id:job.id,p_lease:job.lease,p_hash:hash(token)}))throw Error('Resume lease rejected');
    const url=new URL('/course-invitation',origin);url.searchParams.set('invite',job.code);url.hash='resume='+token;
    let result;try{result=await sendResume(job,url.href);}catch{result='retry';}
    if(!['accepted','retry','permanent','unknown'].includes(result))result='unknown';
    if(!await rpc('complete_course_guest_resume_mail',{p_id:job.id,p_lease:job.lease,p_result:result}))throw Error('Resume completion rejected');
    return {result};
  }
  async function maintenance({limit=5}={}) {
    if(!Number.isInteger(limit)||limit<1||limit>5)throw Error('Invalid maintenance batch');
    const counts={bank_checked:0,bank_unknown:0,fulfilled:0,processing:0,resume_sent:0,resume_failed:0,admin_alert_sent:0,admin_alert_failed:0};
    for(let n=0;n<Math.min(1,limit);n++){
      const job=await rpc('claim_course_guest_bank_check',{});if(!job)break;
      try{
        const payment=await resolvePayment({OrderNo:job.provider_order_no}),result=await reconcile(payment);
        if(!result.summary&&Date.parse(job.link_expires_at)<=Date.now()){
          requireBankPaymentAmount({...payment,paid:true},result.target);
          const terminal=job.payment_method==='atm'?['1A250']:job.payment_method==='card'?['1C250','1C350','1C351']:['1M250','1M350','1M351'];
          if(terminal.includes(payment.payStatus)&&(!payment.payFlag||terminal.includes(payment.payFlag)))await rpc('close_course_guest_payment_attempt',{p_provider:job.provider_order_no,p_bank_status:payment.payStatus});
        }
        counts.bank_checked++;
      }catch{
        if(job.attempt_state==='creating'&&Date.parse(job.link_expires_at)<=Date.now()&&coursePaymentAbsent&&await coursePaymentAbsent(job.provider_order_no).catch(()=>false)){
          await rpc('close_course_guest_payment_attempt',{p_provider:job.provider_order_no,p_bank_status:'NOT_CREATED'});counts.bank_checked++;
        }else counts.bank_unknown++;
      }
      finally{await rpc('complete_course_guest_bank_check',{p_id:job.id,p_lease:job.lease});}
    }
    for(let n=0;n<limit;n++){const r=await fulfill();if(!r)break;if(r.order_id)counts.fulfilled++;else counts.processing++;}
    for(let n=0;n<limit;n++){const r=await dispatchResume();if(!r)break;if(r.result==='accepted')counts.resume_sent++;else counts.resume_failed++;}
    if(sendAdminAlert)for(let n=0;n<limit;n++){
      const job=await rpc('claim_course_guest_admin_alert',{});if(!job)break;
      let result;try{result=await sendAdminAlert(job);}catch{result='retry';}
      if(!['accepted','retry','permanent'].includes(result))result='permanent';
      if(!await rpc('complete_course_guest_admin_alert',{p_id:job.id,p_lease:job.lease,p_result:result}))throw Error('Admin alert completion rejected');
      if(result==='accepted')counts.admin_alert_sent++;else counts.admin_alert_failed++;
    }
    await rpc('cleanup_course_guest_payment_drafts',{});
    if(deps.courseCouponsEnabled)await rpc('release_expired_course_coupon_redemptions',{});
    return {status:'complete',...counts};
  }
  return {mount,prepare,fulfill,reconcile,reconcileIfKnown,dispatchResume,maintenance};
}
module.exports={createCourseGuestPayments};
