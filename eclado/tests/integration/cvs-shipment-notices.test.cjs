const assert = require('node:assert/strict');
const { test } = require('node:test');
const { dispatchCvsShipmentNotices } = require('../../api/_cvs-shipment-notices.js');

const database = 'https://fixture.example.test';
const lineId = 'U00000000000000000000000000000001';
const invalidLineId = 'CVS-TEST-INVALID-LINE-RECIPIENT';
const email = 'cvs@example.test';
const key = '3f2727a2-b64b-4f83-b88d-c27ee69f27f1';
const initial = {
  channel: 'line', target: lineId, key, lease: 'lease1',
  payload: { kind: 'cvs_shipment', orderId: 'ORDER-TEST', box: 1, boxCount: 2,
    carrier: 'family', store: '測試門市', tracking: 'PACKAGE1', guest: false },
};
const env = {
  SUPABASE_URL: database, SUPABASE_SERVICE_ROLE_KEY: 'fixture-key',
  COURSE_STOREFRONT_ORIGIN: 'https://store.example.test', ECLADO_ENV: 'test',
};
const liveEnv = { ...env, CVS_TEST_SHIPMENT_LIVE_SETTINGS: JSON.stringify({
  lineOrderId: 'ORDER-LINE-TEST', fallbackOrderId: 'ORDER-TEST', lineRecipient: lineId, emailRecipient: email,
  lineToken: 'test-line', resendKey: 'test-email', expiresAt: new Date(Date.now() + 60000).toISOString(),
}) };
const lineProbe = { ...initial, target: invalidLineId };
const lineDelivery = { ...initial, target: 'U00000000000000000000000000000003',
  payload: { ...initial.payload, orderId: 'ORDER-LINE-TEST', carrier: '7eleven' } };
const fallback = { ...initial, channel: 'email', target: 'cvs-live-fallback@example.test', lease: 'lease2' };

function mock(steps, transport) {
  const completions = [];
  const fetchImpl = async (url, options) => {
    if (url === database + '/rest/v1/rpc/cvs_claim_shipment_notice_test') return Response.json(steps.shift() || null);
    if (url === database + '/rest/v1/rpc/cvs_finish_shipment_notice_with_receipt_test') {
      completions.push(JSON.parse(options.body));
      return Response.json(true);
    }
    return transport(url, options);
  };
  return { completions, fetchImpl };
}

test('TEST simulation records LINE rejection and Email fallback without calling either provider', async () => {
  const { completions, fetchImpl } = mock([initial, fallback], () => assert.fail('unexpected external delivery'));
  assert.deepEqual(await dispatchCvsShipmentNotices({ env, fetchImpl }), { processed: 2, simulated: 1, accepted: 0 });
  assert.deepEqual(completions.map(row => row.p_result), ['line_rejected', 'simulated']);
});

test('allowlisted live transport sends the box and store details and reuses the notice key', async () => {
  const attempted = [];
  const { completions, fetchImpl } = mock([lineProbe, fallback], (url, options) => {
    attempted.push(url);
    const body = JSON.parse(options.body);
    const text = body.text || body.messages[0].text;
    assert.match(text, /共用 TEST 驗收通知/);
    assert.match(text, /第 1 箱已透過 全家 寄出（共 2 箱）/);
    assert.match(text, /物流單號：PACKAGE1/);
    assert.match(text, /https:\/\/store\.example\.test\/account/);
    if (url === 'https://api.line.me/v2/bot/message/push') {
      assert.equal(body.to, invalidLineId);
      assert.equal(options.headers['X-Line-Retry-Key'], key);
      return new Response('', { status: 400 });
    }
    assert.equal(url, 'https://api.resend.com/emails');
    assert.deepEqual(body.to, [email]);
    assert.equal(options.headers['Idempotency-Key'], key);
    return Response.json({ id: 'test-mail-1' });
  });
  const result = await dispatchCvsShipmentNotices({ env: liveEnv, fetchImpl });
  assert.equal(result.accepted, 1);
  assert.equal(attempted.length, 2);
  assert.deepEqual(completions.map(row => row.p_result), ['line_rejected', 'accepted']);
  assert.deepEqual(completions.map(row => row.p_provider_id), [null, 'test-mail-1']);
});

test('LINE retry records a previously accepted request without another outbound notification', async () => {
  const { completions, fetchImpl } = mock([lineDelivery], (url, options) => {
    assert.equal(url, 'https://api.line.me/v2/bot/message/push');
    assert.equal(JSON.parse(options.body).to, lineId);
    assert.equal(options.headers['X-Line-Retry-Key'], key);
    return new Response('', { status: 409, headers: { 'x-line-accepted-request-id': 'earlier-send' } });
  });
  await dispatchCvsShipmentNotices({ env: liveEnv, fetchImpl });
  assert.deepEqual(completions.map(row => row.p_result), ['accepted']);
  assert.equal(completions[0].p_provider_id, 'earlier-send');
});

test('live preview refuses delivery to addresses outside its explicit allowlist', async () => {
  const { completions, fetchImpl } = mock([{ ...fallback, target: 'other@example.test' }],
    () => assert.fail('unexpected external delivery'));
  await dispatchCvsShipmentNotices({ env: liveEnv, fetchImpl });
  assert.deepEqual(completions.map(row => row.p_result), ['test_recipient_not_allowed']);
});

test('the live window only sends the two named orders and safely expires', async () => {
  const expected = () => assert.fail('unexpected external delivery');
  const otherOrder = { ...fallback, payload: { ...fallback.payload, orderId: 'UNRELATED-TEST' } };
  const other = mock([otherOrder], expected);
  await dispatchCvsShipmentNotices({ env: liveEnv, fetchImpl: other.fetchImpl });
  assert.deepEqual(other.completions.map(row => row.p_result), ['simulated']);
  const expiresAt = new Date(Date.now() - 10).toISOString();
  const expiredEnv = { ...liveEnv, CVS_TEST_SHIPMENT_LIVE_SETTINGS: JSON.stringify({
    ...JSON.parse(liveEnv.CVS_TEST_SHIPMENT_LIVE_SETTINGS), expiresAt,
  }) };
  const expired = mock([lineDelivery], expected);
  await dispatchCvsShipmentNotices({ env: expiredEnv, fetchImpl: expired.fetchImpl });
  assert.deepEqual(expired.completions.map(row => row.p_result), ['simulated']);
});
