import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePaymentEnvironment } from '../../src/config/paymentEnvironment.mjs';

test('production keeps its configured or default service and disabled preview exposes no endpoints', () => {
  assert.deepEqual(resolvePaymentEnvironment({}, 'production'), {
    mode: 'live', apiUrl: 'https://pay.ecladotaiwan.com', notifyUrl: 'https://ecladotaiwan.com/api/sinopac/notify',
  });
  assert.deepEqual(resolvePaymentEnvironment({ VITE_PAYMENT_MODE: 'disabled' }, 'preview'), {
    mode: 'disabled', apiUrl: '', notifyUrl: '',
  });
});

test('mock mode requires explicit isolated URLs and allows a local mock', () => {
  const mode = { VITE_PAYMENT_MODE: 'mock' };
  for (const apiUrl of ['', 'https://pay.ecladotaiwan.com', 'https://PAY.ECLADOTAIWAN.COM./sandbox', '/api/mock']) {
    assert.throws(() => resolvePaymentEnvironment({ ...mode, VITE_PAYMENT_API_URL: apiUrl }, 'test'), /VITE_PAYMENT_API_URL/);
  }
  const api = { ...mode, VITE_PAYMENT_API_URL: 'http://127.0.0.1:4308/' };
  assert.throws(() => resolvePaymentEnvironment({ ...api, VITE_PAYMENT_NOTIFY_URL: 'https://ecladotaiwan.com/api/sinopac/notify' }, 'test'),
    /VITE_PAYMENT_NOTIFY_URL/);
  assert.deepEqual(resolvePaymentEnvironment(api, 'test'), { mode: 'mock', apiUrl: 'http://127.0.0.1:4308', notifyUrl: '' });
});
