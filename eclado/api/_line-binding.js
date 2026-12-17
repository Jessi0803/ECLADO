const crypto = require('node:crypto');

const cookies = {
  request: { name: 'eclado_line_bind_request', path: '/api/line-callback', lifetime: 600 },
  result: { name: 'eclado_line_bind_result', path: '/api/line-bind', lifetime: 300 },
};

function cookie(kind, value, lifetime) {
  const { name, path } = cookies[kind];
  return `${name}=${value}; Path=${path}; HttpOnly; Secure; SameSite=Lax; Max-Age=${lifetime}`;
}

function signature(kind, payload, secret) {
  return crypto.createHmac('sha256', secret).update(`eclado:line-bind:${kind}:${payload}`).digest('base64url');
}

function issueBindingCookie(kind, data, secret) {
  const { lifetime } = cookies[kind];
  const payload = Buffer.from(JSON.stringify({ ...data, expiresAt: Date.now() + lifetime * 1000 })).toString('base64url');
  return cookie(kind, `${payload}.${signature(kind, payload, secret)}`, lifetime);
}

function readBindingCookie(req, kind, secret) {
  if (!secret) return null;
  const prefix = `${cookies[kind].name}=`;
  const value = String(req.headers?.cookie || '').split(';').map(part => part.trim()).find(part => part.startsWith(prefix));
  if (!value) return null;
  const [payload, supplied, extra] = value.slice(prefix.length).split('.');
  if (!payload || !supplied || extra !== undefined) return null;
  const expected = Buffer.from(signature(kind, payload, secret));
  const received = Buffer.from(supplied);
  if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return data.expiresAt > Date.now() ? data : null;
  } catch {
    return null;
  }
}

function clearBindingCookie(kind) {
  return cookie(kind, '', 0);
}

function bindingReturnPath(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 512) return null;
  const origin = 'https://ecladotaiwan.com';
  const url = new URL(value, origin);
  if (url.origin !== origin) return null;
  const path = url.pathname.replace(/\/$/, '');
  if (path === '/account') return url.searchParams.get('tab') === 'courses' ? '/account?tab=courses' : '/account';
  if (/^\/courses\/[a-z0-9-]{3,100}\/register$/i.test(path)) return path;
  const orderNo = url.searchParams.get('orderNo') || '';
  if (path === '/payment-result' && /^[a-z0-9-]{1,100}$/i.test(orderNo)) return `${path}?orderNo=${orderNo}`;
  return null;
}

function bindingRedirect(appUrl, request, outcome) {
  const url = new URL(request?.returnPath || '/account', appUrl);
  url.searchParams.set('lineBinding', outcome);
  return url.href;
}

module.exports = { bindingRedirect, bindingReturnPath, clearBindingCookie, issueBindingCookie, readBindingCookie };
