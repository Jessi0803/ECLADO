import React,{useEffect,useRef,useState} from 'react';
import {getInvitation,invitationApi,invitationPath} from '../services/courseInvitations.js';
import {getMyCourseOrders} from '../services/courses.js';
import {formatCoursePrice,COURSE_PAYMENT_LABELS} from '../domain/courses.js';
import {COURSE_LINE_RETURN_KEY,LINE_LOGIN_PENDING_KEY} from '../app/authSession.js';
import {LINE_LOGIN_ENABLED,LINE_LOGIN_URL} from '../config/runtime.js';
import PaymentMethodOptions from '../components/checkout/PaymentMethodOptions.jsx';
import useDocumentMeta from '../hooks/useDocumentMeta.js';
import './CoursesPage.css';
const makeSecret=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),n=>n.toString(16).padStart(2,'0')).join('');
export default function CourseInvitationPage({user,authReady}){
 const code=new URLSearchParams(window.location.search).get('invite')||'';
 // Identity changes remount this scope, so another member never sees a prior order/form.
 return <Invitation key={`${code}:${authReady?user?.uid||'guest':'loading'}`} code={code} user={user} authReady={authReady}/>;
}
function Invitation({code,user,authReady}){
 useDocumentMeta({title:'課程邀請報名 | ECLADO',robots:'noindex,nofollow,noarchive'});
 const [course,setCourse]=useState(),[name,setName]=useState(user?.name||''),[email,setEmail]=useState(''),[method,setMethod]=useState('card');
 const [order,setOrder]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[existing,setExisting]=useState(false);
 const operation=useRef(false),mounted=useRef(true),identity=useRef(null);const key='eclado_course_invitation_'+code;
 function saved(){try{const value=JSON.parse(sessionStorage.getItem(key)||'null');return value?.owner===(user?.uid||'guest')?value:null;}catch{return null;}}
 useEffect(()=>{let active=true;mounted.current=true;
 if(!/^[a-f0-9]{32}$/.test(code)){setCourse(null);return;}
 getInvitation(code).then(async c=>{
  if(!active)return;const stored=saved();setCourse(c||stored?.course||null);if(!authReady)return;
  if(!c&&!stored?.orderId)return;
  if(user&&c){const data=await getMyCourseOrders(c.course_id);if(!active)return;
   const own=data.orders.find(o=>o.registrations.some(r=>['active','pending'].includes(r.status)&&r.kind!=='delegated'));
   if(own||data.delegated_registration){setExisting(true);return;}}
  if(stored?.orderId){identity.current=stored;try{const r=await invitationApi('status',{orderId:stored.orderId},stored.token);if(active)setOrder(r.order);}catch(e){if(active)setError(e.message);}}
 }).catch(()=>{if(active)setError('暫時無法載入課程邀請，請稍後再試。');});
 return()=>{active=false;mounted.current=false;};},[code,authReady,user?.uid]);
 async function pay(target){const stored=identity.current||saved();const r=await invitationApi('start',{orderId:target.id,paymentMethod:target.payment_method||method},stored?.token);
  if(!mounted.current)return;
  if(r.order){setOrder(r.order);return;}
  if(r.paymentMethod==='atm'){setOrder({...target,payment_method:'atm',atm_account:r.atmAccount,atm_due_at:r.atmDueAt});setNotice('報名已保留，請於期限內完成匯款。');return;}
  const url=new URL(r.paymentLink);if(url.protocol!=='https:'||url.username||url.password)throw Error('付款連結格式有誤');window.location.assign(url.href);
 }
 async function submit(e){e.preventDefault();if(operation.current)return;operation.current=true;setBusy(true);setError('');
  try{let stored=identity.current||saved();if(!stored?.requestId)stored={requestId:crypto.randomUUID(),token:makeSecret(),owner:user?.uid||'guest'};
   identity.current=stored;sessionStorage.setItem(key,JSON.stringify(stored));
   const r=await invitationApi('register',{code,name:name.trim(),...(!user?{email:email.trim()}:{}),requestId:stored.requestId,guestToken:stored.token});
   if(!mounted.current)return;
   stored={...stored,orderId:r.order.id,course};identity.current=stored;sessionStorage.setItem(key,JSON.stringify(stored));setOrder(r.order);await pay(r.order);
  }catch(e){if(mounted.current)setError(e.message);}finally{operation.current=false;if(mounted.current)setBusy(false);}}
 async function resume(){if(operation.current)return;operation.current=true;setBusy(true);setError('');try{await pay(order);}catch(e){if(mounted.current)setError(e.message);}finally{operation.current=false;if(mounted.current)setBusy(false);}}
 async function refresh(){if(operation.current)return;operation.current=true;setBusy(true);setError('');setNotice('');try{const stored=identity.current||saved();const r=await invitationApi('status',{orderId:order.id},stored?.token);if(mounted.current)setOrder(r.order);}catch(e){if(mounted.current)setError(e.message);}finally{operation.current=false;if(mounted.current)setBusy(false);}}
 function line(){sessionStorage.setItem(COURSE_LINE_RETURN_KEY,invitationPath(code));sessionStorage.setItem(LINE_LOGIN_PENDING_KEY,'1');window.location.assign(LINE_LOGIN_URL);}
 const now=Date.now(),closed=course&&Date.parse(course.payment_due_at)<=now,notOpen=course&&Date.parse(course.registration_opens_at)>now;
 return <main className="course-store course-store--registration"><a className="course-store-back" href={course?`/courses/${course.course_id}`:'/courses'}>← 返回課程詳情</a><h1>課程邀請報名</h1>
 {!authReady?<p role="status">確認會員身分中…</p>:<div className="course-registration">
 {error&&<p role="alert">{error}</p>}{notice&&<p role="status">{notice}</p>}
 {course===undefined&&!error&&<p role="status">載入課程邀請中…</p>}{course===null&&<p>邀請連結已失效，請向邀請人索取有效連結。</p>}
 {course&&<><h2>{course.name}</h2><p>邀請人：{course.inviter_name}</p><p>{new Date(course.starts_at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})}（台北時間）</p>
 {existing?<section className="course-eligibility-notice"><p>您已報名此課程</p><a href={`/courses/${course.course_id}/register`}>查看原報名紀錄 →</a></section>:order?<article className="course-order"><h3>您的課程報名</h3><p>{COURSE_PAYMENT_LABELS[order.status]} · {formatCoursePrice(order.total_twd)}</p>
 {order.status==='paid'?<p>{user?'付款已完成，您可至會員中心查看課程。':'付款已完成，請至報名信箱查收會員啟用／安全登入信。新會員設定密碼後會自動返回課程；既有會員可直接登入查看。'}</p>:<p>付款截止：{new Date(order.payment_due_at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})}（開課前 30 分鐘）。逾期仍保留報名，如需協助請聯繫客服。</p>}
 {order.atm_account&&!closed&&<div className="course-atm-details"><p>永豐銀行（807）</p><p>虛擬帳號：{order.atm_account}</p><p>匯款期限：{new Date(order.atm_due_at).toLocaleString('zh-TW')}</p></div>}
 {order.status==='pending'&&!closed&&!order.atm_account&&<button type="button" className="course-action-primary" disabled={busy} onClick={resume}>繼續付款</button>}
 {['pending','expired'].includes(order.status)&&<button type="button" disabled={busy} onClick={refresh}>查詢付款狀態</button>}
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
 {!user&&<><label>Email<input required type="email" autoComplete="email" maxLength={254} value={email} onChange={e=>setEmail(e.target.value)}/></label><p>請填寫您可收信的 Email。付款後將寄送會員啟用／安全登入信。新會員設定密碼後，即可查詢課程及課後購物金；既有會員沿用原帳號登入。</p></>}
 <p className="course-registration-total">課程費用 <strong>{formatCoursePrice(course.price_twd)}</strong></p><p>課程結束後將發放購物金至報名會員本人帳戶。</p>
 <div className="course-payment-method"><PaymentMethodOptions value={method} unavailableMethod={course.price_twd>30000?'atm':undefined} onChange={setMethod}/></div>
 <button className="course-action-primary" type="submit" disabled={busy}>{busy?'處理中…':method==='atm'?'報名並取得虛擬帳號':'報名並前往付款'}</button>
 </fieldset></form></>}
 </>}
 </div>}</main>;
}
