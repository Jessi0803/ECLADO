const productionPaymentHost = 'pay.ecladotaiwan.com';
const productionSiteHost = 'ecladotaiwan.com';

function requireIsolatedUrl(value, variable) {
  let url;
  try { url = new URL(value); } catch { /* Report the setting without echoing its value. */ }
  const hostname = url?.hostname.toLowerCase().replace(/\.$/, '');
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
  if (!url || (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:'))
      || url.username || url.password || url.search || url.hash
      || [productionPaymentHost, productionSiteHost, `www.${productionSiteHost}`].includes(hostname)) {
    throw new Error(`非正式環境必須將 ${variable} 設為隔離的付款服務網址。`);
  }
  return url.href.replace(/\/$/, '');
}

export function resolvePaymentEnvironment(env, environment) {
  const isProduction = environment === 'production';
  const mode = String(env.VITE_PAYMENT_MODE || (isProduction ? 'live' : '')).trim().toLowerCase();
  const apiUrl = String(env.VITE_PAYMENT_API_URL || '').trim();
  const notifyUrl = String(env.VITE_PAYMENT_NOTIFY_URL || '').trim();
  if (isProduction) {
    return { mode, apiUrl: (apiUrl || `https://${productionPaymentHost}`).replace(/\/$/, ''),
      notifyUrl: notifyUrl || `https://${productionSiteHost}/api/sinopac/notify` };
  }
  if (mode === 'disabled') return { mode, apiUrl: '', notifyUrl: '' };
  if (mode !== 'mock') {
    throw new Error('非正式環境的 VITE_PAYMENT_MODE 必須明確設為 disabled 或 mock。');
  }
  return { mode, apiUrl: requireIsolatedUrl(apiUrl, 'VITE_PAYMENT_API_URL'),
    notifyUrl: notifyUrl ? requireIsolatedUrl(notifyUrl, 'VITE_PAYMENT_NOTIFY_URL') : '' };
}
