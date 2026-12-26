import React, { useState } from 'react';
import {
  getMemberPrice,
  getProductPriceLabel,
  getProductImage,
  canAccessProfessionalCatalog,
} from '../../domain/catalog.jsx';
import {
  getPromoDisplayPrice,
  getProductDisplayPromotions,
} from '../../domain/promotions.js';
import PromotionLabel from './PromotionLabel.jsx';
import ProductAutoImage from './ProductAutoImage.jsx';
import { getProductSlug } from '../../app/routes.js';
import './ProductCard.css';

export default function ProductCard({ product, user, onAdd, onSelect, promotions = [], routeBase = '/products', textOnly = false }) {
  const [hovered, setHovered] = useState(false);
  const canPurchase = !product.isProOnly || canAccessProfessionalCatalog(user);
  const showPrice = getMemberPrice(product, user);
  const hasTierPrice = canAccessProfessionalCatalog(user) && showPrice !== product.price;
  const priceLabel = getProductPriceLabel(product, user);
  const displayPromotions = getProductDisplayPromotions(product, user, promotions);
  const promoDisplay = getPromoDisplayPrice(product, user, promotions);
  const productHref = `${routeBase}/${getProductSlug(product)}`;
  const openProduct = event => { event.preventDefault(); onSelect(); };
  const labels = displayPromotions.filter(p => p.label_text?.trim()).map(p => (
    <PromotionLabel key={p.id} text={p.label_text} color={p.label_color} />
  ));
  const price = canPurchase ? (
    <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
      {promoDisplay ? (
        <>
          <span style={{ fontSize:15, fontWeight:500, fontFamily:'var(--font-display)', color:'var(--accent)' }}>NT$ {promoDisplay.price.toLocaleString()}</span>
          <span style={{ fontSize:11, color:'var(--dark)', textDecoration:'line-through' }}>NT$ {showPrice.toLocaleString()}</span>
        </>
      ) : (
        <>
          <span style={{ fontSize:15, fontWeight:500, color:'var(--black)' }}>NT$ {showPrice.toLocaleString()}</span>
          {hasTierPrice && <span style={{ fontSize:11, color:'var(--dark)', textDecoration:'line-through' }}>NT$ {product.price.toLocaleString()}</span>}
          {hasTierPrice && <span style={{ fontSize:10, background:'var(--off-white)', color:'var(--dark)', padding:'2px 6px' }}>{priceLabel}</span>}
        </>
      )}
    </div>
  ) : (
    <div>
      <span style={{ fontSize:10, background:'var(--dark)', color:'var(--white)', padding:'2px 9px', letterSpacing:'0.1em', display:'inline-block', marginBottom:6 }}>院線商品</span>
      <p style={{ fontSize:11, color:'var(--dark)', lineHeight:1.6 }}>可查看商品介紹並私訊 LINE 官方帳號詢問</p>
    </div>
  );

  if (textOnly) {
    return (
      <article className="product-text-row">
        <div className="product-text-row-info">
          <a className="product-text-row-name" href={productHref} onClick={openProduct}>{product.nameZh}</a>
          {product.size && <p className="product-text-row-size">{product.size}</p>}
          {labels.length > 0 && <div className="product-text-row-labels" aria-label="商品活動標籤">{labels}</div>}
        </div>
        <div className="product-text-row-price">{price}</div>
        {canPurchase
          ? <button className="product-text-row-action" type="button" onClick={onAdd}>加入購物車</button>
          : <a className="product-text-row-action" href={productHref} onClick={openProduct}>查看商品介紹 →</a>}
      </article>
    );
  }

  return (
    <article onMouseEnter={() => setHovered(true)} onMouseLeave={() => setHovered(false)} style={{ position:'relative' }}>
      <div style={{ position:'relative', overflow:'hidden', width:'min(100%, 540px)', aspectRatio:'1', margin:'0 auto 14px', background:'var(--off-white)' }}>
        <div aria-label="商品活動標籤" style={{ position:'absolute', top:10, left:10, right:10, zIndex:3, display:'flex', flexWrap:'wrap', alignItems:'start', gap:6, pointerEvents:'none' }}>
          {labels}
        </div>
        <a href={productHref} onClick={openProduct} aria-label={`查看${product.nameZh}`} style={{ position:'absolute', inset:0, display:'block', color:'inherit', textDecoration:'none' }}>
          <ProductAutoImage src={getProductImage(product)} alt={product.nameZh} product={product} mode="list" style={{ width:'100%', height:'100%', objectFit:'contain', display:'block' }} />
        </a>
        <div style={{ position:'absolute', bottom:0, left:0, right:0, background:'var(--black)', padding:'10px', transform: hovered?'translateY(0)':'translateY(100%)', transition:'transform 0.25s' }}>
          {canPurchase ? (
            <button onClick={onAdd} style={{ width:'100%', background:'none', border:'none', cursor:'pointer', color:'var(--white)', fontSize:11, letterSpacing:'0.15em', textTransform:'uppercase', fontFamily:'var(--font-body)', padding:'3px 0' }}>加入購物車</button>
          ) : (
            <a href={productHref} onClick={openProduct} style={{ display:'block', textAlign:'center', color:'var(--white)', fontSize:11, letterSpacing:'0.12em', fontFamily:'var(--font-body)', padding:'3px 0', textDecoration:'none' }}>查看商品介紹 →</a>
          )}
        </div>
      </div>
      <div>
        <a href={productHref} onClick={openProduct} style={{ display:'inline-block', fontSize:12, color:'var(--dark)', marginBottom:8, textDecoration:'none' }}>{product.nameZh} · {product.size}</a>
        {price}
      </div>
    </article>
  );
}
