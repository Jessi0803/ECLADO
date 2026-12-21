const { isHistoricalOrder } = require('./_historical-order.js');
const DEFAULT_FROM = 'ECLADO <service@ecladotaiwan.com>';
const { requireNotificationAuthorization } = require('./_notification-auth.js');
const { buildBrandedEmailHtml } = require('./_email-template.js');
const { OFFICIAL_LINE_URL } = require('../src/config/officialContact.json');

function currency(value) {
  return Number.isFinite(Number(value)) ? `NT$ ${Number(value).toLocaleString('zh-TW')}` : '';
}

function formatDeadline(value) {
  const date = new Date(value || '');
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-TW', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

function textForOrderPlaced({ orderId, total, memberName, lookupCode, lookupUrl, paymentDueAt }) {
  const deadline = formatDeadline(paymentDueAt);
  return [
    `${memberName || '您好'}，您的訂單已建立。`,
    '',
    `訂單編號：${orderId}`,
    currency(total) ? `訂單金額：${currency(total)}` : null,
    deadline ? `付款期限：${deadline}` : null,
    lookupCode ? `訪客查詢碼：${lookupCode}` : null,
    '',
    '我們已收到您的訂單，請依頁面付款資訊完成付款。付款完成後將安排後續處理。',
    lookupCode
      ? '若信用卡或行動支付未完成，可使用「查詢碼＋結帳手機號碼」回到訪客訂單查詢，保留原訂單並重新付款。'
      : '若信用卡或行動支付未完成，可登入會員專區，在「我的訂單」保留原訂單並重新付款。',
    lookupCode ? '訪客訂單查詢連結：' : null,
    lookupUrl || null,
    '',
    'ECLADO Taiwan',
  ].filter(line => line !== null).join('\n');
}

function textForPaymentPaid({ orderId, total, memberName }) {
  return [
    `${memberName || '您好'}，您的訂單已付款完成。`,
    '',
    `訂單編號：${orderId}`,
    currency(total) ? `付款金額：${currency(total)}` : null,
    '',
    '我們會盡快安排備貨與出貨，感謝您的支持。',
    '',
    'ECLADO Taiwan',
  ].filter(line => line !== null).join('\n');
}

function formatOrderIds(orderId, orderIds) {
  const list = Array.isArray(orderIds) ? orderIds.filter(id => typeof id === 'string' && id.trim()) : [];
  if (list.length > 1) return list.join('、');
  return list[0] || orderId;
}

function textForShipment({ orderId, orderIds, tracking, memberName }) {
  const trackingUrl = tracking
    ? 'https://htm.sf-express.com/tw/tc/'
    : '';

  return [
    `${memberName || '您好'}，您的訂單已出貨。`,
    '',
    `訂單編號：${formatOrderIds(orderId, orderIds)}`,
    '物流公司：順豐速運',
    tracking ? `托運單號：${tracking}` : null,
    '',
    '商品已交由順豐配送，後續派送或取件通知以順豐電話、簡訊或 APP 推播為準，請保持收件電話暢通。',
    '',
    trackingUrl ? '您可複製上方運單號，前往順豐官方網站查詢最新進度：' : null,
    trackingUrl || null,
    '',
    '如有訂單相關問題，請透過 ECLADO 官方 LINE 聯繫客服，感謝您的支持。',
    '',
    'ECLADO Taiwan',
  ].filter(line => line !== null).join('\n');
}

function buildEmail({ type = 'order_placed', orderId, orderIds, total, tracking, memberName, lookupCode, lookupUrl, paymentDueAt }) {
  if (type === 'payment_followup_resume') {
    const title = '原訂單可繼續付款';
    return { subject:`ECLADO ${title}｜${orderId}`, text:[title, `訂單編號：${orderId}`, '',
      '銀行已確認原付款單終止。請在付款期限內回到原訂單，點選「繼續原訂單付款」。',
      lookupCode ? `訪客查詢碼：${lookupCode}` : '', lookupUrl || '', '', 'ECLADO Taiwan'].join('\n') };
  }
  if (type === 'shipment') {
    return {
      subject: Array.isArray(orderIds) && orderIds.length > 1
        ? `ECLADO 訂單已出貨｜${orderIds.length} 張訂單`
        : `ECLADO 訂單已出貨｜${orderId}`,
      text: textForShipment({ orderId, orderIds, tracking, memberName }),
    };
  }
  if (type === 'payment_paid') {
    return {
      subject: `ECLADO 訂單已付款完成｜${orderId}`,
      text: textForPaymentPaid({ orderId, total, memberName }),
    };
  }
  return {
    subject: `ECLADO 訂單已建立｜${orderId}`,
    text: textForOrderPlaced({ orderId, total, memberName, lookupCode, lookupUrl, paymentDueAt }),
  };
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const authorization = await requireNotificationAuthorization(req, { allowPaymentSecret: true });
  if (!authorization.ok) {
    return res.status(authorization.status).json({ error: authorization.error });
  }

  const { email, orderId, orderIds, type, total, tracking, memberName, lookupCode, lookupUrl, paymentDueAt, messageKey } = req.body || {};
  if (type === 'payment_followup_review' || type === 'payment_followup_refund_complete') {
    return res.status(410).json({ error: 'This payment notice has been retired' });
  }
  const followup = type === 'payment_followup_resume';
  if (followup && (authorization.kind !== 'payment-api' || !/^[a-z_]+\/[A-Za-z0-9_-]{1,50}$/.test(messageKey || ''))) {
    return res.status(403).json({ error:'Invalid payment followup notice' });
  }
  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.ORDER_EMAIL_FROM || DEFAULT_FROM;

  if (!apiKey) return res.status(500).json({ error: 'RESEND_API_KEY not set' });
  if (!email) return res.status(400).json({ error: 'email required' });
  if (!orderId) return res.status(400).json({ error: 'orderId required' });

  if (await isHistoricalOrder(orderId)) {
    return res.status(200).json({ status: 'skipped', reason: 'historical order' });
  }

  const message = buildEmail({ type, orderId, orderIds, total, tracking, memberName, lookupCode, lookupUrl, paymentDueAt });
  const lineCta = type === 'shipment' ? { ctaUrl: OFFICIAL_LINE_URL, ctaLabel: '開啟 LINE 客服' } : undefined;
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      ...(followup ? { 'Idempotency-Key':`storefront-followup/${messageKey}` } : {}),
    },
    body: JSON.stringify({
      from,
      to: [email],
      subject: message.subject,
      text: lineCta ? `${message.text}\n\n官方 LINE：${OFFICIAL_LINE_URL}` : message.text,
      html: buildBrandedEmailHtml(message.text, lineCta),
    }),
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    return res.status(500).json({ error: body?.message || body?.error || `Resend HTTP ${response.status}` });
  }

  return res.status(200).json({ status: 'sent', id: body?.id || null });
};
