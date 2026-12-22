const assert = require('node:assert/strict');
const { test } = require('node:test');
const handler = require('../../api/cvs-uat.js');

test('CVS shared gateway is unavailable outside its isolated preview', () => {
  const previous = process.env.VERCEL_ENV;
  const response = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    end() {},
  };
  process.env.VERCEL_ENV = 'production';
  try {
    handler({ url: '/__cvs-test/health', method: 'GET', headers: {} }, response);
    assert.equal(response.code, 404);
  } finally {
    if (previous == null) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previous;
  }
});

test('CVS shared gateway refuses a Preview configured with the wrong database', () => {
  const settings = {
    VERCEL_ENV: 'preview',
    VERCEL_GIT_COMMIT_REF: 'codex/cvs-pickup-uat',
    CVS_PICKUP_TEST_ENABLED: 'true',
    SUPABASE_URL: 'https://invalid-test-project.example',
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const response = {
    setHeader() {},
    status(code) { this.code = code; return this; },
    json(value) { this.value = value; },
  };
  try {
    handler({ url: '/__cvs-test/api/shipping-payment/start', method: 'POST', headers: {} }, response);
    assert.equal(response.code, 503);
    assert.match(response.value.error, /isolated test/i);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value == null) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
