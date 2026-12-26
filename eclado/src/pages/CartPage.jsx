import { useFulfillmentDisplay } from '../hooks/useStorefrontDisplay.jsx';
import React, { useEffect, useRef, useState } from 'react';
import CheckoutChoiceModal from '../components/cart/CheckoutChoiceModal.jsx';
import ProductImage from '../components/product/ProductImage.jsx';
import useIsMobile from '../hooks/useIsMobile.js';
import { CHECKOUT_LOGIN_REDIRECT_KEY } from '../app/authSession.js';
import {
  getCartKey,
  getFulfillmentInfo,
  getMemberPrice,
  getMemberTier,
  getProductImage,
} from '../domain/catalog.jsx';
import { isTrialPack } from '../domain/shopCategories.mjs';
import {
  calculateDiscount,
  isPromotionLive,
} from '../domain/promotions.js';
import { getProfessionalOrderProgress, hasProfessionalOrderRules } from '../domain/memberShopping.js';
import { calculateShipping } from '../domain/shipping.js';
import { getMyAppendableShippingGroup } from '../services/shippingGroups.js';
import { quoteAuthoritativeOrder } from '../services/orders.js';
import OrderPriceAdjustments from '../components/OrderPriceAdjustments.jsx';
import { getOrderMinimumPreview, isOrderMinimumRejection } from '../domain/orderMinimumPreview.js';

// ─── CART PAGE ────────────────────────────────────────────────────────────────
export default function CartPage({ cart, setCart, setPage, user, promotions = [], drawer = false, onClose }) {
  const showFulfillment = useFulfillmentDisplay();
  const isMobile = useIsMobile();
  const [showCheckoutChoice, setShowCheckoutChoice] = useState(false);
  const [itemsScrolling, setItemsScrolling] = useState(false);
  const [shippingGroup, setShippingGroup] = useState(null);
  const [shippingGroupError, setShippingGroupError] = useState('');
  const [quoteState, setQuoteState] = useState({ key: '', quote: null, minimumPreview: null, minimumRejected: false, error: '' });
  const scrollStopTimer = useRef(null);

  useEffect(() => () => clearTimeout(scrollStopTimer.current), []);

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

  function handleItemsScroll() {
    setItemsScrolling(true);
    clearTimeout(scrollStopTimer.current);
    scrollStopTimer.current = setTimeout(() => setItemsScrolling(false), 700);
  }
  const isRestoringCart = cart.some(item => (
    !item?.nameZh || !Number.isFinite(Number(item?.price))
  ));
  const pricedCart = isRestoringCart ? [] : cart;
  function updateQty(key, delta) {
    setCart(prev => prev.map(i => getCartKey(i) === key ? { ...i, qty: Math.max(0, i.qty+delta) } : i).filter(i => i.qty>0));
  }
  function handleCheckoutClick() {
    if (user) {
      setPage('checkout');
      return;
    }
    setShowCheckoutChoice(true);
  }
  function handleLoginCheckout() {
    sessionStorage.setItem(CHECKOUT_LOGIN_REDIRECT_KEY, 'checkout');
    setShowCheckoutChoice(false);
    setPage('login');
  }
  function handleRestoreMemberCart() {
    sessionStorage.setItem(CHECKOUT_LOGIN_REDIRECT_KEY, 'cart');
    setPage('login');
  }
  function handleGuestCheckout() {
    setShowCheckoutChoice(false);
    setPage('checkout');
  }
  const quoteKey = JSON.stringify([user?.uid, user?.role, pricedCart.map(item => [item.id, item.variantId || item.variant_id || item.variantSize, item.qty, getMemberPrice(item, user)])]);
  useEffect(() => {
    let active = true;
    if (!pricedCart.length) return () => { active = false; };
    const timer = setTimeout(() => {
      quoteAuthoritativeOrder({ items: pricedCart }).then(quote => {
        if (active) setQuoteState({ key: quoteKey, quote, minimumPreview: null, minimumRejected: false, error: '' });
      }).catch(error => {
        const minimumPreview = getOrderMinimumPreview(error);
        if (active) setQuoteState({ key: quoteKey, quote: null, minimumPreview, minimumRejected: Boolean(minimumPreview) || isOrderMinimumRejection(error), error: minimumPreview ? '' : error?.message || '暫時無法取得活動試算' });
      });
    }, 250);
    return () => { active = false; clearTimeout(timer); };
  }, [quoteKey]);
  const currentQuote = quoteState.key === quoteKey ? quoteState.quote : null;
  const minimumPreview = quoteState.key === quoteKey ? quoteState.minimumPreview : null;
  const minimumRejected = quoteState.key === quoteKey && quoteState.minimumRejected;
  const displayQuote = currentQuote || minimumPreview;
  const quoteError = quoteState.key === quoteKey ? quoteState.error : '';
  const quantityError = /^(批發首單同一規格|小額混發首單)/.test(quoteError) ? quoteError : '';
  const quoteLoading = pricedCart.length > 0 && quoteState.key !== quoteKey;
  const estimate = calculateDiscount(pricedCart, promotions, user);
  const subtotal = displayQuote?.subtotal ?? estimate.subtotal;
  const memberTier = getMemberTier(user);
  const professionalSubtotal = memberTier.multiplier
    ? pricedCart.reduce((total, item) => total + getMemberPrice(item, { role: 'pro' }) * item.qty, 0)
    : subtotal;
  const memberDiscount = Math.max(0, professionalSubtotal - subtotal);
  const displayedSubtotal = memberDiscount > 0 ? professionalSubtotal : subtotal;
  const discount = displayQuote?.discount ?? estimate.discount;
  const finalSubtotal = subtotal - discount;
  const promotion = currentQuote?.promotion ?? estimate.promotion;
  const professionalProgress = quantityError ? { eligible:false, freeShipping:false, message:quantityError } : minimumRejected ? { eligible:false, freeShipping:false, remaining:minimumPreview?.remaining,
    message:'優惠後尚未達最低訂購金額 NT$ 5,000；暫時無法取得完整優惠試算，請稍後重試。' }
    : getProfessionalOrderProgress(finalSubtotal, user, shippingGroup);
  const showMinimumBreakdown = Boolean(minimumPreview && (minimumPreview.hasActivity || minimumPreview.discount > 0));
  const compactProgress = drawer && (!minimumRejected || (minimumPreview && !showMinimumBreakdown));
  const shipping = currentQuote?.shipping ?? calculateShipping(pricedCart, user, finalSubtotal, undefined, minimumRejected ? null : shippingGroup);
  const grandTotal = finalSubtotal + shipping;
  const professionalProgressNotice = professionalProgress ? (
    <div
      role="status"
      aria-live="polite"
      data-testid="cart-shipping-progress"
      style={{
        border:`1px solid ${professionalProgress.eligible ? 'var(--accent)' : '#b87855'}`,
        borderLeft: professionalProgress.eligible && !professionalProgress.freeShipping
          ? '4px solid var(--accent)'
          : `1px solid ${professionalProgress.eligible ? 'var(--accent)' : '#b87855'}`,
        background: professionalProgress.eligible && !professionalProgress.freeShipping ? 'var(--accent-tint)' : 'var(--white)',
        padding: compactProgress ? '6px 9px' : (professionalProgress.eligible && !professionalProgress.freeShipping ? '14px 16px' : '12px 14px'),
        marginBottom: compactProgress ? 0 : 18,
        fontSize: compactProgress ? 10 : (professionalProgress.eligible && !professionalProgress.freeShipping ? 14 : 12),
        fontWeight: professionalProgress.eligible && !professionalProgress.freeShipping ? 600 : 400,
        lineHeight: compactProgress ? 1.35 : 1.65,
        color: professionalProgress.eligible && !professionalProgress.freeShipping ? 'var(--accent)' : (professionalProgress.eligible ? 'var(--dark)' : '#8a4c2d'),
        textAlign: compactProgress ? 'right' : 'left',
        maxWidth: compactProgress ? '68%' : undefined,
      }}
    >
      {showMinimumBreakdown ? <div data-testid="cart-minimum-preview">
        {minimumPreview.hasActivity && <strong style={{ display:'block', marginBottom:6 }}>已達活動優惠條件</strong>}
        <div>優惠後商品金額：NT$ {minimumPreview.merchandiseAmount.toLocaleString()}（不含運費）</div>
        <div>最低訂購金額 NT$ {minimumPreview.minimum.toLocaleString()}，還差 <strong>NT$ {minimumPreview.remaining.toLocaleString()}</strong>。</div>
        <div style={{ marginTop:6 }}>請再加入商品，折後滿 NT$ {minimumPreview.minimum.toLocaleString()} 即可結帳。</div>
      </div> : minimumPreview
        ? `尚差 NT$${minimumPreview.remaining.toLocaleString()} 可達最低訂購門檻。`
        : professionalProgress.message}
      {professionalProgress.additionalOrder && (
        <span style={{ display:'block', marginTop:4, fontSize:compactProgress ? 9 : 11, fontWeight:400 }}>
          目前待出貨 NT${professionalProgress.currentAmount.toLocaleString()} · 本次 NT${professionalProgress.merchandiseAmount.toLocaleString()} · 追加後 NT${professionalProgress.projectedAmount.toLocaleString()}
        </span>
      )}
    </div>
  ) : null;

  return (
    <div id={drawer ? undefined : 'cart-page'} className={drawer ? 'cart-drawer-page' : ''} style={{ paddingTop: drawer ? 0 : 68, minHeight: drawer ? '100%' : '80vh' }}>
      <div className={drawer ? 'cart-drawer-inner' : ''} style={{ maxWidth: drawer ? 'none' : 900, margin:'0 auto', padding: drawer ? (isMobile ? '0 18px' : '0 26px') : (isMobile ? '40px 20px' : '60px 32px') }}>
        <div style={{ position:'relative', display:'flex', flexWrap:'wrap', alignItems:'baseline', gap:14, paddingRight:onClose ? 44 : 0, minHeight: drawer ? 76 : undefined, paddingTop: drawer ? 20 : 0, marginBottom: drawer ? 18 : 40 }}>
          <h1 style={{ fontFamily:'var(--font-display)', fontSize: isMobile ? 30 : 40, fontWeight:300 }}>購物車</h1>
          <span style={{ fontSize:14, color:'var(--dark)' }}>{cart.length} 件商品</span>
          {onClose && <button type="button" onClick={onClose} aria-label="關閉購物車" style={{ position:'absolute', top:drawer ? 16 : 0, right:drawer && !isMobile ? -13 : 0, width:36, height:36, border:'1px solid var(--light)', background:'none', color:'var(--dark)', fontSize:24, lineHeight:1, cursor:'pointer' }}>×</button>}
        </div>

        {!drawer && !user && <div style={{ padding:18, marginBottom:24, background:'var(--off-white)', fontSize:13, lineHeight:1.8 }}>
          <p>登入後可還原會員購物車，接續您在其他裝置挑選的商品。</p>
          <button type="button" onClick={handleRestoreMemberCart} style={{ marginTop:10, padding:'10px 18px', background:'var(--black)', color:'var(--white)', border:0, cursor:'pointer' }}>登入並還原購物車</button>
        </div>}

        {!displayQuote && !quoteLoading && !quoteError && cart.length > 0 && promotions.some(p => isPromotionLive(p, user)) && discount === 0 && (
          <div style={{ background:'var(--accent-tint)', border:'1px solid var(--accent)', padding:'14px 18px', marginBottom:24, fontSize:13, color:'var(--dark)', lineHeight:1.65 }}>
            目前有<strong>限時優惠</strong>，此購物車尚未套用折扣，請確認商品是否符合活動條件。
          </div>
        )}

        {isRestoringCart ? (
          <div role="status" style={{ textAlign:'center', padding:'80px 0' }}>
            <p style={{ fontFamily:'var(--font-display)', fontSize:22, fontWeight:300, color:'var(--dark)' }}>正在載入購物車商品…</p>
          </div>
        ) : cart.length === 0 ? (
          <div style={{ textAlign:'center', padding:'80px 0' }}>
            <p style={{ fontFamily:'var(--font-display)', fontSize:22, fontWeight:300, color:'var(--dark)', marginBottom:24 }}>購物車還沒有商品</p>
            <button onClick={() => setPage('shop')} style={{ background:'var(--black)', color:'var(--white)', border:'none', padding:'12px 36px', fontSize:12, letterSpacing:'0.15em', cursor:'pointer', fontFamily:'var(--font-body)' }}>繼續購物</button>
          </div>
        ) : (
          <div className={drawer ? 'cart-drawer-content' : 'gcart'}>
            <div className={drawer ? `cart-drawer-items${itemsScrolling ? ' is-scrolling' : ''}` : ''} onScroll={drawer ? handleItemsScroll : undefined}>
              {cart.map(item => {
                const fulfillment = getFulfillmentInfo(item);
                const thumbnail = isTrialPack(item) ? '' : getProductImage(item, 150);
                const quotedItem = user?.role === 'distributor' && displayQuote?.items?.find(line =>
                  line.line_type !== 'gift' && String(line.product_id ?? line.id) === String(item.id)
                  && String(line.variant_id) === String(item.variantId ?? item.variant_id));
                const unitPrice = quotedItem?.unit_price ?? getMemberPrice(item, user);
                return (
                  <div key={getCartKey(item)} data-testid="cart-item" style={{ display:'grid', gridTemplateColumns:'72px minmax(0, 1fr) auto', gap:16, alignItems:'center', padding:'20px 0', borderBottom:'1px solid var(--light)' }}>
                    <ProductImage src={thumbnail} alt={item.nameZh} fallbackText="暫無圖片"
                      fallbackStyle={{ padding:4, fontSize:10, color:'var(--mid)' }}
                      style={{ width:72, height:72, objectFit:'contain', background:'var(--off-white)', display:'block' }} />
                    <div>
                      <p data-testid="cart-item-name" style={{ fontFamily:'var(--font-display)', fontSize:14, fontWeight:400, marginBottom:3 }}>{item.nameZh}</p>
                      <p data-testid="cart-item-specification" style={{ fontSize:12, color:'var(--dark)', marginBottom:6 }}>{item.size}</p>
                      {showFulfillment && <p data-testid="cart-item-fulfillment" style={{ fontSize:11, color: fulfillment.type === 'preorder' ? 'var(--accent)' : 'var(--dark)', marginBottom:10, lineHeight:1.5 }}>{fulfillment.type === 'loading' ? '庫存資料載入中' : `${fulfillment.label} · ${fulfillment.shipping}`}</p>}
                      <div style={{ display:'flex', alignItems:'center', gap:10 }}>
                        <button onClick={() => updateQty(getCartKey(item),-1)} style={{ width:26, height:26, border:'1px solid var(--light)', background:'none', cursor:'pointer', fontSize:15, lineHeight:1 }}>−</button>
                        <span style={{ fontSize:14, minWidth:20, textAlign:'center', fontFamily:'var(--font-display)' }}>{item.qty}</span>
                        <button onClick={() => updateQty(getCartKey(item),1)} style={{ width:26, height:26, border:'1px solid var(--light)', background:'none', cursor:'pointer', fontSize:15, lineHeight:1 }}>+</button>
                      </div>
                    </div>
                    <div style={{ textAlign:'right' }}>
                      <p style={{ fontSize:14, fontWeight:500, fontFamily:'var(--font-display)' }}>NT$ {(unitPrice*item.qty).toLocaleString()}</p>
                      <button onClick={() => updateQty(getCartKey(item),-item.qty)} style={{ background:'none', border:'none', cursor:'pointer', fontSize:11, color:'var(--dark)', marginTop:6 }}>移除</button>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className={drawer ? 'cart-drawer-summary' : ''} style={{ background:'var(--off-white)', padding: drawer ? '12px 22px 11px' : '28px', height:'fit-content', marginTop:0 }}>
              <div data-testid="cart-summary-header" style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:10, marginBottom: drawer ? 9 : 20 }}>
                <h3 style={{ fontFamily:'var(--font-display)', fontSize:drawer ? 16 : 18, fontWeight:400, margin:0, flexShrink:0 }}>訂單摘要</h3>
                {compactProgress && professionalProgressNotice}
              </div>
              {(!drawer || !compactProgress) && professionalProgressNotice}
              {user?.distributorContract?.plan && <p style={{ fontSize:12, marginBottom:10 }}>經銷簽約方案 {user.distributorContract.plan === 'wholesale' ? '批發' : '小額混發'}</p>}
              {quoteLoading && <p role="status" style={{ fontSize:12, marginBottom:10 }}>正在確認活動優惠…</p>}
              {quoteError && !quantityError && <p role="status" style={{ fontSize:12, marginBottom:10 }}>優惠金額暫時無法確認，將於結帳時重新計算。</p>}
              {shippingGroupError && (
                <div role="alert" style={{ border:'1px solid #b87855', color:'#8a4c2d', padding:drawer ? '7px 9px' : '10px 12px', marginBottom:drawer ? 10 : 18, fontSize:drawer ? 10 : 12, lineHeight:1.6 }}>
                  暫時無法確認是否可合併出貨，請稍後再試。
                </div>
              )}
              <div style={{ display:'flex', justifyContent:'space-between', marginBottom:drawer ? 5 : 10, fontSize:13 }}><span>小計</span><span style={{ fontFamily:'var(--font-display)' }}>NT$ {displayedSubtotal.toLocaleString()}</span></div>
              {memberDiscount > 0 && (
                <div style={{ display:'flex', justifyContent:'space-between', marginBottom:drawer ? 5 : 10, fontSize:13, color:'var(--accent)' }}>
                  <span>{memberTier.label}資格折扣</span>
                  <span style={{ fontFamily:'var(--font-display)' }}>−NT$ {memberDiscount.toLocaleString()}</span>
                </div>
              )}
              {displayQuote ? <OrderPriceAdjustments order={displayQuote} style={{ marginBottom: drawer ? 5 : 10, fontSize:13 }} /> : discount > 0 && promotion && (
                <div style={{ display:'flex', justifyContent:'space-between', marginBottom:drawer ? 5 : 10, fontSize:13, color:'var(--accent)' }}>
                  <span>{promotion.name}</span>
                  <span style={{ fontFamily:'var(--font-display)' }}>−NT$ {discount.toLocaleString()}</span>
                </div>
              )}
              <div style={{ display:'flex', justifyContent:'space-between', marginBottom:drawer ? 5 : 10, fontSize:13 }}>
                <span>運費</span>
                <span style={{ fontFamily:'var(--font-display)' }}>{shipping === 0 ? <span style={{ color:'var(--accent)', fontFamily:'var(--font-body)' }}>{professionalProgress?.additionalOrder && !professionalProgress.freeShipping ? '合併出貨免收' : '免運'}</span> : `NT$ ${shipping}`}</span>
              </div>
              <div style={{ height:1, background:'var(--light)', margin:drawer ? '8px 0' : '16px 0' }} />
              <div style={{ display:'flex', justifyContent:'space-between', marginBottom:drawer ? 10 : 24, fontWeight:500 }}>
                <span style={{ fontSize:14 }}>合計</span>
                <span style={{ fontFamily:'var(--font-display)', fontSize:18 }}>NT$ {grandTotal.toLocaleString()}</span>
              </div>
              <button disabled={professionalProgress?.eligible === false} onClick={handleCheckoutClick} style={{ width:'100%', background: professionalProgress?.eligible === false ? 'var(--mid)' : 'var(--black)', color:'var(--white)', border:'none', padding:drawer ? '11px' : '15px', fontSize:12, letterSpacing:'0.18em', textTransform:'uppercase', cursor: professionalProgress?.eligible === false ? 'not-allowed' : 'pointer', fontFamily:'var(--font-body)', fontWeight:500 }}
                onMouseEnter={e=>e.target.style.background=professionalProgress?.eligible === false ? 'var(--mid)' : '#333'}
                onMouseLeave={e=>e.target.style.background=professionalProgress?.eligible === false ? 'var(--mid)' : 'var(--black)'}
              >前往結帳</button>
              <p style={{ textAlign:'center', fontSize:drawer ? 10 : 11, color:'var(--dark)', marginTop:drawer ? 7 : 14 }}>支援：虛擬帳號匯款 / 信用卡 / Apple Pay / Google Pay</p>
            </div>
          </div>
        )}
      </div>
      {showCheckoutChoice && (
        <CheckoutChoiceModal
          onClose={() => setShowCheckoutChoice(false)}
          onLoginCheckout={handleLoginCheckout}
          onGuestCheckout={handleGuestCheckout}
        />
      )}
    </div>
  );
}

// ─── CHECKOUT FIELD (must be outside CheckoutPage to avoid remount on every keystroke) ───
