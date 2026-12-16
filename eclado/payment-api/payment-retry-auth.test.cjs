const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

// Isolated HTTP/mocked upstream test; never load production credentials.
process.env.SUPABASE_URL = 'https://supabase.example.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
process.env.GUEST_LOOKUP_SECRET = 'test-guest-lookup-secret';
process.env.PAYMENT_NOTIFY_SECRET = 'test-payment-notify-secret';
Object.assign(process.env, {
  SINOPAC_API_BASE_URL:'https://bank.example.test/api', SINOPAC_X_KEY:'fake-key', SINOPAC_SHOP_NO:'FAKE',
  SINOPAC_A1:'65960834240E44B7', SINOPAC_A2:'2831076A098E49E7',
  SINOPAC_B1:'CB1AFFBF915A492B', SINOPAC_B2:'7F242C0AA612454F',
});
const server = require('./server.js');

test('retry authorization rejects unauthorized clients and sends legitimate retries through service RPC', async () => {
  const originalFetch = global.fetch;
  const listener = http.createServer(server.app);
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const endpoint = `http://127.0.0.1:${listener.address().port}/api/sinopac/retry-payment`;
  const id = 'ECL-AUTH-RETRY';
  let memberId = 'owner';
  let orderOwner = 'owner';
  let retryCalls = 0;
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.endsWith('/rpc/consume_service_rate_limit')) return new Response('true');
    if (target.endsWith('/auth/v1/user')) {
      return options.headers.Authorization === 'Bearer owner-session'
        ? new Response(JSON.stringify({ id: memberId }))
        : new Response('{}', { status: 401 });
    }
    if (target.endsWith('/rpc/authorize_order_payment_access')) {
      const valid = JSON.parse(options.body).p_payment_token === 'valid-payment-token';
      return new Response(JSON.stringify(valid));
    }
    if (target.endsWith('/rpc/authorize_assisted_link')) {
      const { p_order_id, p_link_token } = JSON.parse(options.body);
      return p_order_id === id && p_link_token === 'fixture-original-link'
        ? Response.json({ payment_token: 'fixture-assisted-payment-token' }) : Response.json({}, { status: 403 });
    }
    if (target.includes('/rest/v1/orders?')) return new Response(JSON.stringify([{
      id, user_id: orderOwner, status: 'unpaid', total: 1000,
      payment_amount: 900, shopping_credit_amount: 100,
      payment_due_at: '2099-01-01T00:00:00.000Z', items: [], order_source: 'online',
    }]));
    if (target.includes('/rest/v1/order_payment_instructions?')) return new Response(JSON.stringify([{
      order_id: id, payment_state: 'failed', payment_method: 'card', attempt_no: 1,
    }]));
    if (target === 'https://bank.example.test/api/Nonce') return Response.json({Nonce:'1234567890ABCDEF'});
    if (target === 'https://bank.example.test/api/Order') {
      const request = JSON.parse(options.body);
      const result = {Status:'S', OrderList:[{OrderNo:id, PayStatus:'1C250', PayType:'C'}]};
      return Response.json({Nonce:request.Nonce,
        Message:server.encryptMessage(server.getAesKey(),JSON.stringify(result),request.Nonce),
        Sign:server.generateSign(result,server.getAesKey(),request.Nonce)});
    }
    if (target.endsWith('/rpc/begin_verified_order_payment_retry')) {
      retryCalls += 1;
      assert.equal(options.headers.Authorization, 'Bearer test-service-role-key');
      assert.equal(options.headers.apikey, 'test-service-role-key');
      assert.equal(JSON.parse(options.body).p_order_id, id);
      // Stop at the verified boundary: do not create a bank transaction.
      return new Response(JSON.stringify({ message: 'authorized retry boundary reached' }), { status: 409 });
    }
    throw new Error(`Unexpected upstream request: ${target}`);
  };
  async function request(body = {}, bearer = '') {
    const response = await originalFetch(endpoint, {
      method: 'POST', headers: { 'Content-Type': 'application/json',
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}) },
      body: JSON.stringify({ orderNo: id, ...body }),
    });
    return response.json();
  }
  try {
    for (const body of [{}, { paymentToken: 'invalid' }, { guestAccessToken: 'invalid' },
      { resultAccessToken: server.createPaymentResultAccessToken('another-order') }]) {
      assert.equal((await request(body)).ok, false);
      assert.equal(retryCalls, 0);
    }
    memberId = 'another-member';
    assert.equal((await request({}, 'owner-session')).ok, false);
    assert.equal(retryCalls, 0);
    memberId = 'owner';
    const memberResult = await request({}, 'owner-session');
    assert.match(memberResult.error, /暫時無法繼續付款/);
    assert.equal(retryCalls, 1);
    assert.match((await request({ paymentToken: 'valid-payment-token' })).error,
      /暫時無法繼續付款/);
    orderOwner = null;
    assert.match((await request({ guestAccessToken: server.createGuestAccessToken(id) })).error,
      /暫時無法繼續付款/);
    orderOwner = 'owner';
    assert.match((await request({ resultAccessToken: server.createPaymentResultAccessToken(id) })).error,
      /暫時無法繼續付款/);
    assert.equal(retryCalls, 3);
    assert.equal((await request({ assistedLinkToken: 'invalid-link' })).ok, false);
    assert.equal(retryCalls, 3);
    assert.match((await request({ assistedLinkToken: 'fixture-original-link' })).error, /暫時無法繼續付款/);
    assert.equal(retryCalls, 4);
  } finally {
    global.fetch = originalFetch;
    await new Promise(resolve => listener.close(resolve));
  }
});
