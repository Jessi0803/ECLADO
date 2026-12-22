import React, { useEffect, useState } from 'react';
import { StorefrontDisplayProvider } from '../hooks/useStorefrontDisplay.jsx';
import useAuth from '../hooks/useAuth.js';
import useProducts from '../hooks/useProducts.js';
import usePromotions from '../hooks/usePromotions.js';
import useSiteAnnouncement from '../hooks/useSiteAnnouncement.js';
import AnnouncementMarquee from '../components/layout/AnnouncementMarquee.jsx';
import { isAnnouncementVisible } from '../services/siteAnnouncement.js';
import useSalesStats from '../hooks/useSalesStats.js';
import {
  LINE_LOGIN_PENDING_KEY,
  POST_LOGIN_PAGE_KEY,
  SESSION_EXPIRED_NOTICE,
} from './authSession.js';
import {
  PAGE_PATHS,
  courseIdFromPath,
  eventProductSlugFromPath,
  getProductSlug,
  journalSlugFromPath,
  pageFromPath,
  productSlugFromPath,
} from './routes.js';
import Nav from '../components/layout/Nav.jsx';
import BrowserDebugPanel from '../components/common/BrowserDebugPanel.jsx';
import PromoDiagnosticBar from '../components/common/PromoDiagnosticBar.jsx';
import AboutPage from '../pages/AboutPage.jsx';
import AccountPage from '../pages/AccountPage.jsx';
import CartPage from '../pages/CartPage.jsx';
import ShippingPaymentPage from '../pages/ShippingPaymentPage.jsx';
import CheckoutPage from '../pages/CheckoutPage.jsx';
import CourseInvitationPage from '../pages/CourseInvitationPage.jsx';
import CourseRegistrationPage from '../pages/CourseRegistrationPage.jsx';
import CoursesPage from '../pages/CoursesPage.jsx';
import ContactPage from '../pages/ContactPage.jsx';
import EventProductsPage from '../pages/EventProductsPage.jsx';
import HomePage from '../pages/HomePage.jsx';
import GuestOrderLookupPage from '../pages/GuestOrderLookupPage.jsx';
import AssistedPaymentPage from '../pages/AssistedPaymentPage.jsx';
import InfoPage from '../pages/InfoPage.jsx';
import JournalArticlePage from '../pages/JournalArticlePage.jsx';
import JournalPage from '../pages/JournalPage.jsx';
import LineCallbackPage from '../pages/LineCallbackPage.jsx';
import LoginPage from '../pages/LoginPage.jsx';
import PrivacyPage from '../pages/PrivacyPage.jsx';
import PaymentResultPage from '../pages/PaymentResultPage.jsx';
import ProductPage from '../pages/ProductPage.jsx';
import ProfessionalApplicationPage from '../pages/ProfessionalApplicationPage.jsx';
import { courseActivationReturnPath } from './authSession.js';
import ResetPasswordPage from '../pages/ResetPasswordPage.jsx';
import ShopPage from '../pages/ShopPage.jsx';
import {
  hasAuthCallbackInUrl,
  isPasswordRecoveryUrl,
} from '../services/auth.js';
import useMemberCart from '../hooks/useMemberCart.js';
import useLineBinding from '../hooks/useLineBinding.js';
import { goProfessionalApply } from '../services/membership.js';
import { pauseStorefrontAnalytics } from '../services/storefrontAnalytics.js';
import useNoIndex from '../hooks/useNoIndex.js';
import { canRegisterForCourses } from '../domain/courses.js';
import { getMemberTier } from '../domain/catalog.jsx';

export default function App() {
  return <StorefrontDisplayProvider><StorefrontApp /></StorefrontDisplayProvider>;
}

function StorefrontApp() {
  const [courseId, setCourseId] = useState(() => courseIdFromPath(window.location.pathname));
  const [productLocation, setProductLocation] = useState(() => ({
    path: window.location.pathname,
    shopBreadcrumb: window.history.state?.shopBreadcrumb,
  }));
  const [journalArticleSlug, setJournalArticleSlug] = useState(() => journalSlugFromPath(window.location.pathname));
  const [checkoutNavigation, setCheckoutNavigation] = useState(0);
  const [page, setPageState] = useState(() => {
    if (isPasswordRecoveryUrl()) return 'reset-password';
    if (hasAuthCallbackInUrl() && !isPasswordRecoveryUrl()) {
      return window.location.pathname === '/line-callback' || sessionStorage.getItem(LINE_LOGIN_PENDING_KEY) === '1'
        ? 'line-callback'
        : 'login';
    }
    return pageFromPath(window.location.pathname);
  });
  const privatePage = ['cart', 'checkout', 'login', 'pro-login', 'reset-password', 'professional-apply', 'account', 'line-callback', 'payment-result', 'order-lookup','order-payment','shipping-payment'].includes(page);
  useNoIndex(privatePage);
  useEffect(() => {
    if (privatePage) pauseStorefrontAnalytics();
  }, [privatePage]);

  function setPage(newPage, checkoutPaymentOrderNo = '', checkoutReplacement = null) {
    setCartOpen(false);
    if (newPage === 'about') {
      window.scrollTo({ top: 0, left: 0, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
      // Clicking the current story navigation is a back-to-top action, not a new history entry.
      if (page === 'about') return;
    }
    if (newPage === 'courses') window.scrollTo(0, 0);
    const path = PAGE_PATHS[newPage] || '/';
    const state = { page: newPage };
    if (newPage === 'order-lookup') state.from = page;
    if (newPage === 'checkout') {
      state.checkoutPaymentOrderNo = checkoutPaymentOrderNo;
      if (checkoutReplacement) state.checkoutReplacement = checkoutReplacement;
      setCheckoutNavigation(current => current + 1);
    }
    window.history.pushState(state, '', path);
    setPageState(newPage);
  }
  function openCourse(id) {
    window.history.pushState({ page: 'course-detail' }, '', `/courses/${id}`);
    setCourseId(id);
    setPageState('course-detail');
    window.scrollTo(0, 0);
  }

  function openProduct(product, from = page, shopBreadcrumb) {
    const path = `/products/${getProductSlug(product)}`;
    window.history.pushState({ page: 'product', from, shopBreadcrumb }, '', path);
    setProductLocation({ path, shopBreadcrumb });
    setPageState('product');
  }
  function closeProduct() {
    if (window.history.state?.from) {
      window.history.back();
      return;
    }
    setPage('shop');
  }
  function openEventProduct(product) {
    const path = `/events/limited/${getProductSlug(product)}`;
    window.history.pushState({ page: 'event-product', from: 'event-products' }, '', path);
    setProductLocation({ path });
    setPageState('event-product');
  }
  function closeEventProduct() {
    if (window.history.state?.from === 'event-products') {
      window.history.back();
      return;
    }
    window.history.pushState({ page: 'event-products' }, '', '/events/limited');
    setPageState('event-products');
  }
  function openJournalArticle(article, from = page) {
    window.history.pushState({ page:'journal-article', from }, '', `/journal/${article.slug}`);
    setJournalArticleSlug(article.slug);
    setPageState('journal-article');
  }
  const {
    authReady,
    handleSignOut,
    onSessionMissing,
    refreshUser,
    sessionExpired,
    setShowProBanner,
    showProBanner,
    user,
  } = useAuth(setPageState, window.location.pathname);
  const lineBinding = useLineBinding({ user, authReady, refreshUser });
  const { cart, setCart, consumeCart, cartReady, cartSyncError } = useMemberCart(user, authReady);
  const [cartOpen, setCartOpen] = useState(false);
  const includeEventCatalog = page === 'event-products'
    || page === 'event-product'
    || cart.length > 0;
  const {
    cartCatalogReady,
    products,
    memberProducts,
    memberStatus,
    eventProducts,
    status: productsStatus,
    eventStatus,
    errorText: productsError,
    eventErrorText,
  } = useProducts(user, setCart, cartReady, includeEventCatalog, cart, authReady);
  const memberShopLabel = memberProducts.length > 0 ? `${getMemberTier(user).label}限定` : '';
  const { promotions, status: promoFetchStatus, errorText: promoFetchError } = usePromotions();
  const salesStats = useSalesStats();
  const announcement = useSiteAnnouncement();
  const cartCount = cart.reduce((sum,i) => sum+i.qty, 0);

  function toggleCart() {
    if (page === 'cart') setPage('shop');
    else setCartOpen(open => !open);
  }

  useEffect(() => {
    if (!cartOpen) return undefined;
    const previousOverflow = document.body.style.overflow;
    const previousPaddingRight = document.body.style.paddingRight;
    const scrollbarWidth = window.innerWidth - document.documentElement.clientWidth;
    const closeOnEscape = event => { if (event.key === 'Escape') setCartOpen(false); };
    if (scrollbarWidth > 0) document.body.style.paddingRight = `${scrollbarWidth}px`;
    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.body.style.paddingRight = previousPaddingRight;
      window.removeEventListener('keydown', closeOnEscape);
    };
  }, [cartOpen]);

  // 登入後導向美容師申請（從導覽「美容師申請」未登入時進入）
  useEffect(() => {
    if (!user?.uid) return;
    if (sessionStorage.getItem(POST_LOGIN_PAGE_KEY) !== 'professional-apply') return;
    let cancelled = false;
    (async () => {
      sessionStorage.removeItem(POST_LOGIN_PAGE_KEY);
      if (!cancelled) await goProfessionalApply(user, setPage);
    })();
    return () => { cancelled = true; };
  }, [user?.uid]);

  // 瀏覽器返回 / 前進
  useEffect(() => {
    function onPopState(e) {
      setCartOpen(false);
      setCourseId(courseIdFromPath(window.location.pathname));
      setJournalArticleSlug(journalSlugFromPath(window.location.pathname));
      setProductLocation({
        path: window.location.pathname,
        shopBreadcrumb: e.state?.shopBreadcrumb,
      });
      const nextPage = e.state?.page || pageFromPath(window.location.pathname);
      if (nextPage === 'checkout') setCheckoutNavigation(current => current + 1);
      setPageState(nextPage);
    }
    window.addEventListener('popstate', onPopState);
    if (!window.history.state?.page && !hasAuthCallbackInUrl()) {
      const p = pageFromPath(window.location.pathname);
      const currentUrl = `${window.location.pathname || '/'}${window.location.search}${window.location.hash}`;
      window.history.replaceState({ page: p }, '', currentUrl);
    }
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // 網址列 #eclado-promotions 時捲到活動區
  useEffect(() => {
    if (window.location.hash !== '#eclado-promotions') return;
    const t = setTimeout(() => {
      document.getElementById('eclado-promotions')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 400);
    return () => clearTimeout(t);
  }, [promotions]);

  function renderPage() {
    if ((page === 'cart' || page === 'checkout') && !cartReady) {
      return <main style={{ padding:'120px 24px' }} role="status">正在載入購物車…</main>;
    }
    switch (page) {
      case 'home':     return <HomePage announcementVisible={isAnnouncementVisible(announcement)} setPage={setPage} onSelectProduct={product => openProduct(product, 'home')} onOpenArticle={article => openJournalArticle(article, 'home')} user={user} cart={cart} setCart={setCart} promotions={promotions} products={products} salesStats={salesStats} />;
      case 'course-invitation': return <CourseInvitationPage user={user} authReady={authReady} lineBinding={lineBinding} />;
      case 'course-register': return <CourseRegistrationPage courseId={courseId} user={user} authReady={authReady} lineBinding={lineBinding} />;
      case 'courses': return <CoursesPage onOpenCourse={openCourse} memberId={user?.uid} />;
      case 'course-detail': return <CoursesPage courseId={courseId} user={authReady ? user : null} memberId={authReady ? user?.uid : null} canRegister={canRegisterForCourses(user?.role)} />;
      case 'shop':     return <ShopPage onSelectProduct={(product, shopBreadcrumb) => openProduct(product, 'shop', shopBreadcrumb)} user={user} cart={cart} setCart={setCart} promotions={promotions} products={products} memberProducts={memberProducts} memberLabel={memberShopLabel} memberStatus={memberStatus} productsStatus={productsStatus} productsError={productsError} salesStats={salesStats} />;
      case 'product':  return <ProductPage onSelectProduct={openProduct} cart={cart} productSlug={productSlugFromPath(productLocation.path)} entryBreadcrumb={productLocation.shopBreadcrumb} products={products} memberProducts={memberProducts} productsStatus={memberStatus} productsError={productsError} user={user} setCart={setCart} promotions={promotions} onBack={closeProduct} onShop={() => setPage('shop')} />;
      case 'event-products': return <EventProductsPage user={user} setCart={setCart} onSelectProduct={openEventProduct} products={eventProducts} productsStatus={eventStatus} productsError={eventErrorText} promotions={promotions} />;
      case 'event-product': return <ProductPage onSelectProduct={openProduct} cart={cart} productSlug={eventProductSlugFromPath(productLocation.path)} products={eventProducts} productsStatus={eventStatus} productsError={eventErrorText} user={user} setCart={setCart} promotions={promotions} onBack={closeEventProduct} onShop={closeEventProduct} routeBase="/events/limited" noIndex />;
      case 'cart':     return <CartPage cart={cart} setCart={setCart} setPage={setPage} user={user} promotions={promotions} onClose={() => setPage('shop')} />;
      case 'checkout': return <CheckoutPage key={`${user?.uid || 'guest'}:${checkoutNavigation}`} checkoutPaymentOrderNo={window.history.state?.checkoutPaymentOrderNo} checkoutReplacement={window.history.state?.checkoutReplacement} cart={cart} cartReady={cartCatalogReady && (Boolean(window.history.state?.checkoutReplacement) || cart.every(item => item.nameZh && Number.isFinite(Number(item.price))))} onCartPurchased={consumeCart} setCart={setCart} setPage={setPage} user={user} promotions={promotions} products={products} lineBinding={lineBinding} />;
      case 'login':    return <LoginPage setPage={setPage} sessionExpired={sessionExpired} />;
      case 'pro-login': return <LoginPage setPage={setPage} sessionExpired={sessionExpired} />;
      case 'reset-password': return <ResetPasswordPage key={courseActivationReturnPath(window.location.search) ? user?.uid || 'guest' : 'reset-password'} setPage={setPage} user={user} authReady={authReady} />;
      case 'professional-apply': return <ProfessionalApplicationPage setPage={setPage} user={user} authReady={authReady} sessionExpired={sessionExpired} onSessionMissing={onSessionMissing} onUserUpdated={refreshUser} />;
      case 'account':  return <AccountPage user={user} setPage={setPage} onSignOut={handleSignOut} onUserUpdated={refreshUser} lineBinding={lineBinding} />;
      case 'about':    return <AboutPage />;
      case 'info':     return <InfoPage user={user} />;
      case 'journal':  return <JournalPage onOpenArticle={article => openJournalArticle(article, 'journal')} />;
      case 'journal-article': return <JournalArticlePage articleSlug={journalArticleSlug} catalogProducts={products} onBack={() => setPage('journal')} onOpenArticle={article => openJournalArticle(article, 'journal-article')} onOpenProduct={product => openProduct(product, 'journal-article')} />;
      case 'line-callback': return <LineCallbackPage />;
      case 'payment-result': return <PaymentResultPage setPage={setPage} user={user} lineBinding={lineBinding} />;
      case 'order-lookup': return <GuestOrderLookupPage setPage={setPage} />;
      case 'shipping-payment': return <ShippingPaymentPage />;
      case 'order-payment': return <AssistedPaymentPage />;
      case 'privacy':  return <PrivacyPage />;
      case 'contact':  return <ContactPage />;
      default:         return <HomePage announcementVisible={isAnnouncementVisible(announcement)} setPage={setPage} onSelectProduct={product => openProduct(product, 'home')} onOpenArticle={article => openJournalArticle(article, 'home')} user={user} cart={cart} setCart={setCart} promotions={promotions} products={products} salesStats={salesStats} />;
    }
  }

  const authPage = page === 'login' || page === 'pro-login' || page === 'reset-password' || page === 'line-callback';
  const needsSignIn = sessionExpired && !authPage && !['professional-apply','shipping-payment'].includes(page);
  const showPromoBar = !authPage;

  function dismissProBanner() {
    const seenKey = user?.uid ? `eclado_pro_banner_${user.uid}` : null;
    if (seenKey) localStorage.setItem(seenKey, '1');
    setShowProBanner(false);
  }

  return (
    <>
      <BrowserDebugPanel />
      {!authPage && <Nav setPage={setPage} onOpenCart={toggleCart} cartOpen={cartOpen || page === 'cart'} cartCount={cartCount} user={user} setUser={handleSignOut} page={page} announcement={announcement} memberShopLabel={memberShopLabel} />}
      {authPage && <div style={{ position:'fixed', top:0, left:0, right:0, zIndex:100 }}><AnnouncementMarquee announcement={announcement} /></div>}
      {page !== 'home' && isAnnouncementVisible(announcement) && <div aria-hidden="true" data-testid="announcement-spacer" style={{ height:36 }} />}
      {showPromoBar && (
        <PromoDiagnosticBar status={promoFetchStatus} errorText={promoFetchError} />
      )}
      {showProBanner && !authPage && !cartOpen && !['checkout','payment-result','order-lookup','shipping-payment'].includes(page) && (
        <div className="storefront-pro-banner" style={{ position:'fixed', bottom:24, left:'50%', transform:'translateX(-50%)', zIndex:200, background:'var(--black)', color:'var(--white)', padding:'16px 20px', display:'flex', alignItems:'center', gap:16, boxShadow:'0 4px 24px rgba(0,0,0,0.25)', maxWidth:'calc(100vw - 32px)', width:440 }}>
          <div style={{ flex:1 }}>
            <div style={{ fontSize:11, letterSpacing:'0.14em', color:'var(--accent-on-dark-text)', textTransform:'uppercase', marginBottom:4 }}>美容師專業會員</div>
            <div style={{ fontSize:13, lineHeight:1.6 }}>您是美容師嗎？申請專業會員享有院線商品與專業折扣。</div>
          </div>
          <button onClick={() => { dismissProBanner(); goProfessionalApply(user, setPage); }} style={{ background:'var(--accent)', color:'var(--white)', border:'none', padding:'9px 16px', fontSize:11, letterSpacing:'0.1em', cursor:'pointer', fontFamily:'var(--font-body)', fontWeight:500, whiteSpace:'nowrap' }}>立即申請</button>
          <button onClick={dismissProBanner} style={{ background:'none', border:'none', color:'rgba(255,255,255,0.4)', fontSize:20, cursor:'pointer', lineHeight:1, padding:'0 4px', flexShrink:0 }}>×</button>
        </div>
      )}
      {renderPage()}
      {(needsSignIn || cartSyncError) && (
        <div style={{ position:'fixed', bottom:12, left:12, right:12, zIndex:300, padding:12, background:'var(--white)', border:'1px solid var(--border)', fontSize:13 }}>
          <span role="status">{needsSignIn ? SESSION_EXPIRED_NOTICE : cartSyncError}</span>
          {needsSignIn && <button type="button" onClick={() => setPage('login')} style={{ marginLeft:8, padding:0, border:'none', background:'none', color:'var(--black)', font:'inherit', textDecoration:'underline', cursor:'pointer' }}>前往登入</button>}
        </div>
      )}
      {cartOpen && !authPage && page !== 'cart' && (
        <>
          <button type="button" className="cart-drawer-backdrop" aria-label="關閉購物車" onClick={() => setCartOpen(false)} />
          <aside id="cart-drawer" className="cart-drawer" role="dialog" aria-modal="true" aria-label="購物車">
            <CartPage
              cart={cart}
              setCart={setCart}
              setPage={nextPage => { setCartOpen(false); setPage(nextPage); }}
              user={user}
              promotions={promotions}
              drawer
              onClose={() => setCartOpen(false)}
            />
          </aside>
        </>
      )}
    </>
  );
}
