// Host adapter only: no HTTP listener, dotenv, bank secrets, or new financial logic.
const crypto=require('node:crypto');
const {dispatchRewards,dispatchCourseNotifications,dispatchShoppingCreditNotifications}=require('../api/reward-notification-worker')._private;
const {isCourseNoticeStorageRequest}=require('../api/_course-notice.js');
const ALLOWED=['SUPABASE_URL','SUPABASE_SERVICE_ROLE_KEY','SUPABASE_SERVICE_KEY','LINE_CHANNEL_ACCESS_TOKEN','RESEND_API_KEY','ORDER_EMAIL_FROM','REWARD_NOTIFICATION_ADMIN_EMAILS','INSTRUCTOR_STUDENT_NOTIFICATIONS_ENABLED','COURSE_SHOPPING_CREDIT_ENABLED','SHOPPING_CREDIT_EXPIRATION_ENABLED','SHOPPING_CREDIT_NOTIFICATIONS_ENABLED','COURSE_NOTIFICATIONS_ENABLED','COURSE_STOREFRONT_ORIGIN','COURSE_PAYMENT_REMINDERS_ENABLED'];
function configuration(source){
 if(source.REWARD_BANK_ENCRYPTION_KEYS||source.REWARD_BANK_ACTIVE_KEY_ID)throw Error('bank_keys_forbidden');
 const env=Object.fromEntries(ALLOWED.filter(k=>source[k]).map(k=>[k,source[k]]));
 const ref=String(source.REWARD_WORKER_PROJECT_REF||'');
 if(!/^[a-z0-9]{20}$/.test(ref)||env.SUPABASE_URL!==`https://${ref}.supabase.co`)throw Error('project_configuration');
 if(!(env.SUPABASE_SERVICE_ROLE_KEY||env.SUPABASE_SERVICE_KEY))throw Error('service_configuration');
 if(!env.RESEND_API_KEY||!env.ORDER_EMAIL_FROM||!env.REWARD_NOTIFICATION_ADMIN_EMAILS)throw Error('email_configuration');
 const recipients=env.REWARD_NOTIFICATION_ADMIN_EMAILS.split(',').map(s=>s.trim()).filter(Boolean);
 if(!recipients.length||recipients.some(s=>!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)))throw Error('recipient_configuration');
 return env;
}
// Stable per project and Taiwan date: same-day timeouts reuse the same DB run key.
function dailyRunKey(projectUrl,at){
 const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei',year:'numeric',month:'2-digit',day:'2-digit'}).format(at);
 const bytes=crypto.createHash('sha1').update(`eclado-reward-reconciliation-v1:${projectUrl}:${day}`).digest().subarray(0,16);
 bytes[6]=(bytes[6]&15)|80;bytes[8]=(bytes[8]&63)|128;
 const hex=bytes.toString('hex');return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
async function run({action,source=process.env,fetchImpl=fetch,at=new Date(),runKey}={}){
 if(!['check','dispatch','reconcile'].includes(action))throw Error('action_configuration');
 if(action!=='check'&&source.REWARD_WORKER_ENABLED!=='true')return {status:'disabled',action};
 const env=configuration(source);
 if(action==='check')return {status:'configuration_valid',networkRequests:0};
 const rpcRoot=`${env.SUPABASE_URL}/rest/v1/rpc/`;
 const rpcNames=new Set(['claim_reward_notifications','complete_reward_notification','run_reward_reconciliation']);
 if(env.INSTRUCTOR_STUDENT_NOTIFICATIONS_ENABLED==='true')for(const name of ['claim_instructor_student_notifications','complete_instructor_student_notification'])rpcNames.add(name);
 const courseCreditEnabled = action === 'dispatch' && env.COURSE_SHOPPING_CREDIT_ENABLED === 'true';
 if (courseCreditEnabled) rpcNames.add('grant_finished_course_shopping_credit');
 const creditExpirationEnabled = action === 'dispatch' && env.SHOPPING_CREDIT_EXPIRATION_ENABLED === 'true';
 if (creditExpirationEnabled) rpcNames.add('expire_shopping_credit');
 const creditNotificationsEnabled = action === 'dispatch' && env.SHOPPING_CREDIT_NOTIFICATIONS_ENABLED === 'true';
 if (creditNotificationsEnabled) {
  rpcNames.add('claim_shopping_credit_notification');
  rpcNames.add('complete_shopping_credit_notification');
 }
 const courseNotificationsEnabled = action === 'dispatch' && env.COURSE_NOTIFICATIONS_ENABLED === 'true';
 if (courseNotificationsEnabled) {
  rpcNames.add('claim_course_notification');
  rpcNames.add('complete_course_notification');
 }
 const coursePaymentRemindersEnabled = action === 'dispatch' && env.COURSE_PAYMENT_REMINDERS_ENABLED === 'true';
 if (coursePaymentRemindersEnabled) { rpcNames.add('claim_course_payment_reminder'); rpcNames.add('complete_course_notification'); }
 const restrictedFetch=async(url,options)=>{
  const target=String(url);
  const rpc=target.startsWith(rpcRoot)&&rpcNames.has(target.slice(rpcRoot.length));
  const provider=action==='dispatch'&&['https://api.line.me/v2/bot/message/push','https://api.resend.com/emails'].includes(target);
  const noticeStorage=courseNotificationsEnabled&&isCourseNoticeStorageRequest(env.SUPABASE_URL,target,options?.method);
  if(!rpc&&!provider&&!noticeStorage)throw Error('destination_forbidden');
  return fetchImpl(url,options);
 };
 if (action === 'dispatch') {
  const tasks = [dispatchRewards({env, fetchImpl:restrictedFetch, limit:5})];
  if (courseCreditEnabled) tasks.push(grantCourseShoppingCredit(env, restrictedFetch, rpcRoot).then(courseCredit => ({courseCredit})));
  if (creditExpirationEnabled) {
   tasks.push(expireShoppingCredit(env, restrictedFetch, rpcRoot).then(shoppingCreditExpiration => ({shoppingCreditExpiration})));
  }
  if (creditNotificationsEnabled) {
   tasks.push(dispatchShoppingCreditNotifications({env, fetchImpl:restrictedFetch})
    .then(shoppingCreditNotifications => ({shoppingCreditNotifications})));
  }
  if (courseNotificationsEnabled) {
   tasks.push(dispatchCourseNotifications({env, fetchImpl:restrictedFetch}).then(courseNotifications => ({courseNotifications})));
  }
  if (coursePaymentRemindersEnabled) tasks.push(dispatchCourseNotifications({env, fetchImpl:restrictedFetch, paymentReminders:true}).then(coursePaymentReminders=>({coursePaymentReminders})));
  const results = await Promise.allSettled(tasks);
  const failure = results.find(result => result.status === 'rejected');
  if (failure) throw failure.reason;
  return Object.assign({status:'complete', action}, ...results.map(result => result.value));
 }
 const key=runKey||dailyRunKey(env.SUPABASE_URL,at);
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key))throw Error('run_key_configuration');
 const service=env.SUPABASE_SERVICE_ROLE_KEY||env.SUPABASE_SERVICE_KEY;
 const response=await restrictedFetch(rpcRoot+'run_reward_reconciliation',{method:'POST',signal:AbortSignal.timeout(5000),headers:{apikey:service,Authorization:`Bearer ${service}`,'Content-Type':'application/json'},body:JSON.stringify({p_request_key:key})});
 if(!response.ok)throw Error('reconciliation_request_failed');
 const report=await response.json();
 return {status:report.status||'unknown',action,runKey:key,checked:report.checked||0,findings:report.findings||0};
}
async function shoppingCreditRpc(env, fetchImpl, rpcRoot, name, errorCode) {
 const service = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY;
 const response = await fetchImpl(rpcRoot + name, {
  method: 'POST',
  signal: AbortSignal.timeout(5000),
  headers: {apikey:service, Authorization:`Bearer ${service}`, 'Content-Type':'application/json'},
  body: '{}',
 });
 if (!response.ok) throw Error(errorCode);
 return response.json();
}
async function grantCourseShoppingCredit(env, fetchImpl, rpcRoot) {
 const {status, granted} = await shoppingCreditRpc(
  env, fetchImpl, rpcRoot, 'grant_finished_course_shopping_credit', 'course_credit_request_failed',
 );
 if (!['complete', 'busy'].includes(status) || !Number.isInteger(granted) || granted < 0 || granted > 100) {
  throw Error('course_credit_response_invalid');
 }
 return {status, granted};
}
async function expireShoppingCredit(env, fetchImpl, rpcRoot) {
 const {members, amount} = await shoppingCreditRpc(
  env, fetchImpl, rpcRoot, 'expire_shopping_credit', 'shopping_credit_expiration_request_failed',
 );
 if (!Number.isInteger(members) || members < 0 || members > 100 || !Number.isSafeInteger(amount) || amount < 0) {
  throw Error('shopping_credit_expiration_response_invalid');
 }
 return {members, amount};
}
if(require.main===module){
 const action=process.argv[2];
 run({action,runKey:process.argv[3]}).then(result=>{console.info(JSON.stringify(result));if(action==='reconcile'&&!['complete','completed','disabled'].includes(result.status))process.exitCode=1;}).catch(()=>{console.error(JSON.stringify({status:'interrupted',action:['check','dispatch','reconcile'].includes(action)?action:'invalid'}));process.exitCode=1;});
}
module.exports={run,configuration,dailyRunKey};
