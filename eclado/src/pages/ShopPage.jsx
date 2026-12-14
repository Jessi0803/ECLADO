import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import useIsMobile from '../hooks/useIsMobile.js';
import { PRODUCT_NAV_LINKS, PRODUCT_SERIES_LINKS, seriesDisplayName, seriesKey } from '../app/navigation.js';
import {
  SHOP_CATEGORY_EVENT,
  SHOP_CATEGORY_SLUGS,
  shopFilterFromLocation,
  shopPath,
} from '../app/shopNavigation.js';
import ProductCard from '../components/product/ProductCard.jsx';
import PromoSection from '../components/product/PromoSection.jsx';
import {
  getCartKey,
  getMemberTier,
  canAccessProfessionalCatalog,
} from '../domain/catalog.jsx';
import {
  isPromotionLive,
} from '../domain/promotions.js';
import useDocumentMeta from '../hooks/useDocumentMeta.js';
import { getProductSlug } from '../app/routes.js';
import categoryGuides from '../data/shopCategoryGuides.json';

const PROFESSIONAL_CATEGORY = '院線課程儀器（含試用包）';

function isProfessionalCatalogProduct(product) {
  const category = String(product.category || '');
  return product.isProOnly || /院線|課程|儀器|試用包/.test(category);
}

function isProductInCategory(product, category) {
  if (category === '所有產品' || category === '全部') return true;

  const productCategory = String(product.category || '');
  const isProfessional = isProfessionalCatalogProduct(product);
  if (category === PROFESSIONAL_CATEGORY) return isProfessional;
  if (isProfessional) return false;

  if (category === '清潔卸妝') return /清潔|卸妝/.test(productCategory);
  if (category === '化妝水') return /化妝水/.test(productCategory);
  if (category === '安瓶精華') return /安瓶|精華/.test(productCategory);
  if (category === '乳霜') return /乳霜|面霜|眼霜/.test(productCategory);
  if (category === '面膜') return /面膜/.test(productCategory);
  if (category === '防曬底妝') return /防曬|底妝/.test(productCategory);
  if (category === '其他') return productCategory === '其他';
  return false;
}

function isProductInSeries(product, series) {
  if (series === '所有系列') return true;
  return seriesKey(product.series) === series;
}

export default function ShopPage({
  user,
  cart,
  setCart,
  onSelectProduct,
  promotions = [],
  products = [],
  memberProducts = [],
  memberLabel = '',
  memberStatus = 'ready',
  productsStatus = 'ready',
  productsError = '',
}) {
  const [activeFilter, setActiveFilter] = useState(shopFilterFromLocation);
  const [search, setSearch] = useState('');
  const [searchWrapped, setSearchWrapped] = useState(false);
  const searchToolbarRef = useRef(null);
  const filterModesRef = useRef(null);
  const memberView = activeFilter.view === 'member';
  const viewStatus = memberView ? memberStatus : productsStatus;
  const filterItems = activeFilter.view === 'series' ? PRODUCT_SERIES_LINKS : PRODUCT_NAV_LINKS;
  const isMobile = useIsMobile();
  const categoryTabsRef = useRef(null);
  const categoryButtonRefs = useRef(new Map());

  useLayoutEffect(() => {
    const toolbar = searchToolbarRef.current;
    const modes = filterModesRef.current;
    if (!toolbar || !modes) return undefined;
    const updateLayout = () => setSearchWrapped(modes.getBoundingClientRect().width + 320 + 14 > toolbar.clientWidth);
    const observer = new ResizeObserver(updateLayout);
    observer.observe(toolbar);
    observer.observe(modes);
    updateLayout();
    return () => observer.disconnect();
  }, []);

  useEffect(() => { setSearch(''); }, [memberView]);

  useEffect(() => {
    const syncCategory = event => setActiveFilter(event.detail || shopFilterFromLocation());
    const syncPopState = () => setActiveFilter(shopFilterFromLocation());
    window.addEventListener(SHOP_CATEGORY_EVENT, syncCategory);
    window.addEventListener('popstate', syncPopState);
    return () => {
      window.removeEventListener(SHOP_CATEGORY_EVENT, syncCategory);
      window.removeEventListener('popstate', syncPopState);
    };
  }, []);

  useEffect(() => {
    if (!isMobile) return undefined;

    const animationFrame = window.requestAnimationFrame(() => {
      const tabs = categoryTabsRef.current;
      const activeButton = categoryButtonRefs.current.get(`${activeFilter.view}:${activeFilter.value}`);
      if (!tabs || !activeButton) return;

      const tabsRect = tabs.getBoundingClientRect();
      const buttonRect = activeButton.getBoundingClientRect();
      const centeredLeft = tabs.scrollLeft
        + buttonRect.left
        - tabsRect.left
        - ((tabs.clientWidth - buttonRect.width) / 2);
      const maxScrollLeft = Math.max(0, tabs.scrollWidth - tabs.clientWidth);

      tabs.scrollTo({
        left: Math.min(maxScrollLeft, Math.max(0, centeredLeft)),
        behavior: 'smooth',
      });
    });

    return () => window.cancelAnimationFrame(animationFrame);
  }, [activeFilter, isMobile]);

  function selectFilter(value) {
    const next = { view: activeFilter.view, value };
    setActiveFilter(next);
    window.history.pushState({ page: 'shop', ...next }, '', shopPath(next.view, next.value));
  }

  function selectView(view) {
    const next = { view, value: view === 'member' ? '' : view === 'series' ? '所有系列' : '所有產品' };
    setActiveFilter(next);
    window.history.pushState({ page: 'shop', ...next }, '', shopPath(next.view, next.value));
  }

  function addToCart(product) {
    if (product.isProOnly && !canAccessProfessionalCatalog(user)) return;
    setCart(prev => {
      const cartKey = getCartKey(product);
      const ex = prev.find(i => getCartKey(i) === cartKey);
      if (ex) return prev.map(i => getCartKey(i) === cartKey ? { ...i, qty: i.qty+1, recommendationOnly:false } : i);
      return [...prev, { ...product, cartKey, qty:1 }];
    });
  }

  const categoryProducts = memberView ? memberProducts : products.filter(product => activeFilter.view === 'series'
    ? isProductInSeries(product, activeFilter.value)
    : isProductInCategory(product, activeFilter.value));
  const searchTerms = search.normalize('NFKC').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const filtered = categoryProducts.filter(product => {
    const name = `${product.nameZh || ''} ${product.name || ''}`.normalize('NFKC').toLocaleLowerCase();
    return searchTerms.every(term => name.includes(term));
  });
  function clearAllFilters() {
    setSearch('');
    if (!memberView) selectView('category');
  }

  const livePromosShop = promotions.filter(p => isPromotionLive(p, user));
  const filterTitle = memberView ? memberLabel || '會員限定商品' : activeFilter.view === 'series'
    ? (activeFilter.value === '所有系列' ? '所有系列' : `${seriesDisplayName(activeFilter.value)} 系列`)
    : (activeFilter.value === '所有產品' ? '全部商品' : activeFilter.value);
  const canonicalPath = shopPath(activeFilter.view, activeFilter.value);
  const categoryGuide = activeFilter.view === 'category' ? categoryGuides[SHOP_CATEGORY_SLUGS[activeFilter.value]] : undefined;
  const guideProducts = categoryGuide
    ? categoryProducts.filter(product => categoryGuide.productSlugs.includes(getProductSlug(product)))
    : [];
  useDocumentMeta({
    title: `${categoryGuide?.searchTitle || filterTitle}｜ECLADO 韓國院線保養`,
    description: categoryGuide?.description || `瀏覽 ECLADO ${filterTitle}，查看產品特色、規格與專業保養資訊。`,
    canonicalPath,
    image: '/assets/images/shop-hero-cleansing-wide.png',
    robots: memberView ? 'noindex,nofollow,noarchive' : 'index,follow',
    jsonLd: memberView ? [] : {
      '@context': 'https://schema.org',
      '@type': 'ItemList',
      name: filterTitle,
      itemListElement: categoryProducts.map((product, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        name: product.nameZh,
        url: `https://ecladotaiwan.com/products/${getProductSlug(product)}`,
      })),
    },
  });

  return (
    <div style={{ paddingTop:68 }}>
      {livePromosShop.length > 0 && (
        <div style={{
          background:'var(--off-white)', borderBottom:'1px solid var(--light)',
          padding:'14px 20px', textAlign:'center',
        }}>
          <span style={{ fontSize:13, color:'var(--dark)', letterSpacing:'0.04em', lineHeight:1.6 }}>
            限時優惠進行中，符合活動條件即可享優惠，實際折抵金額請於結帳時確認。
          </span>
        </div>
      )}
      {/* 頂部 header */}
      <div style={{ position:'relative', height: isMobile ? 180 : 240, overflow:'hidden' }}>
        <img src={isMobile ? '/assets/images/shop-hero-cleansing.png' : '/assets/images/shop-hero-cleansing-wide.png'} alt="" style={{ position:'absolute', inset:0, width:'100%', height:'100%', objectFit:'cover', objectPosition: isMobile ? '70% 55%' : 'center center' }} />
        <div style={{ position:'absolute', inset:0, background:'linear-gradient(90deg, rgba(12,12,10,0.86) 0%, rgba(12,12,10,0.66) 45%, rgba(12,12,10,0.30) 100%)' }} />
        <div style={{ position:'relative', height:'100%', maxWidth:1280, margin:'0 auto', padding: isMobile ? '0 24px' : '0 32px', display:'flex', alignItems:'flex-end', justifyContent:'space-between', flexWrap:'wrap', gap:12, paddingBottom: isMobile ? 28 : 36 }}>
          <div>
            <div style={{ display:'flex', alignItems:'center', gap:12, marginBottom:12 }}>
              <div style={{ width:28, height:3, background:'var(--accent-on-dark)' }} />
              <p style={{ fontSize:10, letterSpacing:'0.3em', color:'var(--accent-on-dark-text)', textTransform:'uppercase', margin:0 }}>Shop</p>
            </div>
            <h1 style={{ fontFamily:'var(--font-display)', fontSize: isMobile ? 28 : 42, fontWeight:500, color:'var(--white)', lineHeight:1.1, margin:0 }}>{filterTitle}</h1>
          </div>
          {canAccessProfessionalCatalog(user) && (
            <div style={{ display:'flex', alignItems:'center', gap:8, paddingBottom:4 }}>
              <span style={{ fontSize:10, background:'var(--accent)', color:'var(--white)', padding:'3px 8px', letterSpacing:'0.12em', fontWeight:600 }}>{getMemberTier(user).badge}</span>
              <span style={{ fontSize:12, color:'var(--dark)', letterSpacing:'0.04em' }}>{getMemberTier(user).priceLabel}已啟用</span>
            </div>
          )}
        </div>
      </div>
      {/* 分類篩選列 */}
      <div style={{ background:'var(--off-white)', borderBottom:'1px solid var(--light)' }}>
        <div style={{ width:'100%', maxWidth:1280, margin:'0 auto', padding: isMobile ? '0 24px' : '0 32px' }}>
          <div ref={searchToolbarRef} className="shop-search-toolbar" style={{ display:'flex', flexWrap:'wrap', justifyContent:'space-between', alignItems:'center', gap:14, padding: memberView ? '14px 0' : '14px 0 0' }}>
          <div ref={filterModesRef} className="shop-filter-modes" style={{display:'flex',flexWrap:'wrap',gap:8,flexShrink:0,maxWidth:'100%',whiteSpace:'nowrap'}}>
            {[['category', '依功效分類'], ['series', '依系列分類'], ...(memberLabel ? [['member', memberLabel]] : [])].map(([view, label]) => (
              <a key={view} href={shopPath(view)} aria-current={activeFilter.view === view ? 'page' : undefined} onClick={event => { event.preventDefault(); selectView(view); }} style={{ border:'1px solid var(--light)', background:activeFilter.view === view ? 'var(--black)' : 'var(--white)', color:activeFilter.view === view ? 'var(--white)' : 'var(--dark)', padding:'9px 16px', fontSize:12, cursor:'pointer', letterSpacing:'0.06em', textDecoration:'none' }}>{label}</a>
            ))}
          </div>
          {(!memberView || memberLabel) && <div role="search" style={{display:'flex',alignItems:'center',gap:8,flex:searchWrapped ? '0 0 100%' : '0 0 320px',width:searchWrapped ? '100%' : 320,maxWidth:'100%',minWidth:0,marginLeft:searchWrapped ? 0 : 'auto'}}>
            <label htmlFor="shop-product-search" style={{position:'absolute',width:1,height:1,padding:0,overflow:'hidden',clipPath:'inset(50%)',whiteSpace:'nowrap'}}>搜尋商品</label>
            <input id="shop-product-search" type="search" placeholder="搜尋商品名稱或關鍵字" maxLength={100} value={search} onChange={event=>setSearch(event.target.value)} style={{minWidth:0,flex:1,width:'100%',border:'1px solid var(--light)',borderRadius:0,background:'var(--white)',color:'var(--dark)',padding:'10px 12px',fontFamily:'var(--font-body)',fontSize:13,lineHeight:1.5}}/>
            {search&&<button type="button" onClick={()=>setSearch('')} style={{flexShrink:0,border:'1px solid var(--light)',background:'var(--white)',color:'var(--dark)',padding:'10px 12px',fontSize:12,lineHeight:1.5,cursor:'pointer'}}>清除搜尋</button>}
          </div>}
          </div>
          {!memberView && <div ref={categoryTabsRef} className="filter-tabs">
          {filterItems.map(item => (
            <a
              key={`${activeFilter.view}:${item}`}
              href={shopPath(activeFilter.view, item)}
              ref={node => {
                const key = `${activeFilter.view}:${item}`;
                if (node) categoryButtonRefs.current.set(key, node);
                else categoryButtonRefs.current.delete(key);
              }}
              aria-current={activeFilter.value === item ? 'page' : undefined}
              onClick={event => { event.preventDefault(); selectFilter(item); }}
              style={{
                background:'none', border:'none', cursor:'pointer', fontFamily:'var(--font-body)', fontSize:12,
                color: activeFilter.value===item ? 'var(--black)' : 'var(--dark)',
                padding:'16px 20px', letterSpacing:'0.08em', textTransform:'uppercase',
                borderBottom: activeFilter.value===item ? '2px solid var(--black)' : '2px solid transparent',
                fontWeight: activeFilter.value===item ? 500 : 300, transition:'all 0.2s', textDecoration:'none', whiteSpace:'nowrap',
              }}
            >{activeFilter.view === 'series' ? seriesDisplayName(item) : item}</a>
          ))}
          </div>}
        </div>
      </div>
      <div style={{ maxWidth:1280, margin:'0 auto', padding: isMobile ? '40px 20px' : '60px 32px' }}>
        {false && null /* pro banner moved to header */}
        {categoryGuide && searchTerms.length === 0 && <section className="shop-category-guide" aria-labelledby="shop-category-guide-title">
          <h2 id="shop-category-guide-title">{categoryGuide.heading}</h2>
          <p>{categoryGuide.summary}</p>
          <p className="storefront-content-links">
            {guideProducts.map(product => {
              const slug = getProductSlug(product);
              return <a key={slug} href={`/products/${encodeURIComponent(slug)}`}>{product.nameZh}</a>;
            })}
            <a href={categoryGuide.article.href}>{categoryGuide.article.label}</a>
          </p>
        </section>}
        {viewStatus === 'loading' && (
          <div role="status" style={{ textAlign:'center', padding:'80px 0', color:'var(--dark)', fontSize:14 }}>商品載入中…</div>
        )}
        {viewStatus === 'error' && (
          <div role="alert" style={{ textAlign:'center', padding:'80px 0', color:'var(--dark)', fontSize:14 }}>
            {productsError || '商品資料暫時無法載入，請稍後重新整理。'}
          </div>
        )}
        {viewStatus === 'ready' && (
          <>
            {searchTerms.length > 0 && <p role="status" aria-live="polite" style={{fontSize:12,color:'var(--dark)',marginBottom:20,lineHeight:1.7}}>{memberView ? '目前專區' : '目前分類／系列'}內找到 {filtered.length} 項商品</p>}
            <div className="g4lg">
              {filtered.map(p => <ProductCard key={p.id} product={p} user={user} onAdd={() => addToCart(p)} onSelect={() => onSelectProduct(p)} promotions={promotions} />)}
            </div>
            {filtered.length === 0 && <div className="product-list-empty">
              {memberView ? (
                <p role="status">
                  {searchTerms.length ? '專區內找不到符合的商品，請調整搜尋關鍵字。' : '目前沒有可查看的會員限定商品。'}
                  {!user?.uid && <> <a href="/login?next=%2Fshop%2Fmember" style={{ color: 'inherit', textUnderlineOffset: 2 }}>登入查看</a></>}
                </p>
              ) : <p>{searchTerms.length ? '目前分類／系列找不到符合的商品，請調整搜尋或清除篩選條件。' : '此分類暫無商品，歡迎瀏覽其他分類。'}</p>}
              {searchTerms.length>0&&<button type="button" onClick={clearAllFilters} style={{marginTop:20,padding:'12px 22px',border:'1px solid var(--black)',background:'var(--white)',color:'var(--black)',fontSize:12,letterSpacing:'.08em',cursor:'pointer'}}>清除所有條件</button>}
            </div>}
          </>
        )}
      </div>
    </div>
  );
}
