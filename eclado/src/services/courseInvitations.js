import {supabase} from './supabase.js';
import {PAYMENT_API_URL,assertPaymentEnabled} from '../config/runtime.js';
export const invitationPath=code=>`/course-invitation?invite=${encodeURIComponent(code)}`;
export async function getInvitation(code){const {data,error}=await supabase.rpc('get_course_invitation',{p_code:code});if(error)throw error;return data;}
export async function getMyInvitation(courseId){const {data,error}=await supabase.rpc('get_or_create_course_invitation',{p_course_id:courseId});if(error)throw error;return data;}
export async function invitationApi(action,body,guestToken){
 assertPaymentEnabled();const {data}=await supabase.auth.getSession();const token=data?.session?.access_token;
 const path=action==='register'?'/api/courses/invitations/register'
   : action==='quote'?'/api/courses/invitations/quote'
   : /^(resume\/(request|exchange)|draft\/(start|status))$/.test(action)?'/api/courses/invitations/'+action
   : `/api/courses/payment/${action}`;
 let response;
 try{response=await fetch(PAYMENT_API_URL+path,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{}),...(guestToken?{'X-Course-Guest-Token':guestToken}:{})},body:JSON.stringify(action==='register'?{...body,guestPaymentFlow:'draft-v1'}:body),signal:AbortSignal.timeout(30000)});}
 catch{throw new Error('暫時無法連線至報名付款服務，請保留此頁稍後重試。');}
 const result=await response.json().catch(()=>null);if(!response.ok||!result){const error=Error(result?.error||'暫時無法完成操作，請稍後再試。');error.status=response.status;throw error;}return result;
}

export async function getMyInvitationRecords(courseId,offset=0){const {data,error}=await supabase.rpc('get_my_course_invitation_records',{p_course_id:courseId,p_offset:offset});if(error)throw error;return data;}
