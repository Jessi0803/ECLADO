export const PENDING_PAYMENT_KEY = 'eclado_pending_payment';
export const TERMINAL_PAYMENT_STATES = new Set(['paid', 'failed', 'expired', 'cancelled']);

export function isTerminalPaymentState(state) {
  return TERMINAL_PAYMENT_STATES.has(String(state || '').toLowerCase());
}

export function isCheckoutPaymentUnconfirmed(payment) {
  // Older checkouts stored a token before they had received a bank response.
  return payment?.checkoutIncomplete ?? Boolean(payment?.paymentToken && !payment.resultAccessToken
    && !payment.response?.Status && !payment.response?.ATMParam?.AtmPayNo && !payment.paymentLink);
}

function sanitizeResponse(response = {}) {
  return {
    Status: String(response.Status || ''),
    Description: String(response.Description || ''),
    TSNo: String(response.TSNo || ''),
    ATMParam: response.ATMParam?.AtmPayNo
      ? { AtmPayNo: String(response.ATMParam.AtmPayNo) }
      : undefined,
  };
}

function sanitizeSummary(summary) {
  if (!summary || typeof summary !== 'object') return null;
  return {
    subtotal: Number(summary.subtotal) || 0,
    discount: Number(summary.discount) || 0,
    finalSubtotal: Number(summary.finalSubtotal) || 0,
    shipping: Number(summary.shipping) || 0,
    total: Number(summary.total) || 0,
    shoppingCreditAmount: Number(summary.shoppingCreditAmount) || 0,
    rewardCreditAmount: Number(summary.rewardCreditAmount) || 0,
    paymentTotal: Number(summary.paymentTotal ?? summary.total) || 0,
    fulfillmentMethod: String(summary.fulfillmentMethod || 'delivery'),
    promotion: summary.promotion?.id
      ? { id: summary.promotion.id, name: String(summary.promotion.name || '') }
      : null,
    items: Array.isArray(summary.items)
      ? summary.items.map(item => ({ ...item }))
      : [],
  };
}

export function savePendingPayment(payment) {
  try {
    const record = {
      version: 2,
      orderNo: String(payment.orderNo || ''),
      checkoutOwner: payment.checkoutOwner,
      checkoutRequestKey: payment.checkoutRequestKey,
      checkoutIncomplete: payment.checkoutIncomplete,
      attemptNo: payment.attemptNo,
      paymentToken: String(payment.paymentToken || ''),
      accessType: String(payment.accessType || (payment.paymentToken ? 'token' : '')),
      guestAccessToken: String(payment.guestAccessToken || ''),
      resultAccessToken: String(payment.resultAccessToken || ''),
      lookupCode: String(payment.lookupCode || ''),
      orderEmailSent: typeof payment.orderEmailSent === 'boolean' ? payment.orderEmailSent : null,
      amount: Number(payment.amount) || 0,
      method: String(payment.method || ''),
      methodLabel: String(payment.methodLabel || ''),
      paymentLink: String(payment.paymentLink || ''),
      paymentDeadline: payment.paymentDeadline || null,
      paymentDueAt: String(payment.paymentDueAt || ''),
      linkExpiresAt: String(payment.linkExpiresAt || ''),
      response: sanitizeResponse(payment.response),
      summary: sanitizeSummary(payment.summary),
      createdAt: payment.createdAt || new Date().toISOString(),
    };
    const hasAccess = record.paymentToken
      || record.accessType === 'member'
      || (record.accessType === 'guest' && record.guestAccessToken)
      || record.resultAccessToken;
    if (!record.orderNo || !hasAccess) return false;
    sessionStorage.setItem(PENDING_PAYMENT_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}

export function getPendingPayment(orderNo = '') {
  try {
    const payment = JSON.parse(sessionStorage.getItem(PENDING_PAYMENT_KEY) || 'null');
    const hasAccess = payment?.paymentToken
      || payment?.accessType === 'member'
      || (payment?.accessType === 'guest' && payment?.guestAccessToken)
      || payment?.resultAccessToken;
    if (!payment?.orderNo || !hasAccess) return null;
    if (orderNo && payment.orderNo !== orderNo) return null;
    return payment;
  } catch {
    return null;
  }
}

export function clearPendingPayment(orderNo) {
  try {
    if (!orderNo || getPendingPayment(orderNo)) sessionStorage.removeItem(PENDING_PAYMENT_KEY);
  } catch { /* The order can still be opened from its details. */ }
}
