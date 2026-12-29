// TEST-only adapter. The existing payment service owns bank verification and reconciliation.
const { timingSafeEqual } = require('node:crypto');

const previewBranch = 'codex/cvs-pickup-uat';
const testDatabase = 'https://qqlgqasbmbicnmvnlqbr.supabase.co';
const sandboxBank = 'https://apisbx.sinopac.com/funBIZ-Sbx/QPay.WebAPI/api';
const previewHost = 'eclado-git-codex-cvs-pickup-uat-eclado-s-projects.vercel.app';
const routePrefix = '/__cvs-test/';
const endpoints = new Set([
  'api/cvs-pickup/start', 'api/cvs-pickup/result', 'api/cvs-pickup/ecpay-shipment',
  'api/shipping-payment/start', 'api/shipping-payment/status', 'api/shipping-payment/reconcile',
  'api/sinopac/create-payment', 'api/sinopac/query-payment', 'api/sinopac/retry-payment', 'api/sinopac/notify',
  'api/orders/guest-lookup', 'api/orders/guest-details', 'api/orders/payment-instructions',
  'api/orders/member-payment-summaries',
]);

function sameSecret(first, second) {
  if (typeof first !== 'string' || typeof second !== 'string' || !second) return false;
  const a = Buffer.from(first);
  const b = Buffer.from(second);
  return a.length === b.length && timingSafeEqual(a, b);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (process.env.VERCEL_ENV !== 'preview' || process.env.VERCEL_GIT_COMMIT_REF !== previewBranch
      || process.env.CVS_PICKUP_TEST_ENABLED !== 'true') return res.status(404).end();

  const origin = 'https://' + previewHost;
  const database = (process.env.SUPABASE_URL || '').replace(/\/$/, '');
  if (database !== testDatabase || process.env.SINOPAC_API_BASE_URL !== sandboxBank
      || process.env.CVS_PRESCO_CALLBACK_URL !== testDatabase + '/functions/v1/cvs-presco-callback'
      || process.env.PAYMENT_PUBLIC_URL !== origin + '/__cvs-test'
      || process.env.COURSE_STOREFRONT_ORIGIN !== origin
      || process.env.ECLADO_ENV !== 'test') {
    return res.status(503).json({ error: 'Isolated test payment configuration is incomplete' });
  }

  const incoming = new URL(req.url, origin);
  const route = incoming.pathname.startsWith(routePrefix)
    ? incoming.pathname.slice(routePrefix.length) : incoming.searchParams.get('__cvs_route');
  const readOnly = route === 'health';
  const browserReturn = route === 'return';
  const notificationRun = route === 'api/cvs-pickup/dispatch-notices';
  const valid = (req.method === 'POST' && (browserReturn || notificationRun || endpoints.has(route)))
    || (req.method === 'GET' && (readOnly || browserReturn));
  if (!valid) return res.status(404).end();

  if (notificationRun || route === 'api/shipping-payment/reconcile') {
    const schedule = process.env.CRON_SECRET;
    if (schedule && sameSecret(req.headers.authorization, 'Bearer ' + schedule)) {
      req.headers['x-cleanup-key'] = process.env.ORDER_CLEANUP_KEY;
    }
    if (sameSecret(req.headers['x-cleanup-key'], process.env.ORDER_CLEANUP_KEY)) {
      try {
        const { dispatchCvsShipmentNotices } = require('./_cvs-shipment-notices.js');
        const result = await dispatchCvsShipmentNotices();
        if (result.processed) console.info('[CVS shipment notices]', result);
        if (notificationRun) return res.status(200).json(result);
      } catch {
        console.error('[CVS shipment notices] dispatch interrupted');
        if (notificationRun) return res.status(503).json({ error: 'Shipment notices are temporarily unavailable' });
      }
    }
    if (notificationRun) return res.status(401).end();
  }
  incoming.searchParams.delete('__cvs_route');
  req.url = '/' + route + incoming.search;
  const { app } = require('../payment-api/server.js');
  return app(req, res);
};
