const { randomBytes } = require('node:crypto');
const { createCvsReconcileWorker } = require('./cvs-reconcile-worker.cjs');
const { methods, isCapturedCoursePayment } = require('./course-payments.cjs');

const secretFormat = /^[0-9a-f]{64}$/;
const providerFormat = /^CSF[0-9A-F]{32}$/;
const secret = () => randomBytes(32).toString('hex');
const bankOrderKey = provider => ({ p_provider_order_no: provider });
const liveLink = attempt => Date.parse(attempt?.expires_at) > Date.now();

function mountCvsRoutes(app, {
  rpc, authenticate, rateLimit, storefrontOrigin, publicOrigin, prescoCallbackBase, ecpayEnabled, buildCreateBody, callOrderApi, requireCreatedPayment,
  formatSinopacDeadline, requireBankPaymentAmount, queryOrder, requireBankOrder, bankQueryFoundNoOrder,
  validCleanup, shopNo, terminal, allowWallets = false,
}) {
  const { base, merchant, carriers } = require('./ecpay-logistics-test.cjs');
  const allowedMethods = allowWallets ? ['atm', 'card', 'apple', 'google'] : ['atm', 'card'];

  async function storeAccess(action, { token = null, callback = null, owner = null, store = null } = {}) {
    return rpc('cvs_map_selection', { p_action: action, p_token: token, p_callback: callback, p_owner: owner, p_store: store });
  }

  const owner = async req => req.get('Authorization') ? (await authenticate(req)).id : null;
  const fail = (res, error, status = 503) => res.status(status).json({ error });
  const reportBankError = (stage, error, response) => {
    const diagnostic = error.sinopacDiagnostic;
    const code = /^[ESM]\d{4}\b/.exec(response?.Description || '')?.[0];
    const detail = Number.isInteger(diagnostic?.httpStatus) ? diagnostic.httpStatus
      : /^[A-Z][A-Z0-9_]{2,40}$/.exec(error.cause?.code || '')?.[0] || '';
    console.warn(`[cvs payment] ${stage}: ${diagnostic?.kind || code || 'invalid payment response'} ${detail}`.trim());
  };

  app.post('/api/cvs-pickup/start', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!await rateLimit(req, res, 'cvs-map-start', 30, 600)) return;
    const { carrier, device } = req.body || {};
    if (carrier !== '7eleven' && !(ecpayEnabled && carrier === 'family')) {
      return fail(res, '請選擇有效的超商。', 400);
    }
    try {
      const token = secret();
      const callback = secret();
      if (ecpayEnabled) {
        await storeAccess('start', { token, callback, owner: await owner(req), store: { carrier, provider: 'ecpay' } });
        return res.json({ token, postMap: { action: base + '/Express/map', fields: {
          MerchantID: merchant, LogisticsType: 'CVS',
          LogisticsSubType: carrier === 'family' ? carriers.family : carriers.seven, IsCollection: 'N',
          Device: device === 'mobile' ? '1' : '0',
          ServerReplyURL: prescoCallbackBase + '/ecpay/' + callback,
        } } });
      }
      await storeAccess('start', { token, callback, owner: await owner(req) });
      const map = new URL('https://emap.presco.com.tw/c2cemap.ashx');
      map.searchParams.set('servicetype', '1');
      map.searchParams.set('url', `${prescoCallbackBase || `${publicOrigin}/api/cvs-pickup/callback`}/${callback}`);
      res.json({ token, map: map.href });
    } catch {
      fail(res, '暫時無法開啟門市地圖，請稍後再試。');
    }
  });

  app.post('/api/cvs-pickup/result', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!await rateLimit(req, res, 'cvs-map-result', 360, 600)) return;
    const token = req.body?.token;
    if (typeof token !== 'string' || !secretFormat.test(token)) return fail(res, '選店憑證無效。', 400);
    try {
      const selection = await storeAccess('result', { token, owner: await owner(req) });
      return selection ? res.json(selection) : fail(res, '本次選店已逾時，請重新選擇。', 404);
    } catch {
      return fail(res, '暫時無法讀取門市資料。');
    }
  });

  app.post('/api/cvs-pickup/callback/:callback', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const callback = req.params.callback;
    const fields = ['storeid', 'storename', 'storeaddress'].map(key =>
      typeof req.body?.[key] === 'string' ? req.body[key].trim() : '');
    if (!secretFormat.test(callback) || !/^[0-9]{6}$/.test(fields[0])
        || !fields[1] || fields[1].length > 100 || !fields[2] || fields[2].length > 250
        || fields.slice(1).some(field => /[\x00-\x1f\x7f]/.test(field))) {
      return res.status(400).type('text').send('門市資料不完整，請回結帳頁面重新選店。');
    }
    try {
      const store = { code: fields[0], name: fields[1], address: fields[2] };
      const result = await storeAccess('callback', { callback, store });
      if (!result) return res.status(410).type('text').send('本次選店已結束，請回到原本的結帳分頁。');
      return res.type('html').send('<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>門市已選擇</title><main><h1>門市已選擇</h1><p>請關閉此分頁，回到原本的結帳分頁。</p></main></html>');
    } catch {
      return res.status(503).type('text').send('暫時無法保存門市，請稍後重新選店。');
    }
  });

  function writeBank(provider, state, transaction = null, instructions = null) {
    return rpc('cvs_bank_record', { ...bankOrderKey(provider), p_state: state, p_transaction: transaction, p_instructions: instructions });
  }

  async function reconcile(payment) {
    const target = await rpc('cvs_bank_target', bankOrderKey(payment.orderNo));
    const method = methods[target?.method];
    if (!method || payment.payType !== method.payType) throw new Error('Shipping payment type mismatch');
    if (isCapturedCoursePayment(payment, method)) {
      requireBankPaymentAmount({ ...payment, paid: true }, { payment_amount: target.amount });
      return writeBank(payment.orderNo, 'paid', payment.tsNo);
    }
    if (!payment.paid && terminal[target.method].some(value => [payment.payFlag, payment.payStatus].includes(value))) {
      // The bank has confirmed this attempt cannot be paid. Customers may reselect a method.
      return writeBank(payment.orderNo, 'closed', null, { terminal: true });
    }
    return target.state;
  }

  async function queryAttempt(provider) {
    const target = await rpc('cvs_bank_target', bankOrderKey(provider));
    if (!target || !await rpc('cvs_begin_bank_check', bankOrderKey(provider))) return false;
    let result;
    try {
      result = await queryOrder(provider);
    } catch (error) {
      reportBankError('OrderQuery', error);
      throw error;
    }
    if (result.ShopNo != null && result.ShopNo !== shopNo) throw new Error('Bank payment merchant mismatch');
    if (bankQueryFoundNoOrder(result)) {
      const undelivered = !target.instructions && !target.provider_transaction_no;
      const age = Date.now() - Date.parse(target.created_at);
      // A lone S0001 and transport failure never prove a missing order. Recheck
      // after another window; an undelivered ATM account or link was never exposed.
      if (target.state === 'closed') return true;
      if (!undelivered) throw new Error('Issued shipping payment was not found by the bank');
      if (undelivered && target.state === 'unknown' && age >= 120_000
          && Date.now() - Date.parse(target.updated_at) >= 30_000) {
        await writeBank(provider, 'closed');
      } else if (undelivered && target.state !== 'unknown' && age >= 30_000) {
        await writeBank(provider, 'unknown');
      }
      return true;
    }
    const row = requireBankOrder(result, provider);
    const payment = { orderNo: provider, tsNo: row.TSNo, payType: row.PayType,
      payStatus: row.PayStatus, payFlag: row.PayFlag, raw: { orderQuery: result } };
    const state = await reconcile(payment);
    if (state === 'closed' || state !== target.state || target.instructions) return true;
    const exactAmount = /^\d+$/.test(String(row.Amount)) && Number(row.Amount) === target.amount * 100;
    if (!exactAmount) throw new Error('Shipping payment amount mismatch');
    // Some OrderQuery responses can include the exact previously created ATM account.
    const account = row.ATMParam?.AtmPayNo;
    if (row.PayType === 'A' && liveLink(target) && /^\d{14}$/.test(String(account || '')) && row.TSNo) {
      await writeBank(provider, 'waiting', row.TSNo, { account, bank: '807' });
    } else if (Date.now() - Date.parse(target.created_at) >= 120_000
        && ['creating', 'undelivered', 'unknown'].includes(target.state)) {
      // The original bank order is still watched. Allow another attempt only
      // if no payment instructions ever became available to the customer.
      await writeBank(provider, 'closed');
    }
    return true;
  }

  function present(value) {
    const attempt = value.attempt;
    const awaitingReview = attempt && !attempt.instructions && Date.now() - Date.parse(attempt.created_at) >= 300_000;
    return { number: value.number, state: value.state, amount: value.amount, expiresAt: value.expiresAt, methods: allowedMethods,
      attempt: attempt ? { state: awaitingReview ? 'review' : liveLink(attempt) ? attempt.state : 'unknown', method: attempt.method,
        expiresAt: attempt.expires_at, instructions: attempt.state === 'waiting' && liveLink(attempt) ? attempt.instructions : null } : null };
  }

  for (const action of ['status', 'start']) {
    app.post(`/api/shipping-payment/${action}`, async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const { token, method } = req.body || {};
      if (typeof token !== 'string' || !secretFormat.test(token)) return fail(res, '補款連結無效。', 404);
      if (action === 'start' && !allowedMethods.includes(method)) {
        return fail(res, '請選擇有效的付款方式。', 400);
      }
      if (!await rateLimit(req, res, `cvs-payment-${action}`, action === 'start' ? 20 : 90, 600)) return;
      const access = selected => rpc('cvs_payment_access', { p_token: token, p_method: selected });
      try {
        let value = await access(null);
        if (!value) return fail(res, '補款連結無效。', 404);
        if (value.attempt && Date.now() - Date.parse(value.attempt.updated_at) > 30_000) {
          try { await queryAttempt(value.attempt.provider_order_no); } catch { /* Wait for verified bank evidence. */ }
          value = await access(null);
        }
        if (action === 'start' && value.state === 'open' && !value.attempt) {
          value = await access(method);
          if (value.allocated) {
            const attempt = value.attempt;
            let response;
            try {
              const deadline = formatSinopacDeadline(attempt.expires_at);
              const input = buildCreateBody({ ...methods[method], amount: value.amount, orderNo: attempt.provider_order_no,
                expireDate: deadline.expireDate, expireTime: deadline.expireTime,
                expMinutes: method === 'atm' ? 10 : Math.max(1, Math.floor((Date.parse(attempt.expires_at) - Date.now()) / 60000)),
                returnUrl: `${publicOrigin}/return?shipping=1` });
              input.PrdtName = 'ECLADO追加運費';
              response = (await callOrderApi('OrderCreate', input)).data;
              requireCreatedPayment(response, input);
              const gateway = methods[method];
              const url = new URL(response[gateway.field][gateway.link]);
              if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid bank payment link');
              await writeBank(attempt.provider_order_no, 'waiting', response.TSNo,
                { url: url.href, ...(method === 'atm' ? { account: response.ATMParam.AtmPayNo, bank: '807' } : {}) });
            } catch (error) {
              reportBankError('OrderCreate', error, response);
              await writeBank(attempt.provider_order_no, 'undelivered');
            }
            value = await access(null);
          }
        }
        return res.json(present(value));
      } catch {
        return fail(res, '目前無法取得補款結果，請稍後重新查詢同一連結。');
      }
    });
  }

  const worker = createCvsReconcileWorker({ rpc, queryAttempt });

  app.post('/api/shipping-payment/reconcile', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (!validCleanup(req.get('X-Cleanup-Key'))) return fail(res, 'Unauthorized', 401);
    try {
      const result = await worker.run();
      return res.status(result.unavailable ? 503 : 200).json(result);
    } catch {
      fail(res, '補款對帳暫時無法執行。');
    }
  });

  function redirect(res, result) {
    return res.redirect(303, `${storefrontOrigin}/shipping-payment?result=${result === 'applied' ? 'paid' : 'pending'}`);
  }
  return { reconcile, redirect, worker, matches: value => providerFormat.test(value) };
}

module.exports = { mountCvsRoutes };
