import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import CheckoutField from '../components/checkout/CheckoutField.jsx';
import CvsStorePicker from '../components/checkout/CvsStorePicker.jsx';
import CheckoutOrderSummary from '../components/checkout/CheckoutOrderSummary.jsx';
import ProductRecommendations from '../components/product/ProductRecommendations.jsx';
import { addRecommendationToCart, isRecommendationProductAvailable } from '../domain/productRecommendations.js';
import CheckoutSteps from '../components/checkout/CheckoutSteps.jsx';
import PriceUpdateNotice from '../components/checkout/PriceUpdateNotice.jsx';
import { removePurchasedItems } from '../services/cartStorage.js';
import PaymentMethodOptions from '../components/checkout/PaymentMethodOptions.jsx';
import PaymentInfo from '../components/checkout/PaymentInfo.jsx';
import LineBindingPrompt from '../components/account/LineBindingPrompt.jsx';
import useIsMobile from '../hooks/useIsMobile.js';
import { isProfessionalMember, getMemberPrice, getMemberRole } from '../domain/catalog.jsx';
import { getOrderPaymentAmounts } from '../domain/orderPaymentAmounts.js';
import { getProfessionalOrderProgress, hasProfessionalOrderRules } from '../domain/memberShopping.js';
import { calculateDiscount } from '../domain/promotions.js';
import {
  areAllCustomOrderItems,
  calculateShipping,
  FULFILLMENT_DELIVERY,
  FULFILLMENT_CVS_PICKUP,
  FULFILLMENT_ONSITE_PICKUP,
} from '../domain/shipping.js';
import {
  PAYMENT_METHODS,
  SINOPAC_NOTIFY_API,
  SINOPAC_PAYMENT_API,
  extractPaymentLink,
  getPaymentResultStatus,
  getSinopacPaymentError,
  safeTrim,
} from '../domain/payments.js';
import { createAuthoritativeOrder, quoteAuthoritativeOrder, recoverAuthoritativeOrder } from '../services/orders.js';
import { createSinopacPayment, querySinopacPayment, retrySinopacPayment } from '../services/paymentApi.js';
import { beginCheckoutAttempt, checkoutErrorDetails } from '../services/checkoutEvents.js';
import { getCheckoutRequest, prepareCheckoutRequest, clearCheckoutRequest, isDefiniteOrderRejection } from '../services/checkoutRequest.js';
import '../components/account/InstructorRewards.css';
import {getMyRewardCredit} from '../services/instructorRewards.js';
import { CVS_PICKUP_ENABLED, ECPAY_CVS_TEST_ENABLED, PAYMENT_ENABLED } from '../config/runtime.js';
import { OFFICIAL_LINE_URL } from '../config/officialContact.json';
import { formatShoppingCreditDate } from '../domain/shoppingCredit.js';
import { getMyShoppingCredit } from '../services/shoppingCredit.js';
import { getMyAppendableShippingGroup } from '../services/shippingGroups.js';
import {
  clearPendingPayment,
  getPendingPayment,
  isCheckoutPaymentUnconfirmed,
  isTerminalPaymentState,
  savePendingPayment,
} from '../services/pendingPayment.js';

function purchasedOrderItems(items = []) {
  return items.filter(item => item.line_type !== 'gift' && !item.is_gift)
    .map(item => ({ id: item.product_id || item.id, variantId: String(item.variant_id || item.variantId || ''), qty: Number(item.qty) }));
}

function rememberCheckoutOrder(orderNo) {
  window.history.replaceState({ ...window.history.state, checkoutPaymentOrderNo: orderNo }, '');
}

export default function CheckoutPage({ cart:storeCart, cartReady = true, checkoutPaymentOrderNo, checkoutReplacement,
  onCartPurchased, setCart, setPage, user, promotions = [], products = [], lineBinding }) {
  const checkoutScope = checkoutReplacement?.originalOrderNo || '';
  const replacementCart = useMemo(() => checkoutReplacement?.items.filter(item => item.line_type !== 'gift').map(item => ({
    ...item,id:Number(item.product_id || item.id),variantId:item.variant_id || item.variantId || '',
    nameZh:item.nameZh || item.name,price:Number(item.unit_price ?? item.price),
  })), [checkoutReplacement]);
  const cart = replacementCart || storeCart;
  const isLineEmail = user?.email?.startsWith('line.');
  const [step, setStep] = useState(1);
  const [form, setForm] = useState({
    name: '',
    phone: '',
    email: isLineEmail ? '' : (user?.email || ''),
    city: '',
    district: '',
    address: '',
    note: '',
  });
  const [invoiceType, setInvoiceType] = useState('personal');
  const [invoiceCompanyName, setInvoiceCompanyName] = useState(
    isProfessionalMember(user) ? (user?.defaultInvoiceCompanyName || '') : '',
  );
  const [invoiceTaxId, setInvoiceTaxId] = useState(
    isProfessionalMember(user) ? (user?.defaultInvoiceTaxId || '') : '',
  );
  const [invoiceError, setInvoiceError] = useState('');
  const [orderNo, setOrderNo] = useState('');
  const [paymentMethod, setPaymentMethod] = useState(checkoutReplacement?.method || 'atm');
  const [fulfillmentMethod, setFulfillmentMethod] = useState(FULFILLMENT_DELIVERY);
  const [cvsSelection, setCvsSelection] = useState(null);
  const [cvsCarrier, setCvsCarrier] = useState('7eleven');
  const [cvsError, setCvsError] = useState('');
  const cvsAvailable = CVS_PICKUP_ENABLED && !checkoutReplacement;
  const cvsAcceptance = cvsAvailable && fulfillmentMethod === FULFILLMENT_CVS_PICKUP
    && import.meta.env.VITE_ECLADO_ENV === 'preview';
  const checkoutPaymentMethods = cvsAcceptance ? ['atm', 'card'] : undefined;
  const selectCvsStore = useCallback(selection => { setCvsSelection(selection); setCvsError(''); }, []);
  const [paymentResult, setPaymentResult] = useState(null);
  const [paymentSnapshot, setPaymentSnapshot] = useState(null);
  const [paymentSummary, setPaymentSummary] = useState(null);
  const cvsLabel = (paymentSummary?.cvsStore?.carrier || cvsCarrier) === 'family' ? '全家超商取貨' : '7-ELEVEN 超商取貨';
  const [paymentError, setPaymentError] = useState('');
  const [paymentState, setPaymentState] = useState('pending');
  const checkoutOwner = user?.uid || 'guest';
  const [storedPayment] = useState(() => {
    if (checkoutReplacement && !checkoutPaymentOrderNo) return null;
    const payment = getPendingPayment(checkoutPaymentOrderNo);
    if (!payment || (payment.checkoutOwner && payment.checkoutOwner !== checkoutOwner)) return null;
    if (checkoutPaymentOrderNo === '' && !isCheckoutPaymentUnconfirmed(payment)) return null;
    return payment;
  });
  const activePayment = useRef(storedPayment);
  const [initialOrderRequest] = useState(() => getCheckoutRequest(user?.uid,checkoutScope));
  const [restoringPayment, setRestoringPayment] = useState(!!storedPayment && !initialOrderRequest);
  const [recoveringOrder, setRecoveringOrder] = useState(!!initialOrderRequest);
  const [orderRecoveryError, setOrderRecoveryError] = useState('');
  const recoveryMounted = useRef(true);
  const orderRecoveryRef = useRef(false);
  const paymentQueryRef = useRef(null);
  const [submitting, setSubmitting] = useState(false);
  const [couponInput, setCouponInput] = useState('');
  const [appliedCouponCode, setAppliedCouponCode] = useState('');
  const [couponQuote, setCouponQuote] = useState(null);
  const [couponState, setCouponState] = useState({ loading: false, error: '' });
  const [automaticQuote, setAutomaticQuote] = useState({ key: '', summary: null, error: '' });
  const [shoppingCredit, setShoppingCredit] = useState({ available: 0, loading: false, error: '' });
  const [useShoppingCredit, setUseShoppingCredit] = useState(false);
  const [shoppingCreditAmount, setShoppingCreditAmount] = useState(0);
  const [rewardCredit,setRewardCredit]=useState({available:0,loading:false,error:'',ready:false});
  const [rewardCreditAmount,setRewardCreditAmount]=useState(0);
  const [useRewardCredit,setUseRewardCredit]=useState(false);
  const [walletRevision,setWalletRevision]=useState(0);
  const [shippingGroup, setShippingGroup] = useState(null);
  const [shippingGroupError, setShippingGroupError] = useState('');
  const submittingRef = useRef(false);
  const [priceReview, setPriceReview] = useState(null);
  const priceNoticeRef = useRef(null);
  const errorAttemptRef = useRef(null);
  const invoiceDefaultsLoadedRef = useRef(false);
  const [copiedAtmNo, setCopiedAtmNo] = useState(false);
  const isMobile = useIsMobile();
  const checkoutFieldsRef = useRef(null);
  const previousStepRef = useRef(step);
  useLayoutEffect(() => {
    // A new checkout starts at the top regardless of the previous page's scroll.
    window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
  }, []);
  useLayoutEffect(() => {
    if (previousStepRef.current === step) return;
    previousStepRef.current = step;
    if (step === 3) {
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    } else if (isMobile && checkoutFieldsRef.current) {
      // Align the new step below the fixed navigation, past the order summary.
      const top = window.scrollY + checkoutFieldsRef.current.getBoundingClientRect().top - 84;
      window.scrollTo({ top: Math.max(0, top), behavior: 'instant' });
    } else if (step === 2) {
      window.scrollTo(0, 0);
    }
  }, [step, isMobile]);
  useEffect(() => {
    if (paymentError && errorAttemptRef.current) {
      const { attempt, details } = errorAttemptRef.current;
      attempt.record('error_shown', details);
      errorAttemptRef.current = null;
    }
  }, [paymentError]);

  const automaticQuoteKey = JSON.stringify([user?.uid, user?.role, fulfillmentMethod, walletRevision,
    cart.map(item => [item.id, item.variantId || item.variant_id || item.variantSize, item.qty, getMemberPrice(item, user)])]);
  const automaticSummary = automaticQuote.key === automaticQuoteKey ? automaticQuote.summary : null;
  const automaticNotice = automaticQuote.key !== automaticQuoteKey ? '正在確認活動優惠…'
    : automaticQuote.error ? '優惠金額暫時無法確認，將於確認訂單時重新計算。' : '';
  // Browser arithmetic is only a temporary fallback while the server resolves
  // authoritative member prices and the complete automatic allocation.
  const { subtotal, discount, finalSubtotal, promotion } =
    calculateDiscount(cart, promotions, user);
  const canPickup = areAllCustomOrderItems(cart);
  const deliveryShipping = fulfillmentMethod === FULFILLMENT_DELIVERY && automaticSummary
    ? automaticSummary.shipping : calculateShipping(cart, user, finalSubtotal, FULFILLMENT_DELIVERY, shippingGroup);
  const shipping = calculateShipping(
    cart,
    user,
    finalSubtotal,
    fulfillmentMethod,
    fulfillmentMethod === FULFILLMENT_DELIVERY ? shippingGroup : null,
  );
  const total = finalSubtotal + shipping;
  const baseCheckoutSummary = couponQuote || automaticSummary || {
    subtotal, discount, finalSubtotal, promotion, coupon: null, shipping, total,
    shippingGroup: fulfillmentMethod === FULFILLMENT_DELIVERY ? shippingGroup : null,
    isAdditionalOrder: fulfillmentMethod === FULFILLMENT_DELIVERY && Boolean(shippingGroup?.id),
  };
  const eligibleMerchandiseAmount = Math.max(
    0,
    Number(baseCheckoutSummary.subtotal || 0) - Number(baseCheckoutSummary.discount || 0),
  );
  const maximumShoppingCredit = user?.uid
    ? Math.max(0, Math.min(
      Number(shoppingCredit.available || 0),
      Math.floor(eligibleMerchandiseAmount),
      Math.floor(Number(baseCheckoutSummary.total || 0) - 1),
    ))
    : 0;
  const shoppingCreditSwitchDisabled = shoppingCredit.loading || (!useShoppingCredit && maximumShoppingCredit <= 0);
  const appliedShoppingCredit = useShoppingCredit
    ? Math.min(Math.max(0, Math.floor(Number(shoppingCreditAmount) || 0)), maximumShoppingCredit)
    : 0;
  const maximumRewardCredit=getMemberRole(user)==='instructor'?Math.max(0,Math.min(rewardCredit.available,Math.floor(eligibleMerchandiseAmount)-appliedShoppingCredit,Math.floor(Number(baseCheckoutSummary.total||0)-1)-appliedShoppingCredit)):0;
  const appliedRewardCredit=useRewardCredit?Math.min(Math.max(0,Math.floor(Number(rewardCreditAmount)||0)),maximumRewardCredit):0;
  const checkoutSummary = {
    ...baseCheckoutSummary,
    shoppingCreditAmount: appliedShoppingCredit,
    rewardCreditAmount:appliedRewardCredit,
    paymentTotal: Number(baseCheckoutSummary.total || 0) - appliedShoppingCredit - appliedRewardCredit,
  };
  const checkoutContextKey = JSON.stringify([user?.uid, user?.role, fulfillmentMethod, cvsSelection?.token,
    cart.map(item => [item.id, item.variantId || item.variant_id || item.variantSize, item.qty, getMemberPrice(item, user)]),
    paymentMethod, appliedCouponCode, form, invoiceType, invoiceCompanyName, invoiceTaxId,
    appliedShoppingCredit, appliedRewardCredit, rewardCredit.ready]);
  const checkoutContextRef = useRef(checkoutContextKey);
  checkoutContextRef.current = checkoutContextKey;

  useEffect(() => {
    setPriceReview(current => current && current.context !== checkoutContextKey ? null : current);
  }, [checkoutContextKey]);
  useLayoutEffect(() => {
    if (!priceReview || !priceNoticeRef.current) return;
    // Stop on this screen and bring the notice next to the submit button into
    // view, including when a mobile user starts at the bottom of checkout.
    priceNoticeRef.current.focus({ preventScroll: true });
    priceNoticeRef.current.scrollIntoView({ block: 'center', behavior: 'instant' });
  }, [priceReview]);
  const activeShippingGroup = baseCheckoutSummary.shippingGroup || (
    fulfillmentMethod === FULFILLMENT_DELIVERY ? shippingGroup : null
  );
  const additionalOrderProgress = getProfessionalOrderProgress(
    eligibleMerchandiseAmount,
    user,
    activeShippingGroup,
  );

  const STEPS = ['收件資訊', '確認付款', '完成'];
  const recoveringCheckoutPayment = step === 2 && Boolean(paymentResult?.attemptNo);

  function hydrateStoredPayment(payment, state) {
    activePayment.current = payment;
    const method = PAYMENT_METHODS[payment.method] || PAYMENT_METHODS.atm;
    const summary = payment.summary || {
      subtotal: payment.amount,
      discount: 0,
      finalSubtotal: payment.amount,
      promotion: null,
      shipping: 0,
      total: payment.amount,
      items: [],
    };
    setOrderNo(payment.orderNo);
    setPaymentMethod(payment.method || 'atm');
    setFulfillmentMethod(summary.fulfillmentMethod || FULFILLMENT_DELIVERY);
    setPaymentSummary(summary);
    setPaymentSnapshot(summary.items || []);
    setPaymentResult({
      method: payment.method,
      methodLabel: payment.methodLabel || method.label,
      request: { paymentToken: payment.paymentToken },
      attemptNo: payment.attemptNo,
      response: payment.response || {},
      paymentDeadline: payment.paymentDeadline || null,
      paymentLink: payment.paymentLink || '',
      linkExpiresAt: payment.linkExpiresAt || '',
      paymentDueAt: payment.paymentDueAt || '',
      lookupCode: payment.lookupCode || '',
      orderEmailSent: typeof payment.orderEmailSent === 'boolean' ? payment.orderEmailSent : null,
      insertError: '',
    });
    setPaymentState(state);
    setStep(payment.attemptNo && ['retry_available', 'initiated', 'error'].includes(state) ? 2 : 3);
  }

  function finishOrderCheckout(payment, purchasedItems = []) {
    if (payment.checkoutRequestKey && getCheckoutRequest(user?.uid,checkoutScope)?.key === payment.checkoutRequestKey) {
      clearCheckoutRequest(user?.uid,checkoutScope);
    }
    if (!purchasedItems.length || checkoutReplacement) return;
    if (onCartPurchased) onCartPurchased(purchasedItems);
    else setCart(previous => removePurchasedItems(previous, purchasedItems));
  }

  async function restorePayment(savedPayment = activePayment.current, { background = false, resume = true } = {}) {
    if (!savedPayment || (background && paymentQueryRef.current)) return;
    const paymentAtStart = activePayment.current;
    const query = {};
    paymentQueryRef.current = query;
    const isCurrentQuery = () => recoveryMounted.current
      && paymentQueryRef.current === query && activePayment.current === paymentAtStart;
    if (!background) {
      setRestoringPayment(true);
      setPaymentError('');
    }
    try {
      const result = await querySinopacPayment({ ...savedPayment, resume });
      if (!isCurrentQuery()) return;
      const gatewayState = getPaymentResultStatus(result.response);
      const deadlineTime = new Date(
        result.order?.payment_due_at || savedPayment.paymentDueAt || '',
      ).getTime();
      const deadlineExpired = Number.isFinite(deadlineTime) && deadlineTime <= Date.now();
      let state = result.paymentState
        || (gatewayState !== 'pending' ? gatewayState : deadlineExpired ? 'expired' : 'pending');
      const wasUnconfirmed = isCheckoutPaymentUnconfirmed(savedPayment);
      const instruction = result.instruction;
      const attemptNo = instruction?.attempt_no || savedPayment.attemptNo;
      const sameAttempt = !instruction?.attempt_no || instruction.attempt_no === savedPayment.attemptNo;
      const payment = {
        ...savedPayment,
        attemptNo,
        linkExpiresAt: result.linkExpiresAt || savedPayment.linkExpiresAt,
        paymentDueAt: result.order?.payment_due_at || savedPayment.paymentDueAt,
        paymentLink: instruction?.payment_url || extractPaymentLink(result.response) || (sameAttempt ? savedPayment.paymentLink : ''),
        lookupCode: result.guestLookupCode || savedPayment.lookupCode,
        orderEmailSent: result.guestLookupCode ? Boolean(instruction?.order_email_sent_at) : savedPayment.orderEmailSent,
        response: {
          ...result.response,
          ...(sameAttempt ? savedPayment.response : {}),
          ...(instruction?.atm_account ? { ATMParam: { AtmPayNo: instruction.atm_account } } : {}),
          ...(instruction?.provider_transaction_no ? { TSNo: instruction.provider_transaction_no } : {}),
        },
      };
      const hasPaymentInstructions = (payment.method || 'atm') === 'atm'
        ? Boolean(payment.response.ATMParam?.AtmPayNo) : Boolean(payment.paymentLink);
      if (wasUnconfirmed && state === 'pending' && !hasPaymentInstructions) {
        state = 'initiated';
      }
      payment.checkoutIncomplete = (wasUnconfirmed && state === 'initiated') || state === 'retry_available';
      if (result.order?.shopping_credit_amount != null && result.order?.payment_amount != null) {
        const { total, shoppingCreditAmount, rewardCreditAmount, paymentAmount } = getOrderPaymentAmounts(result.order);
        payment.amount = paymentAmount;
        payment.summary = {
          ...savedPayment.summary,
          total,
          shoppingCreditAmount,
          rewardCreditAmount,
          paymentTotal: paymentAmount,
        };
      }
      const terminal = isTerminalPaymentState(state) && state !== 'failed';
      if (terminal) {
        clearPendingPayment(savedPayment.orderNo);
        if (checkoutPaymentOrderNo === undefined && !wasUnconfirmed && cart.length > 0) return;
      }
      const saved = !terminal && savePendingPayment(payment);
      if (wasUnconfirmed && !payment.checkoutIncomplete && (terminal || saved) && (!attemptNo || payment.checkoutRequestKey)) {
        const purchased = ['pending', 'paid', 'link_expired'].includes(state)
          ? purchasedOrderItems(payment.summary?.items) : [];
        finishOrderCheckout(payment, purchased);
      }
      if (wasUnconfirmed) rememberCheckoutOrder(payment.orderNo);
      hydrateStoredPayment(payment, state);
      return state;
    } catch (error) {
      if (!isCurrentQuery()) return;
      if (['ORDER_NOT_FOUND', 'PAYMENT_ACCESS_INVALID'].includes(error?.code)) {
        clearPendingPayment(savedPayment.orderNo);
        setPage('shop');
        return;
      }
      if (!background) hydrateStoredPayment(savedPayment, 'error');
    } finally {
      if (paymentQueryRef.current === query) {
        paymentQueryRef.current = null;
        if (!background && recoveryMounted.current) setRestoringPayment(false);
      }
    }
  }

  useEffect(() => {
    let active = true;
    if (!cart.length) return () => { active = false; };
    const timer = setTimeout(() => {
      quoteAuthoritativeOrder({ items: cart, fulfillmentMethod }).then(quote => {
        if (active) setAutomaticQuote({ key: automaticQuoteKey, summary: toPaymentSummary(quote), error: '' });
      }).catch(error => {
        if (active) setAutomaticQuote({ key: automaticQuoteKey, summary: null, error: error?.message || '暫時無法確認活動優惠' });
      });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [automaticQuoteKey]);

  useEffect(() => {
    if (!user?.uid || invoiceDefaultsLoadedRef.current) return;
    const canUseInvoiceDefaults = isProfessionalMember(user);
    setInvoiceCompanyName(canUseInvoiceDefaults ? (user.defaultInvoiceCompanyName || '') : '');
    setInvoiceTaxId(canUseInvoiceDefaults ? (user.defaultInvoiceTaxId || '') : '');
    invoiceDefaultsLoadedRef.current = true;
  }, [user?.uid, user?.role, user?.defaultInvoiceCompanyName, user?.defaultInvoiceTaxId]);

  useEffect(()=>{
    let alive=true;
    if(getMemberRole(user)!=='instructor'){setRewardCredit({available:0,loading:false,error:'',ready:false});return()=>{alive=false;};}
    setRewardCredit(state=>({...state,loading:true,error:''}));
    getMyRewardCredit().then(data=>{if(alive)setRewardCredit({available:Math.max(0,Number(data.available_balance)||0),loading:false,error:'',ready:true});})
      .catch(error=>{if(alive)setRewardCredit({available:0,loading:false,error:error.code==='PGRST202'?'':error.message||'返饋金餘額暫時無法載入。',ready:false});});
    return()=>{alive=false;};
  },[user?.uid,user?.role,walletRevision]);
  useEffect(()=>{setUseRewardCredit(false);setRewardCreditAmount(0);},[user?.uid,user?.role]);
  useEffect(()=>{setUseShoppingCredit(false);setShoppingCreditAmount(0);},[user?.uid]);
  useEffect(()=>{const focus=()=>setWalletRevision(r=>r+1);window.addEventListener('focus',focus);return()=>window.removeEventListener('focus',focus);},[]);
  useEffect(() => {
    let active = true;
    if (!user?.uid) {
      setShoppingCredit({ available: 0, loading: false, error: '' });
      return () => { active = false; };
    }
    setShoppingCredit(state => ({ ...state, loading: true, error: '' }));
    getMyShoppingCredit().then(({ data, error }) => {
      if (!active) return;
      if (error) {
        setShoppingCredit({ available: 0, loading: false, error: '購物金餘額暫時無法載入。' });
        return;
      }
      setShoppingCredit({
        available: Math.max(0, Number(data?.available_balance || 0)),
        nextExpiry: Array.isArray(data?.lots) ? data.lots.find(lot => lot.expires_on)?.expires_on : null,
        loading: false,
        error: '',
      });
    });
    return () => { active = false; };
  }, [user?.uid,walletRevision]);

  useEffect(() => {
    let active = true;
    setShippingGroup(null);
    setShippingGroupError('');
    if (!user?.uid || !hasProfessionalOrderRules(user)) return () => { active = false; };
    getMyAppendableShippingGroup()
      .then(group => { if (active) setShippingGroup(group); })
      .catch(error => {
        if (!active) return;
        setShippingGroupError(error?.message || '暫時無法確認合併出貨資格');
      });
    return () => { active = false; };
  }, [user?.uid, user?.role]);

  useEffect(() => {
    if (!canPickup && fulfillmentMethod === FULFILLMENT_ONSITE_PICKUP) {
      setFulfillmentMethod(FULFILLMENT_DELIVERY);
    }
  }, [canPickup, fulfillmentMethod]);

  const cartPricingKey = cart
    .map(item => `${item.id}:${item.variantId || item.variantSize || ''}:${item.qty}:${getMemberPrice(item, user)}`)
    .join('|');

  useEffect(() => {
    if (!appliedCouponCode) { setCouponQuote(null); return; }
    setAppliedCouponCode('');
    setCouponQuote(null);
    setCouponState({ loading: false, error: '購物內容或收件資料已變更，請重新套用優惠碼。' });
    // A coupon quote is a preview tied to these exact pricing inputs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cartPricingKey, fulfillmentMethod, form.email]);

  function setField(name) {
    return e => setForm(f => ({ ...f, [name]: e.target.value }));
  }

  function toPaymentSummary(authoritativeOrder) {
    const items = authoritativeOrder.items.map(item => ({ ...item }));
    return {
      subtotal: authoritativeOrder.subtotal,
      discount: authoritativeOrder.discount,
      finalSubtotal: authoritativeOrder.subtotal - authoritativeOrder.discount,
      promotion: authoritativeOrder.promotion,
      coupon: authoritativeOrder.coupon,
      adjustments: authoritativeOrder.adjustments,
      automaticAllocationVersion: authoritativeOrder.automatic_allocation_version ?? authoritativeOrder.pricing_snapshot?.automatic_allocation_version,
      automaticAllocations: authoritativeOrder.pricing_snapshot?.automatic_allocations ?? null,
      shipping: authoritativeOrder.shipping,
      total: authoritativeOrder.total,
      items,
      fulfillmentMethod: authoritativeOrder.fulfillment_method || fulfillmentMethod,
      cvsStore: authoritativeOrder.cvs_store || cvsSelection?.store,
      invoiceType: authoritativeOrder.invoice_type || invoiceType,
      invoiceCompanyName: authoritativeOrder.invoice_company_name || '',
      invoiceTaxId: authoritativeOrder.invoice_tax_id || '',
      shoppingCreditAmount: Number(authoritativeOrder.shopping_credit_amount || 0),
      rewardCreditAmount:Number(authoritativeOrder.reward_credit_amount||0),
    paymentTotal: Number(authoritativeOrder.payment_amount ?? authoritativeOrder.total),
      shippingGroup: authoritativeOrder.shippingGroup,
      isAdditionalOrder: authoritativeOrder.isAdditionalOrder,
    };
  }

  async function applyCoupon() {
    const code = couponInput.trim();
    if (!code) {
      setAppliedCouponCode('');
      setCouponQuote(null);
      setCouponState({ loading: false, error: '' });
      return;
    }
    setCouponState({ loading: true, error: '' });
    try {
      const quote = await quoteAuthoritativeOrder({
        items: cart,
        fulfillmentMethod,
        couponCode: code,
        email: form.email,
      });
      setCouponQuote(toPaymentSummary(quote));
      setAppliedCouponCode(code);
      setCouponState({ loading: false, error: '' });
    } catch (error) {
      setAppliedCouponCode('');
      setCouponQuote(null);
      setCouponState({ loading: false, error: error?.message || '優惠碼無法使用，請稍後再試。' });
    }
  }

  async function initializeOrderPayment(authoritativeOrder, checkoutAttempt, purchasedItems) {
    const paymentMethod = authoritativeOrder.payment_method || 'atm';
    const method = PAYMENT_METHODS[paymentMethod] || PAYMENT_METHODS.atm;
    let createdPayment = null;
    try {
      const authoritativeOrderNo = authoritativeOrder.order_id;
      checkoutAttempt.setOrder(authoritativeOrderNo);
      checkoutAttempt.record('order_received');
      setOrderNo(authoritativeOrderNo);
      const authoritativeSummary = toPaymentSummary(authoritativeOrder);
      setPaymentSnapshot(authoritativeSummary.items);
      setPaymentSummary(authoritativeSummary);
      createdPayment = {
        orderNo: authoritativeOrderNo,
        checkoutOwner,
        checkoutRequestKey: getCheckoutRequest(user?.uid,checkoutScope)?.key,
        checkoutIncomplete: true,
        paymentToken: authoritativeOrder.paymentToken,
        amount: authoritativeOrder.payment_amount,
        method: paymentMethod, methodLabel: method.label,
        paymentDueAt: authoritativeOrder.payment_due_at,
        summary: authoritativeSummary,
      };
      activePayment.current = createdPayment;
      savePendingPayment(createdPayment);
      rememberCheckoutOrder(authoritativeOrderNo);
      const recoveredStatus = authoritativeOrder.recovered_order_state;
      const terminal = ['paid','preparing','ready_for_pickup','picked_up','shipped','delivered'].includes(recoveredStatus) ? 'paid'
        : ['cancelled','returned'].includes(recoveredStatus) ? 'cancelled'
        : Date.parse(authoritativeOrder.payment_due_at) <= Date.now() ? 'expired' : null;
      if (terminal) {
        clearPendingPayment(authoritativeOrderNo);
        finishOrderCheckout(createdPayment, terminal === 'paid' ? purchasedItems : []);
        hydrateStoredPayment(createdPayment, terminal);
        return;
      }
      if (authoritativeOrder.gateway_created || (storedPayment?.orderNo === authoritativeOrderNo && storedPayment.attemptNo)) {
        await restorePayment({ ...createdPayment, ...(storedPayment?.orderNo === authoritativeOrderNo ? storedPayment : {}) });
        return;
      }

      const payload = {
        orderNo: authoritativeOrderNo,
        paymentToken: authoritativeOrder.paymentToken,
        amount: authoritativeOrder.payment_amount,
        payType: method.payType,
        returnUrl: `${SINOPAC_PAYMENT_API}/return?orderNo=${encodeURIComponent(authoritativeOrderNo)}`,
        backendUrl: `${SINOPAC_NOTIFY_API}?orderNo=${encodeURIComponent(authoritativeOrderNo)}`,
        qrCodeStatus: 'Y',
        Param1: authoritativeOrderNo,
        checkoutTrace: checkoutAttempt.trace,
        ...(checkoutReplacement ? { replacement:{ originalOrderNo:checkoutReplacement.originalOrderNo,
          token:checkoutReplacement.token,provider:checkoutReplacement.provider } } : {}),
      };
      if (method.choosePay) payload.choosePay = method.choosePay;

      checkoutAttempt.record('payment_requested');
      const paymentApiResult = await createSinopacPayment(payload);
      if (!recoveryMounted.current) return;
      checkoutAttempt.record('payment_received');
      const apiResponse = paymentApiResult.response;
      const sinopacError = getSinopacPaymentError(apiResponse);
      if (sinopacError) throw new Error(sinopacError);

      const paymentLink = extractPaymentLink(apiResponse);
      const nextPaymentResult = {
        method: paymentMethod,
        methodLabel: method.label,
        request: payload,
        attemptNo: paymentApiResult.attemptNo,
        response: apiResponse,
        paymentDeadline: paymentApiResult.paymentDeadline,
        paymentLink,
        linkExpiresAt: paymentApiResult.linkExpiresAt,
        paymentDueAt: paymentApiResult.order?.payment_due_at || authoritativeOrder.payment_due_at,
        lookupCode: paymentApiResult.guestLookupCode,
        orderEmailSent: paymentApiResult.orderEmailSent,
        insertError: '',
      };
      const completedPayment = {
        ...createdPayment,
        checkoutIncomplete: false,
        attemptNo: paymentApiResult.attemptNo,
        paymentLink,
        paymentDeadline: paymentApiResult.paymentDeadline,
        paymentDueAt: paymentApiResult.order?.payment_due_at || authoritativeOrder.payment_due_at,
        linkExpiresAt: paymentApiResult.linkExpiresAt,
        lookupCode: paymentApiResult.guestLookupCode,
        orderEmailSent: paymentApiResult.orderEmailSent,
        response: apiResponse,
      };
      activePayment.current = completedPayment;
      const saved = savePendingPayment(completedPayment);
      if (saved) {
        finishOrderCheckout(completedPayment, purchasedItems);
        checkoutAttempt.record('recovery_saved');
      }
      setPaymentResult({
        ...nextPaymentResult,
        recoveryWarning: saved ? '' : '請先記下訂單編號，暫勿重新整理頁面或重複下單。如需協助，請聯繫客服。',
      });
      setPaymentState('pending');
      setStep(3);
      checkoutAttempt.record('checkout_ready');
      if (paymentApiResult.attemptNo && paymentMethod !== 'atm' && paymentLink) window.location.assign(paymentLink);
    } catch (error) {
      if (createdPayment && recoveryMounted.current) {
        if (error.attemptNo) {
          const payment = { ...createdPayment, attemptNo:error.attemptNo, lookupCode:error.guestLookupCode };
          savePendingPayment(payment);
          hydrateStoredPayment(payment, error.code === 'PAYMENT_RETRY_AVAILABLE' ? 'retry_available' : 'initiated');
        } else {
          hydrateStoredPayment(createdPayment, 'error');
          if (['AbortError', 'TypeError'].includes(error.name) || error.code === 'PAYMENT_CONFIRMING') {
            void restorePayment(createdPayment, { background:true });
          }
        }
      }
      throw error;
    }
  }

  async function recoverPendingOrder() {
    const request = getCheckoutRequest(user?.uid,checkoutScope);
    if (!request || orderRecoveryRef.current) return;
    orderRecoveryRef.current = true;
    setRecoveringOrder(true);
    setOrderRecoveryError('');
    setPaymentError('');
    let found = null;
    const attempt = beginCheckoutAttempt();
    try {
      found = await recoverAuthoritativeOrder(request);
      if (!recoveryMounted.current) return;
      if (found) await initializeOrderPayment(found, attempt, purchasedOrderItems(found.items));
      else if (storedPayment) await restorePayment(storedPayment);
    } catch (error) {
      if (!recoveryMounted.current) return;
      if (found) setPaymentError('付款狀態待確認，請重新查詢原訂單，暫勿重複付款。');
      else setOrderRecoveryError('訂單狀態尚未確認，請先重新確認原訂單，暫勿重新下單。');
    } finally {
      attempt.finish();
      orderRecoveryRef.current = false;
      if (recoveryMounted.current) setRecoveringOrder(false);
    }
  }

  useEffect(() => {
    recoveryMounted.current = true;
    if (initialOrderRequest) void recoverPendingOrder();
    else if (storedPayment) void restorePayment(storedPayment);
    return () => { recoveryMounted.current = false; };
    // Recovery is scoped to this mounted identity, not profile focus refreshes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!recoveringCheckoutPayment || paymentState !== 'initiated' || submitting) return undefined;
    let cancelled = false;
    let timer;
    const delays = [2000, 5000, 10000, 15000];
    function schedule(index) {
      if (cancelled || index >= delays.length) return;
      timer = window.setTimeout(async () => {
        const state = await restorePayment(activePayment.current, { background:true });
        if (!state || state === 'initiated') schedule(index + 1);
      }, delays[index]);
    }
    schedule(0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
    // Capture the attempt, not other mutable checkout data that rerenders this page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderNo, recoveringCheckoutPayment, paymentState, paymentResult?.attemptNo, submitting]);

  const summaryStore = paymentSummary?.cvsStore || cvsSelection?.store;

  async function handleNext(e) {
    e.preventDefault();
    if (recoveringCheckoutPayment) return;
    if (!cartReady || recoveringOrder || orderRecoveryError) return;
    if (fulfillmentMethod === FULFILLMENT_CVS_PICKUP
      && (!cvsSelection?.token || Date.parse(cvsSelection.expiresAt) <= Date.now())) {
      setCvsSelection(null);
      setCvsError('請選擇有效的超商取貨門市。');
      setStep(1);
      return;
    }
    if (step === 1) {
      if (invoiceType === 'company') {
        if (!invoiceCompanyName.trim()) {
          setInvoiceError('請輸入公司抬頭');
          return;
        }
        if (!/^\d{8}$/.test(invoiceTaxId.trim())) {
          setInvoiceError('統一編號請輸入 8 位數字');
          return;
        }
      }
      setInvoiceError('');
      if (cvsAcceptance && !checkoutPaymentMethods.includes(paymentMethod)) setPaymentMethod('atm');
      setStep(2);
      return;
    }
    if (step !== 2) return;
    if (checkoutReplacement && checkoutReplacement.owner !== checkoutOwner) {
      setPaymentError('請使用原訂單的會員或訪客身分重新進入結帳。');
      return;
    }
    if (!PAYMENT_ENABLED) {
      setPaymentError('測試環境尚未啟用隔離付款服務，不會建立訂單或連線正式金流。');
      return;
    }
    if ((useRewardCredit && (rewardCredit.loading||!rewardCredit.ready)) || (useShoppingCredit&&shoppingCredit.loading)){setPaymentError('請先重新確認可用錢包餘額。');return;}
    // React state is updated asynchronously, so multiple clicks in the same
    // event loop can enter this handler before `submitting` disables the
    // button. A synchronous ref closes that gap and prevents duplicate orders.
    if (submittingRef.current) return;
    submittingRef.current = true;

    const method = PAYMENT_METHODS[paymentMethod] || PAYMENT_METHODS.atm;
    setPaymentError('');
    setSubmitting(true);
    const checkoutAttempt = beginCheckoutAttempt();
    const submitContext = checkoutContextKey;
    let createdOrderNo = '';
    try {
      checkoutAttempt.record('quote_requested');
      const latestQuote = await quoteAuthoritativeOrder({
        items:cart, fulfillmentMethod, couponCode:appliedCouponCode, email:form.email,
        walletPricing:rewardCredit.ready,shoppingCreditAmount:appliedShoppingCredit,rewardCreditAmount:appliedRewardCredit,
      });
      checkoutAttempt.record('quote_received');
      const latestSummary = toPaymentSummary(latestQuote);
      const visible = baseCheckoutSummary;
      const walletChanged=rewardCredit.ready && Number(latestQuote.payment_amount)!==Number(checkoutSummary.paymentTotal);
      const amountChanged = ['subtotal','discount','shipping','total'].some(key => Number(latestSummary[key]) !== Number(visible[key]));
      const allocationChanged = (latestSummary.automaticAllocationVersion === 1 || visible.automaticAllocationVersion === 1)
        && (latestSummary.automaticAllocationVersion !== visible.automaticAllocationVersion
          || JSON.stringify(latestSummary.automaticAllocations) !== JSON.stringify(visible.automaticAllocations));
      const itemChanged = cart.some(item => {
        const line = latestQuote.items.find(line => Number(line.product_id || line.id) === Number(item.id)
          && (!item.variantId || String(line.variant_id) === String(item.variantId)) && line.line_type !== 'gift');
        return !line || Number(line.unit_price) !== getMemberPrice(item,user);
      });
      if (checkoutContextRef.current !== submitContext) throw new Error('購物車或結帳資料已更新，請重新確認訂單。');
      const reviewSummary = {
        ...latestSummary,
        shoppingCreditAmount: Number(latestQuote.shopping_credit_amount ?? appliedShoppingCredit),
        rewardCreditAmount: Number(latestQuote.reward_credit_amount ?? appliedRewardCredit),
        paymentTotal: Number(latestQuote.payment_amount ?? (latestQuote.total - appliedShoppingCredit - appliedRewardCredit)),
      };
      // A second explicit submit accepts only the exact quote shown on screen.
      // Re-fetch on every click; another price change must stop checkout again.
      const reviewKey = JSON.stringify([reviewSummary.subtotal, reviewSummary.discount,
        reviewSummary.shipping, reviewSummary.total, reviewSummary.paymentTotal,
        reviewSummary.shoppingCreditAmount, reviewSummary.rewardCreditAmount,
        reviewSummary.automaticAllocationVersion, reviewSummary.automaticAllocations,
        latestQuote.items.map(line => [line.product_id || line.id, line.variant_id,
          line.qty, line.unit_price, line.line_type, line.line_total])]);
      const reviewed = priceReview?.key === reviewKey && priceReview.context === submitContext;
      const shoppingCreditChanged = useShoppingCredit && Number(shoppingCreditAmount) !== appliedShoppingCredit;
      setCouponQuote(latestSummary);
      if (!reviewed && (amountChanged || allocationChanged || itemChanged || walletChanged
        || shoppingCreditChanged
        || (useRewardCredit && Number(rewardCreditAmount) !== appliedRewardCredit))) {
        if (shoppingCreditChanged) {
          setShoppingCreditAmount(appliedShoppingCredit);
          setUseShoppingCredit(appliedShoppingCredit > 0);
        }
        setPriceReview({ key: reviewKey, context: submitContext, previous: checkoutSummary, updated: reviewSummary });
        return;
      }
      setPriceReview(null);
      const checkoutRequest = prepareCheckoutRequest(user?.uid,checkoutScope,checkoutReplacement);
      checkoutAttempt.record('order_requested');
      const authoritativeOrder = await createAuthoritativeOrder({
          items: cart.map(item => {
            const line = latestQuote.items.find(line => Number(line.product_id || line.id) === Number(item.id)
              && (!item.variantId || String(line.variant_id) === String(item.variantId)) && line.line_type !== 'gift');
            if (!line) throw new Error('商品報價不完整，請重新整理。');
            return { ...item, expectedUnitPrice:Number(line.unit_price) };
          }),
          member: form.name || user?.name || '訪客',
          address: fulfillmentMethod === FULFILLMENT_DELIVERY
            ? `${form.city}${form.district}${form.address}`
            : '',
          phone: form.phone,
          email: form.email,
          note: safeTrim(form.note),
          paymentMethod,
          fulfillmentMethod,
          couponCode: appliedCouponCode,
          invoiceType,
          invoiceCompanyName: invoiceCompanyName.trim(),
          invoiceTaxId: invoiceTaxId.trim(),
          shoppingCreditAmount: appliedShoppingCredit,
          rewardCreditAmount:appliedRewardCredit,walletPricing:rewardCredit.ready,
          expectedQuote:latestQuote,
          checkoutTrace: checkoutAttempt.trace,
          checkoutRequest,
          cvsPickupToken: cvsSelection?.token,
        });
      createdOrderNo = authoritativeOrder.order_id;
      if (!recoveryMounted.current) return;
      await initializeOrderPayment({ ...authoritativeOrder, payment_method: paymentMethod }, checkoutAttempt, cart);
    } catch (err) {
      if (!recoveryMounted.current) return;
      checkoutAttempt.record('checkout_error', checkoutErrorDetails(err));
      console.error(err);
      const message = err?.name === 'AbortError'
        ? '付款服務連線逾時，請稍後再試或聯繫客服。'
        : err?.message === 'Insufficient available shopping credit'
          ? '可用購物金已變動，請重新確認折抵金額。'
          : /^[\u3400-\u9fff]/.test(err?.message || '') ? err.message : '目前無法繼續付款，請稍後再試，或聯繫客服協助。';
      setWalletRevision(r=>r+1);
      errorAttemptRef.current = { attempt: checkoutAttempt, details: checkoutErrorDetails(err) };
      setPaymentError(message);
      if (!createdOrderNo && getCheckoutRequest(user?.uid,checkoutScope) && !isDefiniteOrderRejection(err)) {
        setOrderRecoveryError('訂單狀態尚未確認，請先重新確認原訂單，暫勿重新下單。');
      }
    } finally {
      checkoutAttempt.finish();
      submittingRef.current = false;
      setSubmitting(false);
    }
  }

  useEffect(() => {
    if (paymentState !== 'pending' || !paymentResult?.linkExpiresAt) return undefined;
    const expires = Date.parse(paymentResult.linkExpiresAt);
    if (!Number.isFinite(expires)) return undefined;
    const timer = window.setTimeout(() => setPaymentState('link_expired'), Math.max(0, expires - Date.now()));
    return () => window.clearTimeout(timer);
  }, [paymentState, paymentResult?.linkExpiresAt]);

  function copyAtmNo(atmNo) {
    navigator.clipboard?.writeText(atmNo);
    setCopiedAtmNo(true);
    setTimeout(() => setCopiedAtmNo(false), 2200);
  }

  async function goToPayment() {
    if (submittingRef.current) return;
    if (['link_expired', 'failed', 'retry_available'].includes(paymentState)
      || (paymentState === 'pending' && Date.parse(paymentResult?.linkExpiresAt) <= Date.now())) {
      submittingRef.current = true;
      setSubmitting(true);
      setPaymentError('');
      try {
        const savedPayment = activePayment.current || getPendingPayment(orderNo);
        const result = await retrySinopacPayment({ ...savedPayment, orderNo });
        if (!recoveryMounted.current) return;
        const payment = { ...savedPayment, orderNo, checkoutIncomplete:false,
          paymentToken:result.resultAccessToken ? '' : savedPayment?.paymentToken,
          accessType:result.accessType || savedPayment?.accessType,
          guestAccessToken:result.guestAccessToken || savedPayment?.guestAccessToken,
          attemptNo:result.attemptNo, resultAccessToken:result.resultAccessToken,
          paymentLink:result.paymentLink, response:result.response, linkExpiresAt:result.linkExpiresAt,
          lookupCode:result.guestLookupCode || savedPayment?.lookupCode,
          orderEmailSent:result.orderEmailSent ?? savedPayment?.orderEmailSent };
        const saved = savePendingPayment(payment);
        if (saved && isCheckoutPaymentUnconfirmed(savedPayment) && (!payment.attemptNo || payment.checkoutRequestKey)) {
          finishOrderCheckout(payment, purchasedOrderItems(payment.summary?.items));
        }
        hydrateStoredPayment(payment, 'pending');
        if (payment.method !== 'atm') window.location.assign(result.paymentLink);
      } catch (error) {
        if (!recoveryMounted.current) return;
        if (error.paymentState && activePayment.current) {
          const payment = { ...activePayment.current, paymentLink:'', response:{}, linkExpiresAt:'' };
          if (error.paymentState === 'paid') clearPendingPayment(orderNo);
          else savePendingPayment(payment);
          hydrateStoredPayment(payment, error.paymentState);
        } else if (error.attemptNo) {
          const payment = { ...activePayment.current, attemptNo:error.attemptNo, checkoutIncomplete:true,
            paymentLink:'', response:{}, linkExpiresAt:'' };
          savePendingPayment(payment);
          hydrateStoredPayment(payment, error.code === 'PAYMENT_RETRY_AVAILABLE' ? 'retry_available' : 'initiated');
        } else if (error.code === 'PAYMENT_ATTEMPT_CHANGED' || (recoveringCheckoutPayment && error.name === 'AbortError')) {
          await restorePayment(activePayment.current, { background:true });
        }
        setPaymentError(error.message || '正在確認付款狀態，請稍後再試。');
      } finally {
        submittingRef.current = false;
        setSubmitting(false);
      }
      return;
    }
    if (paymentState !== 'pending' || !paymentResult?.paymentLink) return;
    window.location.assign(paymentResult.paymentLink);
  }

  function startNewOrder() {
    if (!isCheckoutPaymentUnconfirmed(activePayment.current)) clearPendingPayment(orderNo);
    setPage('shop');
  }


  if (restoringPayment) return (
    <main style={{ minHeight:'75vh', paddingTop:68, display:'flex', alignItems:'center', justifyContent:'center' }}>
      <div role="status" style={{ textAlign:'center', padding:'60px 20px' }}>
        <p style={{ fontFamily:'var(--font-display)', fontSize:24, fontWeight:300, marginBottom:12 }}>正在確認付款狀態…</p>
        <p style={{ color:'var(--dark)', fontSize:13 }}>請勿重新付款或關閉頁面。</p>
      </div>
    </main>
  );


  if (step === 3) return (
    <div style={{ paddingTop:68, minHeight:'80vh' }}>
      <div style={{ maxWidth:960, margin:'0 auto', padding: isMobile ? '40px 20px' : '60px 40px' }}>
        <h1 style={{ fontFamily:'var(--font-display)', fontSize: isMobile ? 28 : 36, fontWeight:300, marginBottom:36 }}>結帳</h1>
        <CheckoutSteps steps={STEPS} currentStep={step} />

        <div style={{ maxWidth:520, margin:'0 auto', textAlign:'center' }}>
          <div style={{ width:56, height:56, border:'1px solid var(--black)', borderRadius:'50%', display:'flex', alignItems:'center', justifyContent:'center', margin:'0 auto 20px', fontSize:22 }}>✓</div>
          <h2 style={{ fontFamily:'var(--font-display)', fontSize:30, fontWeight:300, marginBottom:10 }}>{({ pending: '請完成付款', paid: '付款成功', settling: '銀行已確認付款，訂單更新中', payment_review: '付款已收到，正在核對訂單', payment_unverified: '暫無可核對的付款資料', failed: '付款未完成', link_expired: '付款連結已到期', expired: '付款期限已過', cancelled: '訂單已取消', error: '付款狀態待確認' })[paymentState] || '付款狀態待確認'}</h2>
          <p style={{ fontSize:13, color:'var(--dark)', marginBottom:26 }}>訂單編號：<strong style={{ color:'var(--dark)', letterSpacing:'0.06em', fontFamily:'var(--font-display)', fontVariantNumeric:'tabular-nums' }}>{orderNo}</strong></p>
        </div>

        <div className="gcheckout">
          <div style={{ display:'flex', flexDirection:'column', gap:20 }}>
            <PaymentInfo
              copiedAtmNo={copiedAtmNo}
              onGoToPayment={goToPayment}
              onCopyAtmNo={copyAtmNo}
              orderNo={orderNo}
              paymentResult={paymentResult}
              paymentState={paymentState}
              renewing={submitting}
              total={paymentSummary?.paymentTotal ?? paymentSummary?.total ?? total}
            />
            {paymentState === 'paid' && user?.uid && activePayment.current?.checkoutOwner === user.uid && (
              <LineBindingPrompt binding={lineBinding} returnPath={`/payment-result?orderNo=${encodeURIComponent(orderNo)}`} />
            )}
            {paymentError && <p role="alert" style={{ color:'#8a3c2c', fontSize:12, lineHeight:1.7 }}>{paymentError}</p>}

            {['error', 'initiated', 'settling', 'payment_review', 'payment_unverified'].includes(paymentState) && (
              <div style={{ display:'grid', gap:10 }}>
                <button type="button" onClick={() => restorePayment(activePayment.current, { resume:false })} style={{ background:'var(--black)', color:'var(--white)', border:'none', padding:'12px 18px', cursor:'pointer', fontFamily:'var(--font-body)', fontSize:12, letterSpacing:'0.12em' }}>
                  重新查詢付款狀態
                </button>
                <button type="button" onClick={startNewOrder} style={{ background:'transparent', color:'var(--dark)', border:'none', padding:'8px 0', cursor:'pointer', fontFamily:'var(--font-body)', fontSize:12, textDecoration:'underline', textUnderlineOffset:3 }}>
                  返回商城
                </button>
              </div>
            )}

            {paymentResult?.recoveryWarning && (
              <div role="alert" style={{ border:'1px solid #c47a16', background:'#fff4e5', color:'#5a3a10', padding:'12px 14px', fontSize:12, lineHeight:1.7 }}>
                {paymentResult.recoveryWarning}
              </div>
            )}

            {(form.name || form.phone || form.address) && <div style={{ background:'var(--off-white)', padding:'24px 28px' }}>
              <p style={{ fontSize:10, letterSpacing:'0.2em', color:'var(--dark)', textTransform:'uppercase', marginBottom:16 }}>{(paymentSummary?.fulfillmentMethod || fulfillmentMethod) === FULFILLMENT_ONSITE_PICKUP ? '取貨資訊' : '配送資訊'}</p>
              <div className="checkout-contact-details">
                {[
                  ['聯絡人', form.name], ['手機', form.phone],
                  ...((paymentSummary?.fulfillmentMethod || fulfillmentMethod) === FULFILLMENT_DELIVERY ? [['地址', form.city + form.district + form.address]] : []),
                  ['取貨方式', (paymentSummary?.fulfillmentMethod || fulfillmentMethod) === FULFILLMENT_ONSITE_PICKUP ? '現場自取（客訂商品）'
                    : (paymentSummary?.fulfillmentMethod || fulfillmentMethod) === FULFILLMENT_CVS_PICKUP ? cvsLabel : '宅配到府（順豐物流）'],
                  ...(summaryStore && (paymentSummary?.fulfillmentMethod || fulfillmentMethod) === FULFILLMENT_CVS_PICKUP
                    ? [['取貨門市', `${summaryStore.name}（${summaryStore.code}） ${summaryStore.address}`]] : []),
                ].map(([k, v]) => (
                  <React.Fragment key={k}>
                    <span style={{ color:'var(--dark)', whiteSpace:'nowrap' }}>{k}</span>
                    <span style={{ color:'var(--black)' }}>{v}</span>
                  </React.Fragment>
                ))}
              </div>
            </div>}

            <p style={{ fontSize:12, color:'var(--dark)', lineHeight:1.8, textAlign:'center' }}>
              請依所選方式完成付款，付款確認後將更新訂單狀態。<br />
              如需協助，歡迎透過<a href={OFFICIAL_LINE_URL} target="_blank" rel="noopener noreferrer" style={{ color:'inherit', textDecoration:'underline', textUnderlineOffset:2 }}>官方 LINE 聯繫客服</a>。
            </p>

            <div style={{ display:'flex', gap:12, flexWrap:'wrap' }}>
              <button onClick={() => setPage('shop')} style={{ flex:1, background:'none', border:'1px solid var(--black)', color:'var(--black)', padding:'13px 0', fontSize:12, letterSpacing:'0.14em', cursor:'pointer', fontFamily:'var(--font-body)' }}>繼續購物</button>
              <button onClick={() => setPage('home')} style={{ flex:1, background:'var(--black)', color:'var(--white)', border:'none', padding:'13px 0', fontSize:12, letterSpacing:'0.14em', cursor:'pointer', fontFamily:'var(--font-body)' }}>返回首頁</button>
            </div>
            {['paid', 'expired', 'cancelled', 'failed'].includes(paymentState) && (
              <button type="button" onClick={startNewOrder} style={{ width:'100%', background:'transparent', color:'var(--dark)', border:'none', padding:'8px 0', cursor:'pointer', fontFamily:'var(--font-body)', fontSize:12, textDecoration:'underline', textUnderlineOffset:3 }}>
                重新選購商品
              </button>
            )}
          </div>

          <CheckoutOrderSummary
            items={paymentSnapshot || couponQuote?.items || automaticSummary?.items || cart}
            pricingNotice={paymentSummary || couponQuote ? '' : automaticNotice}
            products={products}
            summary={paymentSummary || checkoutSummary}
            user={user}
            fulfillmentMethod={paymentSummary?.fulfillmentMethod || fulfillmentMethod}
            cvsLabel={cvsLabel}
          />
        </div>
      </div>
    </div>
  );

  return (
    <div style={{ paddingTop:68 }}>
      <div style={{ maxWidth:960, margin:'0 auto', padding: isMobile ? '40px 20px' : '60px 40px' }}>
        <h1 style={{ fontFamily:'var(--font-display)', fontSize: isMobile ? 28 : 36, fontWeight:300, marginBottom:36 }}>結帳</h1>
        <CheckoutSteps steps={STEPS} currentStep={step} />

        {(recoveringOrder || orderRecoveryError) && <section role="status" style={{ marginBottom:24 }}>
          <p>{recoveringOrder ? '正在確認上一筆訂單，請稍候…' : orderRecoveryError}</p>
          {!recoveringOrder && <button type="button" onClick={recoverPendingOrder} style={{ border:'1px solid var(--black)', background:'var(--white)', color:'var(--black)', padding:'12px 16px', cursor:'pointer', fontFamily:'var(--font-body)' }}>重新確認訂單狀態</button>}
        </section>}
        {checkoutReplacement && <p className="payment-method-name" style={{ marginBottom:16 }}>
          承接原訂單 {checkoutReplacement.originalOrderNo}。請確認最新價格與配送資訊{!user?.uid && '，並使用原訂單的手機與 Email'}。
        </p>}
        <form onSubmit={handleNext}>
          <div className="gcheckout gcheckout-flow">
            <div className="checkout-summary-column">
              <CheckoutOrderSummary
                items={paymentSnapshot || couponQuote?.items || automaticSummary?.items || cart}
                pricingNotice={paymentSummary || couponQuote ? '' : automaticNotice}
                products={products}
                summary={paymentSummary || checkoutSummary}
                user={user}
                fulfillmentMethod={paymentSummary?.fulfillmentMethod || fulfillmentMethod}
                cvsLabel={cvsLabel}
              />
              {!checkoutReplacement && !recoveringCheckoutPayment && <ProductRecommendations sources={cart} products={products} cart={cart} user={user} compact
                disabled={submitting || couponState.loading}
                onAdd={product => {
                  if (submittingRef.current || couponState.loading || !isRecommendationProductAvailable(product, user)) return;
                  setCouponQuote(null);
                  setPaymentError('');
                  setCart(previous => addRecommendationToCart(previous, product));
                }} />}
            </div>
            <div ref={checkoutFieldsRef} className="checkout-fields" data-testid="checkout-fields">
              {step === 1 && (
                <div style={{ display:'flex', flexDirection:'column', gap:20 }}>
                  <div>
                    <p style={{ fontSize:10, letterSpacing:'0.2em', color:'var(--dark)', textTransform:'uppercase', marginBottom:12 }}>取貨方式</p>
                    <div style={{ display:'grid', gridTemplateColumns: canPickup && !isMobile ? '1fr 1fr' : '1fr', gap:12 }}>
                      {[
                        [FULFILLMENT_DELIVERY, '宅配到府', shippingGroup?.id ? '順豐物流 · 合併出貨免收運費' : '順豐物流 · ' + (deliveryShipping === 0 ? '免運' : `NT$ ${deliveryShipping}`)],
                        ...(cvsAvailable ? [[FULFILLMENT_CVS_PICKUP, '7-ELEVEN 超商取貨', '首箱按訂單免運資格計費 · 第二箱起每箱 NT$60', '7eleven']] : []),
                        ...(cvsAvailable && ECPAY_CVS_TEST_ENABLED ? [[FULFILLMENT_CVS_PICKUP, '全家超商取貨', '首箱按訂單免運資格計費 · 第二箱起每箱 NT$60', 'family']] : []),
                        ...(canPickup ? [[FULFILLMENT_ONSITE_PICKUP, '現場自取', '客訂商品現場取貨 · 免運']] : []),
                      ].map(([value, label, description, carrier]) => {
                        const active = fulfillmentMethod === value && (!carrier || cvsCarrier === carrier);
                        return (
                          <button key={carrier || value} type="button" onClick={() => {
                            if (carrier && carrier !== cvsCarrier) {
                              setCvsCarrier(carrier);
                              selectCvsStore(null);
                            }
                            setFulfillmentMethod(value);
                          }}
                            style={{ background:active ? 'var(--off-white)' : 'var(--white)', border:active ? '2px solid var(--black)' : '1px solid var(--light)', padding:'16px 18px', display:'flex', alignItems:'center', gap:14, textAlign:'left', cursor:'pointer', fontFamily:'var(--font-body)' }}>
                            <span style={{ width:18, height:18, borderRadius:'50%', border:active ? '2px solid var(--black)' : '2px solid var(--mid)', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                              {active && <span style={{ width:8, height:8, borderRadius:'50%', background:'var(--black)' }} />}
                            </span>
                            <span><span style={{ display:'block', fontSize:12, fontWeight:500, color:'var(--black)', marginBottom:2 }}>{label}</span><span style={{ display:'block', fontSize:11, color:'var(--dark)' }}>{description}</span></span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {cvsAvailable && fulfillmentMethod === FULFILLMENT_CVS_PICKUP && (
                    <div>
                      <CvsStorePicker key={cvsCarrier} carrier={cvsCarrier} member={Boolean(user?.uid)} selection={cvsSelection} onChange={selectCvsStore} />
                      {cvsError && <p className="payment-method-description" role="alert">{cvsError}</p>}
                    </div>
                  )}


                  <div style={{ display:'grid', gridTemplateColumns:'1fr', gap:20 }}>
                    <CheckoutField label="收件人姓名（請填寫證件上的姓名）" hint="為避免影響取件，請填寫與取件證件相符的姓名。" name="name" value={form.name} onChange={setField('name')} />
                    <CheckoutField label="手機號碼" name="phone" type="tel" placeholder="09xx-xxx-xxx" value={form.phone} onChange={setField('phone')} />
                  </div>
                  <CheckoutField label="電子信箱" name="email" type="email" value={form.email} onChange={setField('email')} />

                  {fulfillmentMethod === FULFILLMENT_DELIVERY && <div>
                    <label style={{ fontSize:11, letterSpacing:'0.12em', color:'var(--dark)', textTransform:'uppercase', display:'block', marginBottom:7 }}>收件地址 <span style={{ color:'var(--accent)' }}>*</span></label>
                    <div style={{ display:'grid', gridTemplateColumns:'repeat(2,minmax(0,1fr))', gap:12, marginBottom:12 }}>
                      {[['city','縣市'],['district','區域']].map(([k,ph]) => (
                        <input key={k} type="text" value={form[k]} onChange={e => setForm(f => ({ ...f, [k]: e.target.value }))} required placeholder={ph}
                          style={{ minWidth:0, width:'100%', boxSizing:'border-box', border:'none', borderBottom:'1px solid var(--light)', padding:'10px 0', fontSize:14, fontFamily:'var(--font-body)', fontVariantNumeric:'tabular-nums', outline:'none', background:'none', color:'var(--black)' }}
                          onFocus={e => e.target.style.borderBottomColor='var(--black)'}
                          onBlur={e => e.target.style.borderBottomColor='var(--light)'}
                        />
                      ))}
                    </div>
                    <input type="text" value={form.address} onChange={e => setForm(f => ({ ...f, address: e.target.value }))} required placeholder="路/街/巷/弄/號/樓"
                      style={{ width:'100%', border:'none', borderBottom:'1px solid var(--light)', padding:'10px 0', fontSize:14, fontFamily:'var(--font-body)', fontVariantNumeric:'tabular-nums', outline:'none', background:'none', color:'var(--black)', boxSizing:'border-box' }}
                      onFocus={e => e.target.style.borderBottomColor='var(--black)'}
                      onBlur={e => e.target.style.borderBottomColor='var(--light)'}
                    />
                  </div>}

                  <div style={{ borderTop:'1px solid var(--light)', paddingTop:20 }}>
                    <p style={{ fontSize:10, letterSpacing:'0.2em', color:'var(--dark)', textTransform:'uppercase', marginBottom:12 }}>發票資訊</p>
                    <div style={{ display:'grid', gridTemplateColumns:isMobile ? '1fr' : '1fr 1fr', gap:12 }}>
                      {[
                        ['personal', '個人'],
                        ['company', '公司'],
                      ].map(([value, label]) => {
                        const active = invoiceType === value;
                        return (
                          <button key={value} type="button" onClick={() => { setInvoiceType(value); setInvoiceError(''); }}
                            style={{ background:active ? 'var(--off-white)' : 'var(--white)', border:active ? '2px solid var(--black)' : '1px solid var(--light)', padding:'14px 18px', display:'flex', alignItems:'center', gap:12, textAlign:'left', cursor:'pointer', fontFamily:'var(--font-body)' }}>
                            <span style={{ width:18, height:18, borderRadius:'50%', border:active ? '2px solid var(--black)' : '2px solid var(--mid)', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0 }}>
                              {active && <span style={{ width:8, height:8, borderRadius:'50%', background:'var(--black)' }} />}
                            </span>
                            <span style={{ fontSize:13, fontWeight:500, color:'var(--black)' }}>{label}</span>
                          </button>
                        );
                      })}
                    </div>
                    {invoiceType === 'company' && (
                      <div style={{ display:'grid', gap:18, marginTop:18 }}>
                        <CheckoutField label="公司抬頭" name="invoiceCompanyName" value={invoiceCompanyName} onChange={event => { setInvoiceCompanyName(event.target.value); setInvoiceError(''); }} />
                        <CheckoutField label="統一編號" name="invoiceTaxId" type="text" inputMode="numeric" maxLength={8} value={invoiceTaxId} onChange={event => { setInvoiceTaxId(event.target.value.replace(/\D/g, '').slice(0, 8)); setInvoiceError(''); }} />
                      </div>
                    )}
                    {invoiceError && <p role="alert" style={{ marginTop:10, fontSize:12, color:'#c0392b', lineHeight:1.6 }}>{invoiceError}</p>}
                  </div>

                  <div>
                    <label style={{ fontSize:11, letterSpacing:'0.12em', color:'var(--dark)', textTransform:'uppercase', display:'block', marginBottom:7 }}>備註（選填）</label>
                    <textarea value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} rows={3} placeholder="如有特殊需求請於此備註"
                      style={{ width:'100%', border:'1px solid var(--light)', padding:'10px 12px', fontSize:13, fontFamily:'var(--font-body)', outline:'none', resize:'none', background:'none', color:'var(--black)', boxSizing:'border-box', lineHeight:1.7 }}
                      onFocus={e => e.target.style.borderColor='var(--black)'}
                      onBlur={e => e.target.style.borderColor='var(--light)'}
                    />
                  </div>

                  <button type="submit" disabled={recoveringOrder || !!orderRecoveryError} style={{ background:'var(--black)', color:'var(--white)', border:'none', padding:'15px 0', fontSize:12, letterSpacing:'0.18em', textTransform:'uppercase', cursor:'pointer', fontFamily:'var(--font-body)', fontWeight:500, width:'100%', marginTop:8 }}>
                    繼續確認付款
                  </button>
                </div>
              )}

              {recoveringCheckoutPayment && (
                <div style={{ display:'flex', flexDirection:'column', gap:20 }}>
                  <PaymentInfo orderNo={orderNo} paymentResult={paymentResult} paymentState={paymentState}
                    total={paymentSummary?.paymentTotal ?? paymentSummary?.total ?? total} />
                  {paymentState === 'retry_available' && (
                    <button type="button" onClick={goToPayment} disabled={submitting}
                      style={{ background:submitting ? 'var(--dark)' : 'var(--black)', color:'var(--white)', border:0, padding:'16px 0', fontSize:12, letterSpacing:'0.12em', cursor:submitting ? 'wait' : 'pointer', fontFamily:'var(--font-body)', fontWeight:500, width:'100%' }}>
                      {submitting ? '正在取得付款資訊…' : paymentMethod === 'atm' ? '重新取得虛擬帳號' : `重新取得 ${paymentResult.methodLabel} 付款連結`}
                    </button>
                  )}
                  {paymentError && paymentState !== 'retry_available' && <p role="alert" style={{ fontSize:12, color:'#c0392b', lineHeight:1.6 }}>{paymentError}</p>}
                  <button type="button" disabled={submitting} onClick={() => restorePayment(activePayment.current, { resume:false })}
                    style={{ border:'1px solid var(--black)', background:'var(--white)', color:'var(--black)', padding:'12px 16px', cursor:submitting ? 'wait' : 'pointer', fontFamily:'var(--font-body)', fontSize:12 }}>
                    查看訂單狀態
                  </button>
                </div>
              )}
              {step === 2 && !recoveringCheckoutPayment && (
                <div style={{ display:'flex', flexDirection:'column', gap:20 }}>
                  <div style={{ border:'1px solid var(--light)', padding:'20px 24px' }}>
                    <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:14 }}>
                      <p style={{ fontSize:10, letterSpacing:'0.2em', color:'var(--dark)', textTransform:'uppercase' }}>收件資訊</p>
                      <button type="button" onClick={() => setStep(1)} style={{ background:'none', border:'none', fontSize:11, color:'var(--dark)', cursor:'pointer', textDecoration:'underline', fontFamily:'var(--font-body)', padding:0 }}>修改</button>
                    </div>
                    <div className="checkout-contact-details">
                      {[
                        ['收件人', form.name], ['手機', form.phone], ['Email', form.email],
                        ...(fulfillmentMethod === FULFILLMENT_DELIVERY ? [['地址', form.city + form.district + form.address]] : []),
                        ['取貨方式', fulfillmentMethod === FULFILLMENT_ONSITE_PICKUP ? '現場自取（客訂商品）'
                          : fulfillmentMethod === FULFILLMENT_CVS_PICKUP ? cvsLabel : '宅配到府（順豐物流）'],
                        ...(fulfillmentMethod === FULFILLMENT_CVS_PICKUP && cvsSelection?.store
                          ? [['取貨門市', `${cvsSelection.store.name}（${cvsSelection.store.code}） ${cvsSelection.store.address}`]] : []),
                      ].map(([k, v]) => (
                        <React.Fragment key={k}>
                          <span style={{ color:'var(--dark)', whiteSpace:'nowrap' }}>{k}</span>
                          <span style={{ color:'var(--black)' }}>{v}</span>
                        </React.Fragment>
                      ))}
                    </div>
                  </div>

                  <div style={{ border:'1px solid var(--light)', padding:'20px 24px' }}>
                    <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:14 }}>
                      <p style={{ fontSize:10, letterSpacing:'0.2em', color:'var(--dark)', textTransform:'uppercase' }}>發票資訊</p>
                      <button type="button" onClick={() => setStep(1)} style={{ background:'none', border:'none', fontSize:11, color:'var(--dark)', cursor:'pointer', textDecoration:'underline', fontFamily:'var(--font-body)', padding:0 }}>修改</button>
                    </div>
                    <div style={{ display:'grid', gridTemplateColumns:'auto 1fr', gap:'8px 20px', fontSize:13 }}>
                      <span style={{ color:'var(--dark)', whiteSpace:'nowrap' }}>發票類型</span>
                      <span style={{ color:'var(--black)' }}>{invoiceType === 'company' ? '公司' : '個人'}</span>
                      {invoiceType === 'company' && <>
                        <span style={{ color:'var(--dark)', whiteSpace:'nowrap' }}>公司抬頭</span>
                        <span style={{ color:'var(--black)', overflowWrap:'anywhere' }}>{invoiceCompanyName.trim()}</span>
                        <span style={{ color:'var(--dark)', whiteSpace:'nowrap' }}>統一編號</span>
                        <span style={{ color:'var(--black)' }}>{invoiceTaxId.trim()}</span>
                      </>}
                    </div>
                  </div>

                  {additionalOrderProgress?.additionalOrder && fulfillmentMethod === FULFILLMENT_DELIVERY && (
                    <div data-testid="combined-shipping-summary" style={{ border:'1px solid var(--accent)', borderLeft:'4px solid var(--accent)', background:'var(--accent-tint)', padding:'16px 18px', fontSize:12, color:'var(--dark)', lineHeight:1.75 }}>
                      <strong style={{ display:'block', color:'var(--accent)', marginBottom:4 }}>追加訂單／合併出貨</strong>
                      <div>您目前有尚未進入備貨的訂單，本次商品將與原訂單一起出貨，不重複收取運費。</div>
                      <div style={{ marginTop:7 }}>
                        目前待出貨 NT$ {additionalOrderProgress.currentAmount.toLocaleString()} · 本次追加 NT$ {additionalOrderProgress.merchandiseAmount.toLocaleString()} · 追加後 NT$ {additionalOrderProgress.projectedAmount.toLocaleString()}
                      </div>
                      <div style={{ color:'var(--accent)', fontWeight:500 }}>{additionalOrderProgress.message}</div>
                    </div>
                  )}
                  {shippingGroupError && fulfillmentMethod === FULFILLMENT_DELIVERY && (
                    <div role="alert" style={{ border:'1px solid #b87855', color:'#8a4c2d', padding:'12px 14px', fontSize:12, lineHeight:1.6 }}>
                      暫時無法確認是否可合併出貨，請稍後再試。
                    </div>
                  )}

                  <div style={{ border:'1px solid var(--light)', padding:'18px 20px' }}>
                    <p style={{ fontSize:10, letterSpacing:'0.2em', color:'var(--dark)', textTransform:'uppercase', marginBottom:12 }}>優惠碼</p>
                    <div style={{ display:'flex', gap:8 }}>
                      <input
                        type="text"
                        value={couponInput}
                        onChange={event => {
                          setCouponInput(event.target.value.toUpperCase());
                          if (appliedCouponCode) {
                            setAppliedCouponCode('');
                            setCouponQuote(null);
                          }
                          setCouponState(state => ({ ...state, error: '' }));
                        }}
                        placeholder="輸入優惠碼"
                        autoComplete="off"
                        style={{ flex:1, minWidth:0, border:'1px solid var(--light)', padding:'11px 12px', fontSize:13, fontFamily:'var(--font-body)', letterSpacing:'0.08em', outline:'none', background:'var(--white)', color:'var(--black)' }}
                      />
                      <button type="button" onClick={applyCoupon} disabled={couponState.loading}
                        style={{ border:'1px solid var(--black)', background:'var(--black)', color:'var(--white)', padding:'0 18px', fontSize:11, letterSpacing:'0.1em', cursor:couponState.loading ? 'wait' : 'pointer', fontFamily:'var(--font-body)', opacity:couponState.loading ? 0.65 : 1 }}>
                        {couponState.loading ? '驗證中' : appliedCouponCode ? '重新套用' : '套用'}
                      </button>
                    </div>
                    {couponQuote?.coupon && (
                      <p style={{ marginTop:9, fontSize:12, color:'var(--accent)', lineHeight:1.6 }}>
                        已套用「{couponQuote.coupon.name}」，本次共折抵 NT$ {couponQuote.discount.toLocaleString()}。
                      </p>
                    )}
                    {couponState.error && <p role="alert" style={{ marginTop:9, fontSize:12, color:'#c0392b', lineHeight:1.6 }}>{couponState.error}</p>}
                  </div>

                  {user?.uid && (
                    <div style={{ border:'1px solid var(--light)', padding:'18px 20px' }}>
                      <div style={{ display:'flex', justifyContent:'space-between', gap:16, alignItems:'flex-start' }}>
                        <div>
                          <p style={{ fontSize:10, letterSpacing:'0.2em', color:'var(--dark)', textTransform:'uppercase', marginBottom:6 }}>購物金</p>
                          <p style={{ fontSize:12, color:'var(--dark)', lineHeight:1.6 }}>
                            {shoppingCredit.loading
                              ? '正在載入可用餘額…'
                              : `可用 NT$ ${shoppingCredit.available.toLocaleString()}，本次最多可使用 NT$ ${maximumShoppingCredit.toLocaleString()}`}
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={useShoppingCredit}
                          aria-label="使用購物金"
                          disabled={shoppingCreditSwitchDisabled}
                          onClick={() => {
                            const next = !useShoppingCredit;
                            setUseShoppingCredit(next);
                            setShoppingCreditAmount(next ? maximumShoppingCredit : 0);
                          }}
                          style={{ flexShrink:0, border:useShoppingCredit ? '1px solid var(--black)' : '1px solid var(--light)', background:useShoppingCredit ? 'var(--black)' : 'var(--white)', color:useShoppingCredit ? 'var(--white)' : 'var(--dark)', padding:'8px 12px', cursor:shoppingCreditSwitchDisabled ? 'not-allowed' : 'pointer', opacity:shoppingCreditSwitchDisabled ? 0.45 : 1, fontFamily:'var(--font-body)', fontSize:11 }}
                        >
                          {useShoppingCredit ? '已使用' : '使用'}
                        </button>
                      </div>
                      {useShoppingCredit && (
                        <label style={{ display:'grid', gap:7, marginTop:14, fontSize:11, color:'var(--dark)' }}>
                          <span>本次使用金額</span>
                          <input
                            type="number"
                            inputMode="numeric"
                            min="1"
                            step="1"
                            aria-label="購物金使用金額"
                            value={shoppingCreditAmount}
                            onChange={event => {
                              const value = event.target.value;
                              setShoppingCreditAmount(value === '' ? '' : Math.min(maximumShoppingCredit, Math.max(0, Math.floor(Number(value) || 0))));
                            }}
                            onBlur={() => {
                              if (!Number(shoppingCreditAmount)) setShoppingCreditAmount(maximumShoppingCredit);
                            }}
                            style={{ width:'100%', border:'1px solid var(--light)', padding:'11px 12px', fontSize:13, fontFamily:'var(--font-body)', outline:'none', background:'var(--white)', color:'var(--black)' }}
                          />
                        </label>
                      )}
                      {shoppingCredit.error && <p role="alert" style={{ marginTop:9, fontSize:12, color:'#c0392b', lineHeight:1.6 }}>{shoppingCredit.error}</p>}
                      {!shoppingCredit.loading && shoppingCredit.nextExpiry && (
                        <p style={{ marginTop:10, fontSize:10, color:'var(--dark)', lineHeight:1.6 }}>
                          優先折抵最早到期的購物金。目前最早到期日為 {formatShoppingCreditDate(shoppingCredit.nextExpiry)}。
                        </p>
                      )}
                      <p style={{ marginTop:10, fontSize:10, color:'var(--dark)', lineHeight:1.6 }}>購物金僅可折抵商品金額，不影響已取得的免運資格。</p>
                    </div>
                  )}

                  {getMemberRole(user)==='instructor' && (rewardCredit.ready||rewardCredit.loading||rewardCredit.error) && <div className="reward-view reward-checkout-wallet">
                    <div className="reward-wallet-heading"><div><p className="reward-wallet-title">師資返饋金</p><p>{rewardCredit.loading?'正在載入可用餘額…':`可用 NT$ ${rewardCredit.available.toLocaleString()}，本次最多 NT$ ${maximumRewardCredit.toLocaleString()}`}</p></div>
                    <button className={`reward-button ${useRewardCredit?'reward-button--primary':''}`} type="button" role="switch" aria-label="使用返饋金" aria-checked={useRewardCredit} disabled={rewardCredit.loading||(!useRewardCredit&&maximumRewardCredit<=0)} onClick={()=>{const next=!useRewardCredit;setUseRewardCredit(next);setRewardCreditAmount(next?maximumRewardCredit:0);}}>{useRewardCredit?'已使用':'使用'}</button></div>
                    {useRewardCredit&&<label className="reward-wallet-amount">本次使用返饋金<input aria-label="返饋金使用金額" type="number" inputMode="numeric" min="0" max={maximumRewardCredit} step="1" value={rewardCreditAmount} onChange={e=>setRewardCreditAmount(e.target.value===''?'':Math.min(maximumRewardCredit,Math.max(0,Math.floor(Number(e.target.value)||0))))}/></label>}
                    {rewardCredit.error&&<p role="alert" className="reward-message">{rewardCredit.error}</p>}<p className="reward-note">師資返饋金僅可折抵商品金額，可與購物金一起使用，結帳時仍需支付至少 NT$1。</p>
                  </div>}

                  {checkoutReplacement ? <p className="payment-method-name">付款方式　{PAYMENT_METHODS[paymentMethod]?.label}</p>
                    : <PaymentMethodOptions value={paymentMethod} onChange={setPaymentMethod} allowedMethods={checkoutPaymentMethods} />}

                  <div style={{ background:'#fffbf0', border:'1px solid #e8d9b0', padding:'12px 14px', fontSize:11, color:'#5a4a1e', lineHeight:1.85, marginBottom:10 }}>
                    ⚠ <strong>退貨說明</strong>：本訂單商品為個人衛生用品，依《消費者保護法》第 19 條之 1，<strong>已拆封商品不適用七天猶豫期退貨</strong>。未拆封商品自收到次日起 7 日內可申請退貨（運費由消費者負擔）。如有品質瑕疵，不限拆封與否均可退換（運費由本公司負擔）。詳見<a href="/info" style={{ color:'#5a4a1e' }}>退換貨政策</a>。
                  </div>
                  {priceReview && <PriceUpdateNotice ref={priceNoticeRef} previous={priceReview.previous} updated={priceReview.updated} />}
                  <button type="submit" onClick={event => { if (priceReview && event.detail > 1) event.preventDefault(); }} disabled={!cartReady||submitting||recoveringOrder||!!orderRecoveryError||(useRewardCredit&&rewardCredit.loading)||(useShoppingCredit&&shoppingCredit.loading)} style={{ background: submitting ? 'var(--dark)' : 'var(--black)', color:'var(--white)', border:'none', padding:'16px 0', fontSize:12, letterSpacing:'0.18em', textTransform:'uppercase', cursor: submitting ? 'wait' : 'pointer', fontFamily:'var(--font-body)', fontWeight:500, width:'100%', marginTop:8, opacity: submitting ? 0.7 : 1 }}>
                    {submitting ? '正在處理，請稍候…' : priceReview ? '確認更新金額並付款' : '確認訂單'}
                  </button>
                  {paymentError && <p role="alert" style={{ fontSize:12, color:'#c0392b', textAlign:'center', lineHeight:1.6 }}>{paymentError}</p>}
                  <p style={{ fontSize:11, color:'var(--dark)', textAlign:'center', lineHeight:1.6 }}>
                    送出即表示您同意本公司<a href="/info" style={{ color:'var(--dark)', textDecoration:'underline', textUnderlineOffset:2 }}>退換貨政策</a>及<a href="/privacy" style={{ color:'var(--dark)', textDecoration:'underline', textUnderlineOffset:2 }}>隱私權政策</a>
                  </p>
                </div>
              )}
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
