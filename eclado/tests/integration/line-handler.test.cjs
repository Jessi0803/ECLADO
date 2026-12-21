const test = require('node:test');
const assert = require('node:assert/strict');
const lineCallback = require('../../api/line-callback.js');
const lineLogin = require('../../api/line-login.js');
const lineBind = require('../../api/line-bind.js');
const linePush = require('../../api/line-push.js');

const SUPABASE_URL = 'https://ilvdvlkdpntwmaijncaz.supabase.co';

test('LINE login 由伺服器產生 state 並存入 HttpOnly Cookie', () => {
  const res = createRes();
  lineLogin({ method: 'GET' }, res);

  const location = new URL(res.redirectedTo);
  const state = location.searchParams.get('state');
  assert.equal(location.origin, 'https://access.line.me');
  assert.ok(state && state.length >= 40);
  assert.match(res.headers['set-cookie'], /eclado_line_oauth_state=/);
  assert.match(res.headers['set-cookie'], /HttpOnly/);
  assert.match(res.headers['set-cookie'], /Secure/);
  assert.match(res.headers['set-cookie'], /SameSite=Lax/);
  assert.match(res.headers['set-cookie'], new RegExp(`eclado_line_oauth_state=${state}`));
});

test('LINE callback 拒絕缺少或不相符的 state，且不交換 token', async () => {
  const originalFetch = global.fetch;
  let fetched = false;
  global.fetch = async () => {
    fetched = true;
    throw new Error('must not fetch');
  };
  const res = createRes();
  try {
    await lineCallback({ query: { code: 'line-code', state: 'wrong' }, headers: { cookie: 'eclado_line_oauth_state=expected' } }, res);
  } finally {
    global.fetch = originalFetch;
  }
  assert.equal(res.redirectedTo, 'https://ecladotaiwan.com/login?error=invalid_state');
  assert.equal(fetched, false);
  assert.match(res.headers['set-cookie'], /Max-Age=0/);
});

test('LINE callback - 新使用者會建立 auth user、profiles 與 magic link', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  const originalEnv = {
    SUPABASE_SERVICE_KEY: process.env.SUPABASE_SERVICE_KEY,
    LINE_LOGIN_CHANNEL_SECRET: process.env.LINE_LOGIN_CHANNEL_SECRET,
  };

  process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
  process.env.LINE_LOGIN_CHANNEL_SECRET = 'test-login-secret';
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });

    if (url === 'https://api.line.me/oauth2/v2.1/token') {
      return jsonResponse(200, { access_token: 'line-access-token' });
    }

    if (url === 'https://api.line.me/v2/profile') {
      return jsonResponse(200, { userId: 'U1234567890', displayName: 'LINE 測試帳號' });
    }

    if (String(url).startsWith(`${SUPABASE_URL}/rest/v1/profiles?line_user_id=eq.U1234567890`)) {
      return jsonResponse(200, []);
    }

    if (url === `${SUPABASE_URL}/auth/v1/admin/users`) {
      const body = JSON.parse(options.body);
      assert.equal(body.email, 'line.U1234567890@ecladotaiwan.com');
      assert.equal(body.email_confirm, true);
      return jsonResponse(200, { id: 'user-123' });
    }

    if (url === `${SUPABASE_URL}/rest/v1/profiles`) {
      const body = JSON.parse(options.body);
      assert.equal(body.id, 'user-123');
      assert.equal(body.line_user_id, 'U1234567890');
      assert.equal(body.role, 'consumer');
      return jsonResponse(201, [{ id: 'user-123' }]);
    }

    if (url === `${SUPABASE_URL}/auth/v1/admin/generate_link`) {
      const body = JSON.parse(options.body);
      assert.equal(body.type, 'magiclink');
      assert.equal(body.email, 'line.U1234567890@ecladotaiwan.com');
      return jsonResponse(200, { id: 'user-123', action_link: 'https://ecladotaiwan.com/line-callback#access_token=magic' });
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };

  const res = createRes();

  try {
    await lineCallback(lineCallbackReq({ code: 'line-code' }), res);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  }

  assert.equal(res.redirectedTo, 'https://ecladotaiwan.com/line-callback#access_token=magic');
  assert.equal(res.statusCode, 200);
  assert.ok(calls.some(call => call.url === 'https://api.line.me/oauth2/v2.1/token'));
  assert.ok(calls.some(call => call.url === `${SUPABASE_URL}/auth/v1/admin/users`));
  assert.ok(calls.some(call => call.url === `${SUPABASE_URL}/auth/v1/admin/generate_link`));
});

test('LINE callback - 已存在會員未填姓名時會補上 LINE 名稱並重用既有帳號', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  const originalEnv = {
    SUPABASE_SERVICE_KEY: process.env.SUPABASE_SERVICE_KEY,
    LINE_LOGIN_CHANNEL_SECRET: process.env.LINE_LOGIN_CHANNEL_SECRET,
  };

  process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
  process.env.LINE_LOGIN_CHANNEL_SECRET = 'test-login-secret';
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });

    if (url === 'https://api.line.me/oauth2/v2.1/token') {
      return jsonResponse(200, { access_token: 'line-access-token' });
    }

    if (url === 'https://api.line.me/v2/profile') {
      return jsonResponse(200, { userId: 'U9999999999', displayName: '新名稱' });
    }

    if (String(url).startsWith(`${SUPABASE_URL}/rest/v1/profiles?line_user_id=eq.U9999999999`)) {
      return jsonResponse(200, [{ id: 'user-999', email: 'old@example.com', line_user_id: 'U9999999999' }]);
    }

    if (url === `${SUPABASE_URL}/auth/v1/admin/users/user-999`) {
      return jsonResponse(200, { id: 'user-999', email: 'current@example.com' });
    }

    if (String(url).startsWith(`${SUPABASE_URL}/rest/v1/profiles?id=eq.user-999`)) {
      const body = JSON.parse(options.body);
      assert.equal(body.name, '新名稱');
      return jsonResponse(200, [{ id: 'user-999' }]);
    }

    if (url === `${SUPABASE_URL}/auth/v1/admin/generate_link`) {
      assert.equal(JSON.parse(options.body).email, 'current@example.com');
      return jsonResponse(200, { id: 'user-999', action_link: 'https://ecladotaiwan.com/line-callback#access_token=magic' });
    }

    if (url === `${SUPABASE_URL}/auth/v1/admin/users`) {
      throw new Error('should not create auth user for existing profile');
    }

    if (url === `${SUPABASE_URL}/rest/v1/profiles`) {
      throw new Error('should not insert profile for existing user');
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };

  const res = createRes();

  try {
    await lineCallback(lineCallbackReq({ code: 'line-code' }), res);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  }

  assert.equal(res.redirectedTo, 'https://ecladotaiwan.com/line-callback#access_token=magic');
  assert.equal(res.statusCode, 200);
  assert.ok(calls.some(call => call.url.startsWith(`${SUPABASE_URL}/rest/v1/profiles?id=eq.user-999`)));
});

test('LINE callback - 已存在會員已有姓名時不會用 LINE 名稱覆蓋', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  const originalEnv = {
    SUPABASE_SERVICE_KEY: process.env.SUPABASE_SERVICE_KEY,
    LINE_LOGIN_CHANNEL_SECRET: process.env.LINE_LOGIN_CHANNEL_SECRET,
  };

  process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
  process.env.LINE_LOGIN_CHANNEL_SECRET = 'test-login-secret';
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });

    if (url === 'https://api.line.me/oauth2/v2.1/token') {
      return jsonResponse(200, { access_token: 'line-access-token' });
    }

    if (url === 'https://api.line.me/v2/profile') {
      return jsonResponse(200, { userId: 'U9999999999', displayName: '新名稱' });
    }

    if (String(url).startsWith(`${SUPABASE_URL}/rest/v1/profiles?line_user_id=eq.U9999999999`)) {
      return jsonResponse(200, [{ id: 'user-999', name: '會員自訂名稱', line_user_id: 'U9999999999' }]);
    }

    if (url === `${SUPABASE_URL}/auth/v1/admin/users/user-999`) {
      return jsonResponse(200, { user: { id: 'user-999', email: 'current@example.com' } });
    }

    if (String(url).startsWith(`${SUPABASE_URL}/rest/v1/profiles?id=eq.user-999`)) {
      throw new Error('should not overwrite a member-edited name');
    }

    if (url === `${SUPABASE_URL}/auth/v1/admin/generate_link`) {
      return jsonResponse(200, { id: 'user-999', action_link: 'https://ecladotaiwan.com/line-callback#access_token=magic' });
    }

    if (url === `${SUPABASE_URL}/auth/v1/admin/users`) {
      throw new Error('should not create auth user for existing profile');
    }

    if (url === `${SUPABASE_URL}/rest/v1/profiles`) {
      throw new Error('should not insert profile for existing user');
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };

  const res = createRes();

  try {
    await lineCallback(lineCallbackReq({ code: 'line-code' }), res);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  }

  assert.equal(res.redirectedTo, 'https://ecladotaiwan.com/line-callback#access_token=magic');
  assert.equal(res.statusCode, 200);
  assert.ok(!calls.some(call => call.url.startsWith(`${SUPABASE_URL}/rest/v1/profiles?id=eq.user-999`)));
});

test('LINE callback - LINE email 與既有會員相同時會綁定同一個帳戶', async () => {
  const calls = [];
  let authEmail = 'sameuser@example.com';
  const originalFetch = global.fetch;
  const originalEnv = {
    SUPABASE_SERVICE_KEY: process.env.SUPABASE_SERVICE_KEY,
    LINE_LOGIN_CHANNEL_SECRET: process.env.LINE_LOGIN_CHANNEL_SECRET,
  };

  process.env.SUPABASE_SERVICE_KEY = 'test-service-key';
  process.env.LINE_LOGIN_CHANNEL_SECRET = 'test-login-secret';
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });

    if (url === 'https://api.line.me/oauth2/v2.1/token') {
      return jsonResponse(200, { access_token: 'line-access-token', id_token: 'line-id-token' });
    }

    if (url === 'https://api.line.me/oauth2/v2.1/verify') {
      const body = new URLSearchParams(options.body);
      assert.equal(body.get('id_token'), 'line-id-token');
      assert.equal(body.get('client_id'), '2010106039');
      return jsonResponse(200, { email: 'SameUser@Example.com', sub: 'U-email-match' });
    }

    if (url === 'https://api.line.me/v2/profile') {
      return jsonResponse(200, { userId: 'U-email-match', displayName: 'LINE 同信箱' });
    }

    if (String(url).startsWith(`${SUPABASE_URL}/rest/v1/profiles?line_user_id=eq.U-email-match`)) {
      return jsonResponse(200, []);
    }

    if (String(url).startsWith(`${SUPABASE_URL}/rest/v1/profiles?email=eq.sameuser%40example.com`)) {
      return jsonResponse(200, [{ id: 'same-email-user', email: 'sameuser@example.com', line_user_id: null }]);
    }

    if (url === `${SUPABASE_URL}/auth/v1/admin/users/same-email-user`) {
      return jsonResponse(200, { id: 'same-email-user', email: authEmail, email_confirmed_at: '2026-01-01T00:00:00Z' });
    }

    if (String(url).startsWith(`${SUPABASE_URL}/rest/v1/profiles?id=eq.same-email-user`)) {
      const body = JSON.parse(options.body);
      if (body.line_user_id) {
        assert.equal(body.line_user_id, 'U-email-match');
        assert.match(url, /line_user_id=is\.null/);
        assert.equal(options.headers.Prefer, 'return=representation');
      } else {
        assert.equal(body.name, 'LINE 同信箱');
      }
      return jsonResponse(200, [{ id: 'same-email-user' }]);
    }

    if (url === `${SUPABASE_URL}/auth/v1/admin/generate_link`) {
      const body = JSON.parse(options.body);
      assert.equal(body.email, 'sameuser@example.com');
      return jsonResponse(200, { id: 'same-email-user', action_link: 'https://ecladotaiwan.com/line-callback#access_token=magic' });
    }

    if (url === `${SUPABASE_URL}/auth/v1/admin/users`) {
      throw new Error('should not create auth user when email profile exists');
    }

    if (url === `${SUPABASE_URL}/rest/v1/profiles`) {
      throw new Error('should not insert profile when email profile exists');
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };

  const res = createRes();
  const conflictingProfile = createRes();

  try {
    await lineCallback(lineCallbackReq({ code: 'line-code' }), res);
    assert.ok(calls.some(call => call.url === 'https://api.line.me/oauth2/v2.1/verify'));
    calls.length = 0;
    authEmail = 'current@example.com';
    await lineCallback(lineCallbackReq({ code: 'line-code' }), conflictingProfile);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  }

  assert.equal(res.redirectedTo, 'https://ecladotaiwan.com/line-callback#access_token=magic');
  assert.equal(res.statusCode, 200);
  assert.equal(conflictingProfile.redirectedTo, 'https://ecladotaiwan.com/login?error=line_account_conflict');
  assert.equal(calls.some(call => call.options.method === 'PATCH' || call.url.endsWith('/generate_link')), false);
});

test('LINE callback 僅在已綁定會員與登入連結的 Auth ID 一致時轉址', async t => {
  t.mock.method(global, 'fetch', async url => {
    if (url === 'https://api.line.me/oauth2/v2.1/token') return jsonResponse(200, { access_token: 'test' });
    if (url === 'https://api.line.me/v2/profile') return jsonResponse(200, { userId: 'U-bound' });
    if (url.startsWith(`${SUPABASE_URL}/rest/v1/profiles?line_user_id=`)) {
      return jsonResponse(200, [{ id: 'bound-user', line_user_id: 'U-bound', name: '會員' }]);
    }
    if (url === `${SUPABASE_URL}/auth/v1/admin/users/bound-user`) {
      return jsonResponse(200, { id: 'bound-user', email: 'current@example.com' });
    }
    if (url === `${SUPABASE_URL}/auth/v1/admin/generate_link`) {
      return jsonResponse(200, { id: 'different-user', action_link: 'https://example.test/auth' });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  const previous = { SUPABASE_SERVICE_KEY: process.env.SUPABASE_SERVICE_KEY, LINE_LOGIN_CHANNEL_SECRET: process.env.LINE_LOGIN_CHANNEL_SECRET };
  t.after(() => restoreEnv(previous));
  Object.assign(process.env, { SUPABASE_SERVICE_KEY: 'test-service-key', LINE_LOGIN_CHANNEL_SECRET: 'test-login-secret' });
  const res = createRes();
  await lineCallback(lineCallbackReq({ code: 'line-code' }), res);
  assert.equal(res.redirectedTo, 'https://ecladotaiwan.com/login?error=link_failed');
});

test('LINE push 會送出出貨通知', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  const originalEnv = {
    LINE_CHANNEL_ACCESS_TOKEN: process.env.LINE_CHANNEL_ACCESS_TOKEN,
    INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
  };

  process.env.LINE_CHANNEL_ACCESS_TOKEN = 'test-line-token';
  process.env.INTERNAL_API_KEY = 'test-internal-key';
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });

    if (url === 'https://api.line.me/v2/bot/message/push') {
      const body = JSON.parse(options.body);
      assert.equal(body.to, 'U1234567890');
      assert.equal(body.messages[0].type, 'text');
      assert.match(body.messages[0].text, /訂單編號：ORDER-001/);
      assert.match(body.messages[0].text, /托運單號：SF123456789/);
      assert.ok(body.messages[0].text.split('\n').includes('https://lin.ee/5RLUjni'));
      return jsonResponse(200, { ok: true });
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };

  const res = createRes();

  try {
    await linePush({
      method: 'POST',
      headers: { 'x-internal-api-key': 'test-internal-key' },
      body: {
        lineUserId: 'U1234567890',
        orderId: 'ORDER-001',
        tracking: 'SF123456789',
        memberName: '測試會員',
      },
    }, res);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  }

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.jsonBody, { status: 'sent' });
  assert.equal(calls.length, 1);
});

test('LINE push 會送出付款完成通知', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  const originalEnv = {
    LINE_CHANNEL_ACCESS_TOKEN: process.env.LINE_CHANNEL_ACCESS_TOKEN,
    INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
  };

  process.env.LINE_CHANNEL_ACCESS_TOKEN = 'test-line-token';
  process.env.INTERNAL_API_KEY = 'test-internal-key';
  global.fetch = async (url, options = {}) => {
    calls.push({ url: String(url), options });

    if (url === 'https://api.line.me/v2/bot/message/push') {
      const body = JSON.parse(options.body);
      assert.equal(body.to, 'U1234567890');
      assert.equal(body.messages[0].type, 'text');
      assert.match(body.messages[0].text, /訂單已付款完成/);
      assert.match(body.messages[0].text, /訂單編號：ORDER-002/);
      assert.match(body.messages[0].text, /付款金額：NT\$ 4,130/);
      return jsonResponse(200, { ok: true });
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };

  const res = createRes();

  try {
    await linePush({
      method: 'POST',
      headers: { 'x-internal-api-key': 'test-internal-key' },
      body: {
        type: 'payment_paid',
        lineUserId: 'U1234567890',
        orderId: 'ORDER-002',
        total: 4130,
        memberName: '測試會員',
      },
    }, res);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  }

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.jsonBody, { status: 'sent' });
  assert.equal(calls.length, 1);
});

test('LINE push 拒絕未驗證呼叫者', async () => {
  const originalKey = process.env.INTERNAL_API_KEY;
  delete process.env.INTERNAL_API_KEY;
  const res = createRes();

  try {
    await linePush({
      method: 'POST',
      headers: {},
      body: { lineUserId: 'U1234567890', orderId: 'ORDER-DENIED-001' },
    }, res);
  } finally {
    if (originalKey === undefined) delete process.env.INTERNAL_API_KEY;
    else process.env.INTERNAL_API_KEY = originalKey;
  }

  assert.equal(res.statusCode, 401);
  assert.deepEqual(res.jsonBody, { error: 'Unauthorized' });
});

function createRes() {
  return {
    statusCode: 200,
    redirectedTo: '',
    jsonBody: null,
    sentBody: null,
    headers: {},
    setHeader(name, value) {
      this.headers[String(name).toLowerCase()] = value;
      return this;
    },
    redirect(url) {
      this.redirectedTo = url;
      return this;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.jsonBody = body;
      return this;
    },
    send(body) {
      this.sentBody = body;
      return this;
    },
  };
}

function lineCallbackReq(query) {
  return {
    query: { ...query, state: 'test-state' },
    headers: { cookie: 'eclado_line_oauth_state=test-state' },
  };
}

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function restoreEnv(values) {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
}

test('LINE 綁定回到原頁面，驗證目前會員後才更新同一筆資料', async t => {
  const memberId = '11111111-1111-4111-8111-111111111111';
  const otherId = '22222222-2222-4222-8222-222222222222';
  const lineUserId = 'U1234567890';
  const originalFetch = global.fetch;
  const originalEnv = {
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    LINE_LOGIN_CHANNEL_SECRET: process.env.LINE_LOGIN_CHANNEL_SECRET,
  };
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'line-bind-test-service-key';
  process.env.LINE_LOGIN_CHANNEL_SECRET = 'line-bind-test-channel-secret';
  t.after(() => {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  });
  let targetId = memberId;
  let updated = null;
  let hasConflict = false;
  let mutations = 0;
  global.fetch = async (input, options) => {
    const url = new URL(input);
    if (url.pathname === '/auth/v1/user') {
      assert.equal(options.headers.Authorization, 'Bearer session-fixture');
      return jsonResponse(200, { id: targetId });
    }
    if (url.href === 'https://api.line.me/oauth2/v2.1/token') return jsonResponse(200, { access_token: 'line-access-fixture' });
    if (url.href === 'https://api.line.me/v2/profile') return jsonResponse(200, { userId: lineUserId });
    assert.equal(url.pathname, '/rest/v1/profiles');
    assert.equal(url.searchParams.get('id'), `eq.${memberId}`);
    if (options.method !== 'PATCH') return jsonResponse(200, [{ line_user_id: updated }]);
    mutations++;
    assert.equal(url.searchParams.get('line_user_id'), 'is.null');
    assert.deepEqual(JSON.parse(options.body), { line_user_id: lineUserId });
    if (hasConflict) return jsonResponse(409, { code: '23505' });
    updated = lineUserId;
    return jsonResponse(200, [{ line_user_id: updated }]);
  };
  const authorization = 'Bearer session-fixture';
  async function startBinding(returnPath, userAgent) {
    targetId = memberId;
    const start = createRes();
    await lineBind({ method: 'POST', body: { action: 'start', returnPath }, headers: { authorization, 'user-agent': userAgent } }, start);
    assert.equal(start.statusCode, 200);
    return start;
  }
  async function authorize(returnPath = '/payment-result?orderNo=ECL-BIND&resultToken=excluded') {
    const start = await startBinding(returnPath);
    const stateCookie = start.headers['set-cookie'][0];
    assert.match(stateCookie, /HttpOnly; Secure; SameSite=Lax/);
    const params = new URL(start.jsonBody.authorizeUrl).searchParams;
    assert.equal(params.has('disable_auto_login'), false);
    const callback = createRes();
    await lineCallback({ query: { state: params.get('state'), code: 'line-code' }, headers: { cookie: stateCookie.split(';')[0] } }, callback);
    return callback;
  }
  async function finish(callback) {
    const result = createRes();
    const cookie = callback.headers['set-cookie'][1].split(';')[0];
    await lineBind({ method: 'POST', body: { action: 'finish' }, headers: { authorization, cookie } }, result);
    return result;
  }

  const invalid = createRes();
  await lineBind({ method: 'POST', body: { action: 'start', returnPath: '//outside.example/account' }, headers: { authorization } }, invalid);
  assert.equal(invalid.statusCode, 400);

  const chrome = await startBinding('/account', 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 CriOS/143.0.0.0 Mobile/15E148 Safari/604.1');
  const chromeParams = new URL(chrome.jsonBody.authorizeUrl).searchParams;
  assert.equal(chromeParams.has('disable_auto_login'), false);
  const differentBrowser = createRes();
  await lineCallback({ query: { state: chromeParams.get('state'), code: 'line-code' }, headers: {} }, differentBrowser);
  assert.equal(differentBrowser.redirectedTo, 'https://ecladotaiwan.com/account?lineBinding=expired');
  assert.equal(mutations, 0);

  const switched = await authorize();
  assert.equal(switched.redirectedTo, 'https://ecladotaiwan.com/payment-result?orderNo=ECL-BIND&lineBinding=pending');
  assert.equal(mutations, 0);
  targetId = otherId;
  assert.equal((await finish(switched)).statusCode, 403);
  assert.equal(mutations, 0);

  const conflict = await authorize('/account?tab=courses');
  hasConflict = true;
  assert.equal(conflict.redirectedTo, 'https://ecladotaiwan.com/account?tab=courses&lineBinding=pending');
  assert.deepEqual((await finish(conflict)).jsonBody, { error: 'line_in_use' });
  assert.equal(updated, null);

  const success = await authorize('/courses/line-demo/register');
  hasConflict = false;
  assert.equal(success.redirectedTo, 'https://ecladotaiwan.com/courses/line-demo/register?lineBinding=pending');
  assert.deepEqual((await finish(success)).jsonBody, { bound: true });
  assert.deepEqual((await finish(success)).jsonBody, { bound: true });

  const existing = await authorize('/account');
  updated = 'U-existing';
  assert.deepEqual((await finish(existing)).jsonBody, { error: 'conflict' });
  assert.equal(mutations, 2);
});

test('LINE push 不會通知歷史補登訂單', async () => {
  const calls = [];
  const originalFetch = global.fetch;
  const originalEnv = {
    LINE_CHANNEL_ACCESS_TOKEN: process.env.LINE_CHANNEL_ACCESS_TOKEN,
    INTERNAL_API_KEY: process.env.INTERNAL_API_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
  };
  process.env.LINE_CHANNEL_ACCESS_TOKEN = 'test-line-token';
  process.env.INTERNAL_API_KEY = 'test-internal-key';
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key';
  global.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).includes('/rest/v1/orders?id=eq.')) {
      return jsonResponse(200, [{ order_source: 'historical_manual' }]);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const res = createRes();
  try {
    await linePush({
      method: 'POST',
      headers: { 'x-internal-api-key': 'test-internal-key' },
      body: {
        type: 'payment_paid',
        lineUserId: 'U1234567890',
        orderId: 'ECL-HISTORICAL-001',
        total: 1000,
      },
    }, res);
  } finally {
    global.fetch = originalFetch;
    restoreEnv(originalEnv);
  }

  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.jsonBody, { ok: true, skipped: true, reason: 'historical order' });
  assert.equal(calls.filter(url => url.includes('api.line.me')).length, 0);
});
