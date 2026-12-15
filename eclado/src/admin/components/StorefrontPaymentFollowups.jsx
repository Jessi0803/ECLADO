import React, { useEffect, useState } from 'react';
import { supabase } from '../../services/supabase.js';
import { PAYMENT_METHODS } from '../../domain/payments.js';

const refundStates = { pending:'待退款處理', submitted:'退款已受理', returning:'退款失敗，返還中', complete:'退款完成', failed:'退款失敗' };
const reports = { unpaid:'尚未付款／未扣款', charged:'已付款／已扣款', unsure:'不確定是否扣款' };
const issueLabels = {
  duplicate_payment:'銀行收款紀錄需核對',
  superseded_payment:'已被取代的付款單收到款項',
  late_payment:'訂單結束後收到款項',
  settlement_blocked:'已收款，訂單需要人工核對',
};

const currency = cents => 'NT$ ' + (Number(cents)/100).toLocaleString('zh-TW');

function RefundRecord({ refund, orderId, canRecord, onSave, openOrder }) {
  const [reference, setReference] = useState(refund.refund_reference || '');
  const inProgress = ['submitted','returning'].includes(refund.state);
  const [state, setState] = useState(refund.bank_observation ? '' : inProgress ? 'complete' : 'submitted');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const isCurrentOrder = refund.order_id === orderId;

  async function save() {
    setSaving(true);
    const { error:rpcError } = await supabase.rpc('record_storefront_payment_refund', {
      p_provider:refund.provider_order_no,p_state:state,p_reference:reference.trim(),
    });
    setSaving(false);
    setError(rpcError ? rpcError.message || '退款紀錄暫時無法儲存。' : '');
    if (!rpcError) onSave();
  }

  return <div className="order-extra-receipt">
    <div className="order-extra-receipt-heading">
      <strong>多收款項 {currency(refund.amount_cents)}</strong>
      <span>{refundStates[refund.state]}</span>
    </div>
    <div>{PAYMENT_METHODS[refund.payment_method]?.label} · 銀行付款單 {refund.provider_order_no}</div>
    {refund.refund_reference && <div>退款參考編號 {refund.refund_reference}</div>}
    {refund.bank_observation && <p role="status">
      {refund.bank_observation === '2A290' ? '永豐回傳退款失敗' : '永豐回傳退款返還中'}。請核對退款參考編號，確認是否為本筆退款。
    </p>}
    {!isCurrentOrder && <button type="button" className="admin-secondary-btn" onClick={() => openOrder(refund.order_id)}>
      查看關聯訂單 {refund.order_id}
    </button>}
    {isCurrentOrder && canRecord && refund.state !== 'complete' && <div className="order-extra-receipt-fields">
      <label className="member-credit-field">退款參考編號<input value={reference} onChange={event => setReference(event.target.value)}
        maxLength={80} readOnly={inProgress} /></label>
      <label className="member-credit-field">銀行退款結果<select value={state} onChange={event => setState(event.target.value)}>
        {refund.bank_observation && <option value="" disabled>選擇退款結果</option>}
        {(inProgress ? ['complete','failed'] : ['submitted','failed']).map(value => <option key={value} value={value}>{refundStates[value]}</option>)}
      </select></label>
      <button type="button" className="admin-secondary-btn" onClick={save} disabled={!reference.trim() || !state || saving}>儲存退款紀錄</button>
    </div>}
    {error && <p role="alert" className="admin-message admin-message--error">{error}</p>}
  </div>;
}

export default function StorefrontPaymentFollowups({ orderId, canRecord, openOrder, revision, refreshVersion, onRefundSaved }) {
  const [records, setRecords] = useState(null);
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);
  const reload = () => setRefresh(value => value + 1);
  const refreshAfterSave = () => {
    reload();
    onRefundSaved();
  };

  useEffect(() => {
    const controller = new AbortController();
    setError('');
    supabase.rpc('get_admin_storefront_payment_followups',{ p_order_id:orderId }).abortSignal(controller.signal)
      .then(({ data, error:rpcError }) => {
        if (controller.signal.aborted) return;
        if (rpcError) setError('暫時無法載入這筆訂單的收款紀錄。');
        else setRecords(data);
      });
    return () => controller.abort();
  }, [orderId,refresh,revision,refreshVersion]);

  const refunds = records?.refunds || [];
  const issues = records?.issues || [];
  const reviews = records?.reviews || [];
  if (error && !records) return <p role="status" className="admin-message">
    {error} <button type="button" className="admin-secondary-btn" onClick={reload}>重新讀取</button>
  </p>;
  if (!refunds.length && !issues.length && !reviews.length) return null;

  const complete = refunds.length > 0 && refunds.every(refund => refund.state === 'complete');
  return <>
    {refunds.length > 0 && <section className="order-repeat-payment" aria-label="重複付款與退款紀錄" data-complete={complete}>
      <h4>{complete ? '重複付款已退款' : '已確認重複付款'}</h4>
      {records.retained && <p className="order-retained-receipt">
        <strong>訂單有效收款 {currency(records.retained.amount_cents)}</strong><br />
        {PAYMENT_METHODS[records.retained.payment_method]?.label} · 銀行付款單 {records.retained.provider_order_no}
      </p>}
      {refunds.map(refund => <RefundRecord key={[refund.provider_order_no, refund.state, refund.refund_reference, refund.bank_observation].join(':')}
        refund={refund} orderId={orderId} canRecord={canRecord} onSave={refreshAfterSave} openOrder={openOrder} />)}
      {error && <p role="alert">{error} <button type="button" className="admin-secondary-btn" onClick={reload}>重新讀取</button></p>}
    </section>}
    {(issues.length > 0 || reviews.length > 0) && <details className="order-payment-details">
      <summary className="order-payment-summary"><span>收款核對紀錄</span><span>{issues.length + reviews.length} 筆</span></summary>
      <ul className="order-payment-review-notes">
        {issues.map(issue => <li key={issue.provider_order_no}>{issueLabels[issue.issue] || '收款待核對'} · {issue.provider_order_no}</li>)}
        {reviews.map(review => <li key={review.provider_order_no}>{reports[review.customer_report] || '尚無顧客回報'}
          {' · '}{review.review_ended ? '自動查詢已到期' : '查證中'} · {review.provider_order_no}</li>)}
      </ul>
    </details>}
  </>;
}
