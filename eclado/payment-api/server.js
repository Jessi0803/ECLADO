require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const crypto = require('crypto');
const { mountAssistedRoutes, isAmbiguousGatewayFailure } = require('./assisted-orders');
const { verifiedRewardPaymentEvidence, verifiedRewardPaymentFailure, rewardBankAmount } = require('./reward-payment-evidence.cjs');
const { createCourseInvitations, invitationAuthClients } = require('./course-invitations.cjs');
const { createCourseGuestPayments } = require('./course-guest-payments.cjs');
const { createGuestCourseMailer, createGuestCourseAdminMailer } = require('./course-guest-email.cjs');
const { mountCvsRoutes } = require('./cvs-pickup.cjs');
const { mountCoursePaymentRoutes } = require('./course-payments.cjs');
const { createPaymentTrace } = require('./checkout-events.cjs');
const { createDiagnosticWriter } = require('./sinopac-diagnostics.cjs');
const { configureTestBankRelay } = require('./sinopac-test-relay.cjs');

const app = express();
const port = process.env.PORT || 3000;
const baseUrl = process.env.SINOPAC_API_BASE_URL || 'https://apisbx.sinopac.com/funBIZ-Sbx/QPay.WebAPI/api';
const testBankRelay = configureTestBankRelay(process.env, baseUrl);
const supabaseUrl = process.env.SUPABASE_URL || '';
const supabaseServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY || '';
const recordBankDiagnostic = createDiagnosticWriter({ url: supabaseUrl, key: supabaseServiceKey });

function must(value, name) {
  if (!value) throw new Error(`Missing env: ${name}`);
  return value;
}

function validateRequiredRuntimeEnv() {
  must(process.env.ORDER_CLEANUP_KEY, 'ORDER_CLEANUP_KEY');
  must(process.env.PAYMENT_NOTIFY_SECRET, 'PAYMENT_NOTIFY_SECRET');
  must(process.env.GUEST_LOOKUP_SECRET, 'GUEST_LOOKUP_SECRET');
}

function hasValidCleanupKey(suppliedKey) {
  const expectedKey = process.env.ORDER_CLEANUP_KEY || '';
  if (!expectedKey || !suppliedKey) return false;
  const expected = Buffer.from(expectedKey);
  const supplied = Buffer.from(String(suppliedKey));
  return expected.length === supplied.length && crypto.timingSafeEqual(expected, supplied);
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(String(input), 'utf8').digest('hex').toUpperCase();
}

function xorHex(a, b) {
  const aa = Buffer.from(String(a).replace(/-/g, '').slice(0, 16), 'hex');
  const bb = Buffer.from(String(b).replace(/-/g, '').slice(0, 16), 'hex');
  if (aa.length !== bb.length) throw new Error('hash length mismatch');
  const out = Buffer.alloc(aa.length);
  for (let i = 0; i < aa.length; i += 1) out[i] = aa[i] ^ bb[i];
  return out.toString('hex').toUpperCase();
}

function getAesKey() {
  const a1 = must(process.env.SINOPAC_A1, 'SINOPAC_A1');
  const a2 = must(process.env.SINOPAC_A2, 'SINOPAC_A2');
  const b1 = must(process.env.SINOPAC_B1, 'SINOPAC_B1');
  const b2 = must(process.env.SINOPAC_B2, 'SINOPAC_B2');
  return xorHex(a1, a2) + xorHex(b1, b2);
}

function getIv(nonce) {
  return sha256Hex(nonce).slice(-16);
}

function encryptMessage(aesKey, plainText, nonce) {
  const cipher = crypto.createCipheriv(
    'aes-256-cbc',
    Buffer.from(aesKey, 'ascii'),
    Buffer.from(getIv(nonce), 'ascii')
  );
  return cipher.update(plainText, 'utf8', 'hex').toUpperCase() + cipher.final('hex').toUpperCase();
}

function decryptMessage(aesKey, cipherHex, nonce) {
  const decipher = crypto.createDecipheriv(
    'aes-256-cbc',
    Buffer.from(aesKey, 'ascii'),
    Buffer.from(getIv(nonce), 'ascii')
  );
  return decipher.update(cipherHex, 'hex', 'utf8') + decipher.final('utf8');
}

function signableString(obj) {
  return Object.entries(obj)
    .filter(([_, value]) => value !== null && value !== undefined && value !== '' && typeof value !== 'object' && !Array.isArray(value))
    .sort(([a], [b]) => a.toLowerCase().localeCompare(b.toLowerCase()))
    .map(([key, value]) => `${key}=${value}`)
    .join('&');
}

function generateSign(obj, aesKey, nonce) {
  return sha256Hex(signableString(obj) + nonce + aesKey);
}

function pickFirst(body, keys) {
  for (const key of keys) {
    const value = body?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') return value;
  }
  return '';
}

function normalizeRequestBody(body) {
  if (!body || typeof body !== 'object') return {};
  const nested = body.data && typeof body.data === 'object' ? body.data : body.payload && typeof body.payload === 'object' ? body.payload : body;
  return nested;
}

function summarizePaymentWebhook(body) {
  const normalized = normalizeRequestBody(body);
  return {
    keys: Object.keys(normalized).sort(),
    orderNo: String(pickFirst(normalized, ['OrderNo', 'orderNo']) || '').trim() || undefined,
    payType: String(pickFirst(normalized, ['PayType', 'payType']) || '').trim() || undefined,
    payStatus: String(pickFirst(normalized, ['PayStatus', 'payStatus']) || '').trim() || undefined,
    hasPayToken: Boolean(pickFirst(normalized, ['PayToken', 'payToken', 'TOKEN'])),
  };
}

function isPaidLike(value) {
  const v = String(value || '').trim().toUpperCase();
  return ['Y', 'S', 'PAID', 'SUCCESS', 'OK', '1', '1C300', '1M400'].includes(v) || /^1[A-Z](300|400|900)$/.test(v);
}

function isPendingLike(value) {
  const v = String(value || '').trim().toUpperCase();
  return ['N', 'P', 'PENDING', 'WAIT', 'W'].includes(v);
}

function getSinopacPaymentError(response) {
  if (!response || typeof response !== 'object') return '';
  const status = String(response.Status || '').trim().toUpperCase();
  const description = String(response.Description || '').trim();
  if (status && status !== 'S') return description || ('Sinopac status: ' + status);
  if (/^E\d{4}/i.test(description)) return description;
  return '';
}

async function sinopacPost(path, body) {
  const xKey = must(process.env.SINOPAC_X_KEY, 'SINOPAC_X_KEY');
  let response;
  try {
    response = testBankRelay ? await testBankRelay(path, body, xKey) : await fetch(`${baseUrl}/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-KeyID': xKey },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(12000),
    });
  } catch (error) {
    error.sinopacDiagnostic = { kind: ['AbortError','TimeoutError'].includes(error.name) ? 'timeout' : 'network' };
    throw error;
  }

  let text;
  try { text = await response.text(); }
  catch (error) {
    error.sinopacDiagnostic = { kind: ['AbortError','TimeoutError'].includes(error.name) ? 'timeout' : 'network' };
    throw error;
  }
  if (!response.ok) {
    // Keep upstream bodies private: they may echo request parameters or secrets.
    const error = new Error(`Sinopac ${path} failed: ${response.status}`);
    error.sinopacDiagnostic = { kind: 'bank_http', httpStatus: response.status };
    throw error;
  }
  try { return JSON.parse(text); }
  catch {
    const error = new Error('Sinopac response JSON is invalid');
    error.sinopacDiagnostic = { kind:'response_integrity' };
    throw error;
  }
}

async function getNonce() {
  const shopNo = must(process.env.SINOPAC_SHOP_NO, 'SINOPAC_SHOP_NO');
  const res = await sinopacPost('Nonce', { ShopNo: shopNo });
  if (!res.Nonce) {
    const error = new Error('Nonce not returned from Sinopac');
    error.sinopacDiagnostic = { kind: 'response_integrity' };
    throw error;
  }
  return res.Nonce;
}

async function callOrderApi(apiService, inner, diagnosticContext = null) {
  let bankResponseReceived = false;
  try {
    const shopNo = must(process.env.SINOPAC_SHOP_NO, 'SINOPAC_SHOP_NO');
    const aesKey = getAesKey();
    const nonce = await getNonce();

    const outerReq = {
      Version: '1.0.0',
      ShopNo: shopNo,
      APIService: apiService,
      Nonce: nonce,
      Message: encryptMessage(aesKey, JSON.stringify(inner), nonce),
      Sign: generateSign(inner, aesKey, nonce),
    };

    const outerRes = await sinopacPost('Order', outerReq);
    bankResponseReceived = true;
    let decoded;
    try { decoded = JSON.parse(decryptMessage(aesKey, outerRes.Message, outerRes.Nonce)); }
    catch {
      const error = new Error('Sinopac response decode failed');
      error.sinopacDiagnostic = { kind:'response_integrity' };
      throw error;
    }
    const verify = generateSign(decoded, aesKey, outerRes.Nonce);

    if (verify !== String(outerRes.Sign || '').toUpperCase()) {
      throw new Error('Sinopac response sign mismatch');
    }

    void recordBankDiagnostic(diagnosticContext && { ...diagnosticContext, apiService }, decoded);
    return { request: outerReq, response: outerRes, data: decoded };
  } catch (error) {
    if (!error.sinopacDiagnostic && bankResponseReceived) error.sinopacDiagnostic = { kind: 'response_integrity' };
    if (!error.sinopacDiagnostic && /^Missing env: SINOPAC_/.test(error.message)) error.sinopacDiagnostic = { kind: 'configuration' };
    void recordBankDiagnostic(diagnosticContext && { ...diagnosticContext, apiService }, null, error);
    throw error;
  }
}

function recordResolvedPaymentDiagnostics(payment, orderId, providerOrderNo, source) {
  if (payment?.raw?.payQuery) void recordBankDiagnostic({ orderId, providerOrderNo, source, apiService:'OrderPayQuery' }, payment.raw.payQuery);
  if (payment?.raw?.orderQuery) void recordBankDiagnostic({ orderId, providerOrderNo, source, apiService:'OrderQuery' }, payment.raw.orderQuery);
}

function validateBankAmount(amount) {
  if (!Number.isSafeInteger(amount) || amount <= 0 || amount * 100 > 999999999) throw new Error('付款金額超出可受理範圍，請聯繫客服。');
}

function buildCreateBody(input) {
  const shopNo = must(process.env.SINOPAC_SHOP_NO, 'SINOPAC_SHOP_NO');
  const amount = Number(input.amount);
  validateBankAmount(amount);
  if (!input.orderNo || Array.from(String(input.orderNo)).length > 50 || /['"%]/.test(String(input.orderNo))) throw new Error('訂單資料有誤，請聯繫客服。');

  const payType = input.payType || 'A';
  const publicUrl = process.env.PAYMENT_PUBLIC_URL || 'https://pay.ecladotaiwan.com';
  if (!['A', 'C', 'M', 'W', 'P'].includes(payType)) throw new Error('請選擇可使用的付款方式。');
  const qrCodeSize = Number(input.qrCodeSize ?? 350);
  if (!Number.isInteger(qrCodeSize) || qrCodeSize < 350 || qrCodeSize > 800) throw new Error('付款資訊設定有誤，請聯繫客服。');
  const qrCodeStatus = input.qrCodeStatus ?? 'Y';
  if (!['Y', 'N'].includes(qrCodeStatus)) throw new Error('付款資訊設定有誤，請聯繫客服。');
  const expMinutes = Number(input.expMinutes ?? 10);
  if (!Number.isInteger(expMinutes) || expMinutes < 1 || expMinutes > 30) throw new Error('付款連結時間設定有誤，請聯繫客服。');

  const body = {
    ShopNo: shopNo,
    OrderNo: String(input.orderNo),
    Amount: Math.round(amount * 100),
    CurrencyID: 'TWD',
    PrdtName: 'ECLADO訂單',
    PayType: payType,
    ReturnURL: input.returnUrl || `${publicUrl}/return`,
    // 統一由 Vultr 接收所有付款方式的非同步通知（信用卡/ATM/Apple）。
    // 忽略前端傳入的 backendUrl，確保正式環境只走已加入 IP 白名單的本機固定 IP。
    BackendURL: `${publicUrl}/api/sinopac/notify`,
    QRCodeStatus: qrCodeStatus,
    QRCodeSize: qrCodeSize,
  };
  for (const key of ['ReturnURL', 'BackendURL']) {
    let url;
    try { url = new URL(body[key]); } catch { throw new Error('付款頁面設定有誤，請聯繫客服。'); }
    if (!['http:', 'https:'].includes(url.protocol) || body[key].length > 255 || /['"]/.test(body[key])
      || (key === 'BackendURL' && body[key].includes('%'))) throw new Error('付款頁面設定有誤，請聯繫客服。');
  }

  if (payType === 'A') {
    const date = String(input.expireDate || '');
    const time = String(input.expireTime || '2359');
    const expiry = new Date(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${time.slice(0, 2)}:${time.slice(2, 4)}:00+08:00`);
    if (!/^\d{8}$/.test(date) || !/^([01]\d|2[0-3])[0-5]\d$/.test(time)
      || !Number.isFinite(expiry.getTime())) {
      throw new Error('付款期限已過或設定有誤，請重新確認訂單。');
    }
    body.ATMParam = {
      ExpireDate: input.expireDate,
      ExpireTime: input.expireTime,
    };
  }

  if (payType === 'C' || payType === 'P') {
    body.CardParam = {
      AutoBilling: input.autoBilling === false ? 'N' : 'Y',
      ExpMinutes: expMinutes,
    };
  }

  if (payType === 'M') {
    body.MobileParam = {
      ExpMinutes: expMinutes,
    };
    if (input.choosePay && !['A', 'G', 'S'].includes(input.choosePay)) throw new Error('請選擇可使用的付款方式。');
    if (input.choosePay) body.MobileParam.ChoosePay = input.choosePay;
  }

  if (payType === 'W') {
    if (input.payTypeSub && !['Jko', 'Line', 'Plus', 'Px', 'IPass'].includes(input.payTypeSub)) throw new Error('請選擇可使用的付款方式。');
    body.WalletParam = {
      PayTypeSub: input.payTypeSub || 'Line',
    };
  }

  return body;
}

function buildQueryBody(input) {
  const shopNo = must(process.env.SINOPAC_SHOP_NO, 'SINOPAC_SHOP_NO');
  const body = { ShopNo: shopNo };

  if (input.orderNo) body.OrderNo = String(input.orderNo);
  if (input.payType) body.PayType = String(input.payType);
  if (input.orderDateTimeS) body.OrderDateTimeS = String(input.orderDateTimeS);
  if (input.orderDateTimeE) body.OrderDateTimeE = String(input.orderDateTimeE);
  if (input.payDateTimeS) body.PayDateTimeS = String(input.payDateTimeS);
  if (input.payDateTimeE) body.PayDateTimeE = String(input.payDateTimeE);
  if (input.payFlag) body.PayFlag = String(input.payFlag);

  return body;
}

async function updateSupabaseOrder(orderNo, patch, auditSource = 'payment-api') {
  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error('Missing env: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }
  // A delayed pending callback must not undo an administrator's receipt
  // confirmation, including when confirmation races with the callback.
  const pendingOnly = ['awaiting_confirm', 'unpaid'].includes(patch.status);
  const statusFilter = pendingOnly ? '&status=in.(awaiting_confirm,unpaid)' : '';
  const response = await fetch(`${supabaseUrl}/rest/v1/orders?id=eq.${encodeURIComponent(orderNo)}${statusFilter}`, {
    method: 'PATCH',
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'Content-Type': 'application/json',
      'X-ECLADO-Audit-Source': auditSource,
      Prefer: 'return=representation',
    },
    body: JSON.stringify(patch),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Supabase update failed: ${response.status} ${text}`);
  }
  const data = text ? JSON.parse(text) : [];
  if (!Array.isArray(data) || (data.length === 0 && !pendingOnly)) {
    throw new Error(`Order not found: ${orderNo}`);
  }
  return data;
}

async function callSupabaseRpc(name, body, signal) {
  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error('Missing env: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }
  const response = await fetch(`${supabaseUrl}/rest/v1/rpc/${name}`, {
    method: 'POST',
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'Content-Type': 'application/json',
      'X-ECLADO-Audit-Source': 'payment-api',
    },
    body: JSON.stringify(body),
    signal,
  });
  const text = await response.text();
  if (!response.ok) {
    const error = new Error(`Supabase ${name} failed: ${response.status} ${text}`);
    // Preserve diagnostics for existing callers, with separate structured
    // fields so course forms can distinguish business validation from outages.
    try {
      const detail = JSON.parse(text);
      if (typeof detail?.code === 'string' && typeof detail?.message === 'string') {
        error.rpcCode = detail.code;
        error.rpcMessage = detail.message;
      }
    } catch { /* Non-JSON gateway failures remain generic. */ }
    throw error;
  }
  return text ? JSON.parse(text) : null;
}

async function claimSupabaseOrder(orderNo, paymentToken) {
  const order = await callSupabaseRpc('claim_order_payment', {
    p_order_id: orderNo,
    p_payment_token: paymentToken,
  });
  if (!order?.id) throw new Error(`Order not found: ${orderNo}`);
  if (!Number.isFinite(Number(order.total)) || Number(order.total) <= 0) {
    throw new Error(`Order total is invalid: ${orderNo}`);
  }
  return order;
}

async function beginSupabasePaymentRetry(orderNo, providerOrderNo, bankPayStatus, storefrontHandoff) {
  const retry = await callSupabaseRpc('begin_verified_order_payment_retry', {
    p_order_id: orderNo,
    p_provider_order_no: providerOrderNo,
    p_bank_pay_status: bankPayStatus,
    ...(storefrontHandoff ? { p_storefront_handoff:true } : {}),
  });
  if (!retry?.payment_token || !retry?.provider_order_no) {
    throw new Error('Payment retry authorization is incomplete');
  }
  return retry;
}

async function authorizePaymentAccess(orderNo, paymentToken) {
  if (!orderNo || !paymentToken) throw new Error('orderNo and paymentToken are required');
  const authorized = await callSupabaseRpc('authorize_order_payment_access', {
    p_order_id: orderNo,
    p_payment_token: paymentToken,
  });
  if (authorized !== true) throw new Error('Invalid payment authorization');
}

async function fetchOrderRowsWithRewardCompatibility(params, errorLabel) {
  const read = async query => {
    const response = await fetch(`${supabaseUrl}/rest/v1/orders?${query}`, {
      headers: { apikey: supabaseServiceKey, Authorization: `Bearer ${supabaseServiceKey}` },
    });
    return { response, text: await response.text() };
  };
  let result = await read(params);
  if (!result.response.ok) {
    let error;
    try { error = JSON.parse(result.text); } catch { error = {}; }
    const missingRewardColumn =
      (error.code === '42703' && /^column (?:orders\.)?reward_credit_amount does not exist$/i.test(error.message || ''))
      || (error.code === 'PGRST204' && /^Could not find the ['"]reward_credit_amount['"] column of ['"]orders['"] in the schema cache$/i.test(error.message || ''));
    if (missingRewardColumn && params.get('select')?.split(',').includes('reward_credit_amount')) {
      const legacy = new URLSearchParams(params);
      legacy.set('select', legacy.get('select').split(',').filter(name => name !== 'reward_credit_amount').join(','));
      result = await read(legacy);
    }
  }
  if (!result.response.ok) throw new Error(`${errorLabel}: ${result.response.status} ${result.text}`);
  return result.text ? JSON.parse(result.text) : [];
}

async function getSupabaseOrderPaymentState(orderNo) {
  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error('Missing env: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }
  const params = new URLSearchParams({
    id: `eq.${orderNo}`,
    select: 'id,user_id,member,email,phone,address,invoice_type,invoice_company_name,invoice_tax_id,order_source,public_lookup_code,status,fulfillment_method,total,shopping_credit_amount,reward_credit_amount,payment_amount,subtotal,discount,promotion_name,coupon_name,coupon_code_mask,pricing_snapshot,items,payment_due_at,date,created_at,updated_at,tracking,shipping_carrier,shipped_at',
    limit: '1',
  });
  const rows = await fetchOrderRowsWithRewardCompatibility(params, 'Supabase order lookup failed');
  if (!Array.isArray(rows) || !rows[0]?.id) throw new Error(`Order not found: ${orderNo}`);
  return rows[0];
}

function normalizeLookupCode(value) {
  const compact = String(value || '').toUpperCase().replace(/[^0-9A-F]/g, '').slice(0, 10);
  return compact.length === 10 ? `${compact.slice(0, 5)}-${compact.slice(5)}` : '';
}

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.startsWith('886') && digits.length >= 11) return `0${digits.slice(3)}`;
  return digits;
}

function safeStringEqual(left, right) {
  const leftBuffer = Buffer.from(String(left || ''));
  const rightBuffer = Buffer.from(String(right || ''));
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function createGuestAccessToken(orderNo, ttlMs = 30 * 60 * 1000) {
  const secret = must(process.env.GUEST_LOOKUP_SECRET, 'GUEST_LOOKUP_SECRET');
  const payload = Buffer.from(JSON.stringify({
    orderNo: String(orderNo),
    exp: Date.now() + ttlMs,
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function createPaymentResultAccessToken(orderNo, ttlMs = 10 * 60 * 1000) {
  const secret = must(process.env.GUEST_LOOKUP_SECRET, 'GUEST_LOOKUP_SECRET');
  const payload = Buffer.from(JSON.stringify({
    orderNo: String(orderNo),
    purpose: 'payment-result',
    exp: Date.now() + ttlMs,
  })).toString('base64url');
  const signature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

function verifyPaymentResultAccessToken(token, orderNo) {
  const secret = must(process.env.GUEST_LOOKUP_SECRET, 'GUEST_LOOKUP_SECRET');
  const [payload, suppliedSignature] = String(token || '').split('.');
  if (!payload || !suppliedSignature) return false;
  const expectedSignature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeStringEqual(suppliedSignature, expectedSignature)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return parsed.purpose === 'payment-result'
      && String(parsed.orderNo || '') === String(orderNo || '')
      && Number(parsed.exp) > Date.now();
  } catch {
    return false;
  }
}

function verifyGuestAccessToken(token, orderNo) {
  const secret = must(process.env.GUEST_LOOKUP_SECRET, 'GUEST_LOOKUP_SECRET');
  const [payload, suppliedSignature] = String(token || '').split('.');
  if (!payload || !suppliedSignature) return false;
  const expectedSignature = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  if (!safeStringEqual(suppliedSignature, expectedSignature)) return false;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return String(parsed.orderNo || '') === String(orderNo || '')
      && Number(parsed.exp) > Date.now();
  } catch {
    return false;
  }
}

async function getSupabaseGuestOrderByLookup(lookupCode) {
  const params = new URLSearchParams({
    public_lookup_code: `eq.${lookupCode}`,
    select: 'id,user_id,member,email,phone,public_lookup_code,status,fulfillment_method,total,shopping_credit_amount,reward_credit_amount,payment_amount,subtotal,discount,promotion_name,pricing_snapshot,items,payment_due_at,date,created_at,updated_at,tracking,shipping_carrier,shipped_at',
    limit: '1',
  });
  const rows = await fetchOrderRowsWithRewardCompatibility(params, 'Guest order lookup failed');
  return Array.isArray(rows) ? rows[0] || null : null;
}

function toPublicOrderPaymentState(order) {
  if (!order) return null;
  const total = Number(order.total) || 0;
  const subtotal = Number(order.subtotal) || 0;
  const discount = Number(order.discount) || 0;
  return {
    id: order.id,
    status: order.status,
    total,
    shopping_credit_amount: Number(order.shopping_credit_amount) || 0,
    reward_credit_amount: Number(order.reward_credit_amount) || 0,
    payment_amount: Number(order.payment_amount ?? order.total) || 0,
    subtotal,
    discount,
    shipping: Math.max(0, total - subtotal + discount),
    promotion_name: order.promotion_name || null,
    adjustments: Array.isArray(order.pricing_snapshot?.adjustments) ? order.pricing_snapshot.adjustments
      .filter(row => row && ['legacy_discount', 'percentage_discount', 'fixed_discount', 'buy_x_get_y', 'student_price_restoration'].includes(row.adjustment_type))
      .map(row => ({ name: row.name, amount: row.amount, adjustment_type: row.adjustment_type })) : [],
    items: Array.isArray(order.items) ? order.items : [],
    payment_due_at: order.payment_due_at,
    date: order.date || null,
    created_at: order.created_at || null,
    updated_at: order.updated_at || null,
    tracking: order.tracking || null,
    shipping_carrier: order.shipping_carrier || null,
    fulfillment_method: order.fulfillment_method || 'delivery',
    shipped_at: order.shipped_at || null,
  };
}

function toPublicGuestPaymentInstruction(instruction, paymentState) {
  if (!instruction) return null;
  const result = {
    order_id: instruction.order_id,
    payment_method: instruction.payment_method,
    payment_state: instruction.payment_state,
    provider_status: instruction.provider_status,
    provider_description: instruction.provider_description,
    payment_due_at: instruction.payment_due_at,
    link_expires_at: paymentLinkExpiresAt(instruction),
    gateway_created_at: instruction.gateway_created_at,
    order_email_sent_at: instruction.order_email_sent_at,
  };
  if (instruction.delivery_state) result.attempt_no = instruction.attempt_no;
  if (paymentState === 'pending' && (!instruction.delivery_state || instruction.delivery_state === 'released')) {
    result.atm_bank_code = instruction.atm_bank_code;
    result.atm_account = instruction.atm_account;
    result.payment_url = instruction.payment_url;
    result.provider_transaction_no = instruction.provider_transaction_no;
  }
  return result;
}

function getBearerToken(req) {
  const header = String(req.get('Authorization') || '');
  return header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

async function getSupabaseAuthUser(req) {
  const accessToken = getBearerToken(req);
  if (!accessToken) throw new Error('Member authentication is required');
  const response = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${accessToken}`,
    },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Member authentication failed: ${response.status}`);
  const user = text ? JSON.parse(text) : null;
  if (!user?.id) throw new Error('Member authentication failed');
  return user;
}

async function authorizeMemberOrderAccess(req, orderNo) {
  const user = await getSupabaseAuthUser(req);
  const order = await getSupabaseOrderPaymentState(orderNo);
  if (!order.user_id || String(order.user_id) !== String(user.id)) {
    throw new Error('Order does not belong to the signed-in member');
  }
  return order;
}

async function authorizePaymentRequest(req, orderNo, paymentToken) {
  if (paymentToken) {
    await authorizePaymentAccess(orderNo, paymentToken);
    return getSupabaseOrderPaymentState(orderNo);
  }
  const guestAccessToken = String(req.body?.guestAccessToken || '');
  if (guestAccessToken) {
    if (!verifyGuestAccessToken(guestAccessToken, orderNo)) {
      throw new Error('Guest payment access has expired');
    }
    const order = await getSupabaseOrderPaymentState(orderNo);
    if (order.user_id) throw new Error('Guest access is not valid for member orders');
    return order;
  }
  return authorizeMemberOrderAccess(req, orderNo);
}

function extractServerPaymentLink(response) {
  const candidates = [
    response?.PayURL,
    response?.RedirectURL,
    response?.PaymentURL,
    response?.CardParam?.CardPayURL,
    response?.CardParam?.CardURL,
    response?.MobileParam?.MobilePayURL,
    response?.MobileParam?.MobileURL,
    response?.WalletParam?.WalletPayURL,
    response?.WalletParam?.WalletURL,
    response?.WebAtmURL,
    response?.ATMParam?.WebAtmURL,
  ];
  return candidates.find(value => typeof value === 'string' && value.startsWith('http') && !value.includes('QRCode')) || null;
}

function paymentMethodFromRequest(input) {
  if (input?.payType === 'A') return 'atm';
  if (input?.payType === 'C') return 'card';
  if (input?.payType === 'M' && input?.choosePay === 'A') return 'apple';
  if (input?.payType === 'M' && input?.choosePay === 'G') return 'google';
  return String(input?.paymentMethod || input?.payType || '').toLowerCase();
}

function paymentRequestFromStoredMethod(method) {
  switch (String(method || '').trim().toLowerCase()) {
    case 'atm': return { payType: 'A' };
    case 'card': return { payType: 'C' };
    case 'apple': return { payType: 'M', choosePay: 'A' };
    case 'google': return { payType: 'M', choosePay: 'G' };
    default: throw new Error('This payment method cannot be retried');
  }
}

function storefrontRetryAvailable(instruction, now = Date.now()) {
  return instruction?.delivery_state === 'retryable'
    || (instruction?.delivery_state === 'preparing' && Date.parse(instruction.gateway_created_at) <= now - 30000);
}

function getPaymentRetryBlockReason(order, instruction, now = Date.now()) {
  const storefrontAtm = order?.order_source === 'online' && instruction?.payment_method === 'atm';
  if (order?.status !== 'unpaid' && !(storefrontAtm && order?.status === 'awaiting_confirm')) {
    return 'Order is not eligible for another payment attempt';
  }
  const dueTime = new Date(order?.payment_due_at || '').getTime();
  if (!Number.isFinite(dueTime) || dueTime <= now) return 'Order payment has expired';
  if (instruction?.payment_state === 'paid') return '銀行已確認付款，訂單更新中。';
  if (storefrontRetryAvailable(instruction, now)) return '';
  if (instruction?.delivery_state === 'preparing') return '正在確認付款狀態，請稍後查看原訂單。';
  if (!['failed', 'expired', 'initiated'].includes(instruction?.payment_state)
    && !(instruction?.payment_state === 'pending' && Date.parse(paymentLinkExpiresAt(instruction)) <= now)) return 'Only a failed payment can be retried';
  if (!storefrontAtm && !['card', 'apple', 'google'].includes(String(instruction?.payment_method || '').toLowerCase())) {
    return 'This payment method cannot be retried';
  }
  return '';
}

function paymentLinkExpiresAt(instruction) {
  if (!['card', 'apple', 'google'].includes(instruction?.payment_method)) return null;
  if (instruction.link_expires_at) return instruction.link_expires_at;
  const created = Date.parse(instruction.gateway_created_at);
  return Number.isFinite(created) ? new Date(created + 10 * 60000).toISOString() : null;
}

function paymentPresentationState(order, instruction) {
  const terminal = resolveStoredTerminalPaymentState(order);
  if (terminal) return terminal;
  if (order?.order_source === 'online' && instruction?.payment_state === 'paid') return 'settling';
  if (storefrontRetryAvailable(instruction)) return 'retry_available';
  const linkExpired = instruction?.payment_state === 'expired'
    || (instruction?.payment_state === 'pending' && Date.parse(paymentLinkExpiresAt(instruction)) <= Date.now());
  if (['card', 'apple', 'google'].includes(instruction?.payment_method) && linkExpired) return 'link_expired';
  return instruction?.payment_state || 'pending';
}

function customerPaymentError(error) {
  return /^[\u3400-\u9fff]/.test(String(error?.message || ''))
    ? error.message : '暫時無法繼續付款，請稍後再試，或聯繫客服協助。';
}

function requireCreatedPayment(response, inner) {
  if (response?.Status !== 'S') throw new Error('正在確認付款資訊，請稍後查看原訂單。');
  if (response.OrderNo !== inner.OrderNo || response.ShopNo !== inner.ShopNo || !/^\d+$/.test(String(response.Amount)) || Number(response.Amount) !== inner.Amount
    || response.PayType !== inner.PayType || typeof response.TSNo !== 'string' || !response.TSNo || response.TSNo.length > 20) throw new Error('正在確認付款資訊，請稍後查看原訂單。');
  const field = { A: ['ATMParam', 'WebAtmURL'], C: ['CardParam', 'CardPayURL'], P: ['CardParam', 'CardPayURL'],
    M: ['MobileParam', 'MobilePayURL'], W: ['WalletParam', 'WalletPayURL'] }[inner.PayType];
  const url = response[field[0]]?.[field[1]];
  let parsedUrl;
  try { parsedUrl = new URL(url); } catch { throw new Error('正在確認付款資訊，請稍後查看原訂單。'); }
  if (typeof url !== 'string' || !['http:', 'https:'].includes(parsedUrl.protocol)
    || (inner.PayType === 'A' && !/^\d{14}$/.test(String(response.ATMParam?.AtmPayNo || '')))) {
    throw new Error('正在確認付款資訊，請稍後查看原訂單。');
  }
}

function storefrontPaymentResponse(response, payType) {
  const { Status, Description, ShopNo, OrderNo, Amount, PayType, TSNo } = response;
  const result = { Status, Description, ShopNo, OrderNo, Amount, PayType, TSNo };
  if (payType === 'A') {
    const { AtmPayNo, WebAtmURL, ExpireDate, ExpireTime } = response.ATMParam;
    return { ...result, ATMParam: { AtmPayNo, WebAtmURL, ExpireDate, ExpireTime } };
  }
  return payType === 'M'
    ? { ...result, MobileParam: { MobilePayURL: response.MobileParam.MobilePayURL } }
    : { ...result, CardParam: { CardPayURL: response.CardParam.CardPayURL } };
}

function orderPaymentInstructionRecord(order, input, gatewayResponse, paymentState) {
  const now = new Date();
  const minutes = Number(input.expMinutes ?? 10);
  return {
    order_id: order.id,
    provider_order_no: String(input.providerOrderNo || input.orderNo || order.id),
    attempt_no: Math.max(Number(input.attemptNo) || 1, 1),
    payment_method: paymentMethodFromRequest(input) || 'unknown',
    provider_transaction_no: gatewayResponse?.TSNo || null,
    provider_status: gatewayResponse?.Status || null,
    provider_description: gatewayResponse?.Description || null,
    payment_state: paymentState,
    atm_bank_code: gatewayResponse?.ATMParam?.AtmPayNo ? '807' : null,
    atm_account: gatewayResponse?.ATMParam?.AtmPayNo || null,
    payment_url: extractServerPaymentLink(gatewayResponse),
    payment_due_at: order.payment_due_at,
    link_expires_at: ['C', 'M', 'P'].includes(input.payType) && paymentState === 'pending'
      ? new Date(Math.min(Date.parse(input.linkExpiresAt) || now.getTime() + minutes * 60000, Date.parse(order.payment_due_at))).toISOString() : null,
    gateway_created_at: now.toISOString(),
    updated_at: new Date().toISOString(),
  };
}

async function writeStorefrontPaymentAttempt(order, input, gatewayResponse, deliveryState) {
  const record = orderPaymentInstructionRecord(order, input, gatewayResponse, deliveryState === 'released' ? 'pending' : 'initiated');
  return callSupabaseRpc('write_storefront_payment_attempt', {
    p_order_id: record.order_id, p_provider_order_no: record.provider_order_no,
    p_payment_token: input.paymentToken, p_method: record.payment_method,
    p_delivery_state: deliveryState, p_details: record,
  });
}

async function storefrontPaymentError(order, input, response = {}) {
  const details = {
    attemptNo: input.attemptNo, guestLookupCode: order.user_id ? '' : normalizeLookupCode(order.public_lookup_code),
  };
  try {
    await writeStorefrontPaymentAttempt(order, input, response, 'retryable');
    return { ...details, code: 'PAYMENT_RETRY_AVAILABLE', error: '尚未取得付款資訊，原訂單已保留。' };
  } catch {
    // The release may have committed, or a different request may already be current.
    return { ...details, code: 'PAYMENT_CONFIRMING', error: '正在確認付款資訊，請稍後查看原訂單。' };
  }
}

async function saveOrderPaymentInstruction(order, input, gatewayResponse, paymentState = 'pending') {
  const record = orderPaymentInstructionRecord(order, input, gatewayResponse, paymentState);
  const response = await fetch(`${supabaseUrl}/rest/v1/order_payment_instructions?on_conflict=order_id`, {
    method: 'POST',
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=representation',
    },
    body: JSON.stringify(record),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Payment instruction save failed: ${response.status} ${text}`);
  const rows = text ? JSON.parse(text) : [];
  return Array.isArray(rows) ? rows[0] : null;
}

async function saveOrderPaymentAttempt(order, input, gatewayResponse, paymentState = 'pending') {
  const record = {
    order_id: order.id,
    provider_order_no: String(input.providerOrderNo || input.orderNo || order.id),
    attempt_no: Math.max(Number(input.attemptNo) || 1, 1),
    payment_method: paymentMethodFromRequest(input) || 'unknown',
    payment_state: paymentState,
    provider_transaction_no: gatewayResponse?.TSNo || null,
    provider_status: gatewayResponse?.Status || null,
    provider_description: gatewayResponse?.Description || null,
    payment_url: extractServerPaymentLink(gatewayResponse),
    updated_at: new Date().toISOString(),
  };
  const response = await fetch(`${supabaseUrl}/rest/v1/order_payment_attempts?on_conflict=provider_order_no`, {
    method: 'POST',
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify(record),
  });
  if (!response.ok) throw new Error(`Payment attempt save failed: ${response.status} ${(await response.text()).slice(0, 500)}`);
  return true;
}

async function updatePaymentInstructionState(orderNo, paymentState, payment = {}, providerOrderNo = '') {
  if (!orderNo || !paymentState) return false;
  const providerFilter = providerOrderNo ? `&provider_order_no=eq.${encodeURIComponent(providerOrderNo)}` : '';
  const paidFilter = paymentState === 'paid' ? '' : '&payment_state=neq.paid';
  const response = await fetch(`${supabaseUrl}/rest/v1/order_payment_instructions?order_id=eq.${encodeURIComponent(orderNo)}${providerFilter}${paidFilter}`, {
    method: 'PATCH',
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({
      payment_state: paymentState === 'link_expired' ? 'expired' : paymentState,
      provider_status: payment.payStatus || payment.payFlag || null,
      provider_description: payment.description || null,
      updated_at: new Date().toISOString(),
    }),
  });
  if (!response.ok) throw new Error(`Payment state save failed: ${response.status} ${(await response.text()).slice(0, 500)}`);
  return true;
}

async function updatePaymentAttemptState(providerOrderNo, paymentState, payment = {}) {
  if (!providerOrderNo || !paymentState) return false;
  const paidFilter = paymentState === 'paid' ? '' : '&payment_state=neq.paid';
  const response = await fetch(`${supabaseUrl}/rest/v1/order_payment_attempts?provider_order_no=eq.${encodeURIComponent(providerOrderNo)}${paidFilter}`, {
    method: 'PATCH',
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'return=minimal',
    },
    body: JSON.stringify({
      payment_state: paymentState === 'link_expired' ? 'expired' : paymentState,
      provider_status: payment.payStatus || payment.payFlag || null,
      provider_description: payment.description || null,
      updated_at: new Date().toISOString(),
    }),
  });
  if (!response.ok) throw new Error(`Payment attempt state save failed: ${response.status} ${(await response.text()).slice(0, 500)}`);
  return true;
}

async function persistVerifiedRewardPayment(orderNo,providerOrderNo,payment) {
  const proof=verifiedRewardPaymentEvidence(payment,providerOrderNo,isPaidLike);
  if(!proof&&!verifiedRewardPaymentFailure(payment,providerOrderNo))return;
  try {
    let result;
    if(proof){
      const args={p_order_id:orderNo,p_provider_order_no:providerOrderNo,p_proof_kind:proof};
      try{result=await callSupabaseRpc('record_verified_reward_wallet_payment',{...args,p_bank_amount:rewardBankAmount(payment,providerOrderNo)});}
      catch(error){if(!/PGRST202/.test(error.message))throw error;result=await callSupabaseRpc('record_verified_instructor_reward_payment',args);}
    }else result=await callSupabaseRpc('record_reward_credit_payment_failure',{p_order_id:orderNo,p_provider_order_no:providerOrderNo});
    if(result?.payment_blocked)throw new Error('付款已收款但返饋金帳務異常，須由管理員處理');
    return result;
  } catch(error) {
    // Pre-2B database compatibility only. Other failures require a retry;
    // never infer a reward receipt from the order's status or paid_at.
    if(/PGRST202/.test(error.message))return;
    throw error;
  }
}

async function getOrderPaymentInstruction(orderNo) {
  const params = new URLSearchParams({
    order_id: `eq.${orderNo}`,
    select: 'order_id,provider_order_no,attempt_no,payment_method,provider_transaction_no,provider_status,provider_description,payment_state,atm_bank_code,atm_account,payment_url,payment_due_at,link_expires_at,gateway_created_at,order_email_sent_at,delivery_state',
    limit: '1',
  });
  const response = await fetch(`${supabaseUrl}/rest/v1/order_payment_instructions?${params}`, {
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
    },
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`Payment instruction lookup failed: ${response.status} ${text}`);
  const rows = text ? JSON.parse(text) : [];
  if (!Array.isArray(rows) || !rows[0]?.order_id) throw new Error(`Payment instruction not found: ${orderNo}`);
  return rows[0];
}

async function getOptionalOrderPaymentInstruction(orderNo) {
  try {
    return await getOrderPaymentInstruction(orderNo);
  } catch (error) {
    if (String(error?.message || '').startsWith('Payment instruction not found:')) return null;
    throw error;
  }
}

async function getMemberOrderPaymentSummaries(req) {
  const user = await getSupabaseAuthUser(req);
  const orderParams = new URLSearchParams({
    user_id: `eq.${user.id}`,
    select: 'id,status,payment_due_at,order_source',
    order: 'created_at.desc',
    limit: '100',
  });
  const orderResponse = await fetch(`${supabaseUrl}/rest/v1/orders?${orderParams}`, {
    headers: { apikey: supabaseServiceKey, Authorization: `Bearer ${supabaseServiceKey}` },
  });
  const orderText = await orderResponse.text();
  if (!orderResponse.ok) throw new Error(`Member payment orders failed: ${orderResponse.status} ${orderText}`);
  const orders = orderText ? JSON.parse(orderText) : [];
  if (!Array.isArray(orders) || orders.length === 0) return [];

  const orderIds = orders.map(order => String(order.id)).filter(Boolean);
  const instructionParams = new URLSearchParams({
    order_id: `in.(${orderIds.join(',')})`,
    select: 'order_id,payment_method,payment_state,payment_due_at,link_expires_at,gateway_created_at,attempt_no,delivery_state',
  });
  const instructionResponse = await fetch(`${supabaseUrl}/rest/v1/order_payment_instructions?${instructionParams}`, {
    headers: { apikey: supabaseServiceKey, Authorization: `Bearer ${supabaseServiceKey}` },
  });
  const instructionText = await instructionResponse.text();
  if (!instructionResponse.ok) throw new Error(`Member payment summaries failed: ${instructionResponse.status} ${instructionText}`);
  const instructions = instructionText ? JSON.parse(instructionText) : [];
  const orderMap = new Map(orders.map(order => [String(order.id), order]));
  return (Array.isArray(instructions) ? instructions : []).map(instruction => {
    const order = orderMap.get(String(instruction.order_id));
    return {
      order_id: instruction.order_id,
      payment_method: instruction.payment_method,
      payment_state: paymentPresentationState(order, instruction),
      link_expires_at: paymentLinkExpiresAt(instruction),
      payment_due_at: instruction.payment_due_at || order?.payment_due_at,
      can_retry: !getPaymentRetryBlockReason(order, instruction),
      ...(instruction.delivery_state ? { attempt_no: instruction.attempt_no } : {}),
    };
  });
}

async function resolveSiteOrderNo(providerOrderNo, hintedOrderNo = '') {
  const provider = String(providerOrderNo || '').trim();
  const hint = String(hintedOrderNo || '').trim();
  if (!provider) return hint;
  if (hint && provider === hint) return hint;
  if (!/-R\d+$/.test(provider)) return provider;
  const params = new URLSearchParams({
    provider_order_no: `eq.${provider}`,
    select: 'order_id',
    limit: '1',
  });
  const response = await fetch(`${supabaseUrl}/rest/v1/order_payment_attempts?${params}`, {
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
    },
  });
  if (response.ok) {
    const rows = JSON.parse((await response.text()) || '[]');
    if (Array.isArray(rows) && rows[0]?.order_id) {
      if (hint && String(rows[0].order_id) !== hint) throw new Error('Payment return order mismatch');
      return String(rows[0].order_id);
    }
  }
  return '';
}

async function updateOrderEmailDelivery(orderNo, { sent, error = '' }) {
  const response = await fetch(`${supabaseUrl}/rest/v1/order_payment_instructions?order_id=eq.${encodeURIComponent(orderNo)}`, {
    method: 'PATCH',
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      order_email_sent_at: sent ? new Date().toISOString() : null,
      order_email_error: sent ? null : String(error || 'Unknown email error').slice(0, 1000),
      updated_at: new Date().toISOString(),
    }),
  });
  if (!response.ok) {
    const text = await response.text();
    throw new Error(`Order email delivery state failed: ${response.status} ${text}`);
  }
}

async function sendGuestOrderCreatedEmail(order) {
  if (order.user_id || !order.email) return { sent: false, skipped: true };
  if (process.env.ECLADO_ENV === 'test' && process.env.CVS_PICKUP_TEST_ENABLED === 'true') {
    return { sent: false, skipped: true };
  }
  const secret = must(process.env.PAYMENT_NOTIFY_SECRET, 'PAYMENT_NOTIFY_SECRET');
  const emailUrl = process.env.ORDER_EMAIL_URL || 'https://ecladotaiwan.com/api/order-email';
  const lookupCode = normalizeLookupCode(order.public_lookup_code);
  // Avoid `code`, which Supabase auth treats as an OAuth/PKCE callback query.
  const lookupUrl = `https://ecladotaiwan.com/order-lookup?lookup=${encodeURIComponent(lookupCode)}`;
  try {
    const response = await fetch(emailUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-ECLADO-Payment-Secret': secret,
      },
      body: JSON.stringify({
        type: 'order_placed',
        email: order.email,
        orderId: order.id,
        memberName: order.member,
        total: Number(order.total) || 0,
        lookupCode,
        lookupUrl,
        paymentDueAt: order.payment_due_at,
      }),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `Order email HTTP ${response.status}`);
    await updateOrderEmailDelivery(order.id, { sent: true });
    return { sent: true };
  } catch (error) {
    try {
      await updateOrderEmailDelivery(order.id, { sent: false, error: error.message });
    } catch (stateError) {
      console.error('[order email] delivery state failed', stateError.message);
    }
    console.error('[order email] failed', error.message);
    return { sent: false, error: error.message };
  }
}

function getRateLimitKeyHash(req, scope) {
  const secret = must(process.env.GUEST_LOOKUP_SECRET, 'GUEST_LOOKUP_SECRET');
  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown').trim();
  return crypto.createHmac('sha256', secret).update(`${scope}:${ip}`, 'utf8').digest('hex');
}

async function enforceSharedRateLimit(req, res, scope, limit, windowSeconds = 900) {
  try {
    const allowed = await callSupabaseRpc('consume_service_rate_limit', {
      p_scope: scope,
      p_key_hash: getRateLimitKeyHash(req, scope),
      p_limit: limit,
      p_window_seconds: windowSeconds,
    });
    if (allowed === true) return true;
    res.set('Retry-After', String(windowSeconds));
    res.status(429).json({ ok: false, error: '操作次數過多，請稍後再試。' });
    return false;
  } catch (error) {
    console.error(`[rate limit] ${scope} failed`, error.message);
    res.status(503).json({ ok: false, error: '安全檢查暫時無法使用，請稍後再試。' });
    return false;
  }
}

function resolveStoredTerminalPaymentState(order) {
  const orderStatus = String(order?.status || '');
  if (['paid', 'preparing', 'ready_for_pickup', 'picked_up', 'shipped', 'delivered'].includes(orderStatus)) return 'paid';

  const dueTime = new Date(order?.payment_due_at || '').getTime();
  if (Number.isFinite(dueTime) && dueTime <= Date.now()) return 'expired';
  if (orderStatus === 'cancelled') return 'cancelled';
  if (orderStatus && !['awaiting_confirm', 'unpaid'].includes(orderStatus)) return 'failed';
  return '';
}

function resolvePaymentQueryState(order, gatewayResponse) {
  const gatewayOrder = Array.isArray(gatewayResponse?.OrderList)
    ? gatewayResponse.OrderList[0]
    : gatewayResponse;
  if (isPaidLike(gatewayOrder?.PayStatus) || isPaidLike(gatewayOrder?.PayFlag)) return 'paid';
  const storedState = resolveStoredTerminalPaymentState(order);
  if (storedState) return storedState;

  const payStatus = String(gatewayOrder?.PayStatus || '').trim().toUpperCase();
  if (['1C250', '1M250'].includes(payStatus)) return 'link_expired';
  const payFlag = String(gatewayOrder?.PayFlag || '').trim().toUpperCase();
  if ((payStatus && !isPendingLike(payStatus) && !['1C200', '1A200', '1M200', '0'].includes(payStatus))
    || (payFlag && !isPendingLike(payFlag) && !['N', '0'].includes(payFlag))) {
    return 'failed';
  }
  return 'pending';
}

function getPendingOrderStatus(payType) {
  return String(payType || '').trim().toUpperCase() === 'A' ? 'awaiting_confirm' : 'unpaid';
}

function getWebhookPaymentState(payment) {
  if (payment?.paid) return 'paid';
  return payment?.pending ? 'pending' : 'failed';
}

async function buildAuthoritativeCreateBody(input, claimStorefront) {
  if (!input?.orderNo) throw new Error('orderNo is required');
  if (!input?.paymentToken) throw new Error('paymentToken is required');
  // Read the immutable tender snapshot before claiming the order. Older
  // claim_order_payment definitions may return the gross total in `total`;
  // that value must never become the bank's amount when credit was reserved.
  const paymentOrder = await getSupabaseOrderPaymentState(String(input.orderNo));
  const grossTotal = Number(paymentOrder.total);
  const creditAmount = Number(paymentOrder.shopping_credit_amount ?? 0);
  const rewardCreditAmount = Number(paymentOrder.reward_credit_amount ?? 0);
  const gatewayAmount = Number(paymentOrder.payment_amount);
  if (!Number.isFinite(grossTotal) || !Number.isFinite(creditAmount)
    || !Number.isFinite(rewardCreditAmount) || rewardCreditAmount < 0
    || !Number.isFinite(gatewayAmount) || gatewayAmount < 1
    || creditAmount < 0 || Math.abs(grossTotal - creditAmount - rewardCreditAmount - gatewayAmount) > 0.001) {
    throw new Error('Order payment snapshot is inconsistent');
  }
  let expMinutes = Number(input.expMinutes ?? 10);
  validateBankAmount(gatewayAmount);
  if (!Number.isInteger(expMinutes) || expMinutes < 1 || expMinutes > 30) throw new Error('付款連結時間設定有誤，請聯繫客服。');
  if (['C', 'M', 'P'].includes(input.payType) && paymentOrder.payment_due_at) {
    const remainingMinutes = Math.floor((Date.parse(paymentOrder.payment_due_at) - Date.now()) / 60000);
    if (!Number.isFinite(remainingMinutes) || remainingMinutes < 1) throw new Error('訂單付款期限將至，請聯繫客服協助。');
    expMinutes = Math.min(expMinutes, remainingMinutes);
  }
  const method = paymentMethodFromRequest({ ...input, payType:input.payType || 'A' });
  const order = claimStorefront && paymentOrder.order_source === 'online' && ['atm','card','apple','google'].includes(method)
    ? await claimStorefront(paymentOrder, method)
    : await claimSupabaseOrder(String(input.orderNo), String(input.paymentToken));
  try {
    const deadline = formatSinopacDeadline(order.payment_due_at);
    if (!deadline) throw new Error('Order payment deadline is missing or invalid');
    return buildCreateBody({
      ...input,
      orderNo: order.provider_order_no || input.orderNo,
      amount: gatewayAmount,
      expMinutes,
      expireDate: deadline.expireDate,
      expireTime: deadline.expireTime,
    });
  } catch (error) {
    // No bank call has started. Release only this local validation failure.
    await callSupabaseRpc('complete_order_payment_claim', {
      p_order_id: String(input.orderNo), p_payment_token: String(input.paymentToken), p_success: false,
    });
    throw error;
  }
}

function formatSinopacDeadline(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const part = type => parts.find(item => item.type === type)?.value || '';
  return {
    expireDate: `${part('year')}${part('month')}${part('day')}`,
    expireTime: `${part('hour')}${part('minute')}`,
  };
}

// 訂單在 Vultr 標記已付款後，轉發給 Vercel 端發送 LINE／Email 付款完成通知。
// 只帶 OrderNo + Status，不帶 PayToken，Vercel 端不會再去打豐收款 API（正式環境免白名單）。
const NOTIFY_FORWARD_URL = process.env.PAYMENT_NOTIFY_FORWARD_URL || 'https://ecladotaiwan.com/api/sinopac/notify';

async function forwardPaidNotification(orderNo) {
  if (!orderNo || !NOTIFY_FORWARD_URL) return { sent: false, reason: 'notification target unavailable' };
  try {
    const secret = must(process.env.PAYMENT_NOTIFY_SECRET, 'PAYMENT_NOTIFY_SECRET');
    const response = await fetch(NOTIFY_FORWARD_URL, {
      method: 'POST',
      signal: AbortSignal.timeout(4000),
      headers: {
        'Content-Type': 'application/json',
        'X-ECLADO-Payment-Secret': secret,
      },
      body: JSON.stringify({ OrderNo: String(orderNo), Status: 'S' }),
    });

    if (!response.ok) {
      const text = (await response.text()).slice(0, 500);
      throw new Error(`Vercel notify HTTP ${response.status}${text ? ` ${text}` : ''}`);
    }

    return { sent: true };
  } catch (error) {
    console.error('[notify forward] failed', error.message);
    return { sent: false, reason: error.message };
  }
}

async function retryPendingPaymentNotifications({ limit = 50 } = {}) {
  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error('Missing env: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }

  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const now = new Date().toISOString();
  const params = new URLSearchParams({
    status: 'in.(paid,preparing,ready_for_pickup,picked_up,shipped,delivered)',
    // 歷史補登訂單建立時就是 delivered 且沒有通知紀錄，不可當成漏送的付款通知補寄
    order_source: 'neq.historical_manual',
    payment_notification_sent_at: 'is.null',
    or: `(payment_notification_next_retry_at.is.null,payment_notification_next_retry_at.lte.${now})`,
    select: 'id,payment_notification_attempts,payment_notification_last_attempt_at',
    order: 'payment_notification_last_attempt_at.asc.nullsfirst',
    limit: String(safeLimit),
  });
  const response = await fetch(`${supabaseUrl}/rest/v1/orders?${params}`, {
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'X-ECLADO-Audit-Source': 'payment-notification-retry',
    },
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`Supabase payment notification lookup failed: ${response.status} ${text}`);
  }
  const orders = text ? JSON.parse(text) : [];
  const results = [];
  for (const order of Array.isArray(orders) ? orders : []) {
    const forwarded = await forwardPaidNotification(order.id);
    results.push({ orderNo: order.id, sent: forwarded.sent, reason: forwarded.reason });
  }
  return { checked: results.length, sent: results.filter(result => result.sent).length, results };
}

function canAcknowledgePaymentWebhook(payment, forwarded, stored) {
  return !payment?.paid || forwarded?.sent === true || stored === true;
}

async function applyStorefrontReceipt(proof) {
  const result = await callSupabaseRpc('settle_storefront_bank_receipt', proof);
  if (!['applied', 'observed', 'pending', 'review'].includes(result?.outcome)) {
    throw new Error('Storefront receipt result is unavailable');
  }
  if (result.first_application) await forwardPaidNotification(proof.p_order_id);
  return result;
}

async function settleVerifiedStorefrontPayment(order, providerOrderNo, payment) {
  requireBankPaymentAmount({ ...payment, orderNo:providerOrderNo }, order);
  const row = requireBankOrder(payment.raw.orderQuery, providerOrderNo);
  const proof = verifiedRewardPaymentEvidence(payment, providerOrderNo, isPaidLike);
  if (!proof || !payment.paid) throw new Error('Verified storefront receipt required');
  return applyStorefrontReceipt({
    p_order_id:order.id, p_provider_order_no:providerOrderNo, p_amount_cents:Number(row.Amount),
    p_proof_kind:proof, p_provider_status:row.PayStatus || row.PayFlag || null,
  });
}

async function retryStoredStorefrontReceipts(orderNo = '', limit = 20) {
  const params = new URLSearchParams({
    receipt_state:orderNo ? 'in.(pending,review)' : 'eq.pending',
    select:'order_id,provider_order_no,bank_amount_cents,bank_proof_kind,provider_status,receipt_state',
    order:'bank_paid_at.asc', limit:String(limit),
  });
  if (orderNo) params.set('order_id', `eq.${orderNo}`);
  const response = await fetch(`${supabaseUrl}/rest/v1/order_payment_attempts?${params}`, {
    headers:{apikey:supabaseServiceKey, Authorization:`Bearer ${supabaseServiceKey}`},
  });
  if (!response.ok) throw new Error('Stored receipt lookup failed');
  const rows = await response.json();
  let firstResult = null;
  for (const row of rows) {
    if (row.receipt_state === 'review') {
      firstResult ||= { outcome:'review' };
      continue;
    }
    try {
      const result = await applyStorefrontReceipt({
        p_order_id:row.order_id, p_provider_order_no:row.provider_order_no, p_amount_cents:row.bank_amount_cents,
        p_proof_kind:row.bank_proof_kind, p_provider_status:row.provider_status,
      });
      if (result.outcome === 'applied' || result.outcome === 'observed') firstResult = result;
      else firstResult ||= result;
    } catch (error) {
      if (orderNo) throw error;
      console.error('[storefront receipt retry]', error.rpcCode || error.name);
    }
  }
  return firstResult;
}

function storefrontReceiptPresentation(result) {
  if (result?.outcome === 'applied' || result?.outcome === 'observed') return 'paid';
  return result?.outcome === 'review' ? 'payment_review' : 'settling';
}

async function expireOverdueOrders() {
  if (!supabaseUrl || !supabaseServiceKey) {
    throw new Error('Missing env: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  }

  const cutoff = new Date(Date.now()).toISOString();
  const params = new URLSearchParams({
    status: 'in.(awaiting_confirm,unpaid)',
    payment_due_at: `lte.${cutoff}`,
    select: 'id,status,created_at,payment_due_at',
  });

  const listResponse = await fetch(`${supabaseUrl}/rest/v1/orders?${params.toString()}`, {
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'X-ECLADO-Audit-Source': 'vultr-expire-overdue',
    },
  });
  const listText = await listResponse.text();
  if (!listResponse.ok) {
    throw new Error(`Supabase overdue lookup failed: ${listResponse.status} ${listText}`);
  }

  const orders = listText ? JSON.parse(listText) : [];
  if (!Array.isArray(orders) || orders.length === 0) {
    return { cutoff, expired: [] };
  }

  const ids = orders.map(order => order.id).filter(Boolean);
  const updateParams = new URLSearchParams({
    id: `in.(${ids.join(',')})`,
    status: 'in.(awaiting_confirm,unpaid)',
    payment_due_at: `lte.${cutoff}`,
  });
  const patchResponse = await fetch(`${supabaseUrl}/rest/v1/orders?${updateParams.toString()}`, {
    method: 'PATCH',
    headers: {
      apikey: supabaseServiceKey,
      Authorization: `Bearer ${supabaseServiceKey}`,
      'Content-Type': 'application/json',
      'X-ECLADO-Audit-Source': 'vultr-expire-overdue',
      Prefer: 'return=representation',
    },
    body: JSON.stringify({ status: 'cancelled' }),
  });
  const patchText = await patchResponse.text();
  if (!patchResponse.ok) {
    throw new Error(`Supabase overdue update failed: ${patchResponse.status} ${patchText}`);
  }

  return { cutoff, expired: patchText ? JSON.parse(patchText) : [] };
}

async function queryOrderByOrderNo(orderNo) {
  const result = await callOrderApi('OrderQuery', { ShopNo: must(process.env.SINOPAC_SHOP_NO, 'SINOPAC_SHOP_NO'), OrderNo: orderNo });
  return result.data;
}

async function queryPayByToken(payToken) {
  const result = await callOrderApi('OrderPayQuery', {
    ShopNo: must(process.env.SINOPAC_SHOP_NO, 'SINOPAC_SHOP_NO'),
    PayToken: payToken,
  });
  return result.data;
}

function bankQueryFoundNoOrder(response) {
  return (response.Status === 'F' && /^E2601\b/.test(String(response.Description || '')))
    || (response.Status === 'S' && /^S0001\b/.test(String(response.Description || ''))
      && Array.isArray(response.OrderList) && response.OrderList.length === 0);
}

function legacyStorefrontCreateWasRejected(instruction) {
  return !!instruction && !instruction.delivery_state && instruction.payment_state === 'failed'
    && instruction.provider_status === 'F' && !instruction.payment_url && !instruction.atm_account
    && !instruction.provider_transaction_no
    && /^(E000[01]|E030[013]|E060[012])\b/.test(String(instruction.provider_description || ''));
}

const storefrontRetryTerminal = {
  atm: ['1A250'], card: ['1C250', '1C350', '1C351'],
  apple: ['1M250', '1M350', '1M351'], google: ['1M250', '1M350', '1M351'],
};

async function verifyPaymentForRetry(order, instruction) {
  const providerOrderNo = instruction.provider_order_no || order.id;
  const response = await queryOrderByOrderNo(providerOrderNo);
  const rejected = order.order_source === 'online' ? legacyStorefrontCreateWasRejected(instruction)
    : instruction.payment_state === 'failed' && instruction.provider_status === 'F';
  if (rejected && bankQueryFoundNoOrder(response)
    && (response.ShopNo == null || response.ShopNo === process.env.SINOPAC_SHOP_NO)) return 'NOT_CREATED';
  const bankOrder = requireBankOrder(response, providerOrderNo);
  const paid = isPaidLike(bankOrder.PayStatus) || isPaidLike(bankOrder.PayFlag);
  if (paid) {
    const payment = { paid: true, orderNo: providerOrderNo, raw: { orderQuery: response } };
    requireBankPaymentAmount(payment, order);
    if (order.order_source === 'online') {
      let settlement;
      try {
        settlement = await settleVerifiedStorefrontPayment(order, providerOrderNo, payment);
      } catch (error) {
        console.error('[retry-payment] receipt settlement unavailable', error.rpcCode || error.name);
      }
      const paymentState = storefrontReceiptPresentation(settlement);
      const error = new Error(paymentState === 'paid'
        ? '已確認收到付款，請重新整理訂單查看。' : '銀行已確認付款，訂單更新中。');
      error.paymentState = paymentState;
      throw error;
    }
    await persistVerifiedRewardPayment(order.id, providerOrderNo, payment);
    await forwardPaidNotification(order.id);
    await updateSupabaseOrder(order.id, { status: 'paid' }, 'payment-retry-verification');
    throw new Error('已確認收到付款，請重新整理訂單查看。');
  }
  const terminalStatuses = storefrontRetryTerminal[instruction.payment_method] || [];
  if (!terminalStatuses.includes(bankOrder.PayStatus) || isPaidLike(bankOrder.PayFlag)) {
    throw new Error('正在確認付款狀態，請稍後再試；原訂單會為你保留。');
  }
  return bankOrder.PayStatus;
}

async function checkStorefrontBankAttempt(order, providerOrderNo, method) {
  const { data } = await callOrderApi('OrderQuery', {
    ShopNo:must(process.env.SINOPAC_SHOP_NO, 'SINOPAC_SHOP_NO'), OrderNo:providerOrderNo,
  }, { orderId:order.id, providerOrderNo, source:'query' });
  if (bankQueryFoundNoOrder(data) && (data.ShopNo == null || data.ShopNo === process.env.SINOPAC_SHOP_NO)) return 'missing';
  const bankOrder = requireBankOrder(data, providerOrderNo);
  if (isPaidLike(bankOrder.PayStatus) || isPaidLike(bankOrder.PayFlag)) {
    await settleVerifiedStorefrontPayment(order, providerOrderNo, { paid:true, raw:{ orderQuery:data } });
    return 'received';
  }
  if (storefrontRetryTerminal[method]?.includes(bankOrder.PayStatus)) return 'terminal';
  return resolvePaymentQueryState({ ...order, status:'unpaid', payment_due_at:null }, data) === 'pending' ? 'payable' : 'unavailable';
}

async function storefrontExceptionCandidate(orderNo) {
  const methods = (process.env.STOREFRONT_EXCEPTION_RETRY_METHODS || '').split(',').map(method => method.trim()).filter(Boolean);
  if (!methods.length) return null;
  const candidate = await callSupabaseRpc('storefront_exception_candidate', { p_order_id:orderNo });
  return candidate && methods.includes(candidate.method) ? candidate : null;
}

async function processStorefrontPaymentFollowups() {
  const [checks,refunds] = await Promise.all([
    callSupabaseRpc('claim_storefront_payment_checks', {}), callSupabaseRpc('claim_storefront_refund_checks', {}),
  ]);
  const checked = await Promise.allSettled([...checks.map(async row => {
    let state;
    try {
      const order = await getSupabaseOrderPaymentState(row.order_id);
      state = await checkStorefrontBankAttempt(order, row.provider_order_no, row.payment_method);
    } catch (error) {
      console.error('[storefront payment followup]', error.rpcCode || error.name);
      state = 'unavailable';
    }
    if (state !== 'received') await callSupabaseRpc('finish_storefront_payment_check', {
      p_provider:row.provider_order_no, p_lease:row.check_lease, p_state:state,
    });
  }), ...refunds.map(async row => {
    const { data } = await callOrderApi('OrderQuery', { ShopNo:must(process.env.SINOPAC_SHOP_NO, 'SINOPAC_SHOP_NO'),
      OrderNo:row.provider_order_no });
    const bankOrder = requireBankOrder(data,row.provider_order_no);
    const details = Array.isArray(bankOrder.RefundList) ? bankOrder.RefundList : [];
    const matches = details.filter(refund => refund.RefundNo === row.refund_reference
      && /^\d+$/.test(String(refund.RefundAmount)) && Number(refund.RefundAmount) === Number(row.amount_cents));
    const status = matches.length === 1 ? matches[0].RefundStatus : '';
    const expected = { card:'2C900',apple:'2M900',google:'2M900',atm:'2A900' }[row.payment_method];
    const state = status && status === expected ? 'complete'
      : row.payment_method === 'atm' ? ({ '2A260':'returning','2A290':'failed' }[status] || 'submitted') : 'submitted';
    const observation = state === 'submitted' && row.payment_method === 'atm' && matches.length !== 1
      && ['2A260','2A290'].includes(bankOrder.RefundStatus) ? bankOrder.RefundStatus : null;
    await callSupabaseRpc('finish_storefront_refund_check', {
      p_provider:row.provider_order_no,p_lease:row.check_lease,p_state:state,p_observation:observation,
    });
  })]);

  const notices = await callSupabaseRpc('claim_storefront_payment_notices', {});
  const delivered = await Promise.allSettled(notices.map(async notice => {
    let sent = false;
    try {
      const order = await getSupabaseOrderPaymentState(notice.order_id);
      const lookupCode = order.user_id ? '' : normalizeLookupCode(order.public_lookup_code);
      const storefront = process.env.STOREFRONT_ORIGIN || 'https://ecladotaiwan.com';
      const lookupUrl = order.user_id ? new URL('/account', storefront) : new URL('/order-lookup', storefront);
      if (lookupCode) lookupUrl.searchParams.set('lookup', lookupCode);
      if (order.email) {
        const response = await fetch(must(process.env.STOREFRONT_REVIEW_EMAIL_URL, 'STOREFRONT_REVIEW_EMAIL_URL'), {
          method:'POST', signal:AbortSignal.timeout(12000),
          headers:{ 'Content-Type':'application/json', 'X-ECLADO-Payment-Secret':must(process.env.PAYMENT_NOTIFY_SECRET, 'PAYMENT_NOTIFY_SECRET') },
          body:JSON.stringify({ type:`payment_followup_${notice.kind}`, email:order.email, orderId:order.id,
            lookupCode, lookupUrl:lookupUrl.href, messageKey:`${notice.kind}/${notice.provider_order_no}` }),
        });
        sent = response.ok;
      }
    } catch (error) {
      console.error('[storefront followup notice]', error.rpcCode || error.name);
    }
    await callSupabaseRpc('finish_storefront_payment_notice', {
      p_provider:notice.provider_order_no,p_kind:notice.kind,p_lease:notice.lease,p_sent:sent,
    });
    if (!sent) throw new Error('Followup notice delivery pending');
  }));
  return { checked:checks.length, refunds:refunds.length, notices:notices.length,
    errors:[...checked, ...delivered].filter(result => result.status === 'rejected').length };
}

function requireBankQuerySuccess(response) {
  if (response?.Status !== 'S') throw new Error('Bank payment query was not successful');
  const shopNo = must(process.env.SINOPAC_SHOP_NO, 'SINOPAC_SHOP_NO');
  // Some query records omit ShopNo; the request and verified bank signature
  // already bind the configured merchant. Reject any conflicting returned ID.
  if (response.ShopNo != null && response.ShopNo !== shopNo) throw new Error('Bank payment merchant mismatch');
}

function requireBankOrder(response, providerOrderNo) {
  requireBankQuerySuccess(response);
  const rows = response.OrderList;
  if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.OrderNo !== providerOrderNo) {
    throw new Error('Bank payment order mismatch');
  }
  const order = rows[0];
  if (order.ShopNo != null && order.ShopNo !== process.env.SINOPAC_SHOP_NO) {
    throw new Error('Bank payment merchant mismatch');
  }
  if (order.CurrencyID != null && order.CurrencyID !== 'TWD') throw new Error('Bank payment currency mismatch');
  return order;
}

function requireBankPaymentAmount(payment, order) {
  if (!payment.paid) return;
  const bankOrder = requireBankOrder(payment.raw.orderQuery, payment.orderNo);
  // QPay OrderQuery Amount is integer hundredths (180 TWD -> 18000), matching
  // OrderCreate. Compare with the immutable net bank tender, not gross total.
  const expected = Math.round(Number(order.payment_amount ?? order.total) * 100);
  const amount = bankOrder.Amount;
  if (!['number', 'string'].includes(typeof amount) || !/^\d+$/.test(String(amount))
      || !Number.isSafeInteger(expected) || expected < 1 || Number(amount) !== expected) {
    throw new Error('Bank payment amount mismatch');
  }
}

function requirePaymentOrderHints(sources, providerOrderNo, siteOrderNo) {
  for (const source of sources) {
    for (const key of ['OrderNo', 'orderNo']) {
      const hint = source?.[key];
      if (hint == null || hint === '') continue;
      if (typeof hint !== 'string' || ![providerOrderNo, siteOrderNo].includes(hint.trim())) {
        throw new Error('Payment return order mismatch');
      }
    }
  }
}

async function resolvePaymentStateFromWebhook(body, { requirePayTokenOrder = false } = {}) {
  const payToken = pickFirst(body, ['PayToken', 'payToken', 'TOKEN']);
  const orderNoFromBody = pickFirst(body, ['OrderNo', 'orderNo']);

  let queryOrderNo = typeof orderNoFromBody === 'string' ? orderNoFromBody.trim() : '';
  let orderQuery = null;
  let payQuery = null;

  if (payToken) {
    if (typeof payToken !== 'string') {
      throw new Error('Invalid payment return token');
    }
    payQuery = await queryPayByToken(String(payToken).trim());
    requireBankQuerySuccess(payQuery);
    const tokenOrderNo = payQuery?.TSResultContent?.OrderNo;
    // API success can describe a declined transaction: retain its verified
    // identity for result access, but never substitute a caller-selected order.
    if (typeof tokenOrderNo !== 'string' || !tokenOrderNo.trim()) {
      throw new Error('Payment return order identity is unavailable');
    }
    const tokenShop = payQuery.TSResultContent.ShopNo;
    if (tokenShop != null && tokenShop !== process.env.SINOPAC_SHOP_NO) throw new Error('Bank payment merchant mismatch');
    queryOrderNo = tokenOrderNo.trim();
  } else if (requirePayTokenOrder) {
    throw new Error('Payment return token is required');
  }

  if (!queryOrderNo) throw new Error('Bank payment order identity is unavailable');
  orderQuery = await queryOrderByOrderNo(queryOrderNo);

  const orderInfo = requireBankOrder(orderQuery, queryOrderNo);
  const payResult = payQuery?.TSResultContent || {};
  const payResultStatus = String(payResult.Status || '').trim().toUpperCase();
  const apType = String(payResult.APType || '').trim();
  const payStatus = String(orderInfo.PayStatus || '').trim().toUpperCase();
  const payFlag = String(orderInfo.PayFlag || '').trim().toUpperCase();
  const payType = String(orderInfo.PayType || payResult.PayType || '').trim().toUpperCase();
  const tsNo = String(orderInfo.TSNo || payResult.TSNo || '').trim();
  const description = String(orderInfo.Description || payQuery?.Description || '').trim();

  // 信用卡/行動支付走 OrderPayQuery：APType=PayOut(付款成功)/CaptureOut(已請款) 且交易 Status=S 即視為已付款
  const paidByPayResult = payResultStatus === 'S' && ['PayOut', 'CaptureOut'].includes(apType);
  const paid = isPaidLike(payStatus) || isPaidLike(payFlag) || paidByPayResult;
  const pending = !paid && (isPendingLike(payStatus) || isPendingLike(payFlag));

  return {
    orderNo: queryOrderNo,
    tsNo,
    payType,
    payStatus,
    payFlag,
    description,
    paid,
    pending,
    raw: {
      body,
      orderQuery,
      payQuery,
    },
  };
}

app.use(helmet());
app.set('trust proxy', 'loopback');
const courseStorefrontOrigin = new URL(process.env.COURSE_STOREFRONT_ORIGIN || 'https://ecladotaiwan.com').origin;
app.use(cors({
  origin: [
    courseStorefrontOrigin,
    'https://www.ecladotaiwan.com',
    'https://ecladotaiwan.com',
  ],
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

let courseInvitations = null;
const invitationClients = invitationAuthClients({url:supabaseUrl,key:supabaseServiceKey});
const courseGuestDrafts = process.env.COURSE_INVITATIONS_ENABLED === 'true' && process.env.COURSE_GUEST_DRAFTS_ENABLED === 'true'
 ? createCourseGuestPayments({
  courseCouponsEnabled:process.env.COURSE_COUPONS_ENABLED==='true',
  rpc:callSupabaseRpc,authenticate:getSupabaseAuthUser,rateLimit:enforceSharedRateLimit,
  authAdmin:invitationClients.authAdmin,storefrontOrigin:courseStorefrontOrigin,
  resumeSecret:process.env.COURSE_GUEST_RESUME_SECRET,sendResume:createGuestCourseMailer(),sendAdminAlert:createGuestCourseAdminMailer(),
  paymentPublicOrigin:process.env.PAYMENT_PUBLIC_URL||'https://pay.ecladotaiwan.com',
  onFulfilled:()=>courseInvitations?.dispatchActivation(),
  buildCreateBody,callOrderApi,requireCreatedPayment,formatSinopacDeadline,
  resolvePayment:resolvePaymentStateFromWebhook,requireBankPaymentAmount,
  coursePaymentAbsent:verifiedCoursePaymentAbsent,
 }) : null;
courseGuestDrafts?.mount(app);
courseInvitations = process.env.COURSE_INVITATIONS_ENABLED === 'true' ? createCourseInvitations({
  courseCouponsEnabled:process.env.COURSE_COUPONS_ENABLED==='true',
  rpc:callSupabaseRpc,authenticate:getSupabaseAuthUser,rateLimit:enforceSharedRateLimit,
  ...invitationClients,storefrontOrigin:courseStorefrontOrigin,guestDraftPayments:courseGuestDrafts,
}) : null;
courseInvitations?.mount(app);
if(courseInvitations){
 app.post('/api/courses/invitations/activation/run',async(req,res)=>{
  if(!hasValidCleanupKey(req.headers['x-cleanup-key']))return res.status(401).json({error:'Unauthorized'});
  try{return res.json({result:await courseInvitations.dispatchActivation()});}catch{return res.status(503).json({error:'Activation unavailable'});}
 });
}
if(courseGuestDrafts){
 app.post('/api/courses/invitations/guest-maintenance/run',async(req,res)=>{
  if(!hasValidCleanupKey(req.headers['x-cleanup-key']))return res.status(401).json({error:'Unauthorized'});
  try{return res.json(await courseGuestDrafts.maintenance());}catch{return res.status(503).json({error:'Guest maintenance unavailable'});}
 });
}
async function verifiedCoursePaymentAbsent(provider) {
 const response=await queryOrderByOrderNo(provider);
 return (response.ShopNo==null||response.ShopNo===process.env.SINOPAC_SHOP_NO)
  && ((response.Status==='F'&&/^E2601\b/.test(String(response.Description||'')))
   || (response.Status==='S'&&/^S0001\b/.test(String(response.Description||''))&&Array.isArray(response.OrderList)&&response.OrderList.length===0));
}
mountCoursePaymentRoutes(app, {
  authenticateGuest:courseInvitations?.guest,onCoursePaid:courseInvitations?.dispatchActivation,guestDraftPayments:courseGuestDrafts,
  storefrontOrigin: courseStorefrontOrigin,
  rpc: callSupabaseRpc, authenticate: getSupabaseAuthUser, rateLimit: enforceSharedRateLimit,
  buildCreateBody, callOrderApi, requireCreatedPayment, formatSinopacDeadline,
  resolvePayment: resolvePaymentStateFromWebhook, requireBankPaymentAmount, requirePaymentOrderHints,
  coursePaymentAbsent: verifiedCoursePaymentAbsent,
});

let cvsRoutes;
if (process.env.CVS_PICKUP_TEST_ENABLED === 'true') {
  const paymentPublicUrl = new URL(process.env.PAYMENT_PUBLIC_URL);
  const forbiddenHosts = /(^|\.)ecladotaiwan\.com$|^ilvdvlkdpntwmaijncaz\.supabase\.co$/i;
  const bankHost = new URL(baseUrl).hostname;
  if (process.env.ECLADO_ENV !== 'test' || [paymentPublicUrl, courseStorefrontOrigin, supabaseUrl]
      .some(value => forbiddenHosts.test(new URL(value).hostname.replace(/\.$/, '')))
      || !['localhost', '127.0.0.1', '[::1]', 'apisbx.sinopac.com'].includes(bankHost)) {
    throw new Error('CVS checkout requires explicitly isolated test services');
  }
  const ecpayEnabled = process.env.ECPAY_CVS_TEST_ENABLED === 'true'
    && supabaseUrl === 'https://qqlgqasbmbicnmvnlqbr.supabase.co'
    && process.env.CVS_PRESCO_CALLBACK_URL === supabaseUrl + '/functions/v1/cvs-presco-callback';
  if (ecpayEnabled) {
    const { mountEcpayLogisticsTest } = require('./ecpay-logistics-test.cjs');
    mountEcpayLogisticsTest(app, {
      rpc: (name, body) => callSupabaseRpc(name, body, AbortSignal.timeout(8000)),
      authenticate: getSupabaseAuthUser, callbackBase: process.env.CVS_PRESCO_CALLBACK_URL,
      key: process.env.ECPAY_CVS_TEST_HASH_KEY, iv: process.env.ECPAY_CVS_TEST_HASH_IV,
    });
  }
  cvsRoutes = mountCvsRoutes(app, {
    ecpayEnabled,
    rpc: (name, body) => callSupabaseRpc(name, body, AbortSignal.timeout(8000)),
    authenticate: getSupabaseAuthUser, rateLimit: enforceSharedRateLimit,
    storefrontOrigin: courseStorefrontOrigin, publicOrigin: paymentPublicUrl.href.replace(/\/$/, ''), buildCreateBody, callOrderApi,
    prescoCallbackBase: process.env.CVS_PRESCO_CALLBACK_URL,
    requireCreatedPayment, formatSinopacDeadline,
    requireBankPaymentAmount, queryOrder: queryOrderByOrderNo, requireBankOrder, bankQueryFoundNoOrder,
    validCleanup: hasValidCleanupKey, shopNo: process.env.SINOPAC_SHOP_NO, terminal: storefrontRetryTerminal,
    allowWallets: process.env.CVS_PICKUP_TEST_WALLETS_ENABLED === 'true',
  });
}

app.get('/health', (req, res) => {
  res.json({
    ok: true,
    service: 'eclado-payment-api',
    time: new Date().toISOString(),
  });
});

mountAssistedRoutes(app, {
  rpc:callSupabaseRpc, getOrder:getSupabaseOrderPaymentState,
  getInstruction:getOptionalOrderPaymentInstruction, paymentRequest:method => method === 'atm' ? {payType:'A'} : paymentRequestFromStoredMethod(method),
  buildCreate:buildAuthoritativeCreateBody,
  callBank:async (service, inner, context) => {
    const result = await callOrderApi(service, inner, context);
    if (!getSinopacPaymentError(result.data)) requireCreatedPayment(result.data, inner);
    return result;
  },
  gatewayError:getSinopacPaymentError,
  saveInstruction:saveOrderPaymentInstruction, saveAttempt:saveOrderPaymentAttempt,
  sendEmail:sendGuestOrderCreatedEmail, rateLimit:enforceSharedRateLimit,
  publicInstruction:toPublicGuestPaymentInstruction, resultToken:createPaymentResultAccessToken,
  presentationState:paymentPresentationState,
});

function buildPaymentResultUrl(orderNo, result = 'pending', resultAccessToken = '') {
  const siteUrl = new URL('https://ecladotaiwan.com/payment-result');
  if (orderNo) siteUrl.searchParams.set('orderNo', String(orderNo));
  siteUrl.searchParams.set('result', ['paid', 'failed'].includes(result) ? result : 'pending');
  if (resultAccessToken) siteUrl.hash = new URLSearchParams({ resultToken: String(resultAccessToken) }).toString();
  return siteUrl.toString();
}

async function redirectPaymentReturn(req, res) {
  res.set('Cache-Control', 'no-store');
  const orderNo = req.query.orderNo || req.body?.OrderNo || req.body?.orderNo;
  const input = { ...req.query, ...req.body };
  const payToken = pickFirst(input, ['PayToken', 'payToken', 'TOKEN']);
  let resolvedOrderNo = String(orderNo || '').trim();
  let result = 'pending';
  let resultAccessToken = '';

  if (cvsRoutes && req.query.shipping === '1') {
    try {
      const payment = await resolvePaymentStateFromWebhook(input, { requirePayTokenOrder: true });
      if (!cvsRoutes.matches(payment.orderNo)) throw new Error('Shipping payment identity mismatch');
      requirePaymentOrderHints([req.query, req.body], payment.orderNo, payment.orderNo);
      return cvsRoutes.redirect(res, await cvsRoutes.reconcile(payment));
    } catch {
      return cvsRoutes.redirect(res, 'pending');
    }
  }

  // 信用卡(含行動支付)的付款結果是經由 ReturnURL 同步回拋，
  // 這裡用 PayToken 向豐收款確認付款結果後更新訂單，再導回前台。
  if (payToken) {
    try {
      const payment = await resolvePaymentStateFromWebhook(input, { requirePayTokenOrder: true });
      const providerOrderNo = payment.orderNo;
      // Resolve only the bank-derived provider identity. Caller hints must never
      // supply the fallback identity or skip the trusted retry-attempt mapping.
      const siteOrderNo = await resolveSiteOrderNo(providerOrderNo);
      if (!siteOrderNo) throw new Error('Payment return order mapping is unavailable');
      requirePaymentOrderHints([req.query, req.body], providerOrderNo, siteOrderNo);
      resolvedOrderNo = siteOrderNo;
      const order = payment.paid ? await getSupabaseOrderPaymentState(siteOrderNo) : null;
      if (payment.paid) requireBankPaymentAmount(payment, order);
      resultAccessToken = resolvedOrderNo ? createPaymentResultAccessToken(resolvedOrderNo) : '';
      if (resolvedOrderNo) recordResolvedPaymentDiagnostics(payment, resolvedOrderNo, providerOrderNo, 'return');
      if (order?.order_source === 'online') {
        result = 'settling';
        result = storefrontReceiptPresentation(await settleVerifiedStorefrontPayment(order, providerOrderNo, payment));
        return res.redirect(303, buildPaymentResultUrl(resolvedOrderNo, result, resultAccessToken));
      }
      if(resolvedOrderNo)await persistVerifiedRewardPayment(resolvedOrderNo,providerOrderNo,payment);
      if (resolvedOrderNo && payment.paid) {
        // 先轉發給 Vercel（此時訂單尚未標記 paid）→ Vercel 標記已付款並寄 LINE／Email，
        // 再由 Vultr 補寫一次作為保險（Vercel 失敗時仍會標記）。
        await forwardPaidNotification(resolvedOrderNo);
        try {
          await updateSupabaseOrder(resolvedOrderNo, { status: 'paid' }, 'payment-return');
        } catch (e) {
          console.error('[return] supabase fallback failed', e.message);
        }
        console.log(`[return] order ${resolvedOrderNo} confirmed paid`);
        result = 'paid';
      } else {
        console.warn(`[return] order ${resolvedOrderNo || '?'} not marked paid (payStatus=${payment.payStatus}, payFlag=${payment.payFlag})`);
        result = payment.pending ? 'pending' : 'failed';
      }
      if (resolvedOrderNo) {
        try {
          const paymentState = getWebhookPaymentState(payment);
          await updatePaymentInstructionState(resolvedOrderNo, paymentState, payment, providerOrderNo);
          await updatePaymentAttemptState(providerOrderNo, paymentState, payment);
        } catch (stateError) {
          console.error('[return] payment state save failed', stateError.message);
        }
      }
    } catch (error) {
      console.error('[return] payment confirm failed', error);
    }
  }

  res.redirect(303, buildPaymentResultUrl(resolvedOrderNo, result, resultAccessToken));
}

app.get('/return', redirectPaymentReturn);
app.post('/return', redirectPaymentReturn);

app.post('/api/sinopac/create-payment', async (req, res) => {
  const orderNo = String(req.body?.orderNo || '').trim();
  const paymentToken = String(req.body?.paymentToken || '').trim();
  const checkoutTrace = createPaymentTrace(req.body?.checkoutTrace, orderNo, { url: supabaseUrl, key: supabaseServiceKey });
  let claimed = false;
  let gatewaySucceeded = false;
  let bankStarted = false;
  let storefrontAttempt = null;
  try {
    if (!await enforceSharedRateLimit(req, res, 'payment:create', 20)) return;
    checkoutTrace.record('payment_api_received');
    void checkoutTrace.flush();
    const inner = await buildAuthoritativeCreateBody(req.body || {}, async (order, method) => {
      if (cvsRoutes && process.env.VERCEL_ENV === 'preview' && order.fulfillment_method === 'cvs_pickup'
        && !['atm','card'].includes(method)) throw new Error('超商取貨測試請選擇信用卡或 ATM。');
      const replacement = req.body?.replacement;
      if (replacement) {
        const originalOrderNo = String(replacement.originalOrderNo || '');
        const provider = String(replacement.provider || '');
        if (!verifyGuestAccessToken(String(replacement.token || ''), `replacement:${originalOrderNo}:${provider}`)) {
          throw new Error('付款承接授權已到期，請回原訂單查看核對進度。');
        }
        await authorizePaymentAccess(order.id,paymentToken);
        const original = await getSupabaseOrderPaymentState(originalOrderNo);
        if (await checkStorefrontBankAttempt(original,provider,method) !== 'missing') {
          throw new Error('原付款單狀態已更新，請回原訂單查看核對進度。');
        }
        await callSupabaseRpc('link_storefront_payment_replacement', {
          p_order_id:originalOrderNo,p_replacement:order.id,p_provider:provider,p_method:method,
        });
      }
      const claim = await callSupabaseRpc('claim_storefront_payment_attempt', {
        p_order_id:orderNo, p_payment_token:paymentToken, p_method:method,
      });
      if (!claim?.id || !Number.isInteger(claim.attempt_no)) throw new Error('Payment claim is incomplete');
      storefrontAttempt = { order, input:{ ...req.body, attemptNo:claim.attempt_no,
        payType:req.body?.payType || 'A', providerOrderNo:claim.provider_order_no || orderNo } };
      return claim;
    });
    claimed = true;
    const pendingOrder = storefrontAttempt?.order || await getSupabaseOrderPaymentState(orderNo);
    const pendingInput = { ...req.body, payType:inner.PayType, providerOrderNo: inner.OrderNo,
      linkExpiresAt: ['C', 'M', 'P'].includes(inner.PayType)
        ? new Date(Date.now() + Number(inner.CardParam?.ExpMinutes || inner.MobileParam?.ExpMinutes || 10) * 60000).toISOString() : null };
    if (storefrontAttempt) {
      pendingInput.attemptNo = storefrontAttempt.input.attemptNo;
      storefrontAttempt.input = pendingInput;
    } else {
      await saveOrderPaymentInstruction(pendingOrder, pendingInput, {}, 'initiated');
      await saveOrderPaymentAttempt(pendingOrder, pendingInput, {}, 'initiated');
    }
    checkoutTrace.record('payment_claimed');
    checkoutTrace.record('gateway_requested');
    void checkoutTrace.flush();
    bankStarted = true;
    const result = await callOrderApi('OrderCreate', inner, { orderId:orderNo, providerOrderNo:inner.OrderNo, source:'create' });
    if (isAmbiguousGatewayFailure(result.data)) throw new Error('正在確認付款狀態，請稍後查看原訂單。');
    const sinopacError = getSinopacPaymentError(result.data);
    if (sinopacError && result.data?.Status !== 'F') throw new Error('正在確認付款資訊，請稍後查看原訂單。');
    if (sinopacError) {
      checkoutTrace.record('gateway_rejected', { code: /^E\d{4}/.exec(String(result.data?.Description || ''))?.[0] });
      if (storefrontAttempt) return res.status(400).json({
        ok:false, ...await storefrontPaymentError(pendingOrder, pendingInput, result.data),
      });
      await callSupabaseRpc('complete_order_payment_claim', {
        p_order_id: orderNo,
        p_payment_token: paymentToken,
        p_success: false,
      });
      claimed = false;
      await persistVerifiedRewardPayment(orderNo,inner.OrderNo,{raw:{orderQuery:{OrderList:[{OrderNo:inner.OrderNo,PayStatus:'F'}]}}});
      await saveOrderPaymentInstruction(pendingOrder, pendingInput, result.data, 'failed');
      await saveOrderPaymentAttempt(pendingOrder, pendingInput, result.data, 'failed');
      return res.status(400).json({ ok: false, error: '付款暫時無法完成，請稍後再試，或聯繫客服協助。' });
    }
    requireCreatedPayment(result.data, inner);
    const customerResponse = storefrontAttempt ? storefrontPaymentResponse(result.data, inner.PayType) : result.data;
    gatewaySucceeded = true;
    checkoutTrace.record('gateway_succeeded');
    if (storefrontAttempt) await writeStorefrontPaymentAttempt(pendingOrder, pendingInput, customerResponse, 'released');
    else await callSupabaseRpc('complete_order_payment_claim', {
      p_order_id: orderNo,
      p_payment_token: paymentToken,
      p_success: true,
    });
    claimed = false;
    let order = null;
    let recoveryStored = false;
    let orderEmailSent = false;
    try {
      order = await getSupabaseOrderPaymentState(orderNo);
      const paymentInput = {
        ...pendingInput,
        providerOrderNo: inner.OrderNo,
        attemptNo: Number(req.body?.attemptNo) || 1,
      };
      if (!storefrontAttempt) {
        await saveOrderPaymentInstruction(order, paymentInput, result.data);
        await saveOrderPaymentAttempt(order, paymentInput, result.data);
      }
      checkoutTrace.record('payment_saved');
      recoveryStored = true;
      const emailResult = await sendGuestOrderCreatedEmail(order);
      orderEmailSent = emailResult.sent === true;
    } catch (lookupError) {
      checkoutTrace.record('payment_api_error', lookupError);
      console.error('[create-payment] payment recovery save failed', lookupError.message);
    }
    checkoutTrace.record('payment_response_ready');
    res.json({
      ok: true,
      request: inner,
      response: customerResponse,
      order: toPublicOrderPaymentState(order),
      recoveryStored: storefrontAttempt ? true : recoveryStored,
      guestLookupCode: order && !order.user_id ? normalizeLookupCode(order.public_lookup_code) : '',
      orderEmailSent,
      linkExpiresAt: pendingInput.linkExpiresAt,
      ...(storefrontAttempt ? { attemptNo: pendingInput.attemptNo } : {}),
    });
  } catch (error) {
    checkoutTrace.record('payment_api_error', error);
    if (storefrontAttempt && bankStarted) return res.status(400).json({
      ok: false, ...await storefrontPaymentError(storefrontAttempt.order, storefrontAttempt.input),
    });
    if (claimed && !gatewaySucceeded && !bankStarted) {
      try {
        await callSupabaseRpc('complete_order_payment_claim', {
          p_order_id: orderNo,
          p_payment_token: paymentToken,
          p_success: false,
        });
      } catch (releaseError) {
        console.error('[create-payment] claim release failed', releaseError.message);
      }
    }
    if (!bankStarted && orderNo && paymentToken) {
      try {
        await authorizePaymentAccess(orderNo, paymentToken);
        const instruction = await getOptionalOrderPaymentInstruction(orderNo);
        if (instruction?.delivery_state) return res.status(409).json({
          ok:false, code:'PAYMENT_CONFIRMING', attemptNo:instruction.attempt_no,
          error:'正在確認付款資訊，請稍後查看原訂單。',
        });
      } catch { /* An unavailable lookup cannot grant a new payment attempt. */ }
    }
    res.status(400).json({ ok: false, error: bankStarted ? '正在確認付款狀態，請稍後查看原訂單。' : customerPaymentError(error) });
  } finally {
    void checkoutTrace.flush();
  }
});

app.post('/api/sinopac/retry-payment', async (req, res) => {
  const orderNo = String(req.body?.orderNo || '').trim();
  let retry = null;
  let claimed = false;
  let gatewaySucceeded = false;
  let bankStarted = false;
  let storefrontAttempt = null;
  try {
    if (!await enforceSharedRateLimit(req, res, 'payment:retry', 10)) return;
    if (!orderNo) throw new Error('orderNo is required');
    const assistedLinkToken = String(req.body?.assistedLinkToken || '').trim();
    let order;
    if (assistedLinkToken) {
      const assisted = await callSupabaseRpc('authorize_assisted_link', { p_order_id: orderNo, p_link_token: assistedLinkToken });
      if (!assisted?.payment_token) throw new Error('Invalid assisted payment authorization');
      order = await getSupabaseOrderPaymentState(orderNo);
    } else {
      order = await authorizePaymentRequest(req, orderNo, String(req.body?.paymentToken || '').trim());
    }
    const instruction = await getOrderPaymentInstruction(orderNo);
    const expectedAttempt = req.body?.attemptNo;
    const undelivered = storefrontRetryAvailable(instruction);
    const exceptional = req.body?.exceptionConsent === true;
    if ((expectedAttempt != null || undelivered || exceptional) && expectedAttempt !== instruction.attempt_no) {
      return res.status(409).json({ ok:false, code:'PAYMENT_ATTEMPT_CHANGED', error:'付款資訊已更新，請重新讀取原訂單。' });
    }
    const methodInput = paymentRequestFromStoredMethod(instruction.payment_method);
    const deadline = formatSinopacDeadline(order.payment_due_at);
    buildCreateBody({ ...methodInput, orderNo: instruction.provider_order_no || orderNo,
      amount: Number(order.payment_amount), expireDate: deadline?.expireDate, expireTime: deadline?.expireTime });
    if (exceptional) {
      const candidate = await storefrontExceptionCandidate(orderNo);
      if (!candidate || candidate.replacementRequired || candidate.provider !== instruction.provider_order_no) {
        throw new Error('目前無法例外續付，請查看訂單核對進度。');
      }
      const bankState = await checkStorefrontBankAttempt(order,candidate.provider,candidate.method);
      if (bankState === 'received') return res.status(409).json({ ok:false,code:'PAYMENT_RECEIPT_CONFIRMED',
        paymentState:'settling',error:'銀行已確認付款，請查看原訂單。' });
      if (bankState !== 'missing') throw new Error('銀行付款狀態已更新，請重新查看原訂單。');
      retry = await callSupabaseRpc('begin_storefront_exception_retry', {
        p_order_id:orderNo,p_provider:candidate.provider,p_method:candidate.method,
      });
    } else {
      const retryBlockReason = getPaymentRetryBlockReason(order, instruction);
      if (retryBlockReason) throw new Error(retryBlockReason);
      const bankPayStatus = undelivered ? 'NOT_DELIVERED' : await verifyPaymentForRetry(order,instruction);
      retry = await beginSupabasePaymentRetry(orderNo, instruction.provider_order_no || orderNo, bankPayStatus, order.order_source === 'online');
    }
    const publicUrl = process.env.PAYMENT_PUBLIC_URL || 'https://pay.ecladotaiwan.com';
    const retryInput = {
      orderNo,
      paymentToken: retry.payment_token,
      providerOrderNo: retry.provider_order_no,
      attemptNo: retry.attempt_no,
      ...methodInput,
      returnUrl: `${publicUrl}/return?orderNo=${encodeURIComponent(orderNo)}`,
      qrCodeStatus: 'Y',
      Param1: orderNo,
      linkExpiresAt: new Date(Date.now() + 10 * 60000).toISOString(),
    };
    const inner = await buildAuthoritativeCreateBody(retryInput);
    retryInput.expMinutes = inner.CardParam?.ExpMinutes || inner.MobileParam?.ExpMinutes || 10;
    retryInput.linkExpiresAt = methodInput.payType === 'A' ? null : new Date(Date.now() + retryInput.expMinutes * 60000).toISOString();
    claimed = true;
    if (order.order_source === 'online') {
      await writeStorefrontPaymentAttempt(order, retryInput, {}, 'preparing');
      storefrontAttempt = { order, input: retryInput };
    }
    bankStarted = true;
    const result = await callOrderApi('OrderCreate', inner, { orderId:orderNo, providerOrderNo:inner.OrderNo, source:'retry' });
    if (isAmbiguousGatewayFailure(result.data)) {
      throw new Error('銀行付款結果待確認；原訂單保留，請勿取消重建或重複開單。');
    }
    const sinopacError = getSinopacPaymentError(result.data);
    if (sinopacError && result.data?.Status !== 'F') throw new Error('正在確認付款資訊，請稍後查看原訂單。');
    if (sinopacError) {
      if (storefrontAttempt) return res.status(400).json({
        ok:false, ...await storefrontPaymentError(order, retryInput, result.data),
      });
      await callSupabaseRpc('complete_order_payment_claim', {
        p_order_id: orderNo,
        p_payment_token: retry.payment_token,
        p_success: false,
      });
      claimed = false;
      await persistVerifiedRewardPayment(orderNo,retry.provider_order_no,{raw:{orderQuery:{OrderList:[{OrderNo:retry.provider_order_no,PayStatus:'F'}]}}});
      await saveOrderPaymentAttempt(order, retryInput, result.data, 'failed').catch(() => null);
      await updatePaymentInstructionState(orderNo, 'failed', {payStatus:'F'}, retry.provider_order_no);
      return res.status(400).json({ ok: false, error: '付款暫時無法完成，請稍後再試，或聯繫客服協助。' });
    }
    requireCreatedPayment(result.data, inner);
    const customerResponse = storefrontAttempt ? storefrontPaymentResponse(result.data, inner.PayType) : result.data;
    gatewaySucceeded = true;
    if (storefrontAttempt) await writeStorefrontPaymentAttempt(order, retryInput, customerResponse, 'released');
    else await callSupabaseRpc('complete_order_payment_claim', {
      p_order_id: orderNo,
      p_payment_token: retry.payment_token,
      p_success: true,
    });
    claimed = false;
    if (!storefrontAttempt) {
      await saveOrderPaymentInstruction(order, retryInput, result.data);
      await saveOrderPaymentAttempt(order, retryInput, result.data);
    }
    const paymentLink = extractServerPaymentLink(customerResponse);
    if (!paymentLink) throw new Error('Payment gateway did not return a payment URL');
    let guestRecovery = {};
    if (storefrontAttempt && !order.user_id) {
      let orderEmailSent = Boolean(instruction.order_email_sent_at);
      if (undelivered && !orderEmailSent) {
        try {
          orderEmailSent = (await sendGuestOrderCreatedEmail(order)).sent === true;
        } catch (emailError) {
          console.error('[retry-payment] order email failed', emailError.message);
        }
      }
      guestRecovery = { guestLookupCode:normalizeLookupCode(order.public_lookup_code), orderEmailSent };
    }
    res.json({
      ok: true,
      order: toPublicOrderPaymentState(order),
      response: customerResponse,
      paymentLink,
      resultAccessToken: createPaymentResultAccessToken(orderNo),
      ...(!assistedLinkToken && (order.user_id ? { accessType: 'member' } : {
        accessType: 'guest', guestAccessToken: createGuestAccessToken(orderNo),
      })),
      attemptNo: retry.attempt_no,
      linkExpiresAt: retryInput.linkExpiresAt,
      ...guestRecovery,
    });
  } catch (error) {
    if (storefrontAttempt && bankStarted) return res.status(400).json({
      ok: false, ...await storefrontPaymentError(storefrontAttempt.order, storefrontAttempt.input),
    });
    if (error.paymentState) return res.status(409).json({ ok:false, code:'PAYMENT_RECEIPT_CONFIRMED',
      paymentState:error.paymentState, error:error.message });
    if (claimed && retry?.payment_token && !gatewaySucceeded && !bankStarted) {
      try {
        await callSupabaseRpc('complete_order_payment_claim', {
          p_order_id: orderNo,
          p_payment_token: retry.payment_token,
          p_success: false,
        });
      } catch (releaseError) {
        console.error('[retry-payment] claim release failed', releaseError.message);
      }
    }
    if (error.rpcCode === '55000' || error.rpcCode === '55P03') {
      return res.status(409).json({ ok:false, code:'PAYMENT_ATTEMPT_CHANGED', error:'付款資訊已更新，請重新讀取原訂單。' });
    }
    res.status(400).json({ ok: false, error: bankStarted ? '正在確認付款狀態，請稍後查看原訂單。' : customerPaymentError(error) });
  }
});

app.post('/api/sinopac/query-payment', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    if (!await enforceSharedRateLimit(req, res, 'payment:query', 60)) return;
    const orderNo = String(req.body?.orderNo || '').trim();
    const paymentToken = String(req.body?.paymentToken || '').trim();
    if (!orderNo) throw new Error('orderNo is required');
    const resultAccessToken = String(req.body?.resultAccessToken || '');
    if (resultAccessToken && !paymentToken && !req.body?.guestAccessToken) {
      if (!verifyPaymentResultAccessToken(resultAccessToken, orderNo)) {
        throw new Error('Payment result access has expired');
      }
      const order = await getSupabaseOrderPaymentState(orderNo);
      const stored = resolveStoredTerminalPaymentState(order);
      const instruction = stored === 'paid' ? null : await getOptionalOrderPaymentInstruction(orderNo);
      const paymentState = stored !== 'paid' && order.order_source === 'online' && instruction?.payment_state === 'paid'
        ? 'settling' : paymentPresentationState(order, instruction);
      return res.json({ ok: true, order: {
        id: order.id, status: order.status, payment_amount: Number(order.payment_amount ?? order.total) || 0,
      }, paymentState });
    }
    const order = await authorizePaymentRequest(req, orderNo, paymentToken);
    const storedState = resolveStoredTerminalPaymentState(order);
    const softTerminal = order.order_source === 'online' && storedState && storedState !== 'paid';
    if (storedState && !softTerminal) {
      return res.json({
        ok: true,
        request: null,
        response: {},
        order: toPublicOrderPaymentState(order),
        paymentState: storedState,
      });
    }
    const instruction = await getOptionalOrderPaymentInstruction(orderNo);
    if (order.order_source === 'online' && instruction?.payment_state === 'paid') {
      try {
        const settlement = await retryStoredStorefrontReceipts(orderNo);
        if (settlement) return res.json({ ok:true, response:{},
          order:toPublicOrderPaymentState({ ...order, status:settlement.order_status || order.status }),
          paymentState:storefrontReceiptPresentation(settlement) });
      } catch (error) {
        console.error('[query-payment] stored receipt retry failed', error.rpcCode || error.name);
        return res.json({ ok:true, response:{}, order:toPublicOrderPaymentState(order), paymentState:'settling' });
      }
    }
    if (storedState && (!instruction || instruction.payment_state === 'paid' || req.body?.resume === true)) {
      return res.json({ ok:true, response:{}, order:toPublicOrderPaymentState(order),
        paymentState:instruction?.payment_state === 'paid' ? 'payment_review' : storedState });
    }
    if (instruction?.delivery_state && instruction.delivery_state !== 'released') {
      const paymentState = paymentPresentationState(order, instruction);
      // The storefront can safely replace a fenced unissued attempt without
      // treating an empty OrderQuery as proof that the bank never created it.
      return res.json({ ok:true, response:{}, order:toPublicOrderPaymentState(order), paymentState,
        instruction:toPublicGuestPaymentInstruction(instruction, paymentState),
        guestLookupCode:paymentToken && !order.user_id ? normalizeLookupCode(order.public_lookup_code) : '' });
    }
    const providerOrderNo = instruction?.provider_order_no || orderNo;
    const saved = toPublicGuestPaymentInstruction(instruction, paymentPresentationState(order, instruction));
    if (order.order_source === 'online' && req.body?.resume === true && (saved?.payment_url || saved?.atm_account)) {
      return res.json({ ok:true, response:{}, order:toPublicOrderPaymentState(order), paymentState:'pending',
        instruction:saved, linkExpiresAt:paymentLinkExpiresAt(instruction),
        guestLookupCode:paymentToken && !order.user_id ? normalizeLookupCode(order.public_lookup_code) : '' });
    }
    const inner = buildQueryBody({ ...(req.body || {}), orderNo: providerOrderNo });
    const result = await callOrderApi('OrderQuery', inner, { orderId:orderNo, providerOrderNo, source:'query' });
    if (order.order_source === 'online' && legacyStorefrontCreateWasRejected(instruction)
      && bankQueryFoundNoOrder(result.data)
      && (result.data.ShopNo == null || result.data.ShopNo === process.env.SINOPAC_SHOP_NO)) {
      return res.json({ ok:true, response:{}, order:toPublicOrderPaymentState(order), paymentState:'retry_available',
        instruction:{ ...toPublicGuestPaymentInstruction(instruction,'retry_available'), attempt_no:instruction.attempt_no },
        guestLookupCode:paymentToken && !order.user_id ? normalizeLookupCode(order.public_lookup_code) : '' });
    }
    if (order.order_source === 'online' && bankQueryFoundNoOrder(result.data)
      && (result.data.ShopNo == null || result.data.ShopNo === process.env.SINOPAC_SHOP_NO)) {
      return res.json({ ok:true, response:{}, order:toPublicOrderPaymentState(order),
        paymentState:instruction?.payment_state === 'paid' ? 'settling' : (storedState || 'payment_unverified') });
    }
    requireBankOrder(result.data, providerOrderNo);
    const bankState = resolvePaymentQueryState(order, result.data);
    const paymentState = bankState === 'pending' && instruction?.payment_state === 'initiated'
      ? 'initiated' : bankState;
    requireBankPaymentAmount({ paid: paymentState === 'paid', orderNo: providerOrderNo, raw: { orderQuery: result.data } }, order);
    if (order.order_source === 'online' && paymentState === 'paid') {
      try {
        const settlement = await settleVerifiedStorefrontPayment(order, providerOrderNo,
          { paid:true, raw:{ orderQuery:result.data } });
        return res.json({ ok:true, response:{}, order:toPublicOrderPaymentState({ ...order, status:settlement.order_status }),
          paymentState:storefrontReceiptPresentation(settlement) });
      } catch (error) {
        console.error('[query-payment] verified receipt settlement unavailable', error.rpcCode || error.name);
        return res.json({ ok:true, response:{}, order:toPublicOrderPaymentState(order), paymentState:'settling' });
      }
    }
    if (order.order_source === 'online' && instruction?.payment_state === 'paid') {
      return res.json({ ok:true, response:{}, order:toPublicOrderPaymentState(order), paymentState:'settling' });
    }
    await persistVerifiedRewardPayment(orderNo,providerOrderNo,{raw:{orderQuery:result.data}});
    try {
      const paymentDetails = {
        payStatus: result.data?.OrderList?.[0]?.PayStatus,
        payFlag: result.data?.OrderList?.[0]?.PayFlag,
        description: result.data?.OrderList?.[0]?.Description,
      };
      await updatePaymentInstructionState(orderNo, paymentState, paymentDetails, providerOrderNo);
      await updatePaymentAttemptState(providerOrderNo, paymentState, paymentDetails);
    } catch (stateError) {
      console.error('[query-payment] payment state save failed', stateError.message);
    }
    const presentationState = paymentState === 'pending' && paymentPresentationState(order, instruction) === 'link_expired'
      ? 'link_expired' : paymentState;
    const response = order.order_source === 'online' || instruction?.delivery_state
      ? { Status:result.data.Status, OrderList:[{ PayStatus:result.data.OrderList[0].PayStatus, PayFlag:result.data.OrderList[0].PayFlag }] }
      : result.data;
    res.json({ ok: true, request: inner, response, order: toPublicOrderPaymentState(order),
      instruction: toPublicGuestPaymentInstruction(instruction, presentationState),
      guestLookupCode: paymentToken && !order.user_id ? normalizeLookupCode(order.public_lookup_code) : '',
      paymentState: presentationState,
      linkExpiresAt: paymentLinkExpiresAt(instruction) });
  } catch (error) {
    const message = String(error?.message || '付款查詢失敗');
    const orderNotFound = message.startsWith('Order not found:');
    const invalidPaymentAccess = message === 'Invalid payment authorization';
    res.status(orderNotFound ? 404 : invalidPaymentAccess ? 403 : 400).json({
      ok: false,
      code: orderNotFound ? 'ORDER_NOT_FOUND' : invalidPaymentAccess ? 'PAYMENT_ACCESS_INVALID' : 'PAYMENT_QUERY_FAILED',
      error: message,
    });
  }
});

app.post('/api/orders/member-payment-summaries', async (req, res) => {
  try {
    const summaries = await getMemberOrderPaymentSummaries(req);
    res.json({ ok:true, summaries });
  } catch (error) {
    res.status(400).json({ ok:false, error:error.message });
  }
});

app.post('/api/orders/payment-instructions', async (req, res) => {
  try {
    const orderNo = String(req.body?.orderNo || '').trim();
    if (!orderNo) throw new Error('orderNo is required');
    const order = await authorizeMemberOrderAccess(req, orderNo);
    const instruction = await getOrderPaymentInstruction(orderNo);
    const paymentState = paymentPresentationState(order, instruction);
    res.json({
      ok: true,
      order: toPublicOrderPaymentState(order),
      instruction: instruction.delivery_state ? toPublicGuestPaymentInstruction(instruction, paymentState) : instruction,
      paymentState,
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: error.message });
  }
});

app.post('/api/orders/guest-lookup', async (req, res) => {
  try {
    if (!await enforceSharedRateLimit(req, res, 'order:guest-lookup', 5)) return;
    const lookupCode = normalizeLookupCode(req.body?.lookupCode);
    const phone = normalizePhone(req.body?.phone);
    if (!lookupCode || phone.length < 9) throw new Error('Invalid guest lookup');
    const order = await getSupabaseGuestOrderByLookup(lookupCode);
    if (!order || order.user_id || !safeStringEqual(normalizePhone(order.phone), phone)) {
      throw new Error('Invalid guest lookup');
    }
    const instruction = await getOptionalOrderPaymentInstruction(order.id);
    const paymentState = paymentPresentationState(order, instruction);
    res.json({
      ok: true,
      order: { ...toPublicOrderPaymentState(order), ...(cvsRoutes && order.fulfillment_method === 'cvs_pickup'
        ? { cvs_shipment: await callSupabaseRpc('cvs_public_shipment', { p_order_id: order.id }) } : {}) },
      instruction: toPublicGuestPaymentInstruction(instruction, paymentState),
      paymentState,
      guestAccessToken: createGuestAccessToken(order.id),
    });
  } catch (error) {
    res.status(400).json({ ok: false, error: '查詢資料不正確，請確認查詢碼與手機號碼。' });
  }
});

app.post('/api/orders/guest-details', async (req, res) => {
  try {
    const orderNo = String(req.body?.orderNo || '').trim();
    const guestAccessToken = String(req.body?.guestAccessToken || '').trim();
    if (!orderNo || !verifyGuestAccessToken(guestAccessToken, orderNo)) {
      throw new Error('Guest order access has expired');
    }
    const order = await getSupabaseOrderPaymentState(orderNo);
    if (order.user_id) throw new Error('Guest access is not valid for member orders');
    const instruction = await getOptionalOrderPaymentInstruction(order.id);
    const paymentState = paymentPresentationState(order, instruction);
    res.json({
      ok: true,
      order: { ...toPublicOrderPaymentState(order), ...(cvsRoutes && order.fulfillment_method === 'cvs_pickup'
        ? { cvs_shipment: await callSupabaseRpc('cvs_public_shipment', { p_order_id: order.id }) } : {}) },
      instruction: toPublicGuestPaymentInstruction(instruction, paymentState),
      paymentState,
      guestAccessToken,
    });
  } catch (error) {
    res.status(401).json({ ok: false, error: '訪客訂單查詢授權已過期，請重新輸入查詢碼與手機號碼。' });
  }
});

app.post('/api/orders/payment-review', async (req, res) => {
  try {
    if (!await enforceSharedRateLimit(req, res, 'payment:review', 30)) return;
    const orderNo = String(req.body?.orderNo || '').trim();
    if (!orderNo) return res.status(400).json({ ok:false, error:'請提供原訂單編號。' });
    const order = await authorizePaymentRequest(req, orderNo, String(req.body?.paymentToken || '').trim());
    const report = req.body?.report ?? null;
    if (report !== null && !['unpaid','charged','unsure'].includes(report)) {
      return res.status(400).json({ ok:false, error:'請選擇目前的付款情況。' });
    }
    const review = await callSupabaseRpc('storefront_payment_review', { p_order_id:order.id,p_report:report });
    const candidate = review?.reviewDue && review.reported === 'unpaid' ? await storefrontExceptionCandidate(orderNo) : null;
    if (review) {
      review.canException = Boolean(candidate && !candidate.replacementRequired);
      review.canReplaceOrder = Boolean(candidate?.replacementRequired);
      if (req.body?.replacementConsent === true && candidate?.replacementRequired) {
        const state = await checkStorefrontBankAttempt(order,candidate.provider,candidate.method);
        if (state !== 'missing') return res.status(409).json({ ok:false,error:'銀行付款狀態已更新，請重新查看原訂單。' });
        const token = createGuestAccessToken(`replacement:${orderNo}:${candidate.provider}`);
        const checkoutSecret = crypto.createHmac('sha256',must(process.env.GUEST_LOOKUP_SECRET,'GUEST_LOOKUP_SECRET'))
          .update(`replacement-checkout:${order.id}:${candidate.provider}`).digest('hex');
        const checkoutKey = checkoutSecret.slice(32).replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5');
        return res.json({ ok:true, review, replacement:{ originalOrderNo:orderNo,provider:candidate.provider,token,
          method:candidate.method,items:order.items,owner:order.user_id || 'guest',checkoutKey,checkoutSecret } });
      }
    }
    return res.json({ ok:true, review });
  } catch (error) {
    console.error('[storefront payment review]', error.rpcCode || error.name);
    return res.status(400).json({ ok:false, error:'暫時無法取得付款核對資訊，請從原訂單再試。' });
  }
});

app.post('/api/orders/review-payment-followups', async (req, res) => {
  if (!hasValidCleanupKey(req.get('X-Cleanup-Key'))) return res.status(401).json({ ok:false, error:'Unauthorized' });
  try {
    return res.json({ ok:true, ...await processStorefrontPaymentFollowups() });
  } catch (error) {
    console.error('[storefront payment followups]', error.rpcCode || error.name);
    return res.status(500).json({ ok:false, error:'Payment followups are unavailable' });
  }
});

app.post('/api/orders/expire-overdue', async (req, res) => {
  try {
    if (!process.env.ORDER_CLEANUP_KEY) {
      return res.status(500).json({ ok: false, error: 'Server cleanup authorization is not configured' });
    }
    if (!hasValidCleanupKey(req.get('X-Cleanup-Key'))) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }

    const result = await expireOverdueOrders();
    console.log(`[orders expire] cancelled ${result.expired.length} overdue orders`);
    res.json({ ok: true, ...result });
  } catch (error) {
    console.error('[orders expire] failed', error);
    res.status(500).json({ ok: false, error: error.message });
  }
});

app.post('/api/orders/retry-payment-notifications', async (req, res) => {
  try {
    if (!process.env.ORDER_CLEANUP_KEY) {
      return res.status(500).json({ ok: false, error: 'Server cleanup authorization is not configured' });
    }
    if (!hasValidCleanupKey(req.get('X-Cleanup-Key'))) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }

    await retryStoredStorefrontReceipts().catch(error => console.error('[storefront receipt maintenance]', error.message));
    const result = await retryPendingPaymentNotifications({ limit: req.body?.limit });
    console.log(`[payment notification retry] sent ${result.sent}/${result.checked}`);
    const failed = result.checked - result.sent;
    // A failed individual delivery remains eligible for a later retry. Returning
    // 5xx here would make external schedulers disable the entire recurring job,
    // preventing that later retry from ever happening. Reserve 5xx for failures
    // that stop the retry job itself (the catch block below).
    return res.status(200).json({ ok: failed === 0, failed, ...result });
  } catch (error) {
    console.error('[payment notification retry] failed', error.message);
    return res.status(500).json({ ok: false, error: error.message });
  }
});

app.post('/api/sinopac/notify', async (req, res) => {
  try {
    const body = normalizeRequestBody(req.body);
    console.log('[sinopac notify] received', summarizePaymentWebhook(body));

    const payment = await resolvePaymentStateFromWebhook(body);
    const providerOrderNo = payment.orderNo;
    if (cvsRoutes?.matches(providerOrderNo)) {
      requirePaymentOrderHints([body], providerOrderNo, providerOrderNo);
      await cvsRoutes.reconcile(payment);
      return res.json({ Status: 'S', OrderNo: providerOrderNo });
    }
    const orderNo = await resolveSiteOrderNo(providerOrderNo);

    if (!orderNo) {
      console.warn('[sinopac notify] unresolved order', summarizePaymentWebhook(body));
      return res.status(400).json({ Status: 'F', message: 'order unresolved' });
    }

    requirePaymentOrderHints([body], providerOrderNo, orderNo);
    const order = await getSupabaseOrderPaymentState(orderNo);
    requireBankPaymentAmount(payment, order);
    if (!payment.paid && resolveStoredTerminalPaymentState(order)) {
      return res.json({ Status: 'S', OrderNo: orderNo, ignored: true, message: 'order is terminal' });
    }
    recordResolvedPaymentDiagnostics(payment, orderNo, providerOrderNo, 'notify');
    if (payment.paid && order.order_source === 'online') {
      const settlement = await settleVerifiedStorefrontPayment(order, providerOrderNo, payment);
      return res.json({ Status:'S', OrderNo:orderNo, updated:storefrontReceiptPresentation(settlement) });
    }

    const instruction = await getOptionalOrderPaymentInstruction(orderNo);
    const isCurrentAttempt = !instruction?.provider_order_no || instruction.provider_order_no === providerOrderNo;
    const nextStatus = payment.paid ? 'paid' : getPendingOrderStatus(payment.payType);
    let forwarded = { sent: false, reason: 'payment not completed' };

    await persistVerifiedRewardPayment(orderNo,providerOrderNo,payment);
    if (payment.paid) {
      // 先轉發給 Vercel 標記已付款並寄送 LINE／Email（此時訂單尚未 paid，才不會被當成已處理跳過），
      // 再由 Vultr 補寫一次作為保險。
      forwarded = await forwardPaidNotification(orderNo);
    }

    let stored = false;
    if (payment.paid || isCurrentAttempt) {
      try {
        await updateSupabaseOrder(orderNo, { status: nextStatus }, 'sinopac-webhook');
        stored = true;
      } catch (e) {
        console.error('[sinopac notify] supabase write failed', e.message);
      }
    }
    try {
      const paymentState = getWebhookPaymentState(payment);
      await updatePaymentInstructionState(orderNo, paymentState, payment, providerOrderNo);
      await updatePaymentAttemptState(providerOrderNo, paymentState, payment);
    } catch (stateError) {
      console.error('[sinopac notify] payment state save failed', stateError.message);
    }

    // 已付款事件若既沒有被 Vercel 接手，也沒有寫入 Supabase，就不能回覆成功，
    // 否則銀行可能停止重送而留下永久漏單。
    if (!canAcknowledgePaymentWebhook(payment, forwarded, stored)) {
      return res.status(503).json({ Status: 'F', OrderNo: orderNo, message: 'payment persistence unavailable' });
    }
    console.log(`[sinopac notify] order ${orderNo} -> ${nextStatus}`);

    return res.json({
      Status: 'S',
      OrderNo: orderNo,
      updated: nextStatus,
      notificationForwarded: payment.paid ? forwarded.sent : undefined,
    });
  } catch (error) {
    console.error('[sinopac notify] update failed', error.message);
    return res.status(503).json({ Status: 'F', error: 'payment notification processing failed' });
  }
});

// 直接執行（pm2 / node server.js）時才啟動監聽；被 require 進測試時不啟動。
if (require.main === module) {
  validateRequiredRuntimeEnv();
  app.listen(port, '127.0.0.1', () => {
    console.log(`ECLADO payment API listening on 127.0.0.1:${port}`);
    if (process.env.CVS_RECONCILE_TEST_WORKER_ENABLED === 'true' && cvsRoutes) {
      void cvsRoutes.worker.start();
    }
  });
}

// 匯出 app 與純函式供測試使用。
module.exports = {
  app,
  validateRequiredRuntimeEnv,
  hasValidCleanupKey,
  sha256Hex,
  xorHex,
  getAesKey,
  getIv,
  encryptMessage,
  decryptMessage,
  signableString,
  generateSign,
  pickFirst,
  normalizeRequestBody,
  summarizePaymentWebhook,
  isPaidLike,
  persistVerifiedRewardPayment,
  isPendingLike,
  getSinopacPaymentError,
  callOrderApi,
  callSupabaseRpc,
  buildCreateBody,
  buildAuthoritativeCreateBody,
  formatSinopacDeadline,
  buildQueryBody,
  buildPaymentResultUrl,
  resolveStoredTerminalPaymentState,
  resolvePaymentQueryState,
  extractServerPaymentLink,
  paymentMethodFromRequest,
  paymentRequestFromStoredMethod,
  getPaymentRetryBlockReason,
  paymentLinkExpiresAt,
  paymentPresentationState,
  requireCreatedPayment,
  verifyPaymentForRetry,
  normalizeLookupCode,
  normalizePhone,
  createGuestAccessToken,
  verifyGuestAccessToken,
  createPaymentResultAccessToken,
  verifyPaymentResultAccessToken,
  getPendingOrderStatus,
  getWebhookPaymentState,
  sendGuestOrderCreatedEmail,
  forwardPaidNotification,
  retryPendingPaymentNotifications,
  canAcknowledgePaymentWebhook,
};
