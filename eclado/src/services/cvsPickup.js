import { CVS_PICKUP_ENABLED, PAYMENT_API_URL } from '../config/runtime.js';
import { supabase } from './supabase.js';

export async function cvsApi(path, body, { member = false, signal } = {}) {
  if (!CVS_PICKUP_ENABLED) throw new Error('目前未開放超商取貨測試。');
  const headers = { 'Content-Type': 'application/json' };
  if (member) {
    const { data } = await supabase.auth.getSession();
    if (!data?.session?.access_token) throw new Error('請先登入原會員帳號。');
    headers.Authorization = `Bearer ${data.session.access_token}`;
  }
  const response = await fetch(`${PAYMENT_API_URL}/api/${path}`, {
    method: 'POST', headers, body: JSON.stringify(body), credentials: 'same-origin', cache: 'no-store', signal,
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || !result) {
    const message = typeof result?.error === 'string' ? result.error : '服務暫時無法使用，請稍後再試。';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return result;
}

export async function manageCvsShipment(orderId, action = 'read', boxes = null) {
  const token = action === 'issue'
    ? Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('')
    : null;
  const { data, error } = await supabase.rpc('cvs_manage_shipment', {
    p_order_id: orderId, p_action: action, p_boxes: boxes, p_token: token,
  });
  if (error) throw error;
  return { ...data, ...(token ? { link: `${window.location.origin}/shipping-payment#token=${token}` } : {}) };
}

export async function readCvsReconcileHealth() {
  const { data, error } = await supabase.rpc('cvs_reconcile_health');
  if (error) throw error;
  return data;
}

export async function readCvsSenderSettings() {
  const { data, error } = await supabase.rpc('cvs_sender_settings_test');
  if (error) throw error;
  return data;
}

export async function saveCvsSenderSettings({ name, phone, version }) {
  const { data, error } = await supabase.rpc('cvs_sender_settings_test', {
    p_name: name, p_phone: phone, p_version: version,
  });
  if (error) throw error;
  return data;
}

export function submitEcpayTestForm(target, { action, fields }) {
  const allowed = ['map', 'PrintFAMIC2COrderInfo', 'PrintUniMartC2COrderInfo']
    .some(path => action === 'https://logistics-stage.ecpay.com.tw/Express/' + path);
  if (!allowed) throw new Error('無效的綠界測試網址。');
  const form = target.document.createElement('form');
  form.action = action;
  form.method = 'POST';
  for (const [name, value] of Object.entries(fields)) {
    const field = target.document.createElement('input');
    field.type = 'hidden';
    field.name = name;
    field.value = value;
    form.append(field);
  }
  target.document.body.append(form);
  form.submit();
}
