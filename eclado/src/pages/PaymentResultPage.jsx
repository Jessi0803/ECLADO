import React, { useEffect, useLayoutEffect, useState } from 'react';
import { getPaymentResultStatus } from '../domain/payments.js';
import useIsMobile from '../hooks/useIsMobile.js';
import { querySinopacPayment, retrySinopacPayment } from '../services/paymentApi.js';
import { clearPendingPayment, getPendingPayment, isTerminalPaymentState, savePendingPayment } from '../services/pendingPayment.js';
import StorefrontPaymentReview from '../components/checkout/StorefrontPaymentReview.jsx';
import LineBindingPrompt from '../components/account/LineBindingPrompt.jsx';
import { fetchAccountOrderStatus } from '../services/accountOrders.js';
import { SALES_COUNTED_STATUSES } from '../domain/sales.js';
import { FULFILLMENT_ONSITE_PICKUP } from '../domain/shipping.js';
import '../components/checkout/PaymentMethodOptions.css';
import './PaymentResultPage.css';

const CONTENT = {
  checking: ['正在確認付款結果', '請勿關閉頁面或重複付款。'],
  paid: ['付款成功', '款項已確認，我們已開始處理你的訂單。'],
  pending: ['付款結果仍在確認中', '請勿重新付款，可稍後回到會員訂單查看最新狀態。'],
  settling: ['銀行已確認付款，訂單更新中', '款項已確認。原訂單會更新，請勿再次付款。'],
  payment_review: ['付款已收到，正在核對訂單', '請保留訂單編號並稍後查看訂單狀態。'],
  payment_unverified: ['暫無可核對的付款資料', '請保留原訂單編號。若帳務顯示扣款，可聯繫客服協助核對。'],
  failed: ['付款未完成', '目前沒有確認到成功付款，請查看訂單或聯絡客服。'],
  link_expired: ['付款連結已到期', '訂單仍為你保留。點選繼續付款，我們會先確認付款狀態，再帶你前往付款。'],
  initiated: ['正在確認付款狀態', '訂單已保留，請稍後再確認付款狀態。'],
  expired: ['付款期限已過', '此訂單已取消，無法重新付款；如仍需購買，請重新建立訂單。'],
  cancelled: ['訂單已取消', '此付款單已關閉，無法重新付款。'],
};

const PAYMENT_RESULT_QUERY_ATTEMPTS = 6;
const PAYMENT_RESULT_QUERY_INTERVAL_MS = 2000;
const RESULT_ACCESS_STORAGE_KEY = 'eclado_payment_result_access';
const RESULT_ACCESS_STORAGE_TTL_MS = 10 * 60 * 1000;

function readStoredResultAccess(orderNo) {
  try {
    const access = JSON.parse(sessionStorage.getItem(RESULT_ACCESS_STORAGE_KEY) || 'null');
    if (!access) return '';
    if (!(access.expiresAt > Date.now())) {
      sessionStorage.removeItem(RESULT_ACCESS_STORAGE_KEY);
      return '';
    }
    return access.orderNo === orderNo && typeof access.token === 'string' ? access.token : '';
  } catch {
    return '';
  }
}

export default function PaymentResultPage({ setPage, user, lineBinding }) {
  const isMobile = useIsMobile();
  const params = new URLSearchParams(window.location.search);
  const orderNo = params.get('orderNo') || '';
  const hint = params.get('result');
  const [resultAccess] = useState(() => ({ orderNo,
    token: new URLSearchParams(window.location.hash.slice(1)).get('resultToken')
      || params.get('resultToken') || readStoredResultAccess(orderNo),
  }));
  const resultAccessToken = resultAccess.orderNo === orderNo ? resultAccess.token : '';
  const [status, setStatus] = useState('checking');
  const [amount, setAmount] = useState(0);
  const [retrying, setRetrying] = useState(false);
  const [retryError, setRetryError] = useState('');
  const [reported, setReported] = useState('');
  const [lookup, setLookup] = useState(0);
  const [instruction, setInstruction] = useState(null);
  const [memberReceipt, setMemberReceipt] = useState(null);
  const [initialPayment] = useState(() => orderNo ? getPendingPayment(orderNo) : null);
  const pending = (orderNo && getPendingPayment(orderNo)) || (initialPayment?.orderNo === orderNo ? initialPayment : null);
  const hasAccess = Boolean(orderNo && (pending || resultAccessToken));
  const canManagePayment = Boolean(pending?.paymentToken || pending?.guestAccessToken || pending?.accessType === 'member');
  const memberId = user?.uid;
  const bindingReturn = Boolean(lineBinding?.returned);
  const needsMemberReceipt = lineBinding?.enabled && Boolean(orderNo) && (status === 'paid' || bindingReturn);

  useEffect(() => {
    if (!needsMemberReceipt || !memberId) return;
    let active = true;
    async function readReceipt() {
      let order = null;
      try {
        const { data, error } = await fetchAccountOrderStatus(memberId, orderNo);
        if (!error && data?.id === orderNo) order = data;
      } catch { /* A receipt is only shown after the member order is verified. */ }
      if (active) setMemberReceipt({ memberId, orderNo, order });
    }
    void readReceipt();
    return () => { active = false; };
  }, [memberId, needsMemberReceipt, orderNo]);

  useLayoutEffect(() => {
    const url = new URL(window.location.href);
    const fragment = new URLSearchParams(url.hash.slice(1));
    if (!url.searchParams.has('resultToken') && !fragment.has('resultToken')) return;
    const token = fragment.get('resultToken') || url.searchParams.get('resultToken');
    url.searchParams.delete('resultToken');
    if (fragment.has('resultToken')) {
      fragment.delete('resultToken');
      url.hash = fragment.toString();
    }
    window.history.replaceState(window.history.state, '', url);
    if (orderNo && token) {
      try {
        sessionStorage.setItem(RESULT_ACCESS_STORAGE_KEY, JSON.stringify({
          orderNo, token, expiresAt: Date.now() + RESULT_ACCESS_STORAGE_TTL_MS,
        }));
      } catch { /* The current page can still use its in-memory access. */ }
    }
  }, [orderNo]);

  useEffect(() => {
    let cancelled = false;
    const pendingPayment = (orderNo && getPendingPayment(orderNo)) || (initialPayment?.orderNo === orderNo ? initialPayment : null);
    const paymentAccess = orderNo && (pendingPayment || resultAccessToken) ? {
      ...pendingPayment, orderNo, resultAccessToken: resultAccessToken || pendingPayment?.resultAccessToken,
    } : null;
    if (!paymentAccess) {
      setStatus(hint === 'paid' ? 'pending' : (hint === 'failed' ? 'failed' : 'pending'));
      return undefined;
    }
    setAmount(Number(pendingPayment?.amount) || 0);

    (async () => {
      let nextStatus = 'pending';
      for (let attempt = 0; attempt < PAYMENT_RESULT_QUERY_ATTEMPTS && !cancelled; attempt += 1) {
        try {
          const result = await querySinopacPayment(paymentAccess);
          const confirmedAmount = Number(result?.order?.payment_amount ?? result?.order?.total);
          if (Number.isFinite(confirmedAmount) && confirmedAmount > 0) setAmount(confirmedAmount);
          const reportedState = result.paymentState || getPaymentResultStatus(result.response);
          if (nextStatus !== 'settling' || ['paid','payment_review'].includes(reportedState)) nextStatus = reportedState;
          if (!cancelled && nextStatus === 'settling') setStatus('settling');
          if (!cancelled) setInstruction(result.instruction);
          if (!['pending', 'settling'].includes(nextStatus)
            || (reported === 'unpaid' && nextStatus === 'pending' && (result.instruction?.payment_url || result.instruction?.atm_account))) break;
        } catch {
          if (nextStatus !== 'settling') nextStatus = attempt === PAYMENT_RESULT_QUERY_ATTEMPTS - 1 && hint === 'failed' ? 'failed' : 'pending';
        }
        if (attempt < PAYMENT_RESULT_QUERY_ATTEMPTS - 1) {
          await new Promise(resolve => window.setTimeout(resolve, PAYMENT_RESULT_QUERY_INTERVAL_MS));
        }
      }
      if (cancelled) return;
      setStatus(nextStatus);
      if (isTerminalPaymentState(nextStatus) && nextStatus !== 'failed') clearPendingPayment(orderNo);
    })();
    return () => { cancelled = true; };
  }, [orderNo, hint, resultAccessToken, initialPayment, lookup, reported]);

  function checkStatus(report = reported) {
    setInstruction(null);
    setReported(report);
    setStatus('checking');
    setLookup(value => value + 1);
  }

  function resumeSavedPayment() {
    if (!canManagePayment) return;
    const pendingPayment = pending;
    if (!instruction?.payment_url && !instruction?.atm_account) return;
    const saved = savePendingPayment({ ...pendingPayment, orderNo,
      method:instruction.payment_method || pendingPayment?.method,
      attemptNo:instruction.attempt_no,
      paymentLink:instruction.payment_url,
      paymentDueAt:instruction.payment_due_at,
      linkExpiresAt:instruction.link_expires_at,
      amount,
      response:instruction.atm_account ? { ATMParam:{ AtmPayNo:instruction.atm_account } } : {},
    });
    if (saved) setPage('checkout', orderNo);
    else setRetryError('瀏覽器暫時無法保存付款資訊，請從原訂單查看。');
  }

  async function retryPayment() {
    if (!canManagePayment) return;
    setRetrying(true);
    setRetryError('');
    try {
      const pendingPayment = pending;
      const result = await retrySinopacPayment({
        orderNo,
        paymentToken: pendingPayment?.paymentToken,
        guestAccessToken: pendingPayment?.guestAccessToken,
        attemptNo: instruction?.attempt_no || pendingPayment?.attemptNo,
      });
      savePendingPayment({
        ...(pendingPayment || {}),
        orderNo,
        paymentToken: '',
        accessType: result.accessType || pendingPayment?.accessType,
        guestAccessToken: result.guestAccessToken || pendingPayment?.guestAccessToken,
        resultAccessToken: result.resultAccessToken || pendingPayment?.resultAccessToken,
        paymentLink: result.paymentLink,
        amount: Number(result.order?.payment_amount ?? result.order?.total) || amount,
        response: result.response,
        linkExpiresAt: result.linkExpiresAt,
      });
      window.location.assign(result.paymentLink);
    } catch (error) {
      if (error?.paymentState) {
        setStatus(error.paymentState);
        setInstruction(null);
        if (error.paymentState === 'paid') clearPendingPayment(orderNo);
        setRetrying(false);
        return;
      }
      setRetryError(error?.name === 'AbortError'
        ? '付款服務連線逾時，請稍後再試。'
        : /^[\u3400-\u9fff]/.test(error?.message || '') ? error.message : '暫時無法重新付款，請稍後再試，或聯繫客服協助。');
      setRetrying(false);
    }
  }

  const receipt = memberReceipt?.memberId === memberId && memberReceipt?.orderNo === orderNo ? memberReceipt : null;
  const ownsPaidOrder = SALES_COUNTED_STATUSES.has(receipt?.order?.status);
  const restoredReceipt = bindingReturn && ownsPaidOrder;
  const visibleStatus = restoredReceipt ? 'paid' : status;
  const visibleAmount = restoredReceipt ? Number(receipt.order.payment_amount ?? receipt.order.total) : amount;
  const [title, description] = CONTENT[visibleStatus] || CONTENT.pending;
  const canRetry = canManagePayment && ['failed', 'link_expired'].includes(visibleStatus) && reported !== 'charged';
  const updating = ['checking', 'settling'].includes(visibleStatus);
  const accentColor = visibleStatus === 'paid' ? '#176b3a' : updating || visibleStatus === 'pending' ? 'var(--accent)' : '#9a4a2b';
  return (
    <main style={{ minHeight:'75vh', paddingTop:68, display:'flex', alignItems:'center' }}>
      <section style={{ width:'100%', maxWidth:680, margin:'0 auto', padding:isMobile ? '56px 20px' : '80px 40px', textAlign:'center' }}>
        <div style={{ width:64, height:64, border:`1px solid ${accentColor}`, color:accentColor, borderRadius:'50%', display:'flex', alignItems:'center', justifyContent:'center', margin:'0 auto 24px', fontSize:updating ? 18 : 24 }}>
          {updating ? '…' : visibleStatus === 'paid' ? '✓' : '!'}
        </div>
        <h1 style={{ fontFamily:'var(--font-display)', fontSize:isMobile ? 30 : 38, fontWeight:300, marginBottom:14 }}>
          {status === 'settling' ? <><span style={{ whiteSpace:'nowrap' }}>銀行已確認付款，</span><wbr /><span style={{ whiteSpace:'nowrap' }}>訂單更新中</span></> : title}
        </h1>
        <p style={{ color:'var(--dark)', fontSize:13, lineHeight:1.8, marginBottom:24 }}>
          {reported === 'charged' && ['pending','failed'].includes(status)
            ? '若帳務已顯示扣款，請保留訂單編號並聯繫客服協助核對。'
            : !canManagePayment && status === 'link_expired' ? '請從會員中心或訪客訂單查詢開啟原訂單。' : description}
        </p>
        {orderNo && <p style={{ fontSize:13, marginBottom:8 }}>訂單編號：<strong>{orderNo}</strong></p>}
        {visibleAmount > 0 && <p style={{ fontSize:13, marginBottom:30 }}>付款金額：<strong>NT$ {visibleAmount.toLocaleString()}</strong></p>}
        {visibleStatus === 'paid' && ownsPaidOrder && (
          <LineBindingPrompt binding={lineBinding}
            notification={['paid', 'preparing'].includes(receipt.order.status) && receipt.order.fulfillment_method !== FULFILLMENT_ONSITE_PICKUP
              ? '出貨通知' : undefined}
          />
        )}
        {canRetry && (
          <div role="alert" style={{ maxWidth:520, margin:'24px auto 0', border:'1px solid #c58a72', borderLeft:'4px solid #9a4a2b', background:'#fff6f2', color:'#6f341f', padding:'16px 18px', textAlign:'left', fontSize:13, lineHeight:1.8 }}>
            付款尚未完成，你可以點選「重新付款」繼續完成原訂單。逾期未付款，訂單將自動取消。
          </div>
        )}
        {canManagePayment && ['pending', 'payment_unverified'].includes(status) && !reported && (
          <div className="payment-result-report">
            <h2 id="payment-report-title" className="payment-method-name">請選擇目前的付款情況</h2>
            <p id="payment-report-help">選擇後會重新查詢這筆訂單。</p>
            <div className="payment-result-report-options" role="group"
              aria-labelledby="payment-report-title" aria-describedby="payment-report-help">
              {[['unpaid','尚未付款／未扣款'], ['charged','已付款／已扣款'], ['unsure','不確定是否扣款']].map(([value, label]) => (
                <button key={value} type="button" className="payment-method-option" onClick={() => checkStatus(value)}>
                  <span className="payment-method-name">{label}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {canManagePayment && ['pending','payment_unverified','failed','link_expired','settling','payment_review','expired','cancelled'].includes(status) && (
          <div className="payment-result-review">
            <StorefrontPaymentReview key={orderNo} access={{ ...pending, orderNo }} reported={reported} setPage={setPage} />
          </div>
        )}
        {retryError && <p role="alert" style={{ color:'#9a4a2b', fontSize:13, lineHeight:1.7, marginTop:18 }}>{retryError}</p>}
        <div style={{ display:'flex', gap:12, justifyContent:'center', flexWrap:'wrap', marginTop:30 }}>
          {canRetry && <button onClick={retryPayment} disabled={retrying} style={{ background:'var(--black)', color:'var(--white)', border:'none', padding:'12px 22px', cursor:retrying ? 'wait' : 'pointer', opacity:retrying ? 0.65 : 1 }}>{retrying ? '正在確認付款狀態…' : status === 'link_expired' ? '繼續付款' : '重新付款'}</button>}
          {canManagePayment && status === 'pending' && reported === 'unpaid' && (instruction?.payment_url || instruction?.atm_account) && <button type="button" onClick={resumeSavedPayment} style={{ background:'var(--black)', color:'var(--white)', border:0, padding:'12px 22px', cursor:'pointer' }}>查看原付款資訊</button>}
          {hasAccess && (['settling', 'payment_review'].includes(status) || ((reported || !canManagePayment) && ['pending','failed','link_expired','payment_unverified'].includes(status))) && <button type="button" onClick={() => checkStatus()} style={{ background:'transparent', color:'var(--black)', border:'1px solid var(--black)', padding:'12px 22px', cursor:'pointer' }}>重新查詢付款狀態</button>}
          <button onClick={() => setPage('account')} style={{ background:status === 'failed' ? 'transparent' : 'var(--black)', color:status === 'failed' ? 'var(--black)' : 'var(--white)', border:'1px solid var(--black)', padding:'12px 22px', cursor:'pointer' }}>查看我的訂單</button>
          {!canManagePayment && visibleStatus !== 'paid' && <button type="button" onClick={() => setPage('order-lookup')} style={{ background:'transparent', color:'var(--black)', border:'1px solid var(--black)', padding:'12px 22px', cursor:'pointer' }}>訪客訂單查詢</button>}
          <button onClick={() => setPage('shop')} style={{ background:'transparent', color:'var(--black)', border:'1px solid var(--black)', padding:'12px 22px', cursor:'pointer' }}>繼續購物</button>
          <button onClick={() => setPage('home')} style={{ background:'transparent', color:'var(--dark)', border:'1px solid var(--light)', padding:'12px 22px', cursor:'pointer' }}>返回首頁</button>
        </div>
      </section>
    </main>
  );
}
