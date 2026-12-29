const { deliverRewardNotice } = require('./_reward-notification-delivery.js');

const invalidProbeRecipient = 'CVS-TEST-INVALID-LINE-RECIPIENT';
const lineFixtureRecipient = 'U00000000000000000000000000000003';
const emailFixtureRecipient = 'cvs-live-fallback@example.test';

function liveTestSettings(env) {
  if (!env.CVS_TEST_SHIPMENT_LIVE_SETTINGS) return null;
  const settings = JSON.parse(env.CVS_TEST_SHIPMENT_LIVE_SETTINGS);
  const expiry = Date.parse(settings.expiresAt);
  if (expiry <= Date.now()) return null;
  if (!Number.isFinite(expiry) || expiry > Date.now() + 3 * 60 * 60 * 1000
    || !settings.lineOrderId || !settings.fallbackOrderId || settings.lineOrderId === settings.fallbackOrderId
    || !/^U[a-f0-9]{32}$/i.test(settings.lineRecipient) || !settings.emailRecipient
    || !settings.lineToken || !settings.resendKey) throw new Error('Invalid live TEST notice settings');
  return settings;
}

async function rpc(name, args, env, fetchImpl) {
  const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY;
  if (!key) throw new Error('Shipment notice worker is not configured');
  const response = await fetchImpl(`${env.SUPABASE_URL.replace(/\/$/, '')}/rest/v1/rpc/${name}`, {
    method: 'POST', signal: AbortSignal.timeout(5000),
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw new Error('Shipment notice database request failed');
  return response.json();
}

async function deliver(job, env, fetchImpl, settings) {
  const line = job.channel === 'line';
  if (!job.target) return { result: line ? 'line_unavailable' : 'no_contact' };

  if (settings && [settings.lineOrderId, settings.fallbackOrderId].includes(job.payload.orderId)) {
    const lineFixture = job.payload.orderId === settings.lineOrderId;
    const approved = lineFixture ? (line ? settings.lineRecipient : null)
      : (line ? invalidProbeRecipient : settings.emailRecipient);
    const storedFixtureRecipient = lineFixture ? lineFixtureRecipient
      : (line ? invalidProbeRecipient : emailFixtureRecipient);
    if (!approved || job.target !== storedFixtureRecipient) return { result: 'test_recipient_not_allowed' };
    const deliveryEnv = { ...env, LINE_CHANNEL_ACCESS_TOKEN: settings.lineToken,
      RESEND_API_KEY: settings.resendKey, ORDER_EMAIL_FROM: 'ECLADO <service@ecladotaiwan.com>' };
    return deliverRewardNotice({ ...job, target: approved }, { env: deliveryEnv, fetchImpl });
  }

  const testEnv = { ...env, LINE_CHANNEL_ACCESS_TOKEN: 'simulation', RESEND_API_KEY: 'simulation',
    ORDER_EMAIL_FROM: 'ECLADO TEST <cvs@example.test>' };
  const simulatedTransport = async () => {
    // Reserved synthetic TEST recipient for verifying the rejected-LINE path.
    if (line && job.target === 'U00000000000000000000000000000001') {
      return new Response('', { status: 400 });
    }
    return new Response('{}', { status: 200 });
  };
  const result = (await deliverRewardNotice(job, { env: testEnv, fetchImpl: simulatedTransport })).result;
  return { result: result === 'accepted' ? 'simulated' : result };
}

async function dispatchCvsShipmentNotices({ env = process.env, fetchImpl = fetch } = {}) {
  const settings = liveTestSettings(env);
  const counts = { processed: 0, simulated: 0, accepted: 0 };
  for (let index = 0; index < 4; index++) {
    const job = await rpc('cvs_claim_shipment_notice_test', {}, env, fetchImpl);
    if (!job) break;
    const { result, providerId } = await deliver(job, env, fetchImpl, settings);
    const saved = await rpc('cvs_finish_shipment_notice_with_receipt_test', {
      p_key: job.key, p_lease: job.lease, p_result: result, p_provider_id: providerId ?? null,
    }, env, fetchImpl);
    counts.processed++;
    if (saved && result === 'accepted') counts.accepted++;
    if (saved && result === 'simulated') counts.simulated++;
  }
  return counts;
}

module.exports = { dispatchCvsShipmentNotices };
