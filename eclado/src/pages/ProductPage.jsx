import React, { useEffect } from 'react';
import ProductDetail from '../components/product/ProductDetail.jsx';
import { addRecommendationToCart, isRecommendationProductAvailable } from '../domain/productRecommendations.js';
import {
  getCartKey,
  canAccessProfessionalCatalog,
} from '../domain/catalog.jsx';
import { getProductSlug } from '../app/routes.js';
import useNoIndex from '../hooks/useNoIndex.js';
import useDocumentMeta from '../hooks/useDocumentMeta.js';
import { productBreadcrumbItems } from '../domain/shopCategories.mjs';

export default function ProductPage({
  productSlug,
  entryBreadcrumb,
  products,
  memberProducts = [],
  productsStatus = 'ready',
  productsError = '',
  user,
  setCart,
  cart = [],
  promotions,
  onBack,
  onShop,
  onSelectProduct,
  routeBase = '/products',
  noIndex = false,
}) {
  const product = [...products, ...memberProducts].find(item => (
    getProductSlug(item) === productSlug
    || getProductSlug(item.name) === productSlug
    || getProductSlug(item.nameZh) === productSlug
  ));
  const isPrivate = noIndex || product?.memberOnly || (!product && productsStatus !== 'loading');
  useNoIndex(isPrivate);
  const canonicalPath = `${routeBase}/${product ? getProductSlug(product) : encodeURIComponent(productSlug)}`;
  const breadcrumbs = product && !isPrivate ? productBreadcrumbItems(product, product.nameZh, canonicalPath) : [];
  if (entryBreadcrumb && breadcrumbs.length) breadcrumbs[1] = entryBreadcrumb;
  const shareImage = product && !isPrivate
    ? product.shareImage || '/assets/images/shop-hero-cleansing-wide.png'
    : product?.img;
  const seoDescription = product?.desc || product?.subtitle || (product ? `選購 ${product.nameZh}，查看產品特色、成分與適合膚質。` : '找不到此商品');
  const publicPrice = Number(product?.price || 0);
  const hasPublicOffer = !product?.isProOnly && Number.isFinite(publicPrice) && publicPrice > 0;
  useDocumentMeta({
    title: product ? `${product.nameZh}｜ECLADO` : '找不到商品｜ECLADO',
    description: seoDescription,
    canonicalPath,
    image: shareImage,
    type: 'product',
    robots: isPrivate ? 'noindex,nofollow,noarchive' : product ? 'index,follow' : null,
    jsonLd: product && !isPrivate ? [
      ...(hasPublicOffer ? [{
        '@context': 'https://schema.org',
        '@type': 'Product',
        name: product.nameZh,
        alternateName: product.name,
        description: seoDescription,
        image: product.imageUrls?.length ? product.imageUrls : [product.img].filter(Boolean),
        sku: product.variants?.[0]?.sku || undefined,
        brand: { '@type': 'Brand', name: 'ECLADO' },
        offers: {
          '@type': 'Offer',
          url: `https://ecladotaiwan.com${canonicalPath}`,
          priceCurrency: 'TWD',
          price: publicPrice,
          availability: Number(product.stock) > 0 ? 'https://schema.org/InStock' : 'https://schema.org/PreOrder',
        },
      }] : []),
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: breadcrumbs.map(({ name, path }, index) => ({
          '@type': 'ListItem', position: index + 1, name, item: `https://ecladotaiwan.com${path}`,
        })),
      },
    ] : [],
  });

  useEffect(() => {
    if (!product) return undefined;
    if (window.location.pathname !== canonicalPath) {
      window.history.replaceState(window.history.state, '', canonicalPath);
    }
    return undefined;
  }, [product, routeBase]);

  function addToCart(selectedProduct) {
    if (selectedProduct.isProOnly && !canAccessProfessionalCatalog(user)) return;
    setCart(previous => {
      const cartKey = getCartKey(selectedProduct);
      const existing = previous.find(item => getCartKey(item) === cartKey);
      if (existing) {
        return previous.map(item => (
          getCartKey(item) === cartKey ? { ...item, qty: item.qty + 1, recommendationOnly: false } : item
        ));
      }
      return [...previous, { ...selectedProduct, cartKey, qty: 1 }];
    });
  }

  if (productsStatus === 'loading') {
    return (
      <div role="status" style={{ padding:'160px 24px 100px', minHeight:'70vh', textAlign:'center', color:'var(--dark)', fontSize:14 }}>
        商品載入中…
      </div>
    );
  }

  if (productsStatus === 'error') {
    return (
      <div role="alert" style={{ padding:'160px 24px 100px', minHeight:'70vh', textAlign:'center' }}>
        <h1 style={{ fontFamily:'var(--font-display)', fontSize:32, fontWeight:300, marginBottom:16 }}>商品資料暫時無法載入</h1>
        <p style={{ color:'var(--dark)', fontSize:14, marginBottom:28 }}>{productsError || '請稍後重新整理頁面。'}</p>
        <button onClick={onShop} style={{ background:'var(--black)', color:'var(--white)', border:0, padding:'12px 28px', cursor:'pointer', fontFamily:'var(--font-body)', fontSize:12, letterSpacing:'0.12em' }}>返回商品列表</button>
      </div>
    );
  }

  if (!product) {
    const eventProductPage = routeBase === '/events/limited';
    return (
      <div style={{ padding:'160px 24px 100px', minHeight:'70vh', textAlign:'center' }}>
        <h1 style={{ fontFamily:'var(--font-display)', fontSize:32, fontWeight:300, marginBottom:16 }}>找不到此商品</h1>
        <p style={{ color:'var(--dark)', fontSize:14, marginBottom:28 }}>
          {eventProductPage ? '商品可能已下架，或僅開放部分會員身分。' : '商品可能已下架，或分享網址不正確。'}
          {eventProductPage && !user && <> <a href={`/login?next=${encodeURIComponent(window.location.pathname)}`} style={{ color: 'inherit', textUnderlineOffset: 2 }}>登入查看</a></>}
        </p>
        <button onClick={onShop} style={{ background:'var(--black)', color:'var(--white)', border:0, padding:'12px 28px', cursor:'pointer', fontFamily:'var(--font-body)', fontSize:12, letterSpacing:'0.12em' }}>返回商品列表</button>
      </div>
    );
  }

  return (
    <ProductDetail
      product={product}
      shopBreadcrumb={breadcrumbs[1]}
      user={user}
      onAdd={addToCart}
      onBack={onBack}
      promotions={promotions}
      products={products}
      cart={cart}
      onSelectRecommendation={onSelectProduct}
      onAddRecommendation={selected => {
        if (!isRecommendationProductAvailable(selected, user)) return;
        setCart(previous => addRecommendationToCart(previous, selected));
      }}
    />
  );
}
