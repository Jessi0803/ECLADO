const { resolveSiteUrl } = require('./_supabase-env.js');
const PRODUCTION_CHANNEL_ID = '2010106039';
function resolveLineChannelId() {
  const configured = String(process.env.LINE_LOGIN_CHANNEL_ID || '').trim();
  const isolated = process.env.ECLADO_ENV === 'test' || process.env.VERCEL_ENV === 'preview';
  const approvedSharedChannel = process.env.LINE_TEST_USE_PRODUCTION_CHANNEL === 'true'
    && process.env.ECLADO_ENV === 'test'
    && process.env.SUPABASE_URL === 'https://qqlgqasbmbicnmvnlqbr.supabase.co'
    && process.env.LINE_LOGIN_APP_URL === 'http://localhost:3000'
    && process.env.PUBLIC_SITE_URL === 'https://cornmeal-disagree-pluck.ngrok-free.dev';
  if (isolated && (!configured || (configured === PRODUCTION_CHANNEL_ID && !approvedSharedChannel))) throw new Error('Isolated LINE Login channel is not configured');
  if (configured && !/^\d+$/.test(configured)) throw new Error('Invalid LINE Login channel');
  return configured || PRODUCTION_CHANNEL_ID;
}
function resolveLineAppUrl(req) {
  const configured = String(process.env.LINE_LOGIN_APP_URL || '').trim();
  if (!configured) return resolveSiteUrl(req);
  const url = new URL(configured);
  if (url.username || url.password || url.search || url.hash || url.pathname !== '/') throw new Error('Invalid LINE app origin');
  if (url.protocol !== 'https:' && !(process.env.ECLADO_ENV === 'test' && url.origin === 'http://localhost:3000')) throw new Error('Invalid LINE app protocol');
  return url.origin;
}
module.exports = { resolveLineChannelId, resolveLineAppUrl };
