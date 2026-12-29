import React, { useEffect, useId, useState } from 'react';
import { cvsApi, manageCvsShipment, readCvsReconcileHealth, submitEcpayTestForm } from '../../services/cvsPickup.js';
import { ECPAY_CVS_TEST_ENABLED } from '../../config/runtime.js';
import { packageStatusLabels } from '../../domain/packageStatus.js';
import { CVS_BOX_FEE } from '../../domain/shipping.js';
import './CvsShipmentPanel.css';

const paymentStates = { open: '待補款', paid: '已補款', revoked: '已撤銷', expired: '已過期' };
const receiptLabels = { late: '晚到款', duplicate: '重複收款' };
const attemptLabels = { creating: '建立中', undelivered: '付款資訊未交付', waiting: '等待付款', unknown: '待銀行確認', closed: '已關閉', paid: '已收款' };
const livePaymentStates = new Set(['creating', 'undelivered', 'waiting', 'unknown']);
const isLivePayment = attempt => livePaymentStates.has(attempt.state);
const formatTime = date => new Date(date).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });

export default function CvsShipmentPanel({ order, canWrite, onShip, onRefreshProgress, refreshingProgress }) {
  const countId = useId();
  const [details, setDetails] = useState(null);
  const [count, setCount] = useState('1');
  const [boxes, setBoxes] = useState(['']);
  const [link, setLink] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);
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
      .catch(failure => { if (active) setFeedback({ area: 'load', error: failure.message }); });
    return () => { active = false; };
  }, [order.id]);

  useEffect(() => {
    if (!ecpay) return;
    let active = true;
    cvsApi('cvs-pickup/ecpay-shipment', { orderId: order.id, action: 'view' }, { member: true })
      .then(result => { if (active) setShipments(result.shipments); })
      .catch(failure => { if (active) setFeedback({ area: 'logistics', error: failure.message }); });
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

  const hasLivePayment = details?.attempts.some(isLivePayment);
  const canRevokeLink = editable && details?.adjustment?.state === 'open';
  const reconciliationAlert = health?.unavailable ? '無法讀取補款查單監控，請通知維運。'
    : health?.stalled ? '補款查單已超過 10 分鐘未完成，請通知維運。'
    : health?.alertOpenedAt ? '補款查單連續失敗，請通知維運並保留付款憑證。' : '';

  const validCount = /^\d+$/.test(count) && Number(count) >= 1 && Number(count) <= 99;
  const dirty = !details || Number(count) !== details.boxes.length
    || (!ecpay && boxes.slice(0, Number(count)).some((box, index) => box.trim() !== (details.boxes[index] || '')));
  const savedCount = details?.boxes.length || 0;
  const savedCountLabel = savedCount === 0 ? '尚未儲存'
    : canEditBoxes && Number(count) !== savedCount ? `已儲存 ${savedCount} 箱`
      : `${savedCount} 箱`;
  const editingTracking = !ecpay && canEditBoxes;
  const displayedCount = editingTracking ? (validCount ? Number(count) : 0) : savedCount;
  const missingTracking = details?.boxes.some(value => !value);
  const shippingHint = dirty ? (ecpay ? '請先儲存出貨箱數。' : '請先儲存箱數與單號。')
    : details.balance > 0 ? '補款入帳後即可確認出貨。'
      : missingTracking ? '各箱都有物流單號後即可確認出貨。' : '';

  function renderFeedback(area) {
    if (feedback?.area !== area) return null;
    if (feedback.error) return <p className="cvs-shipment-alert" role="alert">{feedback.error}</p>;
    return <p className="cvs-shipment-note" role="status">{feedback.notice}</p>;
  }

  async function run(action) {
    if (busy) return;
    const area = action === 'ship' ? 'ship' : action === 'save' ? (ecpay ? 'boxes' : 'logistics') : 'payment';
    setBusy(true);
    setFeedback(null);
    try {
      if (action === 'ship') {
        await onShip();
        return;
      }
      let boxesToSave = null;
      if (action === 'save') {
        const latest = await manageCvsShipment(order.id);
        setDetails(latest);
        if (latest.adjustment?.state !== 'open' || latest.adjustment?.id !== details.adjustment?.id) setLink('');

        const previousCount = latest.boxes.length || 1;
        const nextCount = Number(count);
        const openLink = latest.adjustment?.state === 'open';
        const pendingPayment = latest.attempts.some(isLivePayment);
        if (nextCount !== previousCount && (openLink || pendingPayment)) {
          // The current balance already deducts posted supplemental payments.
          const nextBalance = latest.balance + (nextCount - previousCount) * CVS_BOX_FEE;
          if (nextBalance < 0) throw new Error('變更箱數將使已補款超過運費，請先交由財務處理。');
          const warning = [
            `出貨箱數將由 ${previousCount} 箱改為 ${nextCount} 箱。`,
            openLink && '儲存後，原補款連結將失效。',
            `調整後預計尚需補款 NT$ ${nextBalance.toLocaleString('zh-TW')}。`,
            pendingPayment && '舊付款單尚待銀行確認，確認前暫時無法建立新補款連結。',
            '確定儲存嗎？',
          ].filter(Boolean).join('\n');
          if (!window.confirm(warning)) return;
        }
        boxesToSave = Array.from({ length: nextCount }, (_, index) => (ecpay ? latest.boxes[index] : boxes[index]?.trim()) || null);
      }
      const result = await manageCvsShipment(order.id, action, boxesToSave);
      if (action === 'read') {
        setDetails(result);
        setHealthVersion(previous => previous + 1);
      } else apply(result);
      if (action === 'issue') setLink(result.link);
      else if (['revoked', 'expired', 'paid'].includes(result.adjustment?.state)) setLink('');
      if (action === 'save') setFeedback({ area, notice: '已儲存出貨資料。' });
    } catch (failure) {
      setFeedback({ area, error: failure.message || '操作失敗，請稍後再試。' });
    } finally {
      setBusy(false);
    }
  }

  async function runEcpay(action, box) {
    const popup = action === 'print' ? window.open('about:blank', '_blank') : null;
    if (action === 'print' && !popup) {
      setFeedback({ area: box, error: '請允許開啟新分頁以列印寄件標籤。' });
      return;
    }
    if (popup) popup.opener = null;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await cvsApi('cvs-pickup/ecpay-shipment', { orderId: order.id, action, box }, { member: true });
      if (popup) submitEcpayTestForm(popup, result);
      else {
        setShipments(current => [...current.filter(item => item.box !== box), result.shipment]);
        apply(await manageCvsShipment(order.id));
        setFeedback({ area: box, notice: '已建立綠界測試物流單。' });
      }
    } catch (failure) {
      popup?.close();
      if (action === 'create') {
        try {
          const result = await cvsApi('cvs-pickup/ecpay-shipment', { orderId: order.id, action: 'view' }, { member: true });
          setShipments(result.shipments);
        } catch { /* Keep the original error visible. */ }
      }
      setFeedback({ area: box, error: failure.message });
    } finally {
      setBusy(false);
    }
  }

  return <section aria-label={label + ' 出貨與補運費'} className="cvs-shipment-panel">
    <h3>{label} 出貨與補運費</h3>
    {renderFeedback('load')}
    {!details && feedback?.area !== 'load' && <p className="cvs-shipment-note" role="status">載入超商出貨資料中…</p>}
    {details && <>
      <section className="cvs-shipment-store" aria-label="取貨門市">
        <h4>取貨門市</h4>
        <div><strong>{details.store.name}</strong>（{details.store.code}）</div>
        <p>{details.store.address}</p>
      </section>

      <section className="cvs-shipment-section">
        <div className="cvs-shipment-row cvs-shipment-section-heading">
          <h4>{canEditBoxes ? <label htmlFor={countId}>出貨箱數</label> : '出貨箱數'}</h4>
          {canEditBoxes && <input id={countId} className="cvs-shipment-count" type="number" min="1" max="99"
            disabled={busy} value={count} onChange={event => setCount(event.target.value)} />}
          {ecpay && canEditBoxes && <button className="cvs-shipment-primary" type="button"
            disabled={busy || !validCount} onClick={() => run('save')}>儲存箱數</button>}
          <span className="cvs-shipment-count-summary">{savedCountLabel}</span>
        </div>
        {renderFeedback('boxes')}
      </section>

      <section className="cvs-shipment-section" aria-label="運費與補款">
        <h4 className="cvs-shipment-section-heading">運費與補款</h4>
        <dl className="cvs-shipment-fees">
          <div><dt>原訂單首箱運費</dt>{' '}<dd>NT$ {details.firstBoxShipping}</dd></div>
          <div><dt>尚需補款</dt>{' '}<dd><strong>NT$ {details.balance}</strong></dd></div>
        </dl>
        {details.adjustment && <p className="cvs-shipment-note">
          {paymentStates[details.adjustment.state]} · NT$ {details.adjustment.amount} · 到期 {formatTime(details.adjustment.expiresAt)}
        </p>}
        {editable && details.balance > 0 && hasLivePayment && (
          <p className="cvs-shipment-note">舊付款單尚待銀行確認。查核完成前暫停開新連結，補款入帳後即可建單及出貨。</p>
        )}
        <div className="cvs-shipment-row cvs-shipment-actions">
          {editable && details.balance > 0 && <button type="button" disabled={busy || dirty || hasLivePayment}
            onClick={() => {
              if (details.adjustment?.state !== 'open' || window.confirm('建立新連結將撤銷原連結。確定繼續嗎？')) void run('issue');
            }}>建立 48 小時補款連結</button>}
          <button type="button" disabled={busy} onClick={() => run('read')}>重新查詢補款狀態</button>
        </div>
        {(link || canRevokeLink) && <div className="cvs-shipment-row cvs-shipment-actions">
          {link && <label className="cvs-shipment-link">補款連結
            <input value={link} readOnly />
          </label>}
          <div className="cvs-shipment-row cvs-shipment-link-actions">
            {link && <button type="button" onClick={async () => {
              try {
                await navigator.clipboard.writeText(link);
                setFeedback({ area: 'payment', notice: '已複製補款連結。' });
              } catch {
                setFeedback({ area: 'payment', notice: '請選取欄位中的網址並手動複製。' });
              }
            }}>複製連結</button>}
            {canRevokeLink && <button type="button" disabled={busy} onClick={() => {
              if (window.confirm('撤銷連結後，已發出的銀行付款資訊仍須核對。確定撤銷？')) void run('revoke');
            }}>撤銷連結</button>}
          </div>
        </div>}
        {renderFeedback('payment')}
        {(reconciliationAlert || health?.lastFinishedAt || health === null) && <div className="cvs-shipment-reconcile">
          {reconciliationAlert && <p className="cvs-shipment-alert" role="alert">{reconciliationAlert}</p>}
          {health?.lastFinishedAt && <p>最近一輪查單　{formatTime(health.lastFinishedAt)}</p>}
          {health === null && <p>查單排程尚無執行紀錄。</p>}
        </div>}
        {details.attempts.length > 0 && <details className="cvs-shipment-note">
          <summary>銀行付款嘗試</summary>
          <ul>{details.attempts.map(attempt => <li key={attempt.provider_order_no}>{attempt.provider_order_no} · {attemptLabels[attempt.state]}</li>)}</ul>
        </details>}
        {details.exceptions.length > 0 && <ul className="cvs-shipment-note" role="status">
          {details.exceptions.map(receipt => <li key={receipt.transaction}>{receiptLabels[receipt.state]} · NT$ {receipt.amount} · 銀行交易編號 {receipt.transaction}
            {receipt.receivedAt && <> · {formatTime(receipt.receivedAt)}</>}，請交由財務核對。</li>)}
        </ul>}
      </section>

      <section className="cvs-shipment-section" aria-label="包裹物流">
        <div className="cvs-shipment-row cvs-shipment-section-heading">
          <h4>包裹物流</h4>
          {savedCount > 0 && <button className="cvs-shipment-refresh" type="button"
            disabled={refreshingProgress || busy} onClick={onRefreshProgress}>
            {refreshingProgress ? '正在更新貨態…' : '更新貨態'}
          </button>}
        </div>
        {order.cvsDispatch?.returnPending && <div className="cvs-return-pending" role="status">
          <p><strong>退件待點收</strong>｜{order.cvsDispatch.returnedCount}／{order.cvsDispatch.boxCount} 箱已退回</p>
          <p>請收齊並驗貨後，再於訂單狀態確認整筆退貨。</p>
        </div>}
        {savedCount > 0 && order.cvsPackages === null && <p className="cvs-shipment-note" role="status">暫時無法讀取包裹貨態。</p>}
        {displayedCount === 0 && <p className="cvs-shipment-note">
          {editingTracking ? '請輸入 1 至 99 箱。' : canEditBoxes ? '請先儲存出貨箱數。' : '尚無包裹資料。'}
        </p>}
        <div className="cvs-shipment-boxes">
          {Array.from({ length: displayedCount }, (_, index) => {
            const box = index + 1;
            const boxName = `第 ${box} 箱`;
            const tracking = details.boxes[index];
            const shipment = shipments?.find(item => item.box === box);
            const progress = order.cvsPackages?.find(item => item.box === box);
            const logisticsId = shipment?.logisticsId;
            // ECPay documents the 7-ELEVEN code as eight shipment characters followed by four verification digits.
            const validationCode = logisticsId && !isFamily && /^[A-Za-z0-9]{8}[0-9]{4}$/.test(tracking)
              ? tracking.slice(-4) : '';
            const trackingLabel = logisticsId ? (isFamily ? '全家寄貨編號' : '7-ELEVEN 交貨便代碼') : '物流單號';
            return <section key={box} aria-label={boxName} className="cvs-shipment-box">
              <h5>{boxName}</h5>
              {progress && <dl className="cvs-shipment-tracking cvs-shipment-progress">
                <dt>貨態</dt><dd><strong>{packageStatusLabels[progress.status] || '尚無貨態'}</strong></dd>
                <dt>更新時間</dt><dd>{progress.updatedAt
                  ? <time dateTime={progress.updatedAt}>{formatTime(progress.updatedAt)}</time>
                  : '尚無紀錄'}</dd>
              </dl>}
              {editingTracking ? (
                <label className="cvs-shipment-tracking">
                  <span>物流單號</span>
                  <input aria-label={`${boxName}物流單號`}
                    disabled={busy} maxLength={64} value={boxes[index] || ''} onChange={event => {
                      const value = event.target.value;
                      setBoxes(previous => Object.assign([...previous], { [index]: value }));
                    }} />
                </label>
              ) : <dl className="cvs-shipment-tracking">
                <dt>{trackingLabel}</dt>{' '}<dd><strong>{tracking || '尚無單號'}</strong></dd>
                {validationCode && <><dt>驗證碼</dt>{' '}<dd>{validationCode}</dd></>}
                {logisticsId && <><dt>綠界物流編號</dt>{' '}<dd>{logisticsId}</dd></>}
              </dl>}
              {ecpay && (logisticsId
                ? <button type="button" disabled={busy} onClick={() => runEcpay('print', box)}>列印測試標籤</button>
                : editable && shipments && (!tracking || shipment) && <button type="button"
                  disabled={busy || dirty || details.balance > 0} onClick={() => runEcpay('create', box)}>
                  {shipment ? '查詢測試物流單' : '建立綠界測試物流單'}
                </button>)}
              {renderFeedback(box)}
            </section>;
          })}
        </div>
        {editingTracking && <div className="cvs-shipment-actions">
          <button className="cvs-shipment-primary" type="button" disabled={busy || !validCount}
            onClick={() => run('save')}>儲存箱數與單號</button>
        </div>}
        {renderFeedback('logistics')}
      </section>

      {editable && ecpay && savedCount > 0 && !missingTracking && <p className="cvs-shipment-note">
        綠界回傳各箱交寄後會更新貨態，全部交寄才會標記為已出貨。
      </p>}
      {editable && !ecpay && <section className="cvs-shipment-section cvs-shipment-footer" aria-label="整筆出貨">
        <div className="cvs-shipment-row">
          {shippingHint && <p className="cvs-shipment-note">{shippingHint}</p>}
          <button className="cvs-shipment-primary" type="button"
            disabled={busy || dirty || details.balance > 0 || missingTracking}
            onClick={() => run('ship')}>確認出貨</button>
        </div>
        {renderFeedback('ship')}
      </section>}
    </>}
  </section>;
}
