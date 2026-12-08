const crypto = require('node:crypto');
const CODE=/^[a-f0-9]{32}$/;const UUID=/^[a-f0-9-]{36}$/i;const SECRET=/^[a-f0-9]{64}$/;
const hash=value=>crypto.createHash('sha256').update(value).digest('hex');
function createCourseInvitations({rpc,authenticate,rateLimit,authAdmin,sendActivation,storefrontOrigin,guestDraftPayments,courseCouponsEnabled=false}) {
 async function guest(req,orderId){
  const token=String(req.headers?.['x-course-guest-token']||'');
  if(!SECRET.test(token)||!UUID.test(orderId||''))return null;
  const id=await rpc('get_course_guest_payer',{p_order_id:orderId,p_secret_hash:hash(token)});return id?{id}:null;
 }
 async function dispatchActivation(){
  const job=await rpc('claim_course_activation',{});if(!job)return null;
  let result='unknown';
  try{result=await sendActivation({...job,redirectTo:new URL((job.existing_member === false ? '/reset-password' : '/login')+'?course_activation='+job.course_id,storefrontOrigin).href});}
  catch{result='unknown';}
  const delivery=typeof result==='string'?{state:result}:result;
  const state=['sent','failed','unknown'].includes(delivery?.state)?delivery.state:'unknown';
  const completed=await rpc('complete_course_activation_attempt',{p_order_id:job.order_id,p_lease:job.lease,p_result:state,
   p_retryable:state==='failed'&&delivery?.retryable===true,p_reason:delivery?.reason||null});
  if(!completed)throw Error('Activation lease completion rejected');
  return {state};
 }
 function mount(app){
  app.post('/api/courses/invitations/quote',async(req,res)=>{
   res.set('Cache-Control','no-store');
   if(!courseCouponsEnabled)return res.status(409).json({error:'課程優惠碼尚未開放'});
   if(!await rateLimit(req,res,'course-invitation-quote',30))return;
   if(!CODE.test(req.body?.code||'')||typeof req.body?.couponCode!=='string'||req.body.couponCode.length>64)return res.status(400).json({error:'請確認邀請連結與優惠碼'});
   try{
    const hasAuth=Boolean(req.headers?.authorization),user=hasAuth?await authenticate(req).catch(()=>null):null;
    if(hasAuth&&!user)return res.status(401).json({error:'登入已逾時，請重新登入'});
    const quote=await rpc('quote_invited_course_coupon',{p_code:req.body.code,p_coupon_code:req.body.couponCode,p_member_id:user?.id||null,p_email:String(req.body.email||'').trim()});
    return res.json({quote});
   }catch(error){const business=(error.rpcCode||error.code)==='22023';return res.status(business?400:503).json({error:business?(error.rpcMessage||error.message):'暫時無法確認優惠碼，請稍後再試。'});}
  });
  app.post('/api/courses/invitations/register',async(req,res)=>{
   res.set('Cache-Control','no-store');
   if(!await rateLimit(req,res,'course-invitation-register',6))return;
   const {code,name,requestId,guestToken}=req.body||{};
   if(req.body?.couponCode!=null&&(typeof req.body.couponCode!=='string'||req.body.couponCode.length>64))return res.status(400).json({error:'優惠碼格式有誤'});
   const coupon=typeof req.body?.couponCode==='string'&&req.body.couponCode.trim();
   if(coupon&&!courseCouponsEnabled)return res.status(409).json({error:'課程優惠碼尚未開放'});
   if(coupon&&(!Number.isInteger(req.body.expectedTotal)||req.body.expectedTotal<0))return res.status(400).json({error:'請重新套用優惠碼'});
   if(!CODE.test(code||'')||typeof name!=='string'||!name.trim()||name.trim().length>50||!UUID.test(requestId||''))return res.status(400).json({error:'請確認姓名與邀請連結'});
   if(guestDraftPayments&&req.body.guestPaymentFlow!=='draft-v1')return res.status(409).json({error:'報名頁面已更新，請重新整理後再試；若已付款請勿重複付款。'});
   try{
    // A supplied but invalid login must never silently register another account.
    const hasAuth=Boolean(req.headers?.authorization);
    const user=hasAuth?await authenticate(req).catch(()=>null):null;
    if(hasAuth&&!user)return res.status(401).json({error:'登入已逾時，請重新登入'});
    if(coupon&&!user&&!guestDraftPayments)return res.status(503).json({error:'課程優惠報名服務尚未就緒，請稍後再試。'});
    if(guestDraftPayments){
     if(!user){
      const result=await guestDraftPayments.prepare(req.body);
      return res.status(result.recovery_required?202:200).json({...result,guest:true});
     }
     // If the student used LINE/registered while a draft was open, attach only after the server verifies the mailbox identity.
     if(user.email){
      const result=await guestDraftPayments.prepare(req.body,user);
      if(result?.draft)return res.json({...result,guest:true});
      if(result?.existing_order)return res.status(409).json({error:'您已報名，請至會員中心查看原報名與付款詳情。'});
     }
    }
    const invitation=await rpc('get_course_invitation',{p_code:code});
    if(!invitation||Date.parse(invitation.payment_due_at)<=Date.now()||Date.parse(invitation.registration_opens_at)>Date.now())return res.status(409).json({error:'邀請連結已失效，或課程目前未開放報名'});
    let memberId=user?.id;
    if(!user){
     const email=String(req.body.email||'').trim().toLowerCase();
     if(email.length>254||!/^\S+@[^\s@]+\.[^\s@]+$/.test(email)||!SECRET.test(guestToken||''))return res.status(400).json({error:'請填寫有效的 Email'});
     let found=await rpc('find_course_invitee',{p_email:email});
     if(!found){
      try{await authAdmin('create',{email,name:name.trim()});}catch{/* A concurrent signup can win; look up again without exposing account existence. */}
      found=await rpc('find_course_invitee',{p_email:email});
     }
     if(!found)throw Error('Member unavailable');memberId=found.id;
     await rpc('ensure_course_invitee_profile',{p_member_id:memberId});
    }
    const order=await rpc(coupon?'create_invited_course_registration_with_coupon':'create_invited_course_registration',{p_code:code,p_member_id:memberId,p_name:name.trim(),p_request_id:requestId,p_secret_hash:user?null:hash(guestToken),
     ...(coupon?{p_coupon_code:coupon,p_expected_total:req.body.expectedTotal}:{})});
    return res.json({order,guest:!user});
   }catch(error){
    const failureCode=error.rpcCode||error.code;
    if(failureCode==='23505')return res.status(409).json({error:'此報名需登入後確認，請勿重複報名。'});
    if(failureCode==='22023')return res.status(400).json({error:error.rpcMessage||error.message});
    return res.status(503).json({error:'目前無法完成報名，請保留此頁稍後再試。'});
   }
  });
 }
 return {mount,guest,dispatchActivation};
}
// Real activation uses the existing Supabase mailer. No access token is ever returned to the guest.
function invitationAuthClients({url,key,fetchImpl=fetch}){
 async function call(path,body){const response=await fetchImpl(url+path,{method:'POST',headers:{apikey:key,Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});if(!response.ok){const detail=await response.json().catch(()=>({}));const error=Error('Auth request failed '+response.status);error.code=detail.error_code||detail.code||String(response.status);error.status=response.status;error.definite=response.status<500;throw error;}return response.json();}
 return {
  authAdmin:(_action,{email,name})=>call('/auth/v1/admin/users',{email,email_confirm:false,app_metadata:{course_invitation_signup:true},user_metadata:{name}}),
  sendActivation:async job=>{try{await call('/auth/v1/otp?redirect_to='+encodeURIComponent(job.redirectTo),{email:job.email,create_user:false});return 'sent';}catch(error){const rateLimited=error.status===429||['over_email_send_rate_limit','over_request_rate_limit'].includes(error.code);
   if(rateLimited)return {state:'failed',retryable:true,reason:'rate_limited'};
   if(error.definite)return {state:'failed',retryable:false,reason:[401,403].includes(error.status)?'configuration':'rejected'};
   return {state:'unknown',retryable:false,reason:error.status?'provider_unconfirmed':'network_unconfirmed'};}},
 };
}
module.exports={createCourseInvitations,invitationAuthClients};
