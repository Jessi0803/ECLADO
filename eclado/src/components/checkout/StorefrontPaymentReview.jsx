import React, { useState } from 'react';
import { getStorefrontPaymentReview, querySinopacPayment, retrySinopacPayment } from '../../services/paymentApi.js';
import { savePendingPayment } from '../../services/pendingPayment.js';
import './PaymentMethodOptions.css';
import './StorefrontPaymentReview.css';

const reports = [
  ['unpaid','尚未付款／未扣款'], ['charged','已付款／已扣款'], ['unsure','不確定是否扣款'],
];

export default function StorefrontPaymentReview({ access, reported = '', setPage, className = '' }) {
  const [open, setOpen] = useState(false);
  const [review, setReview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [consent, setConsent] = useState(false);

  async function read(report) {
    setBusy(true);
    setError('');
    try {
      const { review:next } = await getStorefrontPaymentReview({ ...access, report });
      setReview(next);
      if (!next) setError('目前無法由這筆訂單建立核對。請查看原訂單的付款資訊。');
    } catch (failure) {
      setError(failure.message || '暫時無法取得付款核對進度。');
    } finally {
      setBusy(false);
    }
  }

  async function continuePayment() {
    setBusy(true);
    setError('');
    try {
      if (review.canReplaceOrder) {
        const { replacement } = await getStorefrontPaymentReview({ ...access, replacementConsent:true });
        if (!replacement) throw new Error('原訂單狀態已更新，請重新查看。');
        setPage('checkout', '', replacement);
        return;
      }
      if (review.canResume) await querySinopacPayment(access);
      const next = await retrySinopacPayment({ ...access, attemptNo:review.attemptNo, exceptionConsent:!review.canResume });
      const saved = savePendingPayment({ ...access, paymentToken:'', resultAccessToken:next.resultAccessToken,
        accessType:next.accessType || (access.guestAccessToken ? 'guest' : 'member'),
        guestAccessToken:next.guestAccessToken || access.guestAccessToken,
        method:review.method, amount:next.order?.payment_amount, paymentLink:next.paymentLink,
        paymentDueAt:next.order?.payment_due_at, linkExpiresAt:next.linkExpiresAt,
        attemptNo:next.attemptNo, response:next.response });
      if (!saved) throw new Error('瀏覽器暫時無法保存付款資訊，請從原訂單查看。');
      if (review.method === 'atm') setPage('checkout', access.orderNo);
      else window.location.assign(next.paymentLink);
    } catch (failure) {
      setError(failure.message || '目前無法繼續付款，請查看原訂單。');
      setConsent(false);
    } finally {
      setBusy(false);
    }
  }

  const hasExceptionOption = Boolean(setPage && (review?.canException || review?.canReplaceOrder));
  let status = '';
  if (review?.state === 'received') {
    status = '已取得銀行收款資訊，請查看原訂單。';
  } else if (review?.state === 'terminal') {
    status = review.canResume
      ? '原付款單已終止。你可以在付款期限內繼續原訂單付款。'
      : '原付款單已終止，這筆訂單已無法續付。';
  } else if (review?.reported && !hasExceptionOption) {
    status = review.active === false
      ? '自動核對已結束，付款結果仍未確認。若帳務已顯示扣款，請提供原訂單編號給客服協助核對。'
      : '已收到你的付款回報，我們會繼續核對。請保留原訂單編號。若確認收款，或原付款單已終止且這筆訂單可以續付，我們會通知你。';
  }

  return (
    <div className={`storefront-payment-review ${className}`.trim()} data-expanded={open}>
      {!open && <button className="storefront-payment-review-action" type="button" onClick={() => {
        setOpen(true);
        void read();
      }}>付款核對與進度</button>}
      {open && <>
        <p className="payment-method-name">付款核對</p>
        {!busy && status && <p role="status">{status}</p>}
        {!busy && review && !review.reported && !['received','terminal'].includes(review.state) && (
          <div className="storefront-payment-review-choices" role="group" aria-label="目前的付款情況">
            {(reported ? reports.filter(([value]) => value === reported) : reports).map(([value,label]) => (
              <button className="payment-method-option" type="button" key={value} onClick={() => read(value)}>
                <span className="payment-method-name">{reported ? '交由我們核對' : label}</span>
              </button>
            ))}
          </div>
        )}
        {busy && <p role="status">正在讀取核對進度…</p>}
        {error && <p role="alert">{error}</p>}
        {!busy && setPage && review?.canResume && <button className="payment-method-option" type="button" onClick={continuePayment}>
          <span className="payment-method-name">繼續原訂單付款</span>
        </button>}
        {!busy && hasExceptionOption && <>
          <label className="storefront-payment-review-consent">
            <input type="checkbox" checked={consent} onChange={event => setConsent(event.target.checked)} />
            <span>我確認尚未扣款，同意再試一次。若原款與新款都入帳，ECLADO 將核對並處理多收款項。</span>
          </label>
          <button className="payment-method-option" type="button" disabled={!consent} onClick={continuePayment}>
            <span className="payment-method-name">{review.canReplaceOrder ? '確認商品並重新結帳' : '繼續這筆訂單的付款'}</span>
          </button>
        </>}
        {!busy && (review?.reported || error) && <button className="storefront-payment-review-action" type="button" onClick={() => read()}>查看最新進度</button>}
      </>}
    </div>
  );
}
