import CvsOrderDelivery from '../components/checkout/CvsOrderDelivery.jsx';
import React, { useEffect, useState } from 'react';
import OrderPriceAdjustments from '../components/OrderPriceAdjustments.jsx';
import {
  getMemberRole,
  getMemberTier,
  canAccessProfessionalCatalog,
  isProfessionalMember,
} from '../domain/catalog.jsx';
import QuarterlySalesPanel from '../components/account/QuarterlySalesPanel.jsx';
import ProfessionalRenewalPanel from '../components/account/ProfessionalRenewalPanel.jsx';
import InstructorRewardsPanel from '../components/account/InstructorRewardsPanel.jsx';
import ShoppingCreditPanel from '../components/account/ShoppingCreditPanel.jsx';
import { getOrderStatusLabel, getPaymentStateColor, getPaymentStateLabel } from '../domain/payments.js';
import { isQuarterlySalesRole, normalizeProfessionalSales } from '../domain/professionalSales.js';
import { SF_EXPRESS_TRACKING_URL } from '../domain/shipping.js';
import useIsMobile from '../hooks/useIsMobile.js';
import useAdminAccess from '../hooks/useAdminAccess.js';
import {
  fetchLatestProApplication,
  goProfessionalApply,
  MEMBER_NAME_MAX_LENGTH,
  MEMBER_PROFILE_TEXT_MAX_LENGTH,
  openAdmin,
  updateMemberName,
  updateMemberInvoiceDefaults,
} from '../services/membership.js';
import { fetchAccountOrders } from '../services/accountOrders.js';
import { getOrderPaymentAmounts } from '../domain/orderPaymentAmounts.js';
import { assistedLink, getMyAssistedLink } from '../services/assistedOrders.js';
import { fetchProfessionalApplicationStatus } from '../services/professionalApplications.js';
import { getMemberPaymentInstructions, getMemberPaymentSummaries, retrySinopacPayment } from '../services/paymentApi.js';
import StorefrontPaymentReview from '../components/checkout/StorefrontPaymentReview.jsx';
import { savePendingPayment } from '../services/pendingPayment.js';
import { fetchMyProfessionalSales } from '../services/professionalSales.js';
import { normalizeRenewalPayload } from '../domain/professionalRenewals.js';
import { fetchMyProfessionalRenewal } from '../services/professionalRenewals.js';
import useCourseHistory from '../hooks/useCourseHistory.js';

import MyCoursesPanel from '../components/account/MyCoursesPanel.jsx';
import LineBindingPrompt, { LineBindingMessage } from '../components/account/LineBindingPrompt.jsx';
import { SHOPPING_CREDIT_ACCOUNT_PATH } from '../app/authSession.js';

export default function AccountPage({ user, setPage, onSignOut, onUserUpdated, lineBinding }) {
  const isMobile = useIsMobile();
  const isAdmin = useAdminAccess(user?.uid);
  const [requestedTab, setAccountTab] = useState(() => new URLSearchParams(window.location.search).get('tab') === 'courses' ? 'courses' : 'orders');
  const { courses, hasRegistrations: hasCoursesTab, error: courseHistoryError, retry } = useCourseHistory(user?.uid);
  const accountTab = requestedTab === 'courses' && !hasCoursesTab ? 'orders' : requestedTab;
  const showCoursesTab = accountTab === 'courses';
  const lineBindingReturnPath = showCoursesTab ? '/account?tab=courses' : '/account';
  const hasRewardsTab = getMemberRole(user) === 'instructor';
  const showRewardsTab = hasRewardsTab && accountTab === 'rewards';
  const hasProfessionalTab = isQuarterlySalesRole(getMemberRole(user));
  const showProfessionalTab = hasProfessionalTab && accountTab === 'professional';
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [proAppStatus, setProAppStatus] = useState(null); // null | 'pending' | 'approved' | 'rejected'
  const [copiedTracking, setCopiedTracking] = useState('');
  const [openingPaymentOrder, setOpeningPaymentOrder] = useState('');
  const [paymentErrors, setPaymentErrors] = useState({});
  const [paymentSummaries, setPaymentSummaries] = useState({});
  const [professionalSales, setProfessionalSales] = useState(null);
  const [professionalSalesLoading, setProfessionalSalesLoading] = useState(false);
  const [professionalSalesError, setProfessionalSalesError] = useState('');
  const [professionalRenewal, setProfessionalRenewal] = useState(null);
  const [professionalRenewalLoading, setProfessionalRenewalLoading] = useState(false);
  const [professionalRenewalError, setProfessionalRenewalError] = useState('');
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [savingName, setSavingName] = useState(false);
  const [nameError, setNameError] = useState('');
  const [editingInvoiceDefaults, setEditingInvoiceDefaults] = useState(false);
  const [savingInvoiceDefaults, setSavingInvoiceDefaults] = useState(false);
  const [invoiceDefaultsError, setInvoiceDefaultsError] = useState('');
  const [invoiceDefaultsDraft, setInvoiceDefaultsDraft] = useState({ companyName: '', taxId: '' });

  function startEditName() {
    setNameDraft(user?.name || '');
    setNameError('');
    setEditingName(true);
  }

  async function saveName(event) {
    event.preventDefault();
    const name = nameDraft.trim();
    if (!name) return setNameError('請輸入姓名');
    if (name.length > MEMBER_NAME_MAX_LENGTH) return setNameError(`姓名最多 ${MEMBER_NAME_MAX_LENGTH} 個字`);
    if (name === user?.name) return setEditingName(false);
    setSavingName(true);
    setNameError('');
    const { error: updateError } = await updateMemberName(user.uid, name);
    if (updateError) {
      setSavingName(false);
      return setNameError('姓名更新失敗，請稍後再試');
    }
    await onUserUpdated?.();
    setSavingName(false);
    setEditingName(false);
  }

  function startEditInvoiceDefaults() {
    setInvoiceDefaultsDraft({
      companyName: user?.defaultInvoiceCompanyName || '',
      taxId: user?.defaultInvoiceTaxId || '',
    });
    setInvoiceDefaultsError('');
    setEditingInvoiceDefaults(true);
  }

  function setInvoiceDefaultsField(name) {
    return event => {
      setInvoiceDefaultsDraft(current => ({ ...current, [name]: event.target.value }));
      if (invoiceDefaultsError) setInvoiceDefaultsError('');
    };
  }

  async function saveInvoiceDefaults(event) {
    event.preventDefault();
    const taxId = invoiceDefaultsDraft.taxId.trim();
    if (taxId && !/^\d{8}$/.test(taxId)) {
      setInvoiceDefaultsError('統一編號請輸入 8 位數字');
      return;
    }
    setSavingInvoiceDefaults(true);
    setInvoiceDefaultsError('');
    const { error: updateError } = await updateMemberInvoiceDefaults(user.uid, {
      default_invoice_company_name: invoiceDefaultsDraft.companyName.trim() || null,
      default_invoice_tax_id: taxId || null,
    });
    if (updateError) {
      setSavingInvoiceDefaults(false);
      setInvoiceDefaultsError('發票預設資料更新失敗，請稍後再試');
      return;
    }
    await onUserUpdated?.();
    setSavingInvoiceDefaults(false);
    setEditingInvoiceDefaults(false);
  }

  useEffect(() => {
    // SPA navigation keeps the previous page's scroll position. A long order
    // history would otherwise make Account open halfway down the page.
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
  }, []);

  function paymentDeadlineFromIso(value) {
    const date = new Date(value || '');
    if (Number.isNaN(date.getTime())) return null;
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

  async function openPendingPayment(order) {
    setOpeningPaymentOrder(order.id);
    setPaymentErrors(current => ({ ...current, [order.id]: '' }));
    try {
      const result = await getMemberPaymentInstructions(order.id);
      if (['failed', 'link_expired', 'initiated'].includes(result.paymentState)
        && !(result.paymentState === 'initiated' && result.instruction?.attempt_no)) {
        await retryFailedPayment(order, result.instruction);
        return;
      }
      const authoritativeOrder = result.order || order;
      const instruction = result.instruction || {};
      const subtotal = Number(authoritativeOrder.subtotal ?? order.subtotal) || 0;
      const discount = Number(authoritativeOrder.discount ?? order.discount) || 0;
      const shipping = Number(authoritativeOrder.shipping ?? order.shipping) || 0;
      const { total, shoppingCreditAmount, rewardCreditAmount, paymentAmount } = getOrderPaymentAmounts(authoritativeOrder);
      const listedAmounts = getOrderPaymentAmounts(order);
      if (total !== listedAmounts.total
        || rewardCreditAmount !== listedAmounts.rewardCreditAmount
        || shoppingCreditAmount !== listedAmounts.shoppingCreditAmount
        || paymentAmount !== listedAmounts.paymentAmount) {
        throw new Error('訂單付款資料前後不一致，請勿付款並聯繫客服確認。');
      }
      const saved = savePendingPayment({
        orderNo: order.id,
        checkoutOwner: user.uid,
        accessType: 'member',
        attemptNo: instruction.attempt_no,
        amount: paymentAmount,
        method: instruction.payment_method || authoritativeOrder.payment_method || order.payment_method || 'atm',
        paymentLink: instruction.payment_url || '',
        paymentDeadline: paymentDeadlineFromIso(instruction.payment_due_at || authoritativeOrder.payment_due_at),
        paymentDueAt: instruction.payment_due_at || authoritativeOrder.payment_due_at,
        linkExpiresAt: instruction.link_expires_at,
        response: {
          Status: instruction.provider_status || '',
          Description: instruction.provider_description || '',
          TSNo: instruction.provider_transaction_no || '',
          ATMParam: instruction.atm_account ? { AtmPayNo: instruction.atm_account } : undefined,
        },
        summary: {
          subtotal,
          discount,
          finalSubtotal: subtotal - discount,
          shipping,
          total,
          shoppingCreditAmount,
          rewardCreditAmount,
          paymentTotal: paymentAmount,
          fulfillmentMethod: authoritativeOrder.fulfillment_method || order.fulfillment_method || 'delivery',
          promotion: authoritativeOrder.promotion_name
            ? { id: `order-${order.id}`, name: authoritativeOrder.promotion_name }
            : null,
          items: Array.isArray(authoritativeOrder.items) ? authoritativeOrder.items : [],
        },
      });
      if (!saved) throw new Error('瀏覽器無法保存付款資訊');
      setPage('checkout', order.id);
    } catch (paymentError) {
      setPaymentErrors(current => ({
        ...current,
        [order.id]: paymentError?.message || '付款資訊無法載入，請稍後再試。',
      }));
    } finally {
      setOpeningPaymentOrder('');
    }
  }

  async function openAssistedPayment(order) {
    setOpeningPaymentOrder(order.id);
    setPaymentErrors(current => ({ ...current, [order.id]: '' }));
    try {
      const link = await getMyAssistedLink(order.id);
      window.location.assign(assistedLink(link));
    } catch (paymentError) {
      setPaymentErrors(current => ({
        ...current,
        [order.id]: paymentError?.message || '訂單確認連結無法載入，請稍後再試。',
      }));
      setOpeningPaymentOrder('');
    }
  }

  async function retryFailedPayment(order, instruction = {}) {
    setOpeningPaymentOrder(order.id);
    setPaymentErrors(current => ({ ...current, [order.id]: '' }));
    try {
      getOrderPaymentAmounts(order);
      const result = await retrySinopacPayment({ orderNo:order.id, attemptNo:instruction.attempt_no || paymentSummaries[order.id]?.attempt_no });
      const authoritativeOrder = result.order || order;
      const subtotal = Number(authoritativeOrder.subtotal ?? order.subtotal) || 0;
      const discount = Number(authoritativeOrder.discount ?? order.discount) || 0;
      const shipping = Number(authoritativeOrder.shipping ?? order.shipping) || 0;
      const { total, shoppingCreditAmount, rewardCreditAmount, paymentAmount } = getOrderPaymentAmounts(authoritativeOrder);
      const listedAmounts = getOrderPaymentAmounts(order);
      if (total !== listedAmounts.total
        || rewardCreditAmount !== listedAmounts.rewardCreditAmount
        || shoppingCreditAmount !== listedAmounts.shoppingCreditAmount
        || paymentAmount !== listedAmounts.paymentAmount) {
        throw new Error('訂單付款資料前後不一致，請勿付款並聯繫客服確認。');
      }
      const method = instruction.payment_method || paymentSummaries[order.id]?.payment_method || 'card';
      const saved = savePendingPayment({
        orderNo:order.id,
        accessType:'member',
        resultAccessToken:result.resultAccessToken,
        amount:paymentAmount,
        method,
        attemptNo:result.attemptNo,
        paymentLink:result.paymentLink,
        linkExpiresAt:result.linkExpiresAt,
        paymentDueAt:authoritativeOrder.payment_due_at || order.payment_due_at,
        response:result.response,
        summary:{
          subtotal,
          discount,
          finalSubtotal:subtotal - discount,
          shipping,
          total,
          shoppingCreditAmount,
          rewardCreditAmount,
          paymentTotal:paymentAmount,
          fulfillmentMethod:authoritativeOrder.fulfillment_method || order.fulfillment_method || 'delivery',
          promotion:authoritativeOrder.promotion_name ? { id:`order-${order.id}`, name:authoritativeOrder.promotion_name } : null,
          items:Array.isArray(authoritativeOrder.items) ? authoritativeOrder.items : [],
        },
      });
      if (!saved) throw new Error('瀏覽器無法保存新的付款資訊');
      if (method === 'atm') {
        setPage('checkout', order.id);
        return;
      }
      window.location.assign(result.paymentLink);
    } catch (paymentError) {
      if (paymentError?.paymentState) setPaymentSummaries(current => ({ ...current,
        [order.id]:{ ...current[order.id], payment_state:paymentError.paymentState, can_retry:false },
      }));
      setPaymentErrors(current => ({
        ...current,
        [order.id]:paymentError?.message || '重新建立付款單失敗，請稍後再試。',
      }));
    } finally {
      setOpeningPaymentOrder('');
    }
  }

  async function copyTracking(tracking) {
    try {
      await navigator.clipboard.writeText(tracking);
      setCopiedTracking(tracking);
      window.setTimeout(() => setCopiedTracking(current => current === tracking ? '' : current), 2000);
    } catch {
      setCopiedTracking('');
    }
  }

  function shipmentTime(value) {
    if (!value) return '';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString('zh-TW', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  useEffect(() => {
    if (!user?.uid || canAccessProfessionalCatalog(user)) return;
    fetchProfessionalApplicationStatus(user.uid)
      .then(({ data }) => { if (data) setProAppStatus(data.status); });
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid) return;
    let alive = true;
    async function loadOrders() {
      setLoading(true);
      setError('');
      const [{ data, error }, summaries] = await Promise.all([
        fetchAccountOrders(user.uid),
        getMemberPaymentSummaries().catch(() => []),
      ]);
      if (!alive) return;
      if (error) {
        setError('訂單資料無法載入，請稍後再試。');
        setOrders([]);
      } else {
        setOrders((data || []).filter(order => !(
          order.order_source === 'historical_manual' && order.status === 'cancelled'
        )));
        setPaymentSummaries(Object.fromEntries(summaries.map(summary => [summary.order_id, summary])));
      }
      setLoading(false);
    }
    loadOrders();
    return () => { alive = false; };
  }, [user?.uid]);

  useEffect(() => {
    if (!user?.uid || !isQuarterlySalesRole(getMemberRole(user))) {
      setProfessionalSales(null);
      setProfessionalSalesError('');
      return;
    }
    let alive = true;
    setProfessionalSalesLoading(true);
    setProfessionalSalesError('');
    fetchMyProfessionalSales().then(({ data, error: salesError }) => {
      if (!alive) return;
      if (salesError) {
        console.error('quarterly sales fetch failed', salesError);
        setProfessionalSales(null);
        setProfessionalSalesError('季度採購資料無法載入，請稍後再試。');
      } else {
        setProfessionalSales(normalizeProfessionalSales(data));
      }
      setProfessionalSalesLoading(false);
    });
    return () => { alive = false; };
  }, [user?.uid, user?.role]);

  async function loadProfessionalRenewal() {
    if (!user?.uid || !isQuarterlySalesRole(getMemberRole(user))) return;
    setProfessionalRenewalLoading(true);
    setProfessionalRenewalError('');
    const { data, error: renewalError } = await fetchMyProfessionalRenewal();
    if (renewalError) {
      console.error('professional renewal fetch failed', renewalError);
      setProfessionalRenewal(null);
      setProfessionalRenewalError('專業資格續約資料無法載入，請稍後再試。');
    } else {
      setProfessionalRenewal(normalizeRenewalPayload(data));
    }
    setProfessionalRenewalLoading(false);
  }

  useEffect(() => {
    if (!user?.uid || !isQuarterlySalesRole(getMemberRole(user))) {
      setProfessionalRenewal(null);
      setProfessionalRenewalError('');
      return;
    }
    loadProfessionalRenewal();
  }, [user?.uid, user?.role]);

  if (!user) {
    const isShoppingCreditLink = window.location.pathname + window.location.hash === SHOPPING_CREDIT_ACCOUNT_PATH;
    return (
      <div style={{ minHeight:'100vh', padding:'120px 24px 80px', background:'var(--white)' }}>
        <div style={{ maxWidth:720, margin:'0 auto', textAlign:'center' }}>
          <h1 style={{ fontFamily:'var(--font-display)', fontSize:isMobile ? 30 : 44, fontWeight:300, color:'var(--black)', marginBottom:16 }}>會員專區</h1>
          <p style={{ fontSize:14, color:'var(--dark)', lineHeight:1.8, marginBottom:28 }}>
            {lineBinding?.returned
              ? '這次 LINE 綁定未完成。請在此瀏覽器用原本的 Email 會員帳號登入，再到會員中心重新綁定。'
              : `請先登入會員後查看${isShoppingCreditLink ? '購物金' : '訂單紀錄'}。`}
          </p>
          <button onClick={() => {
            if (isShoppingCreditLink) window.location.assign(`/login?next=${encodeURIComponent(SHOPPING_CREDIT_ACCOUNT_PATH)}`);
            else setPage('login');
          }} style={{ background:'var(--black)', color:'var(--white)', border:'none', padding:'14px 30px', fontSize:12, letterSpacing:'0.12em', cursor:'pointer', fontFamily:'var(--font-body)' }}>
            {lineBinding?.returned ? '以 Email 登入' : '前往登入'}
          </button>
        </div>
      </div>
    );
  }

  const isLineMember = user.email?.startsWith('line.');
  const visibleEmail = isLineMember ? '' : user.email;

  return (
    <div style={{ minHeight:'100vh', paddingTop:68, background:'var(--white)' }}>
      <div style={{ background:'var(--off-white)', borderBottom:'1px solid var(--light)', padding:isMobile ? '42px 20px 30px' : '58px 32px 38px' }}>
        <div style={{ maxWidth:1040, margin:'0 auto' }}>
          <p style={{ fontSize:11, letterSpacing:'0.26em', color:'var(--accent)', textTransform:'uppercase', marginBottom:10 }}>Account</p>
          <h1 style={{ fontFamily:'var(--font-display)', fontSize:isMobile ? 30 : 46, fontWeight:300, color:'var(--black)', marginBottom:12 }}>會員專區</h1>
          <p style={{ fontSize:14, color:'var(--dark)', lineHeight:1.8 }}>您好，{user.name}</p>
        </div>
      </div>

      <div style={{ maxWidth:1040, margin:'0 auto', padding:isMobile ? '32px 20px 72px' : '48px 32px 88px' }}>
        <div style={{ display:'grid', gridTemplateColumns:isMobile ? '1fr' : '280px 1fr', gap:isMobile ? 28 : 40, alignItems:'start' }}>
          <aside id="member-profile" style={{ borderTop:'1px solid var(--black)', paddingTop:20, scrollMarginTop:84 }}>
            <div style={{ fontSize:12, letterSpacing:'0.16em', color:'var(--dark)', textTransform:'uppercase', marginBottom:18 }}>會員資料</div>
            <div style={{ display:'grid', gap:14 }}>
              <div>
                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:12, marginBottom:4 }}>
                  <div style={{ fontSize:11, color:'var(--dark)' }}>姓名</div>
                  {!editingName && (
                    <button type="button" onClick={startEditName} style={{ background:'none', border:'none', padding:0, fontSize:11, letterSpacing:'0.08em', color:'var(--accent)', cursor:'pointer', textDecoration:'underline', textUnderlineOffset:3 }}>編輯</button>
                  )}
                </div>
                {editingName ? (
                  <form onSubmit={saveName} style={{ display:'grid', gap:10 }}>
                    <input
                      aria-label="編輯姓名"
                      value={nameDraft}
                      onChange={event => { setNameDraft(event.target.value); if (nameError) setNameError(''); }}
                      maxLength={MEMBER_NAME_MAX_LENGTH}
                      autoFocus
                      style={{ width:'100%', border:'none', borderBottom:'1px solid var(--black)', padding:'8px 0', fontSize:15, fontFamily:'var(--font-body)', outline:'none', background:'none', color:'var(--black)', boxSizing:'border-box' }}
                    />
                    {nameError && <p role="alert" style={{ fontSize:12, color:'#c0392b' }}>{nameError}</p>}
                    <div style={{ display:'flex', gap:8 }}>
                      <button type="submit" disabled={savingName} style={{ background:'var(--black)', color:'var(--white)', border:'none', padding:'8px 18px', fontSize:11, letterSpacing:'0.1em', cursor: savingName ? 'wait' : 'pointer' }}>{savingName ? '儲存中…' : '儲存'}</button>
                      <button type="button" disabled={savingName} onClick={() => { setEditingName(false); setNameError(''); }} style={{ background:'none', color:'var(--dark)', border:'1px solid var(--light)', padding:'8px 18px', fontSize:11, letterSpacing:'0.1em', cursor:'pointer' }}>取消</button>
                    </div>
                  </form>
                ) : (
                  <div style={{ fontSize:15, color:'var(--black)' }}>{user.name}</div>
                )}
              </div>
              {visibleEmail && (
                <div>
                  <div style={{ fontSize:11, color:'var(--dark)', marginBottom:4 }}>Email</div>
                  <div style={{ fontSize:13, color:'var(--black)', wordBreak:'break-all' }}>{visibleEmail}</div>
                </div>
              )}
              {lineBinding?.enabled && (
                <div role="group" aria-label="LINE">
                  <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:12, marginBottom:4 }}>
                    <div style={{ fontSize:11, color:'var(--dark)' }}>LINE</div>
                    {!lineBinding.bound && (
                      <button type="button" className="line-binding-action" aria-label="綁定 LINE" disabled={lineBinding.busy}
                        onClick={() => lineBinding.start(lineBindingReturnPath)}>
                        {lineBinding.busy ? '處理中…' : '綁定'}
                      </button>
                    )}
                  </div>
                  <div aria-live="polite" style={{ fontSize:15, color:'var(--black)' }}>{lineBinding.bound ? '已綁定' : '未綁定'}</div>
                  {(!lineBinding.bound || lineBinding.error) && <LineBindingMessage binding={lineBinding} />}
                </div>
              )}
              <div>
                <div style={{ fontSize:11, color:'var(--dark)', marginBottom:4 }}>會員類型</div>
                <div style={{ fontSize:15, color:'var(--black)' }}>{getMemberTier(user).label}</div>
              </div>
              {isProfessionalMember(user) && (
                <div style={{ borderTop:'1px solid var(--light)', paddingTop:14 }}>
                  <div style={{ fontSize:11, letterSpacing:'0.08em', color:'var(--dark)', marginBottom:12 }}>美容院資料</div>
                  <div style={{ display:'grid', gap:10 }}>
                    {[
                      ['美容院名稱', user.studioName],
                      ['聯絡人', user.studioContactName],
                      ['聯絡電話', user.studioPhone],
                      ['地址', user.studioAddress],
                    ].map(([label, value]) => (
                      <div key={label}>
                        <div style={{ fontSize:10, color:'var(--dark)', marginBottom:3 }}>{label}</div>
                        <div style={{ fontSize:13, color:value ? 'var(--black)' : 'var(--mid)', lineHeight:1.6, overflowWrap:'anywhere' }}>{value || '尚未設定'}</div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {isProfessionalMember(user) && (
                <div style={{ borderTop:'1px solid var(--light)', paddingTop:14 }}>
                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:12, marginBottom:12 }}>
                  <div style={{ fontSize:11, letterSpacing:'0.08em', color:'var(--dark)' }}>發票預設資料</div>
                  {!editingInvoiceDefaults && (
                    <button type="button" aria-label="編輯發票預設資料" onClick={startEditInvoiceDefaults} style={{ background:'none', border:'none', padding:0, fontSize:11, letterSpacing:'0.08em', color:'var(--accent)', cursor:'pointer', textDecoration:'underline', textUnderlineOffset:3 }}>編輯</button>
                  )}
                </div>
                {editingInvoiceDefaults ? (
                  <form onSubmit={saveInvoiceDefaults} style={{ display:'grid', gap:14 }}>
                    <label style={{ display:'grid', gap:5, fontSize:11, color:'var(--dark)' }}>
                      公司抬頭
                      <input value={invoiceDefaultsDraft.companyName} onChange={setInvoiceDefaultsField('companyName')} maxLength={MEMBER_PROFILE_TEXT_MAX_LENGTH}
                        style={{ width:'100%', border:'none', borderBottom:'1px solid var(--light)', padding:'8px 0', fontSize:13, fontFamily:'var(--font-body)', outline:'none', background:'none', color:'var(--black)', boxSizing:'border-box' }} />
                    </label>
                    <label style={{ display:'grid', gap:5, fontSize:11, color:'var(--dark)' }}>
                      統一編號
                      <input inputMode="numeric" value={invoiceDefaultsDraft.taxId} onChange={setInvoiceDefaultsField('taxId')} maxLength={8}
                        style={{ width:'100%', border:'none', borderBottom:'1px solid var(--light)', padding:'8px 0', fontSize:13, fontFamily:'var(--font-body)', outline:'none', background:'none', color:'var(--black)', boxSizing:'border-box' }} />
                    </label>
                    {invoiceDefaultsError && <p role="alert" style={{ fontSize:12, color:'#c0392b', lineHeight:1.6 }}>{invoiceDefaultsError}</p>}
                    <div style={{ display:'flex', gap:8 }}>
                      <button type="submit" disabled={savingInvoiceDefaults} style={{ background:'var(--black)', color:'var(--white)', border:'none', padding:'8px 18px', fontSize:11, letterSpacing:'0.1em', cursor:savingInvoiceDefaults ? 'wait' : 'pointer' }}>{savingInvoiceDefaults ? '儲存中…' : '儲存'}</button>
                      <button type="button" disabled={savingInvoiceDefaults} onClick={() => { setEditingInvoiceDefaults(false); setInvoiceDefaultsError(''); }} style={{ background:'none', color:'var(--dark)', border:'1px solid var(--light)', padding:'8px 18px', fontSize:11, letterSpacing:'0.1em', cursor:'pointer' }}>取消</button>
                    </div>
                  </form>
                ) : (
                  <div>
                    <div style={{ fontSize:10, color:'var(--dark)', marginBottom:3 }}>公司抬頭</div>
                    <div style={{ fontSize:13, color:user.defaultInvoiceCompanyName ? 'var(--black)' : 'var(--mid)', lineHeight:1.6 }}>{user.defaultInvoiceCompanyName || '尚未設定'}</div>
                    <div style={{ fontSize:10, color:'var(--dark)', margin:'9px 0 3px' }}>統一編號</div>
                    <div style={{ fontSize:13, color:user.defaultInvoiceTaxId ? 'var(--black)' : 'var(--mid)' }}>{user.defaultInvoiceTaxId || '尚未設定'}</div>
                  </div>
                )}
                </div>
              )}
              {!canAccessProfessionalCatalog(user) && (
                <div style={{ marginTop:4, padding:'16px', background:'var(--accent-tint)', borderLeft:'2px solid var(--accent)' }}>
                  {proAppStatus === 'pending' ? (
                    <>
                      <div style={{ fontSize:11, letterSpacing:'0.1em', color:'var(--accent)', textTransform:'uppercase', marginBottom:6 }}>美容師申請審核中</div>
                      <p style={{ fontSize:12, color:'var(--dark)', lineHeight:1.7 }}>我們正在審核您的申請，通過後將自動開通專業會員功能。</p>
                    </>
                  ) : proAppStatus === 'rejected' ? (
                    <>
                      <div style={{ fontSize:11, letterSpacing:'0.1em', color:'#c0392b', textTransform:'uppercase', marginBottom:6 }}>申請未通過</div>
                      <p style={{ fontSize:12, color:'var(--dark)', lineHeight:1.7, marginBottom:10 }}>如有疑問請透過 LINE 聯繫客服。</p>
                      <button onClick={() => goProfessionalApply(user, setPage)} style={{ background:'none', border:'none', padding:0, fontSize:12, color:'var(--dark)', cursor:'pointer', fontFamily:'var(--font-body)', textDecoration:'underline', letterSpacing:'0.04em' }}>重新申請 →</button>
                    </>
                  ) : (
                    <>
                      <div style={{ fontSize:11, letterSpacing:'0.1em', color:'var(--accent)', textTransform:'uppercase', marginBottom:6 }}>成為認證美容師</div>
                      <p style={{ fontSize:12, color:'var(--dark)', lineHeight:1.7, marginBottom:10 }}>享有院線商品購買資格及專業折扣。</p>
                      <button onClick={() => goProfessionalApply(user, setPage)} style={{ background:'none', border:'none', padding:0, fontSize:12, color:'var(--black)', cursor:'pointer', fontFamily:'var(--font-body)', letterSpacing:'0.08em', fontWeight:500 }}>申請專業會員 →</button>
                    </>
                  )}
                </div>
              )}
              {isAdmin && (
                <button onClick={openAdmin} style={{ marginTop:8, width:'fit-content', background:'var(--black)', color:'var(--white)', border:'1px solid var(--black)', padding:'10px 18px', fontSize:12, letterSpacing:'0.08em', cursor:'pointer', fontFamily:'var(--font-body)' }}>進入後台</button>
              )}
              <button onClick={onSignOut} style={{ marginTop:8, width:'fit-content', background:'none', color:'var(--dark)', border:'1px solid var(--light)', padding:'10px 18px', fontSize:12, letterSpacing:'0.08em', cursor:'pointer', fontFamily:'var(--font-body)' }}>登出</button>
            </div>
          </aside>

          <section>
            {lineBinding?.enabled && !lineBinding.bound && (
              <div style={{ marginBottom:20 }}>
                <LineBindingPrompt
                  binding={lineBinding}
                  notification="最新品牌消息、出貨與課程資訊"
                  returnPath={lineBindingReturnPath}
                  compact
                />
              </div>
            )}
            {requestedTab === 'courses' && courseHistoryError && (
              <p role="alert">無法載入課程。 <button type="button" onClick={retry}>重新載入</button></p>
            )}
            <div role="tablist" aria-label="會員專區內容" style={{ display:'flex', flexWrap:'wrap', columnGap:isMobile ? 20 : 32, borderBottom:'1px solid var(--light)', marginBottom:28 }}>
                {[['orders', '我的訂單'], ...(hasCoursesTab ? [['courses', '我的課程']] : []), ...(hasProfessionalTab ? [['professional', '專業資格']] : []), ...(hasRewardsTab ? [['rewards', '師資返饋金']] : [])].map(([value, label]) => (
                  <button key={value} type="button" role="tab" id={`account-tab-${value}`} aria-selected={accountTab === value} aria-controls={`account-panel-${value}`} onClick={() => setAccountTab(value)}
                    style={{ border:'none', borderBottom:accountTab === value ? '2px solid var(--black)' : '2px solid transparent', background:'none', color:accountTab === value ? 'var(--black)' : 'var(--mid)', padding:'12px 0', fontSize:14, fontFamily:'inherit', cursor:'pointer' }}>
                    {label}
                  </button>
                ))}
            </div>
            {showCoursesTab && <div role="tabpanel" id="account-panel-courses" aria-labelledby="account-tab-courses">
              <MyCoursesPanel courses={courses} />
            </div>}
            {showProfessionalTab && (
              <div role="tabpanel" id="account-panel-professional" aria-labelledby="account-tab-professional">
              <QuarterlySalesPanel
                sales={professionalSales}
                loading={professionalSalesLoading}
                error={professionalSalesError}
                isMobile={isMobile}
              />
              <ProfessionalRenewalPanel
                user={user}
                renewal={professionalRenewal}
                loading={professionalRenewalLoading}
                error={professionalRenewalError}
                isMobile={isMobile}
                onReload={loadProfessionalRenewal}
              />
              </div>
            )}
            {showRewardsTab && <div role="tabpanel" id="account-panel-rewards" aria-labelledby="account-tab-rewards"><InstructorRewardsPanel key={user.uid} userId={user.uid} /></div>}
            {!showProfessionalTab && !showRewardsTab && !showCoursesTab && (
              <div role="tabpanel" id="account-panel-orders" aria-labelledby="account-tab-orders">
            <ShoppingCreditPanel userId={user.uid} isMobile={isMobile} />
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'baseline', gap:16, marginBottom:22 }}>
              <h2 style={{ fontFamily:'var(--font-display)', fontSize:isMobile ? 24 : 32, fontWeight:300, color:'var(--black)' }}>我的訂單</h2>
              <span style={{ fontSize:12, color:'var(--dark)' }}>{orders.length} 筆</span>
            </div>

            {loading && <div style={{ fontSize:13, color:'var(--dark)', padding:'28px 0', borderTop:'1px solid var(--light)' }}>正在載入訂單...</div>}
            {error && <div style={{ fontSize:13, color:'#991b1b', background:'#fef2f2', border:'1px solid #fecaca', padding:'14px 16px', marginBottom:18 }}>{error}</div>}
            {!loading && !error && orders.length === 0 && (
              <div style={{ borderTop:'1px solid var(--light)', padding:'32px 0' }}>
                <p style={{ fontSize:14, color:'var(--dark)', lineHeight:1.8, marginBottom:18 }}>目前沒有訂單紀錄。</p>
                <button onClick={() => setPage('shop')} style={{ background:'var(--black)', color:'var(--white)', border:'none', padding:'12px 24px', fontSize:12, letterSpacing:'0.12em', cursor:'pointer', fontFamily:'var(--font-body)' }}>前往購物</button>
              </div>
            )}

            <div style={{ display:'grid', gap:14 }}>
              {orders.map(order => {
                const items = Array.isArray(order.items) ? order.items : [];
                const isHistorical = order.order_source === 'historical_manual';
                const isAssisted = order.order_source === 'admin_assisted';
                const paymentDueTime = new Date(order.payment_due_at || '').getTime();
                const paymentExpired = Number.isFinite(paymentDueTime) && paymentDueTime <= Date.now();
                const paymentSummary = paymentSummaries[order.id];
                const paymentState = paymentSummary?.payment_state
                  || (['paid', 'preparing', 'ready_for_pickup', 'picked_up', 'shipped', 'delivered'].includes(order.status)
                    ? 'paid'
                    : ['awaiting_confirm', 'unpaid'].includes(order.status)
                      ? 'pending'
                      : order.status === 'cancelled' ? 'cancelled' : '');
                const canRetryPayment = !isAssisted && paymentSummary?.can_retry === true && paymentState !== 'retry_available';
                const canResumePayment = ['awaiting_confirm', 'unpaid'].includes(order.status)
                  && !paymentExpired
                  && !['paid', 'settling', 'payment_review'].includes(paymentState)
                  && !canRetryPayment;
                return (
                  <div key={order.id} style={{ border:'1px solid var(--light)', padding:isMobile ? 16 : 20, background:'var(--white)' }}>
                    <div style={{ display:'flex', justifyContent:'space-between', gap:16, alignItems:'flex-start', marginBottom:14 }}>
                      <div>
                        <div style={{ fontSize:12, color:'var(--dark)', marginBottom:5 }}>訂單編號</div>
                        <div style={{ fontSize:14, color:'var(--black)', fontWeight:500, wordBreak:'break-all' }}>{order.id}</div>
                      </div>
                      <div style={{ display:'flex', gap:6, flexWrap:'wrap', justifyContent:'flex-end' }}>
                        {!isHistorical && paymentState && <span style={{ flexShrink:0, fontSize:10, letterSpacing:'0.06em', border:`1px solid ${getPaymentStateColor(paymentState)}`, color:getPaymentStateColor(paymentState), padding:'5px 8px' }}>{getPaymentStateLabel(paymentState)}</span>}
                        <span style={{ flexShrink:0, fontSize:11, letterSpacing:'0.08em', border:'1px solid var(--accent)', background:'var(--accent-tint)', color:'var(--black)', padding:'5px 9px' }}>{isHistorical ? '歷史訂單 · 已完成' : getOrderStatusLabel(order.status)}</span>
                      </div>
                    </div>
                    <div style={{ display:'grid', gridTemplateColumns:isMobile ? '1fr' : '1fr auto', gap:isMobile ? 12 : 24, borderTop:'1px solid var(--light)', paddingTop:14 }}>
                      <div style={{ display:'grid', gap:8 }}>
                        {items.map((item, idx) => (
                          <div key={`${order.id}-${idx}`} style={{ display:'flex', justifyContent:'space-between', gap:12, fontSize:13, color:'var(--dark)', lineHeight:1.6 }}>
                            <span>
                              {item.name || item.nameZh || '商品'} × {item.qty || 1}
                              {!isHistorical && item.fulfillment && (
                                <span style={{ display:'block', fontSize:12, color: item.fulfillment_type === 'preorder' ? 'var(--accent)' : 'var(--dark)' }}>{item.fulfillment_type === 'loading' ? '庫存資料載入中' : `${item.fulfillment} · ${item.shipping_time || ''}`}</span>
                              )}
                              {isHistorical && item.size && <span style={{ display:'block', fontSize:12, color:'var(--dark)' }}>{item.size}</span>}
                            </span>
                            {item.price != null && <span>NT$ {Number(item.price).toLocaleString()}</span>}
                          </div>
                        ))}
                        <OrderPriceAdjustments order={order} />
                        {order.fulfillment_method === 'onsite_pickup' && (
                          <div style={{ marginTop:4, padding:'12px 14px', background:'var(--accent-tint)', border:'1px solid var(--accent)', fontSize:12, color:'var(--dark)' }}>
                            客訂商品現場自取{order.status === 'ready_for_pickup' ? '，商品已可取貨' : order.status === 'picked_up' ? '，已完成取貨' : '，目前正在處理中'}。
                          </div>
                        )}
                        {order.fulfillment_method === 'cvs_pickup' && (
                          <div style={{ marginTop:4, padding:'12px 14px', background:'var(--off-white)', border:'1px solid var(--light)' }}>
                            <CvsOrderDelivery orderId={order.id} status={order.status} />
                          </div>
                        )}
                        {!['onsite_pickup','cvs_pickup'].includes(order.fulfillment_method) && order.tracking && (
                          <div style={{ marginTop:4, padding:'12px 14px', background:'var(--off-white)', border:'1px solid var(--light)' }}>
                            <div style={{ fontSize:12, color:'var(--dark)', marginBottom:5 }}>物流公司：順豐速運</div>
                            <div style={{ fontSize:12, color:'var(--dark)', marginBottom:10 }}>托運單號：{order.tracking}</div>
                            {order.shipped_at && <div style={{ fontSize:11, color:'var(--dark)', marginBottom:10 }}>出貨時間：{shipmentTime(order.shipped_at)}</div>}
                            <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
                              <button type="button" onClick={() => copyTracking(order.tracking)} style={{ border:'1px solid var(--light)', background:'var(--white)', color:'var(--dark)', padding:'7px 10px', fontSize:11, cursor:'pointer', fontFamily:'inherit' }}>
                                {copiedTracking === order.tracking ? '已複製' : '複製單號'}
                              </button>
                              <a href={SF_EXPRESS_TRACKING_URL} target="_blank" rel="noreferrer" style={{ border:'1px solid var(--black)', background:'var(--black)', color:'var(--white)', padding:'7px 10px', fontSize:11, textDecoration:'none' }}>前往順豐查件</a>
                            </div>
                            <p style={{ fontSize:11, color:'var(--dark)', lineHeight:1.7, marginTop:10 }}>
                              後續派送或取件通知以順豐電話、簡訊或 APP 推播為準，請保持收件電話暢通。
                            </p>
                          </div>
                        )}
                      </div>
                      <div style={{ textAlign:isMobile ? 'left' : 'right' }}>
                        <div style={{ fontSize:12, color:'var(--dark)', marginBottom:5 }}>{order.transaction_date || order.date || order.created_at?.slice(0, 10) || ''}</div>
                        {Number(order.shopping_credit_amount) > 0 || Number(order.reward_credit_amount) > 0 ? <>
                          <div style={{ fontSize:12, color:'var(--dark)' }}>訂單總額 NT$ {Number(order.total || 0).toLocaleString()}</div>
                          {Number(order.shopping_credit_amount) > 0 && <div style={{ fontSize:12, color:'var(--dark)', marginTop:4 }}>購物金折抵 −NT$ {Number(order.shopping_credit_amount).toLocaleString()}</div>}
                          {Number(order.reward_credit_amount) > 0 && <div style={{ fontSize:12, color:'var(--dark)', marginTop:4 }}>返饋金折抵 −NT$ {Number(order.reward_credit_amount).toLocaleString()}</div>}
                          <div style={{ fontFamily:'var(--font-display)', fontSize:20, color:'var(--black)', marginTop:6 }}>
                            {order.payment_amount == null
                              || !Number.isFinite(Number(order.payment_amount))
                              || Math.abs(Number(order.total) - Number(order.shopping_credit_amount || 0) - Number(order.reward_credit_amount || 0) - Number(order.payment_amount)) > 0.001
                              ? '尚需付款金額待確認'
                              : `尚需付款 NT$ ${Number(order.payment_amount).toLocaleString()}`}
                          </div>
                        </> : <div style={{ fontFamily:'var(--font-display)', fontSize:20, color:'var(--black)' }}>NT$ {Number(order.total || 0).toLocaleString()}</div>}
                        {(canResumePayment || canRetryPayment) && (
                          <button
                            type="button"
                            onClick={() => isAssisted ? openAssistedPayment(order) : canRetryPayment ? retryFailedPayment(order) : openPendingPayment(order)}
                            disabled={openingPaymentOrder === order.id}
                            style={{ marginTop:12, border:'1px solid var(--black)', background:'var(--black)', color:'var(--white)', padding:'9px 12px', fontSize:11, letterSpacing:'0.08em', cursor:openingPaymentOrder === order.id ? 'wait' : 'pointer', fontFamily:'inherit', opacity:openingPaymentOrder === order.id ? 0.65 : 1 }}
                          >
                            {openingPaymentOrder === order.id ? (isAssisted ? '正在開啟…' : canRetryPayment ? '正在確認付款狀態…' : '正在讀取…') : (isAssisted ? '確認明細與付款' : canRetryPayment ? (paymentState === 'failed' ? '重新付款' : '繼續付款') : '查看付款資訊')}
                          </button>
                        )}
                        {paymentExpired && ['awaiting_confirm', 'unpaid'].includes(order.status) && (
                          <div style={{ marginTop:10, fontSize:11, color:'#8a3c2c' }}>付款期限已過</div>
                        )}
                      </div>
                    </div>
                    {order.order_source === 'online' && ['pending','failed','link_expired','settling','payment_review','payment_unverified','expired','cancelled'].includes(paymentState) && (
                      <StorefrontPaymentReview access={{ orderNo:order.id }} setPage={setPage} />
                    )}
                    {paymentErrors[order.id] && (
                      <div role="alert" style={{ marginTop:12, border:'1px solid #fecaca', background:'#fef2f2', color:'#991b1b', padding:'10px 12px', fontSize:12, lineHeight:1.6 }}>
                        {paymentErrors[order.id]}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
