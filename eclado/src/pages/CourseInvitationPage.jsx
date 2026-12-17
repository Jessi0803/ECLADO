import React,{useEffect,useRef,useState} from 'react';
import {getInvitation,invitationApi,invitationPath} from '../services/courseInvitations.js';
import {getMyCourseOrders} from '../services/courses.js';
import {formatCoursePrice,COURSE_PAYMENT_LABELS} from '../domain/courses.js';
import {COURSE_LINE_RETURN_KEY,LINE_LOGIN_PENDING_KEY} from '../app/authSession.js';
import {LINE_LOGIN_ENABLED,LINE_LOGIN_URL,COURSE_COUPONS_ENABLED} from '../config/runtime.js';
import useCourseCoupon from '../hooks/useCourseCoupon.js';
import CourseCouponFields,{CourseDiscountSummary} from '../components/courses/CourseCouponFields.jsx';
import PaymentMethodOptions from '../components/checkout/PaymentMethodOptions.jsx';
import useDocumentMeta from '../hooks/useDocumentMeta.js';
import useCourseClock from '../hooks/useCourseClock.js';
import LineBindingPrompt from '../components/account/LineBindingPrompt.jsx';
import './CoursesPage.css';
const makeSecret=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
const resumeNotice='若此信箱有本課程的付款資料，我們會寄送續付連結。請查看收件匣或垃圾郵件。';
export default function CourseInvitationPage({user,authReady,lineBinding}){
 const code=new URLSearchParams(window.location.search).get('invite')||'';
 // Identity changes remount this scope, so another member never sees a prior order/form.
 return <Invitation key={`${code}:${authReady?user?.uid||'guest':'loading'}`} code={code} user={user} authReady={authReady} lineBinding={lineBinding}/>;
}
function Invitation({code,user,authReady,lineBinding}){
 const [course,setCourse]=useState(),[name,setName]=useState(user?.name||''),[email,setEmail]=useState(''),[method,setMethod]=useState('card');
 useDocumentMeta({title:course?.name?`${course.name} | ECLADO`:'課程邀請報名 | ECLADO',robots:'noindex,nofollow,noarchive'});
 const [order,setOrder]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[existing,setExisting]=useState(false);
 const [kind,setKind]=useState('order'),[recovery,setRecovery]=useState(false),[emailConfirmed,setEmailConfirmed]=useState(false);
 const [resumeToken,setResumeToken]=useState(()=>new URLSearchParams(window.location.hash.slice(1)).get('resume')||'');
 const now=useCourseClock();
 const coupon=useCourseCoupon({enabled:COURSE_COUPONS_ENABLED,baseTotal:course?.price_twd||0,
  scopeKey:`${code}:${user?.uid||email.trim().toLowerCase()}`,
  requestQuote:async couponCode=>(await invitationApi('quote',{code,couponCode,...(!user?{email:email.trim()}: {})})).quote});
 const operation=useRef(false),mounted=useRef(true),identity=useRef(null);const key='eclado_course_invitation_'+code;
 function saved(){try{const value=JSON.parse(sessionStorage.getItem(key)||'null');return value?.owner===(user?.uid||'guest')?value:null;}catch{return null;}}
 useEffect(()=>{
  const readResume=()=>{
   const token=new URLSearchParams(window.location.hash.slice(1)).get('resume')||'';
   setResumeToken(token);if(token){setRecovery(false);setNotice('');setError('');}
  };
  readResume();
  window.addEventListener('hashchange',readResume);
  return()=>window.removeEventListener('hashchange',readResume);
 },[]);
 useEffect(()=>{let active=true;mounted.current=true;
 if(!/^[a-f0-9]{32}$/.test(code)){setCourse(null);return;}
 getInvitation(code).then(async c=>{
  if(!active)return;const stored=saved();setCourse(c||stored?.course||null);if(!authReady)return;
  if(!c&&!stored?.orderId)return;
  if(resumeToken)return;
  if(user&&c){const data=await getMyCourseOrders(c.course_id);if(!active)return;
   const own=data.orders.find(o=>o.registrations.some(r=>['active','pending'].includes(r.status)&&r.kind!=='delegated'));
   if(own||data.delegated_registration){
    setExisting({confirmed: Boolean(own && ['paid','free'].includes(own.status) && own.registrations.some(r=>r.status==='active'&&r.kind!=='delegated'))});
    return;
   }}
  if(stored?.orderId){identity.current=stored;setKind(stored.kind||'order');try{
   const draft=stored.kind==='draft';const r=await invitationApi(draft?'draft/status':'status',draft?{draftId:stored.orderId}:{orderId:stored.orderId},stored.token);
   if(active)setOrder(r.draft||r.order);
  }catch(e){if(active){setError(e.message);if(e.status===401&&stored.kind==='draft')setRecovery(true);}}}
 }).catch(()=>{if(active)setError('暫時無法載入課程邀請，請稍後再試。');});
 return()=>{active=false;mounted.current=false;};},[code,authReady,user?.uid]);
 async function pay(target){const stored=identity.current||saved();const draft=stored?.kind==='draft'||target.flow==='guest_draft';
  const r=await invitationApi(draft?'draft/start':'start',{[draft?'draftId':'orderId']:target.id,paymentMethod:target.payment_method||method},stored?.token);
  if(!mounted.current)return;
  if(r.draft||r.order){setOrder(r.draft||r.order);return;}
  if(r.paymentMethod==='atm'){setOrder({...target,payment_method:'atm',atm_account:r.atmAccount,atm_due_at:r.atmDueAt});setNotice(draft?'付款申請已保留，完成付款後才成立課程報名。':'報名已保留，請於期限內完成匯款。');return;}
  const url=new URL(r.paymentLink);if(url.protocol!=='https:'||url.username||url.password)throw Error('付款連結格式有誤');window.location.assign(url.href);
 }
 async function submit(e){e.preventDefault();if(operation.current)return;
  if(coupon.loading||coupon.hasUnapplied){setError('請先套用優惠碼，或清除後繼續報名。');return;}
  operation.current=true;setBusy(true);setError('');
  try{let stored=identity.current||saved();if(!stored?.requestId)stored={requestId:crypto.randomUUID(),token:makeSecret(),owner:user?.uid||'guest'};
   identity.current=stored;sessionStorage.setItem(key,JSON.stringify(stored));
   const r=await invitationApi('register',{code,name:name.trim(),...(!user?{email:email.trim()}:{}),requestId:stored.requestId,guestToken:stored.token,
    ...(coupon.code?{couponCode:coupon.code,expectedTotal:coupon.total}:{})});
   if(!mounted.current)return;
   if(r.recovery_required){setRecovery(true);setNotice(resumeNotice);return;}
   const target=r.draft||r.order;if(!target?.id)throw Error('暫時無法取得付款申請，請稍後再試。');
   stored={...stored,kind:r.draft?'draft':'order',orderId:target.id,course};identity.current=stored;sessionStorage.setItem(key,JSON.stringify(stored));
   setKind(stored.kind);setOrder(target);
   if(target.full_discount&&target.total_twd===0)return;
   if(r.pricing_locked){setNotice('原付款資料與優惠已保留，請依下方金額繼續付款。');return;}
   await pay(target);
  }catch(e){if(mounted.current)setError(e.message);}finally{operation.current=false;if(mounted.current)setBusy(false);}}
 function paymentError(e){if(!mounted.current)return;setError(e.message);if(e.status===401&&kind==='draft')setRecovery(true);}
 async function resume(){if(operation.current)return;operation.current=true;setBusy(true);setError('');try{await pay(order);}catch(e){paymentError(e);}finally{operation.current=false;if(mounted.current)setBusy(false);}}
 async function refresh(){if(operation.current)return;operation.current=true;setBusy(true);setError('');setNotice('');try{
  const stored=identity.current||saved(),draft=kind==='draft';const r=await invitationApi(draft?'draft/status':'status',draft?{draftId:order.id}:{orderId:order.id},stored?.token);
  if(mounted.current)setOrder(r.draft||r.order);
 }catch(e){paymentError(e);}finally{operation.current=false;if(mounted.current)setBusy(false);}}
 async function requestResume(e){e.preventDefault();if(operation.current)return;operation.current=true;setBusy(true);setError('');
  try{await invitationApi('resume/request',{code,email:email.trim()});if(mounted.current)setNotice(resumeNotice);}
  catch(e){if(mounted.current)setError(e.message);}finally{operation.current=false;if(mounted.current)setBusy(false);}}
 async function openResume(){if(operation.current)return;operation.current=true;setBusy(true);setError('');
  try{const r=await invitationApi('resume/exchange',{token:resumeToken});if(!mounted.current)return;
   const stored={owner:user?.uid||'guest',kind:r.kind,orderId:r.target.id,token:r.guestToken,course:r.course||course,requestId:crypto.randomUUID()};
   sessionStorage.setItem('eclado_course_invitation_'+r.code,JSON.stringify(stored));
   // Recover in place when the original page is already open. Fragment-only
   // navigation does not remount React, so never rely on a reload for the result.
   if(r.code===code){
    identity.current=stored;setKind(r.kind);setOrder(r.target);setCourse(stored.course);setExisting(false);setRecovery(false);setResumeToken('');
    window.history.replaceState(null,'',invitationPath(r.code));
    try{
     const draft=r.kind==='draft',latest=await invitationApi(draft?'draft/status':'status',draft?{draftId:r.target.id}:{orderId:r.target.id},r.guestToken);
     if(mounted.current)setOrder(latest.draft||latest.order);
    }catch(e){if(mounted.current){setError(e.message);if(e.status===401&&r.kind==='draft')setRecovery(true);}}
   }else window.location.replace(invitationPath(r.code));
  }catch(e){if(mounted.current){setError(e.message);setResumeToken('');setRecovery(true);window.history.replaceState(null,'',window.location.pathname+window.location.search);}}
  finally{operation.current=false;if(mounted.current)setBusy(false);}}
 function line(){sessionStorage.setItem(COURSE_LINE_RETURN_KEY,invitationPath(code));sessionStorage.setItem(LINE_LOGIN_PENDING_KEY,'1');window.location.assign(LINE_LOGIN_URL);}
 const closed=course&&Date.parse(order?.payment_due_at||course.payment_due_at)<=now,notOpen=course&&Date.parse(course.registration_opens_at)>now;
 return <main className="course-store course-store--registration"><a className="course-store-back" href={course?`/courses/${course.course_id}`:'/courses'}>← 返回課程詳情</a><h1>課程邀請報名</h1>
 {!authReady?<p role="status">確認會員身分中…</p>:<div className="course-registration">
 {error&&<p role="alert">{error}</p>}{notice&&!recovery&&<p role="status">{notice}</p>}
 {course===undefined&&!error&&!resumeToken&&<p role="status">載入課程邀請中…</p>}{course===null&&!resumeToken&&!recovery&&<p>邀請連結已失效，請向邀請人索取有效連結。</p>}
 {resumeToken&&<section className="course-eligibility-notice"><p>點選下方按鈕，查看付款狀態或繼續付款。</p><button type="button" className="course-action-primary" disabled={busy} onClick={openResume}>開啟付款資料</button></section>}
 {recovery&&<section className="course-order course-invitation-recovery"><h3>找回付款資料</h3><p id="course-recovery-email-hint">請填寫報名時使用的 Email，我們會寄送連結，讓您查看原付款資料並繼續付款。</p>
 <form className="course-registration-form course-invitation-recovery-form" onSubmit={requestResume}><fieldset disabled={busy}><label>Email<input required type="email" maxLength={254} autoComplete="email" aria-describedby="course-recovery-email-hint" value={email} onChange={e=>setEmail(e.target.value)}/></label>
 <div className="course-actions"><button type="submit" className="course-action-primary" disabled={busy}>{busy?'寄送中…':'寄送續付連結'}</button>
 <button type="button" disabled={busy} onClick={()=>{setRecovery(false);setNotice('');setError('');}}>返回報名</button></div></fieldset></form>
 {notice&&<div className="course-eligibility-notice" role="status"><p>{notice}</p></div>}
 <p className="course-invitation-recovery-help">沒有收到信或連結已失效？請先查看垃圾郵件，稍後可重新寄送。如需協助，請<a href="/contact">聯繫客服</a>。</p></section>}
 {course&&!resumeToken&&!recovery&&<><h2>{course.name}</h2><p>邀請人：{course.inviter_name}</p><p>{new Date(course.starts_at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})}（台北時間）</p>
 {existing?<section className="course-eligibility-notice"><p>您已報名此課程</p><a href={`/courses/${course.course_id}/register`}>查看原報名紀錄 →</a>
 {existing.confirmed&&Date.parse(course.starts_at)>now&&<LineBindingPrompt binding={lineBinding} notification="課程提醒"
  returnPath={`/courses/${course.course_id}/register`} />}</section>:order?<article className="course-order"><h3>{kind==='draft'&&!order.full_discount?'您的課程付款申請':'您的課程報名'}</h3><p>{order.status==='processing'?(order.full_discount?'全額折抵，報名處理中':'已付款，報名處理中'):order.status==='review'?(order.full_discount?'報名需要客服協助確認':'已收款，需客服協助確認'):order.full_discount?'全額折抵':COURSE_PAYMENT_LABELS[order.status]} · {formatCoursePrice(order.total_twd)}</p>
 {order.discount_twd>0&&<p className="course-credit-note">原價 {formatCoursePrice(order.original_twd)} · 優惠折抵 {formatCoursePrice(order.discount_twd)} · 優惠碼 {order.coupon?.code}</p>}
 {order.status==='paid'||order.status==='free'?<p>{user?`${order.status==='free'?'報名':'付款'}已完成，您可至會員中心查看課程。`:`${order.status==='free'?'報名':'付款'}已完成，請至報名信箱查收會員啟用信。新會員設定密碼後即可返回課程查看報名紀錄；已有會員可直接使用原帳號登入。`}</p>
 :order.status==='processing'?<p>{order.full_discount?'全額折抵已確認，正在建立會員及完成課程報名，請勿重複報名。':'已確認收到款項，正在建立會員及完成課程報名。請勿再次付款，您可稍後查詢處理進度。'}</p>
 :order.status==='review'?<p>{order.full_discount?'系統已保留全額折抵的報名申請，請聯繫客服確認，無需付款。':'系統已保留收款紀錄，請聯繫客服確認報名。請勿再次付款。'}</p>
 :<p>付款截止：{new Date(order.payment_due_at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})}（開課前 30 分鐘）。{kind==='draft'?'付款完成後才成立報名；如仍希望參加，請主動聯繫客服。':'逾期仍保留報名，如需協助請聯繫客服。'}</p>}
 {kind==='draft'&&<p className="course-invitation-benefit-note">{order.full_discount?'報名':'付款'}申請編號：{order.id.slice(0,8)}。<a href="/contact">聯繫客服</a>時請提供此編號。</p>}
 {order.atm_account&&!closed&&<div className="course-atm-details"><p>永豐銀行（807）</p><p>虛擬帳號：{order.atm_account}</p><p>匯款期限：{new Date(order.atm_due_at).toLocaleString('zh-TW')}</p></div>}
 {order.status==='pending'&&!closed&&!order.atm_account&&<button type="button" className="course-action-primary" disabled={busy} onClick={resume}>繼續付款</button>}
 {['pending','expired','processing','review'].includes(order.status)&&<button type="button" disabled={busy} onClick={refresh}>{order.status==='processing'?'查詢報名進度':'查詢付款狀態'}</button>}
 {user&&kind==='order'&&['paid','free'].includes(order.status)&&Date.parse(course.starts_at)>now&&
  <LineBindingPrompt binding={lineBinding} notification="課程提醒" returnPath={`/courses/${course.course_id}/register`} />}
 </article>:closed||notOpen?<p>{closed?'課程已超過付款截止時間，如需協助請聯繫客服。':'課程尚未開放報名。'}</p>:<>
 {!user&&<>
 <section className="course-invitation-benefit" aria-label="課後購物金回饋">
 <h3>報名課程，課後享購物金回饋</h3>
 <p>使用 LINE 登入或填寫 Email 報名，讓購物金回饋至您本人的會員帳戶，方便日後查詢與使用。</p>
 <p className="course-invitation-benefit-note">購物金於課程結束後，依有效的已付款報名發放。</p>
 </section>
 <section className="course-invitation-login" aria-label="選擇報名方式">
 {LINE_LOGIN_ENABLED&&<button type="button" onClick={line}>
 <img src="/assets/icons/line-login.png" width="28" height="28" alt="" aria-hidden="true" />
 <span>使用 LINE 報名，課後領購物金</span></button>}
 <a href={`/login?next=${encodeURIComponent(invitationPath(code))}`}>已有會員？登入後報名 →</a>
 </section>
 {LINE_LOGIN_ENABLED&&<div className="course-invitation-divider"><span>或填寫姓名與 Email 報名</span></div>}
 </>}
 {user&&<p>以目前會員「{user.name}」報名。<a href="/account">查看會員資料</a></p>}
 <form className="course-registration-form" onSubmit={submit}><fieldset disabled={busy}><label>上課姓名<input required maxLength={50} autoComplete="name" value={name} onChange={e=>setName(e.target.value)}/></label><p>請填寫本人真實姓名，供課程報名與上課核對使用。</p>
 {!user&&<><label>Email<input required type="email" autoComplete="email" maxLength={254} value={email} onChange={e=>{setEmail(e.target.value);setEmailConfirmed(false);}}/></label><p>請填寫您可收信的 Email。{coupon.quote&&coupon.total===0?'報名':'付款'}完成後，新會員將收到會員啟用信，設定密碼後即可查看課程與購物金；已有會員可直接使用原帳號登入。</p>
 <p className="course-invitation-recovery-hint"><span>已填過資料但尚未付款？</span><button type="button" className="course-invitation-recover" onClick={()=>{setRecovery(true);setNotice('');setError('');}}>找回付款資料 →</button></p>
 <label className="course-email-confirm"><input type="checkbox" required checked={emailConfirmed} onChange={e=>setEmailConfirmed(e.target.checked)}/><span>我已確認 Email 正確，可收取付款通知與會員啟用信。</span></label></>}
 <CourseCouponFields coupon={coupon} disabled={busy}/>
 <CourseDiscountSummary original={course.price_twd} discount={coupon.quote?.discount_twd} total={coupon.total} label="課程費用"/>
 <p>{coupon.quote?(coupon.total===0?'本次全額折抵，無購物金回饋。':`預計回饋 ${formatCoursePrice(coupon.total)} 購物金，課程結束後發放至報名會員本人帳戶。`):'課程結束後將發放購物金至報名會員本人帳戶。'}</p>
 {coupon.total>0&&<div className="course-payment-method"><PaymentMethodOptions value={method} onChange={setMethod}/></div>}
 <button className="course-action-primary" type="submit" disabled={busy||coupon.loading}>{busy?'處理中…':coupon.total===0?'確認報名':method==='atm'?'報名並取得虛擬帳號':'報名並前往付款'}</button>
 </fieldset></form></>}
 </>}
 </div>}</main>;
}
