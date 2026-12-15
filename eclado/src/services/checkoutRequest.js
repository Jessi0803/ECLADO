// A capability for one submission, scoped to the current identity. No form data.
const PREFIX = 'eclado_order_request_v1:';
const memory = new Map();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const owner = id => id || 'guest';

export function getCheckoutRequest(userId, scope = '') {
  const identity = owner(userId);
  const storageKey = scope ? `${identity}:${scope}` : identity;
  try {
    const saved = JSON.parse(sessionStorage.getItem(PREFIX + storageKey) || 'null');
    if (saved?.owner === identity && uuid.test(saved.key) && /^[0-9a-f]{64}$/.test(saved.secret)) {
      memory.set(storageKey, saved);
      return saved;
    }
  } catch { /* Keep an in-flight capability in memory if storage stops working. */ }
  return memory.get(storageKey) || null;
}

export function prepareCheckoutRequest(userId, scope = '', replacement = null) {
  const identity = owner(userId);
  const storageKey = scope ? `${identity}:${scope}` : identity;
  const request = getCheckoutRequest(userId, scope) || {
    owner: identity,
    key: replacement?.checkoutKey || crypto.randomUUID(),
    secret: replacement?.checkoutSecret || Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join(''),
  };
  // Never send a new order if its recovery capability cannot survive a reload.
  try {
    const value = JSON.stringify(request);
    sessionStorage.setItem(PREFIX + storageKey, value);
    if (sessionStorage.getItem(PREFIX + storageKey) !== value) throw new Error();
  } catch {
    throw new Error('瀏覽器無法保存訂單恢復資訊，請開啟儲存空間後再試。');
  }
  memory.set(storageKey, request);
  return request;
}

export function clearCheckoutRequest(userId, scope = '') {
  const identity = owner(userId);
  const storageKey = scope ? `${identity}:${scope}` : identity;
  try { sessionStorage.removeItem(PREFIX + storageKey); } catch { return; }
  memory.delete(storageKey);
}

export function isDefiniteOrderRejection(error) {
  // SQL exceptions roll back the transaction; transport/proxy errors do not
  // prove that an order was not committed.
  return !['42501', '55000'].includes(error?.code)
    && (/^[0-9A-Z]{5}$/.test(error?.code || '') || error?.code === 'PGRST202');
}
