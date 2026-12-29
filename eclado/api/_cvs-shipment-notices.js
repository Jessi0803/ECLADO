const { deliverRewardNotice } = require('./_reward-notification-delivery.js');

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

async function deliver(job, env, fetchImpl) {
  const line = job.channel === 'line';
  if (!job.target) return line ? 'line_unavailable' : 'no_contact';

  if (env.CVS_TEST_SHIPMENT_NOTICE_MODE === 'live') {
    const approved = line ? env.CVS_TEST_SHIPMENT_LINE_RECIPIENT : env.CVS_TEST_SHIPMENT_EMAIL_RECIPIENT;
    if (!approved || job.target !== approved) return line ? 'line_unavailable' : 'test_recipient_not_allowed';
    return (await deliverRewardNotice(job, { env, fetchImpl })).result;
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
  return result === 'accepted' ? 'simulated' : result;
}

async function dispatchCvsShipmentNotices({ env = process.env, fetchImpl = fetch } = {}) {
  const counts = { processed: 0, simulated: 0, accepted: 0 };
  for (let index = 0; index < 4; index++) {
    const job = await rpc('cvs_claim_shipment_notice_test', {}, env, fetchImpl);
    if (!job) break;
    const result = await deliver(job, env, fetchImpl);
    const saved = await rpc('cvs_finish_shipment_notice_test', {
      p_key: job.key, p_lease: job.lease, p_result: result,
    }, env, fetchImpl);
    counts.processed++;
    if (saved && result === 'accepted') counts.accepted++;
    if (saved && result === 'simulated') counts.simulated++;
  }
  return counts;
}

module.exports = { dispatchCvsShipmentNotices };
