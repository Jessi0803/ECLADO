const test = require('node:test');
const assert = require('node:assert/strict');
const orderEmail = require('../../api/order-email.js');

test('order email sends order placed notice through Resend', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  const originalEnv = {
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    ORDER_EMAIL_FROM: process.env.ORDER_EMAIL_FROM,
    INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
  };

  process.env.RESEND_API_KEY = 'test-resend-key';
  process.env.ORDER_EMAIL_FROM = 'ECLADO Test <test@example.com>';
  process.env.INTERNAL_API_KEY = 'test-internal-key';
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    assert.equal(String(url), 'https://api.resend.com/emails');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Authorization, 'Bearer test-resend-key');
    const body = JSON.parse(options.body);
    assert.equal(body.from, 'ECLADO Test <test@example.com>');
    assert.deepEqual(body.to, ['buyer@example.com']);
    assert.match(body.subject, /訂單已建立/);
    assert.match(body.text, /訂單編號：ORDER-PLACED-001/);
    assert.match(body.text, /訂單金額：NT\$ 3,702/);
    assert.match(body.text, /訪客查詢碼：ABCDE-12345/);
    assert.match(body.text, /查詢碼＋結帳手機號碼/);
    assert.match(body.text, /保留原訂單並重新付款/);
    assert.match(body.text, /訪客訂單查詢連結/);
    assert.match(body.text, /https:\/\/ecladotaiwan\.com\/order-lookup\?lookup=ABCDE-12345/);
    return jsonResponse(200, { id: 'email_placed_001' });
  };

  const res = createRes();

  try {
    await orderEmail({
      method: 'POST',
      headers: { 'x-internal-api-key': 'test-internal-key' },
      body: {
        type: 'order_placed',
        email: 'buyer@example.com',
        orderId: 'ORDER-PLACED-001',
        total: 3702,
        memberName: '登入買家',
        lookupCode: 'ABCDE-12345',
        lookupUrl: 'https://ecladotaiwan.com/order-lookup?lookup=ABCDE-12345',
        paymentDueAt: '2026-08-19T15:59:00.000Z',
      },
    }, res);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  }

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.jsonBody, { status: 'sent', id: 'email_placed_001' });
  assert.equal(calls.length, 1);
});

test('member order placed email directs unfinished payments back to member orders', async () => {
  const originalFetch = global.fetch;
  const originalEnv = {
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
  };

  process.env.RESEND_API_KEY = 'test-resend-key';
  process.env.INTERNAL_API_KEY = 'test-internal-key';
  global.fetch = async (url, options = {}) => {
    assert.equal(String(url), 'https://api.resend.com/emails');
    const body = JSON.parse(options.body);
    assert.match(body.text, /登入會員專區/);
    assert.match(body.text, /「我的訂單」/);
    assert.match(body.text, /保留原訂單並重新付款/);
    assert.doesNotMatch(body.text, /訪客訂單查詢/);
    return jsonResponse(200, { id: 'email_member_placed_001' });
  };

  const res = createRes();
  try {
    await orderEmail({
      method: 'POST',
      headers: { 'x-internal-api-key': 'test-internal-key' },
      body: {
        type: 'order_placed',
        email: 'member@example.com',
        orderId: 'ORDER-MEMBER-001',
        total: 4100,
        memberName: '會員買家',
      },
    }, res);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  }

  assert.equal(res.statusCode, 200);
  assert.equal(res.jsonBody.id, 'email_member_placed_001');
});

test('order email accepts Payment API secret only for the opted-in email endpoint', async () => {
  const originalFetch = global.fetch;
  const originalEnv = {
    INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
    PAYMENT_NOTIFY_SECRET: process.env.PAYMENT_NOTIFY_SECRET,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
  };
  delete process.env.INTERNAL_API_KEY;
  process.env.PAYMENT_NOTIFY_SECRET = 'payment-api-email-secret';
  process.env.RESEND_API_KEY = 'test-resend-key';
  global.fetch = async url => {
    assert.equal(String(url), 'https://api.resend.com/emails');
    return textJsonResponse(200, { id: 'email_payment_api_001' });
  };
  const res = createRes();
  try {
    await orderEmail({
      method: 'POST',
      headers: { 'x-eclado-payment-secret': 'payment-api-email-secret' },
      body: { email: 'guest@example.com', orderId: 'ORDER-GUEST-001' },
    }, res);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  }
  assert.equal(res.statusCode, 200);
});

test('order email discards retired review and refund notices from an older payment worker', async t => {
  const originalEnv = { PAYMENT_NOTIFY_SECRET: process.env.PAYMENT_NOTIFY_SECRET };
  process.env.PAYMENT_NOTIFY_SECRET = 'payment-api-email-secret';
  t.after(() => restoreEnv(originalEnv));
  const fetch = t.mock.method(global, 'fetch', () => assert.fail('Retired notices should not call Resend'));
  for (const kind of ['review','refund_complete']) {
    const res = createRes();
    await orderEmail({
      method: 'POST',
      headers: { 'x-eclado-payment-secret': 'payment-api-email-secret' },
      body: { type: `payment_followup_${kind}`, email: 'buyer@example.com', orderId: 'ECL-OLD-NOTICE',
        messageKey: `${kind}/ECL-OLD-NOTICE` },
    }, res);
    assert.equal(res.statusCode, 410);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('the payment resume email points to the original order and names the action', async t => {
  const originalEnv = {
    PAYMENT_NOTIFY_SECRET: process.env.PAYMENT_NOTIFY_SECRET,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
  };
  process.env.PAYMENT_NOTIFY_SECRET = 'payment-api-email-secret';
  process.env.RESEND_API_KEY = 'test-resend-key';
  t.after(() => restoreEnv(originalEnv));
  const lookupUrl = 'https://ecladotaiwan.com/order-lookup?lookup=ABCDE-12345';
  t.mock.method(global, 'fetch', async (url, options) => {
    if (String(url).includes('/rest/v1/orders')) return textJsonResponse(200, [{ order_source: 'online' }]);
    assert.equal(url, 'https://api.resend.com/emails');
    assert.equal(options.headers['Idempotency-Key'], 'storefront-followup/resume/ECL-RESUME');
    const body = JSON.parse(options.body);
    assert.equal(body.subject, 'ECLADO 原訂單可繼續付款｜ECL-RESUME');
    assert.ok(body.text.includes('銀行已確認原付款單終止。請在付款期限內回到原訂單，點選「繼續原訂單付款」。'));
    assert.ok(body.text.includes(lookupUrl));
    assert.ok(body.text.includes('ABCDE-12345'));
    return textJsonResponse(200, { id: 'email_resume_001' });
  });
  const res = createRes();
  await orderEmail({
    method: 'POST',
    headers: { 'x-eclado-payment-secret': 'payment-api-email-secret' },
    body: { type: 'payment_followup_resume', email: 'buyer@example.com', orderId: 'ECL-RESUME',
      lookupUrl, lookupCode: 'ABCDE-12345', messageKey: 'resume/ECL-RESUME' },
  }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.jsonBody.id, 'email_resume_001');
});

test('order email sends shipment notice with tracking link', async () => {
  const originalFetch = global.fetch;
  const originalEnv = {
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
  };

  process.env.RESEND_API_KEY = 'test-resend-key';
  process.env.INTERNAL_API_KEY = 'test-internal-key';
  global.fetch = async (url, options = {}) => {
    assert.equal(String(url), 'https://api.resend.com/emails');
    const body = JSON.parse(options.body);
    assert.deepEqual(body.to, ['buyer@example.com']);
    assert.match(body.subject, /訂單已出貨/);
    assert.match(body.text, /托運單號：SF111222333/);
    assert.match(body.text, /https:\/\/htm\.sf-express\.com\/tw\/tc\//);
    assert.match(body.text, /官方 LINE：https:\/\/lin\.ee\/5RLUjni/);
    assert.match(body.html, /<a href="https:\/\/lin\.ee\/5RLUjni"[^>]*>開啟 LINE 客服<\/a>/);
    return jsonResponse(200, { id: 'email_shipped_001' });
  };

  const res = createRes();

  try {
    await orderEmail({
      method: 'POST',
      headers: { 'x-internal-api-key': 'test-internal-key' },
      body: {
        type: 'shipment',
        email: 'buyer@example.com',
        orderId: 'ORDER-SHIP-001',
        tracking: 'SF111222333',
      },
    }, res);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  }

  assert.equal(res.statusCode, 200);
  assert.equal(res.jsonBody.status, 'sent');
});

test('order email rejects unauthenticated callers', async () => {
  const originalKey = process.env.INTERNAL_API_KEY;
  delete process.env.INTERNAL_API_KEY;
  const res = createRes();

  try {
    await orderEmail({
      method: 'POST',
      headers: {},
      body: { email: 'buyer@example.com', orderId: 'ORDER-DENIED-001' },
    }, res);
  } finally {
    if (originalKey === undefined) delete process.env.INTERNAL_API_KEY;
    else process.env.INTERNAL_API_KEY = originalKey;
  }

  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.jsonBody, { error: 'Unauthorized' });
});

test('order email accepts a verified administrator access token', async () => {
  const originalFetch = global.fetch;
  const originalEnv = {
    INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
  };
  delete process.env.INTERNAL_API_KEY;
  process.env.RESEND_API_KEY = 'test-resend-key';

  global.fetch = async (url, options = {}) => {
    if (String(url).endsWith('/auth/v1/user')) {
      assert.equal(options.headers.Authorization, 'Bearer admin-access-token');
      return textJsonResponse(200, { email: 'ecladotaiwan@gmail.com' });
    }
    if (String(url).endsWith('/rest/v1/rpc/is_eclado_admin')) {
      assert.equal(options.headers.Authorization, 'Bearer admin-access-token');
      return textJsonResponse(200, true);
    }
    if (String(url) === 'https://api.resend.com/emails') {
      return textJsonResponse(200, { id: 'email_admin_001' });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const res = createRes();
  try {
    await orderEmail({
      method: 'POST',
      headers: { authorization: 'Bearer admin-access-token' },
      body: { email: 'buyer@example.com', orderId: 'ORDER-ADMIN-001' },
    }, res);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  }

  assert.equal(res.statusCode, 200);
  assert.equal(res.jsonBody.id, 'email_admin_001');
});

test('order email rejects a signed-in non-administrator', async () => {
  const originalFetch = global.fetch;
  const originalKey = process.env.INTERNAL_API_KEY;
  delete process.env.INTERNAL_API_KEY;
  global.fetch = async url => {
    if (String(url).endsWith('/auth/v1/user')) {
      return textJsonResponse(200, { email: 'member@example.com' });
    }
    if (String(url).endsWith('/rest/v1/rpc/is_eclado_admin')) {
      return textJsonResponse(200, false);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const res = createRes();
  try {
    await orderEmail({
      method: 'POST',
      headers: { authorization: 'Bearer member-access-token' },
      body: { email: 'buyer@example.com', orderId: 'ORDER-FORBIDDEN-001' },
    }, res);
  } finally {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.INTERNAL_API_KEY;
    else process.env.INTERNAL_API_KEY = originalKey;
  }

  assert.equal(res.statusCode, 403);
  assert.deepEqual(res.jsonBody, { error: 'Forbidden' });
});

function createRes() {
  return {
    statusCode: 200,
    jsonBody: undefined,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.jsonBody = body;
      return this;
    },
    end() {
      return this;
    },
  };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

function textJsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async text() {
      return JSON.stringify(body);
    },
    async json() {
      return body;
    },
  };
}

function restoreEnv(originalEnv) {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

test('order email skips historical manual orders', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  const originalEnv = {
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  process.env.RESEND_API_KEY = 'test-resend-key';
  process.env.INTERNAL_API_KEY = 'test-internal-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  global.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes('/rest/v1/orders?id=eq.')) {
      return new Response(JSON.stringify([{ order_source: 'historical_manual' }]), { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const res = createRes();
  try {
    await orderEmail({
      method: 'POST',
      headers: { 'x-internal-api-key': 'test-internal-key' },
      body: { type: 'payment_paid', email: 'buyer@example.com', orderId: 'ECL-HISTORICAL-001', total: 1000 },
    }, res);
  } finally {
    global.fetch = originalFetch;
    Object.entries(originalEnv).forEach(([key, value]) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
  }

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.jsonBody, { status: 'skipped', reason: 'historical order' });
  assert.equal(calls.filter(url => url === 'https://api.resend.com/emails').length, 0);
});
