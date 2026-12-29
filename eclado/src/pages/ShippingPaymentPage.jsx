import React, { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import PaymentMethodOptions from '../components/checkout/PaymentMethodOptions.jsx';
import { CVS_PICKUP_ENABLED } from '../config/runtime.js';
import { PAYMENT_METHODS } from '../domain/payments.js';
import { cvsApi } from '../services/cvsPickup.js';
import './AssistedPaymentPage.css';

const returnKey = 'eclado:shipping-payment-return';
const states = {
  paid: '補款已完成',
  expired: '補款連結已過期，請聯繫客服取得新連結。',
  revoked: '此連結已取消，請聯繫客服確認最新運費。',
};

function readLink() {
  const token = new URLSearchParams(window.location.hash.slice(1)).get('token');
  if (token) return token;
  if (!new URLSearchParams(window.location.search).has('result')) return '';
  try { return window.sessionStorage.getItem(returnKey) || ''; } catch { return ''; }
}

function subscribeToLink(onChange) {
  window.addEventListener('hashchange', onChange);
  window.addEventListener('popstate', onChange);
  return () => {
    window.removeEventListener('hashchange', onChange);
    window.removeEventListener('popstate', onChange);
  };
}

export default function ShippingPaymentPage() {
  const token = useSyncExternalStore(subscribeToLink, readLink);
  return <ShippingPayment key={token} token={token} />;
}

function ShippingPayment({ token }) {
  const [details, setDetails] = useState(null);
  const [method, setMethod] = useState('card');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const operation = useRef(null);

  useEffect(() => {
    if (!token || !CVS_PICKUP_ENABLED) return;
    const controller = new AbortController();
    cvsApi('shipping-payment/status', { token }, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setDetails(result); })
      .catch(failure => { if (!controller.signal.aborted) setError(failure.message); });
    return () => {
      controller.abort();
      operation.current?.abort();
    };
  }, [token]);

  async function request(action) {
    if (operation.current || token !== readLink()) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setError('');
    try {
      const result = await cvsApi(`shipping-payment/${action}`, { token, method }, { signal: controller.signal });
      if (!controller.signal.aborted) setDetails(result);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure.message);
    } finally {
      if (!controller.signal.aborted) {
        operation.current = null;
        setBusy(false);
      }
    }
  }

  const attempt = details?.attempt;
  const instructions = attempt?.instructions;
  const open = details?.state === 'open';
  const allowedMethods = details?.methods || ['atm', 'card'];

  function openBank() {
    if (!instructions || token !== readLink()) return;
    const url = new URL(instructions.url);
    if (url.protocol !== 'https:') return;
    try { window.sessionStorage.setItem(returnKey, token); } catch { /* Original link still works. */ }
    window.location.assign(url.href);
  }

  return <main className="assisted-payment-page"><div className="assisted-payment-container">
    <header className="assisted-payment-card assisted-payment-header">
      <h1>超商取貨補運費</h1>
      <p>請確認補款金額，選擇方便的付款方式。</p>
    </header>
    {!CVS_PICKUP_ENABLED ? <section className="assisted-payment-card">目前未開放超商取貨補款。</section>
      : !token ? <section className="assisted-payment-card">請使用客服提供的補款連結查看付款狀態。</section>
      : !details && !error ? <section className="assisted-payment-card" role="status">正在查詢補款資料…</section> : null}
    {details && <section className="assisted-payment-card">
      <h2>補款資訊</h2>
      <p>補款編號　{details.number}</p>
      <p>補款金額　NT$ {details.amount.toLocaleString('zh-TW')}</p>
      <p>付款期限　{new Date(details.expiresAt).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false })}</p>
      {!open && <p role="status" className="assisted-payment-hint">{states[details.state]}</p>}
      {open && !attempt && <div className="assisted-payment-methods">
        <PaymentMethodOptions value={method} onChange={setMethod} disabled={busy} allowedMethods={allowedMethods} />
      </div>}
      {open && attempt && <div className="assisted-payment-hint">
        <p>付款方式　{PAYMENT_METHODS[attempt.method]?.label}</p>
        {!instructions && <p role="status">{attempt.state === 'review'
          ? '銀行尚未確認付款資訊。請提供補款編號給客服，協助查核；若已付款，請保留交易憑證。'
          : '正在向銀行確認付款資訊，請稍後重新查詢。若已付款，請保留交易憑證。'}</p>}
      </div>}
      {open && instructions?.account && <div className="assisted-payment-atm">
        <p>銀行　{instructions.bank} 永豐銀行</p><p className="assisted-payment-account">虛擬帳號　{instructions.account}</p>
      </div>}
      {open && <div className="assisted-payment-actions">
        {!attempt && <button className="assisted-payment-button primary" type="button" disabled={busy}
          onClick={() => request('start')}>{busy ? '處理中…' : '取得付款資訊'}</button>}
        {instructions && !instructions.account && <button className="assisted-payment-button primary" type="button"
          disabled={busy} onClick={openBank}>前往付款</button>}
        <button className="assisted-payment-button" type="button" disabled={busy} onClick={() => request('status')}>重新查詢補款狀態</button>
      </div>}
    </section>}
    {error && <div className="assisted-payment-error" role="alert"><p>{error}</p>
      {!details && token && <button className="assisted-payment-button" type="button" disabled={busy}
        onClick={() => request('status')}>重新查詢補款狀態</button>}
    </div>}
    </div></main>;
}
