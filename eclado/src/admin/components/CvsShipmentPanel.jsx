import React, { useEffect, useState } from 'react';
import { cvsApi, manageCvsShipment, readCvsReconcileHealth, submitEcpayTestForm } from '../../services/cvsPickup.js';
import { ECPAY_CVS_TEST_ENABLED } from '../../config/runtime.js';

const paymentStates = { open: '待補款', paid: '已補款', revoked: '已撤銷', expired: '已過期' };
const receiptLabels = { late: '晚到款', duplicate: '重複收款' };
const attemptLabels = { creating: '建立中', undelivered: '付款資訊未交付', waiting: '等待付款', unknown: '待銀行確認', closed: '已關閉', paid: '已收款' };
const livePaymentStates = new Set(['creating', 'undelivered', 'waiting', 'unknown']);
const formatTime = date => new Date(date).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });
const control = { padding: '8px 10px', border: '1px solid var(--border)', fontSize: 12 };
const actionButton = { ...control, background: 'var(--white)', color: 'var(--dark)', fontFamily: 'inherit' };

export default function CvsShipmentPanel({ order, canWrite, onShip }) {
  const [details, setDetails] = useState(null);
  const [count, setCount] = useState('1');
  const [boxes, setBoxes] = useState(['']);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [health, setHealth] = useState(undefined);
  const [healthVersion, setHealthVersion] = useState(0);
  const [shipments, setShipments] = useState(null);
  const ecpay = ECPAY_CVS_TEST_ENABLED && details?.store?.provider === 'ecpay';
  const editable = canWrite && ['paid', 'preparing'].includes(order.status);
  const canEditBoxes = editable && (!ecpay || shipments?.length === 0);
  const isFamily = details?.store.carrier === 'family';
  const label = isFamily ? '全家' : '7-ELEVEN';

  function apply(result) {
    setDetails(result);
    setCount(String(result.boxes.length || 1));
    setBoxes(result.boxes.length ? result.boxes.map(value => value || '') : ['']);
  }

  useEffect(() => {
    let active = true;
    manageCvsShipment(order.id).then(result => { if (active) apply(result); })
      .catch(failure => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [order.id]);

  useEffect(() => {
    if (!ecpay) return;
    let active = true;
    cvsApi('cvs-pickup/ecpay-shipment', { orderId: order.id, action: 'view' }, { member: true })
      .then(result => { if (active) setShipments(result.shipments); })
      .catch(failure => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [ecpay, order.id, healthVersion]);

  useEffect(() => {
    let active = true;
    async function refreshHealth() {
      try {
        const result = await readCvsReconcileHealth();
        if (active) setHealth(result);
      } catch {
        if (active) setHealth({ unavailable: true });
      }
    }
    void refreshHealth();
    const timer = window.setInterval(refreshHealth, 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [healthVersion]);

  const hasLivePayment = details?.attempts.some(attempt => livePaymentStates.has(attempt.state));
  const reconciliationAlert = health?.unavailable ? '無法讀取補款查單監控，請通知維運。'
    : health?.stalled ? '補款查單已超過 10 分鐘未完成，請通知維運。'
    : health?.alertOpenedAt ? '補款查單連續失敗，請通知維運並保留付款憑證。' : '';

  const validCount = /^\d+$/.test(count) && Number(count) >= 1 && Number(count) <= 99;
  const dirty = !details || Number(count) !== details.boxes.length
    || (!ecpay && boxes.slice(0, Number(count)).some((box, index) => box.trim() !== (details.boxes[index] || '')));

  async function run(action) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (action === 'ship') {
        await onShip();
        return;
      }
      const result = await manageCvsShipment(order.id, action, action === 'save'
        ? Array.from({ length: Number(count) }, (_, index) => (ecpay ? details.boxes[index] : boxes[index]?.trim()) || null) : null);
      if (action === 'read') {
        setDetails(result);
        setHealthVersion(previous => previous + 1);
      } else apply(result);
      if (action === 'issue') setLink(result.link);
      else if (['revoked', 'expired', 'paid'].includes(result.adjustment?.state)) setLink('');
      if (action === 'save') setNotice('已儲存出貨資料。');
    } catch (failure) {
      setError(failure.message || '操作失敗，請稍後再試。');
    } finally {
      setBusy(false);
    }
  }

  async function runEcpay(action, box) {
    const popup = action === 'print' ? window.open('about:blank', '_blank') : null;
    if (action === 'print' && !popup) {
      setError('請允許開啟新分頁以列印寄件標籤。');
      return;
    }
    if (popup) popup.opener = null;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await cvsApi('cvs-pickup/ecpay-shipment', { orderId: order.id, action, box }, { member: true });
      if (popup) submitEcpayTestForm(popup, result);
      else {
        setShipments(current => [...current.filter(item => item.box !== box), result.shipment]);
        apply(await manageCvsShipment(order.id));
        setNotice('已建立綠界測試物流單。');
      }
    } catch (failure) {
      popup?.close();
      if (action === 'create') {
        try {
          const result = await cvsApi('cvs-pickup/ecpay-shipment', { orderId: order.id, action: 'view' }, { member: true });
          setShipments(result.shipments);
        } catch { /* Keep the original error visible. */ }
      }
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return <section aria-label={label + ' 出貨與補運費'} style={{ border: '1px solid var(--border)', padding: 12, marginBottom: 20, fontSize: 12 }}>
    <h3 style={{ fontSize: 12, color: 'var(--dark)', margin: '0 0 10px' }}>{label} 出貨與補運費</h3>
    {reconciliationAlert && <p role="alert" style={{ color: 'var(--red)' }}>{reconciliationAlert}</p>}
    {health?.lastFinishedAt && <p style={{ color: 'var(--mid)' }}>最近一輪查單　{formatTime(health.lastFinishedAt)}</p>}
    {health === null && <p style={{ color: 'var(--mid)' }}>查單排程尚無執行紀錄。</p>}
    {details && <>
      <p>{details.store.name}（{details.store.code}）<br />{details.store.address}</p>
      <p>原訂單首箱運費　NT$ {details.firstBoxShipping}</p>
      <p>尚需補款　NT$ {details.balance}</p>
      {details.adjustment && <p>{paymentStates[details.adjustment.state]} · NT$ {details.adjustment.amount} ·
        到期 {formatTime(details.adjustment.expiresAt)}</p>}
      {canEditBoxes && <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 8, margin: '10px 0' }}>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
          出貨箱數
          <input style={{ ...control, width: 74 }} type="number" min="1" max="99"
            value={count} onChange={event => setCount(event.target.value)} />
        </label>
        {ecpay && <button style={{ ...control, borderColor: 'var(--dark)', background: 'var(--dark)', color: 'var(--white)',
          fontFamily: 'inherit', cursor: busy || !validCount ? 'not-allowed' : 'pointer', opacity: busy || !validCount ? 0.5 : 1 }}
          type="button" disabled={busy || !validCount} onClick={() => run('save')}>儲存箱數</button>}
      </div>}
      {!ecpay && (canEditBoxes
        ? validCount && Array.from({ length: Number(count) }, (_, index) => <label key={index}
          style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          第 {index + 1} 箱物流單號
          <input style={{ ...control, flex: 1, minWidth: 0 }} maxLength={64} value={boxes[index] || ''} onChange={event => {
            const value = event.target.value;
            setBoxes(previous => Object.assign([...previous], { [index]: value }));
          }} />
        </label>)
        : <ul>{details.boxes.map((tracking, index) => <li key={index}>第 {index + 1} 箱　{tracking || '尚無單號'}</li>)}</ul>)}
      {ecpay && details.boxes.map((tracking, index) => {
        const box = index + 1;
        const shipment = shipments?.find(item => item.box === box);
        const logisticsId = shipment?.logisticsId;
        // ECPay documents the 7-ELEVEN code as eight shipment characters followed by four verification digits.
        const validationCode = logisticsId && !isFamily && /^[A-Za-z0-9]{8}[0-9]{4}$/.test(tracking)
          ? tracking.slice(-4) : '';
        return <section key={box} aria-label={`第 ${box} 箱`}
          style={{ borderTop: '1px solid var(--border)', paddingTop: 8, marginTop: 10 }}>
          <h4 style={{ margin: '0 0 6px', fontSize: 12, color: 'var(--dark)' }}>第 {box} 箱</h4>
          {tracking && <div style={{ lineHeight: 1.7, overflowWrap: 'anywhere' }}>
            {logisticsId ? (isFamily ? '全家寄貨編號' : '7-ELEVEN 交貨便代碼') : '物流單號'}　<strong>{tracking}</strong>
          </div>}
          {validationCode && <div style={{ color: 'var(--mid)', lineHeight: 1.7 }}>驗證碼　{validationCode}</div>}
          {logisticsId && <div style={{ color: 'var(--mid)', lineHeight: 1.7 }}>綠界物流編號　{logisticsId}</div>}
          {logisticsId
            ? <button style={{ ...actionButton, marginTop: 6 }} type="button" disabled={busy}
              onClick={() => runEcpay('print', box)}>列印測試標籤</button>
            : editable && shipments && (!tracking || shipment) && <button style={actionButton} type="button"
              disabled={busy || dirty || details.balance > 0} onClick={() => runEcpay('create', box)}>
              {shipment ? '查詢測試物流單' : '建立綠界測試物流單'}
            </button>}
        </section>;
      })}
      {editable && details.balance > 0 && hasLivePayment && (
        <p style={{ color: 'var(--mid)' }}>舊付款單尚待銀行確認。查核完成前暫停開新連結，補款入帳後即可建單及出貨。</p>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        {canEditBoxes && !ecpay && <button style={actionButton} type="button" disabled={busy || !validCount}
          onClick={() => run('save')}>儲存箱數與單號</button>}
        {editable && details.balance > 0 && <button style={actionButton} type="button" disabled={busy || dirty || hasLivePayment} onClick={() => {
          if (details.adjustment?.state !== 'open' || window.confirm('建立新連結將撤銷原連結。確定繼續嗎？')) void run('issue');
        }}>建立 48 小時補款連結</button>}
        {editable && details.adjustment?.state === 'open' && <button style={actionButton} type="button" disabled={busy} onClick={() => {
          if (window.confirm('撤銷連結後，已發出的銀行付款資訊仍須核對。確定撤銷？')) void run('revoke');
        }}>撤銷連結</button>}
        <button style={actionButton} type="button" disabled={busy} onClick={() => run('read')}>重新查詢補款狀態</button>
        {editable && <button style={actionButton} type="button" disabled={busy || dirty || details.balance > 0 || details.boxes.some(value => !value)}
          onClick={() => run('ship')}>確認出貨</button>}
      </div>
      {link && <div style={{ marginTop: 10 }}>
        <label style={{ display: 'block' }}>補款連結
          <input style={{ ...control, display: 'block', width: '100%', boxSizing: 'border-box' }} value={link} readOnly />
        </label>
        <button style={actionButton} type="button" onClick={async () => {
          try { await navigator.clipboard.writeText(link); setNotice('已複製補款連結。'); }
          catch { setNotice('請選取欄位中的網址並手動複製。'); }
        }}>複製連結</button>
      </div>}
      {details.attempts.length > 0 && <details style={{ marginTop: 10 }}><summary>銀行付款嘗試</summary>
        <ul>{details.attempts.map(attempt => <li key={attempt.provider_order_no}>{attempt.provider_order_no} · {attemptLabels[attempt.state]}</li>)}</ul>
      </details>}
      {details.exceptions.length > 0 && <ul role="status">
        {details.exceptions.map(receipt => <li key={receipt.transaction}>{receiptLabels[receipt.state]} · NT$ {receipt.amount} · 銀行交易編號 {receipt.transaction}
          {receipt.receivedAt && <> · {formatTime(receipt.receivedAt)}</>}，請交由財務核對。</li>)}
      </ul>}
    </>}
    {error && <p role="alert" style={{ color: 'var(--red)' }}>{error}</p>}
    {notice && <p role="status">{notice}</p>}
  </section>;
}
