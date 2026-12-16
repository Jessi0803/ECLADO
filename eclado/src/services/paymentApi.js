import {
  PAYMENT_REQUEST_TIMEOUT_MS,
  SINOPAC_PAYMENT_API,
} from '../domain/payments.js';
import { assertPaymentEnabled } from '../config/runtime.js';
import { supabase } from './supabase.js';

async function memberAuthorizationHeaders() {
  const { data } = await supabase.auth.getSession();
  const accessToken = data?.session?.access_token || '';
  return accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
}

function paymentRequestError(response, data, fallback) {
  const error = new Error(data.error || fallback);
  error.status = response.status;
  error.code = data.code || '';
  error.attemptNo = data.attemptNo;
  error.guestLookupCode = data.guestLookupCode;
  error.paymentState = data.paymentState;
  return error;
}

export async function createSinopacPayment(payload) {
  assertPaymentEnabled();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PAYMENT_REQUEST_TIMEOUT_MS);

  try {
    const response = await fetch(`${SINOPAC_PAYMENT_API}/api/sinopac/create-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw paymentRequestError(response, data, `金流建立失敗（HTTP ${response.status}）`);
    }
    const deadline = data.request?.ATMParam
      ? {
          expireDate: data.request.ATMParam.ExpireDate || '',
          expireTime: data.request.ATMParam.ExpireTime || '',
        }
      : null;
    return {
      response: data.response || {},
      paymentDeadline: deadline,
      order: data.order || null,
      recoveryStored: data.recoveryStored === true,
      guestLookupCode: data.guestLookupCode || '',
      orderEmailSent: data.orderEmailSent === true,
      linkExpiresAt: data.linkExpiresAt || '',
      attemptNo: data.attemptNo,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function querySinopacPayment({ orderNo, paymentToken, guestAccessToken, resultAccessToken, accessType, resume }) {
  assertPaymentEnabled();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PAYMENT_REQUEST_TIMEOUT_MS);
  try {
    const authHeaders = await memberAuthorizationHeaders();
    const useResultAccess = !paymentToken && !guestAccessToken && !(accessType === 'member' && authHeaders.Authorization);
    const response = await fetch(`${SINOPAC_PAYMENT_API}/api/sinopac/query-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({
        orderNo,
        paymentToken: paymentToken || undefined,
        guestAccessToken: guestAccessToken || undefined,
        resultAccessToken: useResultAccess ? resultAccessToken || undefined : undefined,
        resume: resume === true || undefined,
      }),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw paymentRequestError(response, data, `付款查詢失敗（HTTP ${response.status}）`);
    }
    return {
      response: data.response || {},
      order: data.order || null,
      instruction: data.instruction || null,
      guestLookupCode: data.guestLookupCode || '',
      paymentState: data.paymentState || '',
      linkExpiresAt: data.linkExpiresAt || '',
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function retrySinopacPayment({ orderNo, paymentToken, guestAccessToken, assistedLinkToken, attemptNo, exceptionConsent }) {
  assertPaymentEnabled();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PAYMENT_REQUEST_TIMEOUT_MS);
  try {
    const authHeaders = await memberAuthorizationHeaders();
    const response = await fetch(`${SINOPAC_PAYMENT_API}/api/sinopac/retry-payment`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({
        orderNo,
        attemptNo: attemptNo || undefined,
        exceptionConsent: exceptionConsent === true || undefined,
        paymentToken: paymentToken || undefined,
        guestAccessToken: guestAccessToken || undefined,
        assistedLinkToken: assistedLinkToken || undefined,
      }),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw paymentRequestError(response, data, '暫時無法繼續付款，請稍後再試。');
    }
    if (!data.paymentLink && !data.response?.ATMParam?.AtmPayNo) throw new Error('暫時無法開啟付款頁，請稍後再試。');
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

export async function getStorefrontPaymentReview({ orderNo, paymentToken, guestAccessToken, report, replacementConsent }) {
  assertPaymentEnabled();
  const response = await fetch(`${SINOPAC_PAYMENT_API}/api/orders/payment-review`, {
    method:'POST', signal:AbortSignal.timeout(PAYMENT_REQUEST_TIMEOUT_MS),
    headers:{ 'Content-Type':'application/json', ...await memberAuthorizationHeaders() },
    body:JSON.stringify({ orderNo,paymentToken,guestAccessToken,report,replacementConsent }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.ok === false) throw paymentRequestError(response,data,'暫時無法取得付款核對進度。');
  return data;
}

export async function lookupGuestOrder({ lookupCode, phone }) {
  assertPaymentEnabled();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PAYMENT_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${SINOPAC_PAYMENT_API}/api/orders/guest-lookup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ lookupCode, phone }),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw new Error(data.error || `訪客訂單查詢失敗（HTTP ${response.status}）`);
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

export async function fetchGuestOrderDetails({ orderNo, guestAccessToken }) {
  assertPaymentEnabled();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PAYMENT_REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(`${SINOPAC_PAYMENT_API}/api/orders/guest-details`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orderNo, guestAccessToken }),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw new Error(data.error || `訪客訂單狀態讀取失敗（HTTP ${response.status}）`);
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

export async function getMemberPaymentInstructions(orderNo) {
  assertPaymentEnabled();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PAYMENT_REQUEST_TIMEOUT_MS);
  try {
    const authHeaders = await memberAuthorizationHeaders();
    if (!authHeaders.Authorization) throw new Error('請先登入會員');
    const response = await fetch(`${SINOPAC_PAYMENT_API}/api/orders/payment-instructions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeaders },
      body: JSON.stringify({ orderNo }),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw new Error(data.error || `付款資訊讀取失敗（HTTP ${response.status}）`);
    }
    return data;
  } finally {
    clearTimeout(timeout);
  }
}

export async function getMemberPaymentSummaries() {
  assertPaymentEnabled();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), PAYMENT_REQUEST_TIMEOUT_MS);
  try {
    const authHeaders = await memberAuthorizationHeaders();
    if (!authHeaders.Authorization) throw new Error('請先登入會員');
    const response = await fetch(`${SINOPAC_PAYMENT_API}/api/orders/member-payment-summaries`, {
      method: 'POST',
      headers: { 'Content-Type':'application/json', ...authHeaders },
      body: '{}',
      signal: controller.signal,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.ok === false) {
      throw new Error(data.error || `付款狀態讀取失敗（HTTP ${response.status}）`);
    }
    return Array.isArray(data.summaries) ? data.summaries : [];
  } finally {
    clearTimeout(timeout);
  }
}
