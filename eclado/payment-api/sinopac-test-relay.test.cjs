const assert = require('node:assert/strict');
const test = require('node:test');
const { randomBytes } = require('node:crypto');
const { configureTestBankRelay, createRelayServer } = require('./sinopac-test-relay.cjs');

const sandbox = 'https://apisbx.sinopac.com/funBIZ-Sbx/QPay.WebAPI/api';
const endpoint = 'https://checkout-test.ngrok-free.dev/eclado-test-sinopac';
const env = {
  ECLADO_ENV: 'test', VERCEL_ENV: 'preview', VERCEL_GIT_COMMIT_REF: 'codex/cvs-pickup-uat',
  CVS_PICKUP_TEST_ENABLED: 'true', SUPABASE_URL: 'https://qqlgqasbmbicnmvnlqbr.supabase.co',
  CVS_TEST_SINOPAC_RELAY_URL: endpoint, CVS_TEST_SINOPAC_RELAY_KEY: randomBytes(32).toString('hex'),
};

test('bank relay is scoped to the CVS TEST preview and a fixed HTTPS path', () => {
  assert.equal(configureTestBankRelay({ ...env, ECLADO_ENV: 'production' }, sandbox), null);
  assert.throws(() => configureTestBankRelay({ ...env, VERCEL_GIT_COMMIT_REF: 'main' }, sandbox), /isolated/);
  assert.throws(() => configureTestBankRelay({ ...env, CVS_TEST_SINOPAC_RELAY_URL: 'https://test.example/eclado-test-sinopac' }, sandbox), /URL/);
  assert.throws(() => configureTestBankRelay(env, 'https://api.sinopac.com/funBIZ/QPay.WebAPI/api'), /isolated/);
});

test('encrypted relay forwards the bank request once and rejects unauthorized requests', async t => {
  const requests = [];
  const server = createRelayServer(env.CVS_TEST_SINOPAC_RELAY_KEY, async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body), key: options.headers['X-KeyID'] });
    return new Response(JSON.stringify({ Nonce: 'sandbox-test-nonce' }), { status: 200 });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const local = `http://127.0.0.1:${server.address().port}/eclado-test-sinopac`;
  const httpFetch = globalThis.fetch;
  let encrypted;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(String(url), endpoint);
    encrypted = options.body;
    return httpFetch(local, options);
  });
  const relay = configureTestBankRelay(env, sandbox);
  const response = await relay('Nonce', { ShopNo: 'TestMerchant' }, 'TestOnlyKey');
  assert.equal(response.ok, true);
  assert.deepEqual(JSON.parse(await response.text()), { Nonce: 'sandbox-test-nonce' });
  assert.deepEqual(requests, [{ url: sandbox + '/Nonce', body: { ShopNo: 'TestMerchant' }, key: 'TestOnlyKey' }]);
  assert.doesNotMatch(encrypted, /TestMerchant|TestOnlyKey/);
  assert.equal((await httpFetch(local, { method: 'POST', body: encrypted })).status, 403);
  assert.equal((await httpFetch(local, { method: 'POST', body: 'unauthenticated' })).status, 403);
  assert.equal(requests.length, 1);
});
