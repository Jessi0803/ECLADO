const { coursePaymentReminderMessage, imagePathPattern, getCourseNoticeImages } = require('./_course-notice.js');
const { buildBrandedEmailHtml } = require('./_email-template.js');
const { instructorStudentNoticeMessage } = require('./_instructor-student-notice.js');

const SHOPPING_CREDIT_CTA = { ctaUrl: 'https://ecladotaiwan.com/account#shopping-credit', ctaLabel: '查看購物金' };

const money = value => {
  if (!Number.isSafeInteger(Number(value)) || Number(value) < 0) throw new Error('Invalid notice amount');
  return `NT$ ${Number(value).toLocaleString('zh-TW')}`;
};
function shoppingCreditNoticeMessage(payload, line) {
  if (payload.template_version !== 1) throw new Error('Unsupported shopping credit notice template');
  const amount = money(payload.amount);
  let title = `您的 ${amount} 購物金已入帳`;
  let lineTitle = `購物金已入帳 ${amount}`;
  let detail = '';
  let body = `您好，ECLADO 已發放 ${amount} 購物金至您的會員帳戶。`;
  if (payload.source === 'course' || payload.source === 'course_delegated') {
    title = `${amount} 課程購物金已入帳`;
    lineTitle = `課程購物金已入帳 ${amount}`;
    const course = payload.course_name ? `「${payload.course_name}」` : '課程';
    detail = payload.course_name || '';
    const registration = payload.source === 'course_delegated' ? '代為報名' : '報名';
    body = `您好，您${registration}的${course}已結束。本次課程回饋 ${amount} 已存入您的會員帳戶。`;
  } else if (payload.source === 'shipping') {
    title = `${amount} 運費已退回為購物金`;
    lineTitle = `運費已退回購物金 ${amount}`;
    detail = payload.order_id ? `首筆訂單編號：${payload.order_id}` : '';
    const order = payload.order_id ? `首筆訂單（編號 ${payload.order_id}）` : '首筆訂單';
    body = `您好，您的合併出貨訂單已達免運門檻。${order}已支付的 ${amount} 運費，已退回至您的購物金帳戶。`;
  }
  const balance = `您目前共有 ${money(payload.available_balance)} 購物金，可以在下次購物時使用。祝您購物愉快！`;
  const expiry = payload.expires_on
    ? `本筆購物金可使用至 ${payload.expires_on.replaceAll('-', '/')}（台灣時間，含當日）。`
    : '本筆購物金無使用期限。';
  const lines = line ? [lineTitle, detail].filter(Boolean) : [body];
  return { subject: `ECLADO｜${title}`, text: [...lines, '', balance, expiry].join('\n') };
}
function rewardNoticeMessage(payload, audience) {
  if (payload.template_version !== undefined && payload.template_version !== 1) throw new Error('Unsupported notice template version');
  const at = new Date(payload.at);
  if (!Number.isFinite(at.getTime())) throw new Error('Invalid notice date');
  const date = at.toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
  const headers = { requested: '提領申請已成立', paid: '提領已匯款', failed: '提領未匯款，返饋金已返還', unknown: '提領匯款結果待查核', correction: '提領紀錄更正說明' };
  const title = headers[payload.event_type];
  if (!title) throw new Error('Unsupported notice event');
  const lines = [audience === 'admin' ? '收到新的師資提領申請。' : title, '', `提領編號：${payload.withdrawal_id}`, `${payload.event_type === 'requested' ? '申請日期' : '通知事件時間'}：${date}`];
  if (audience === 'admin') lines.push(`老師識別：${payload.user_id}`);
  if (payload.event_type === 'requested') {
    const bankFeeByReceipt = payload.deduction_policy_version === 'tw_withdrawal_v3';
    lines.push(`申請金額：${money(payload.amount)}`);
    if (!bankFeeByReceipt && audience === 'teacher') lines.push(`手續費：${money(payload.fee)}`);
    lines.push(`預扣所得稅：${money(payload.income_tax ?? 0)}`, `二代健保補充保費：${money(payload.supplementary_premium ?? 0)}`);
    if (audience === 'admin') {
      const principal = Number(payload.amount) - Number(payload.income_tax ?? 0) - Number(payload.supplementary_premium ?? 0);
      lines.push(`應匯金額：${money(principal)}`);
    } else if (bankFeeByReceipt) {
      const estimatedBankFee = 15;
      const estimatedReceipt = Math.max(0, Number(payload.net_amount) - estimatedBankFee);
      lines.push(`預計收款金額：${money(estimatedReceipt)}`,
        `預計收款金額以銀行手續費 NT$${estimatedBankFee} 試算。實收以銀行入帳為準。`);
    } else {
      lines.push(`預計實匯金額：${money(payload.net_amount)}`);
    }
    lines.push(`預定匯款日期：${payload.scheduled_date}`, '申請狀態：待匯款');
  }
  if (payload.event_type === 'paid') {
    lines.push(`預扣所得稅：${money(payload.income_tax ?? 0)}`, `二代健保補充保費：${money(payload.supplementary_premium ?? 0)}`,
      `實際匯款日期：${payload.transfer_date}`);
    const transferred = payload.bank_debit_amount ?? payload.transferred_amount;
    if (transferred != null) lines.push(`實際匯款金額：${money(transferred)}`);
    if (payload.bank_debit_amount != null || transferred == null) lines.push('實收金額以銀行入帳為準。');
    lines.push('提領狀態：已匯款');
  }
  if (payload.event_type === 'failed') lines.push('提領狀態：明確未匯款', `已返還返饋金：${money(payload.returned_amount)}`, '本次未收手續費或扣取所得稅、二代健保補充保費。請確認並更新收款銀行資料後重新申請。');
  if (payload.event_type === 'unknown') lines.push('匯款結果待查核，尚未確認成功或失敗。返饋金仍保留，請勿重複申請。查帳完成後將另行通知。');
  if (payload.event_type === 'correction') lines.push('管理員已追加更正／說明紀錄，原提領結果與金額未變更。請聯繫客服確認詳細說明；此通知不代表再次匯款或退款。');
  lines.push('', audience === 'admin' ? '請登入管理後台處理：https://ecladotaiwan.com/admin' : 'ECLADO Taiwan');
  return { subject: `ECLADO｜${title}`, text: lines.join('\n') };
}
function cvsShipmentNoticeMessage(payload, storefront, test) {
  const carrier = { '7eleven': '7-ELEVEN', family: '全家' }[payload.carrier];
  if (!carrier) throw new Error('Unknown CVS carrier');
  const subject = `${test ? '【共用 TEST】' : ''}ECLADO｜第 ${payload.box} 箱已寄出`;
  const text = [
    ...(test ? ['ECLADO 共用 TEST 驗收通知', ''] : []),
    `您的第 ${payload.box} 箱已透過 ${carrier} 寄出（共 ${payload.boxCount} 箱）。`,
    `訂單編號：${payload.orderId}`,
    `取貨門市：${payload.store}`,
    ...(payload.tracking ? [`物流單號：${payload.tracking}`] : []),
    '',
    `查看各箱進度：${new URL(payload.guest ? '/order-lookup' : '/account', storefront)}`,
  ].join('\n');
  return { subject, text };
}
async function deliverRewardNotice(job, { env = process.env, fetchImpl = fetch, timeoutMs = 5000 } = {}) {
  const line = job.channel === 'line';
  const credential = line ? env.LINE_CHANNEL_ACCESS_TOKEN : env.RESEND_API_KEY;
  if (!credential && line) return { result: 'line_unavailable' };
  if (!credential || (!line && !job.from && !env.ORDER_EMAIL_FROM)) return { result: 'configuration' };
  let message;
  const cta = job.payload.kind === 'shopping_credit' ? SHOPPING_CREDIT_CTA : null;
  switch (job.payload.kind) {
    case 'course_payment': message = coursePaymentReminderMessage(job.payload, env.COURSE_STOREFRONT_ORIGIN); break;
    case 'course': message = (await import('./_course-notice-content.mjs')).courseNoticeMessage(job.payload); break;
    case 'instructor_student': message = instructorStudentNoticeMessage(job.payload, job.audience); break;
    case 'shopping_credit': message = shoppingCreditNoticeMessage(job.payload, line); break;
    case 'cvs_shipment': message = cvsShipmentNoticeMessage(job.payload, env.COURSE_STOREFRONT_ORIGIN, env.ECLADO_ENV === 'test'); break;
    default: message = rewardNoticeMessage(job.payload, job.audience);
  }
  const linkify = job.payload.kind === 'course' && (job.payload.after_class === true || job.payload.full_message === true || job.payload.without_zoom === true || job.payload.title);
  let images = [];
  const paths = job.payload.image_paths;
  if (paths != null) {
    const { COURSE_NOTICE_IMAGE_LIMIT, COURSE_NOTICE_IMAGE_MAX_BYTES } = await import('./_course-notice-content.mjs');
    if (job.payload.kind !== 'course' || job.payload.after_class !== true ||
        !Array.isArray(paths) || !paths.length || paths.length > COURSE_NOTICE_IMAGE_LIMIT ||
        new Set(paths).size !== paths.length || !paths.every(path => typeof path === 'string' && imagePathPattern.test(path)) ||
        !env.SUPABASE_URL || !(env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY)) {
      return { result: 'configuration' };
    }
    try {
      images = await getCourseNoticeImages(paths, { line, env, fetchImpl, timeoutMs, maxBytes: COURSE_NOTICE_IMAGE_MAX_BYTES });
    } catch {
      return { result: 'transient' };
    }
    if (!images) return { result: line ? 'line_unavailable' : 'permanent' };
  }
  const text = cta ? `${message.text}\n\n${cta.ctaLabel}：${cta.ctaUrl}` : message.text;
  const body = line
    ? { to: job.target, messages: [{ type: 'text', text }, ...images] }
    : {
      from: job.from || env.ORDER_EMAIL_FROM, to: [job.target], subject: message.subject, text,
      html: buildBrandedEmailHtml(message.text, { ...cta, linkify, inlineImageIds: images.map(image => image.content_id) }),
      ...(images.length ? { attachments: images } : {}),
    };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(line ? 'https://api.line.me/v2/bot/message/push' : 'https://api.resend.com/emails', {
      method: 'POST', signal: controller.signal,
      headers: { Authorization: `Bearer ${credential}`, 'Content-Type': 'application/json',
        [line ? 'X-Line-Retry-Key' : 'Idempotency-Key']: String(job.key) },
      body: JSON.stringify(body),
    });
    const acceptedId = line ? response.headers.get('x-line-accepted-request-id') : null;
    if (response.ok || (line && response.status === 409 && acceptedId)) {
      const body = line ? {} : await response.json().catch(() => ({}));
      const id = acceptedId || (line ? response.headers.get('x-line-request-id') : body.id);
      return { result: 'accepted', providerId: /^[a-zA-Z0-9_-]{1,120}$/.test(id || '') ? id : null };
    }
    // Each notice queue decides how to handle an uncertain provider response.
    if (line) return { result: response.status === 409 ? 'ambiguous' : response.status >= 500 ? 'line_server_error' : response.status === 429 ? 'line_rate_limited' : 'line_rejected' };
    if (response.status === 429) return { result: 'transient' };
    if (response.status >= 500 || response.status === 409) return { result: 'ambiguous' };
    return { result: 'permanent' };
  } catch {
    return { result: 'ambiguous' };
  } finally { clearTimeout(timer); }
}
module.exports = { rewardNoticeMessage, deliverRewardNotice };
