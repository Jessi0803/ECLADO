const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function resumeMessage(job, url) {
  const text = `ECLADO 課程付款通知\n\n您可透過下方連結繼續原課程付款，或查看付款處理結果。\n\n此連結僅用於原付款申請，不會提前建立會員帳號。連結有效至 ${new Date(job.expires_at).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})}（台北時間）。\n\n若付款資料已到期，系統會確認銀行狀態後再處理；請勿重複匯款。\n\n如非您本人申請，請忽略此信。需要協助時，請聯繫 ECLADO 客服。`;
  return {subject:'ECLADO｜繼續課程付款',text:text+'\n\n'+url,
    html:`<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><body style="margin:0;background:#f5f4f1;color:#282725;font-family:Arial,'Noto Sans TC',sans-serif"><table role="presentation" width="100%"><tr><td style="padding:32px 16px" align="center"><table role="presentation" style="max-width:600px;width:100%;background:#fff"><tr><td style="background:#181817;color:#fff;text-align:center;padding:28px;font-size:24px;letter-spacing:4px">ECLADO</td></tr><tr><td style="padding:32px;font-size:14px;line-height:1.9">${escape(text).replace(/\n/g,'<br>')}<p style="margin-top:28px"><a href="${escape(url)}" style="display:inline-block;background:#181817;color:#fff;padding:14px 24px;text-decoration:none">繼續付款／查看結果</a></p></td></tr><tr><td style="padding:24px;text-align:center;border-top:1px solid #ece9e3;color:#999;font-size:11px">昭澄國際貿易有限公司<br>Zhao Cheng International Trading Co., Ltd.</td></tr></table></td></tr></table></body></html>`};
}

function createGuestCourseMailer({env=process.env,fetchImpl=fetch}={}) {
  return async function send(job,url) {
    if(!env.RESEND_API_KEY||!env.ORDER_EMAIL_FROM)return 'permanent';
    try {
      const response=await fetchImpl('https://api.resend.com/emails',{
        method:'POST',signal:AbortSignal.timeout(10000),
        headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'course-resume/'+job.id},
        body:JSON.stringify({from:env.ORDER_EMAIL_FROM,to:[job.email],...resumeMessage(job,url)}),
      });
      if(response.ok)return 'accepted';
      const detail=await response.json().catch(()=>({}));
      if(response.status===429||response.status>=500||response.status===409&&detail.name==='concurrent_idempotent_requests')return 'retry';
      return 'permanent';
    }catch{
      // Same deterministic message/key; all retries stop before the 30-minute link expires (provider deduplicates for 24h).
      return 'retry';
    }
  };
}

function createGuestCourseAdminMailer({env=process.env,fetchImpl=fetch}={}) {
  return async function send(job) {
    const recipients=String(env.COURSE_GUEST_ADMIN_ALERT_EMAILS||env.REWARD_NOTIFICATION_ADMIN_EMAILS||'').split(',').map(x=>x.trim()).filter(Boolean);
    if(!env.RESEND_API_KEY||!env.ORDER_EMAIL_FROM||!recipients.length||recipients.length>5||recipients.some(x=>!/^\S+@[^\s@]+\.[^\s@]+$/.test(x)))return 'permanent';
    const zero=job.amount_twd===0;
    const text=zero ? `ECLADO 全額折抵報名需要確認\n\n課程：${job.course_name}\n報名申請：${job.draft_id}\n\n此筆為全額折抵，無需付款。請至後台課程管理查看「報名待處理」，確認會員建檔與報名結果。\n\nhttps://ecladotaiwan.com/admin`
      : `ECLADO 課程收款需要確認\n\n課程：${job.course_name}\n付款申請：${job.draft_id}\n金額：NT$ ${job.amount_twd}\n\n已保留收款紀錄，請至後台課程管理查看「已收款待處理」。請勿要求學員再次付款。\n\nhttps://ecladotaiwan.com/admin`;
    try{
      const response=await fetchImpl('https://api.resend.com/emails',{method:'POST',signal:AbortSignal.timeout(10000),
        headers:{Authorization:'Bearer '+env.RESEND_API_KEY,'Content-Type':'application/json','Idempotency-Key':'course-guest-alert/'+job.id},
        body:JSON.stringify({from:env.ORDER_EMAIL_FROM,to:recipients,subject:zero?'ECLADO｜全額折抵報名需要確認':'ECLADO｜課程收款需要確認',text})});
      if(response.ok)return 'accepted';
      const detail=await response.json().catch(()=>({}));
      return response.status===429||response.status>=500||response.status===409&&detail.name==='concurrent_idempotent_requests'?'retry':'permanent';
    }catch{return 'retry';}
  };
}
module.exports={resumeMessage,createGuestCourseMailer,createGuestCourseAdminMailer};
