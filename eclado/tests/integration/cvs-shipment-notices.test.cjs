const assert = require('node:assert/strict');
const { test } = require('node:test');
const { dispatchCvsShipmentNotices } = require('../../api/_cvs-shipment-notices.js');

const database = 'https://fixture.example.test';
const lineId = 'U00000000000000000000000000000001';
const email = 'cvs@example.test';
const key = '3f2727a2-b64b-4f83-b88d-c27ee69f27f1';
const initial = {
  channel: 'line', target: lineId, key, lease: 'lease1',
  payload: { kind: 'cvs_shipment', orderId: 'ORDER-TEST', box: 1, boxCount: 2,
    carrier: 'family', store: '測試門市', tracking: 'PACKAGE1', guest: false },
};
const env = {
  SUPABASE_URL: database, SUPABASE_SERVICE_ROLE_KEY: 'fixture-key',
  COURSE_STOREFRONT_ORIGIN: 'https://store.example.test', LINE_CHANNEL_ACCESS_TOKEN: 'test-line',
  RESEND_API_KEY: 'test-email', ORDER_EMAIL_FROM: 'ECLADO TEST <sender@example.test>',
  CVS_TEST_SHIPMENT_LINE_RECIPIENT: lineId, CVS_TEST_SHIPMENT_EMAIL_RECIPIENT: email,
};
const fallback = { ...initial, channel: 'email', target: email, lease: 'lease2' };

function mock(steps, transport) {
  const completions = [];
  const fetchImpl = async (url, options) => {
    if (url === database + '/rest/v1/rpc/cvs_claim_shipment_notice_test') return Response.json(steps.shift() || null);
    if (url === database + '/rest/v1/rpc/cvs_finish_shipment_notice_test') {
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
  const { completions, fetchImpl } = mock([initial, fallback], (url, options) => {
    attempted.push(url);
    const body = JSON.parse(options.body);
    const text = body.text || body.messages[0].text;
    assert.match(text, /第 1 箱已透過 全家 寄出（共 2 箱）/);
    assert.match(text, /物流單號：PACKAGE1/);
    assert.match(text, /https:\/\/store\.example\.test\/account/);
    if (url === 'https://api.line.me/v2/bot/message/push') {
      assert.equal(options.headers['X-Line-Retry-Key'], key);
      return new Response('', { status: 400 });
    }
    assert.equal(url, 'https://api.resend.com/emails');
    assert.equal(options.headers['Idempotency-Key'], key);
    return Response.json({ id: 'test-mail-1' });
  });
  const result = await dispatchCvsShipmentNotices({ env: { ...env, CVS_TEST_SHIPMENT_NOTICE_MODE: 'live' }, fetchImpl });
  assert.equal(result.accepted, 1);
  assert.equal(attempted.length, 2);
  assert.deepEqual(completions.map(row => row.p_result), ['line_rejected', 'accepted']);
});

test('LINE retry records a previously accepted request without another outbound notification', async () => {
  const { completions, fetchImpl } = mock([initial], (url, options) => {
    assert.equal(url, 'https://api.line.me/v2/bot/message/push');
    assert.equal(options.headers['X-Line-Retry-Key'], key);
    return new Response('', { status: 409, headers: { 'x-line-accepted-request-id': 'earlier-send' } });
  });
  await dispatchCvsShipmentNotices({ env: { ...env, CVS_TEST_SHIPMENT_NOTICE_MODE: 'live' }, fetchImpl });
  assert.deepEqual(completions.map(row => row.p_result), ['accepted']);
});

test('live preview refuses delivery to addresses outside its explicit allowlist', async () => {
  const { completions, fetchImpl } = mock([{ ...fallback, target: 'other@example.test' }],
    () => assert.fail('unexpected external delivery'));
  await dispatchCvsShipmentNotices({ env: { ...env, CVS_TEST_SHIPMENT_NOTICE_MODE: 'live' }, fetchImpl });
  assert.deepEqual(completions.map(row => row.p_result), ['test_recipient_not_allowed']);
});
