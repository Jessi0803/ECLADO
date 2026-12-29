import { useFulfillmentDisplay } from '../../hooks/useStorefrontDisplay.jsx';
import React, { useState } from 'react';
import {
  getCartKey,
  getFulfillmentInfo,
  getMemberPrice,
} from '../../domain/catalog.jsx';
import { getProductImagePublicUrl } from '../../services/catalogData.js';

function getSummaryFulfillment(item) {
  if (['in_stock', 'preorder'].includes(item.fulfillment_type)) {
    return {
      type: item.fulfillment_type,
      label: item.fulfillment || (item.fulfillment_type === 'preorder' ? '含預購商品' : '現貨商品'),
      shipping: item.shipping_time || '',
    };
  }
  return getFulfillmentInfo(item);
}

function OrderProductImage({ source, fallback, name }) {
  const [failed, setFailed] = useState([]);
  const src = [source, fallback].find(url => url && !failed.includes(url));
  return src ? <img src={src} alt={name} onError={() => setFailed(current => [...current, src])}
    style={{ width:'100%', height:'100%', objectFit:'contain', background:'var(--off-white)', display:'block' }} />
    : <span aria-label={`${name}：暫無圖片`} style={{ display:'flex',alignItems:'center',justifyContent:'center',height:'100%',fontSize:10,color:'var(--mid)' }}>暫無圖片</span>;
}

const shippingLabels = {
  onsite_pickup: '現場自取',
  cvs_pickup: '7-ELEVEN 超商取貨',
};

export default function CheckoutOrderSummary({ items, summary, user, fulfillmentMethod = 'delivery', cvsLabel, products = [], pricingNotice = '' }) {
  const showFulfillment = useFulfillmentDisplay();
  const hasPreorderItem = items.some(item => !item.is_gift && item.line_type !== 'gift' && getSummaryFulfillment(item).type === 'preorder');

  return (
    <div data-testid="checkout-order-summary" style={{ background:'var(--off-white)', padding:'28px 24px', height:'fit-content', minWidth:0, maxWidth:'100%', boxSizing:'border-box', overflowWrap:'anywhere' }}>
      <h3 style={{ fontFamily:'var(--font-display)', fontSize:16, fontWeight:400, marginBottom:20, letterSpacing:'0.04em' }}>訂單明細</h3>
      {pricingNotice && <p role="status" style={{ fontSize:12, marginBottom:12, lineHeight:1.6 }}>{pricingNotice}</p>}
      {hasPreorderItem && (
        <div data-testid="checkout-shipping-notice" style={{ background:'var(--accent-tint)', border:'1px solid var(--accent)', padding:'12px 14px', marginBottom:16, fontSize:12, color:'var(--dark)', lineHeight:1.7 }}>
          <strong style={{ display:'block', marginBottom:4 }}>出貨提醒</strong>
          本次訂單含需備貨商品，預購品項預計約 7–14 個工作天出貨，請確認可接受等待時間後再付款。
        </div>
      )}
      <div style={{ display:'flex', flexDirection:'column', gap:12, marginBottom:18 }}>
        {items.map(item => {
          const isGift = item.is_gift === true || item.line_type === 'gift';
          const unitPrice = item.unit_price == null
            ? (isGift ? 0 : getMemberPrice(item, user))
            : Number(item.unit_price);
          const fulfillment = isGift ? { type:'in_stock', label:'贈品已保留', shipping:'與訂單一併出貨' } : getSummaryFulfillment(item);
          const imageSrc = getProductImagePublicUrl(
            item.image_storage_path || item.imageStoragePath,
          ) || item.img || '';
          const productId = item.product_id ?? item.productId ?? item.id;
          const fallbackImage = products.find(product => String(product.id) === String(productId))?.img || '';
          return (
            <div key={isGift ? `gift:${item.promotion_id}:${item.variant_id}` : getCartKey(item)} style={{ display:'flex', gap:12, alignItems:'center' }}>
              <div style={{ width:48, height:48, flexShrink:0, position:'relative' }}>
                <OrderProductImage key={`${imageSrc}|${fallbackImage}`} source={imageSrc} fallback={fallbackImage} name={item.nameZh || item.name || '商品'} />
                <div style={{ position:'absolute', top:-6, right:-6, width:18, height:18, borderRadius:'50%', background:'var(--dark)', color:'var(--white)', fontSize:10, display:'flex', alignItems:'center', justifyContent:'center' }}>{item.qty}</div>
              </div>
              <div style={{ flex:1, minWidth:0 }}>
                <p style={{ fontSize:12, color:'var(--black)', marginBottom:2, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{isGift && <span style={{ marginRight:6, color:'var(--accent)', fontSize:10 }}>贈品</span>}{item.nameZh || item.name}</p>
                <p style={{ fontSize:11, color:'var(--dark)' }}>{item.size}</p>
                {showFulfillment && fulfillment.type !== 'loading' && <p style={{ fontSize:10, color: fulfillment.type === 'preorder' ? 'var(--accent)' : 'var(--dark)', marginTop:3, lineHeight:1.45 }}>{fulfillment.label}{fulfillment.shipping ? ` · ${fulfillment.shipping.replace('出貨時間為 ', '')}` : ''}</p>}
              </div>
              <span style={{ fontSize:13, color:isGift ? 'var(--accent)' : 'var(--black)', flexShrink:0, fontFamily:'var(--font-display)' }}>{isGift ? '免費' : `NT$ ${(unitPrice * item.qty).toLocaleString()}`}</span>
            </div>
          );
        })}
      </div>
      <div style={{ height:1, background:'var(--light)', marginBottom:14 }} />
      <div style={{ display:'flex', justifyContent:'space-between', fontSize:13, color:'var(--dark)', marginBottom:8 }}>
        <span>小計</span><span style={{ fontFamily:'var(--font-display)' }}>NT$ {summary.subtotal.toLocaleString()}</span>
      </div>
      {Array.isArray(summary.adjustments) && summary.adjustments.length > 0 ? summary.adjustments.map((adjustment, index) => (
        <div key={`${adjustment.promotion_id || 'discount'}-${index}`} style={{ display:'grid', gridTemplateColumns:'minmax(0,1fr) auto', minWidth:0, fontSize:13, color:'var(--accent)', marginBottom:8, gap:12 }}>
          <span style={{ display:'flex', alignItems:'flex-start', gap:6, minWidth:0 }}>
            <span style={{ background:'var(--accent)', color:'var(--white)', fontSize:9, padding:'1px 5px', letterSpacing:'0.06em', flexShrink:0 }}>
              {adjustment.coupon_campaign_id ? '優惠券' : '活動'}
            </span>
            <span style={{ minWidth:0, overflowWrap:'anywhere' }}>{adjustment.name}</span>
          </span>
          <span style={{ fontFamily:'var(--font-display)', whiteSpace:'nowrap' }}>{['amount_gift','quantity_gift'].includes(adjustment.adjustment_type) ? `贈品 × ${adjustment.gift_quantity || 1}` : `${adjustment.adjustment_type === 'student_price_restoration' ? '+' : '−'}NT$ ${Number(adjustment.amount || 0).toLocaleString()}`}</span>
        </div>
      )) : summary.discount > 0 && (summary.coupon || summary.promotion) && (
        <div style={{ display:'grid', gridTemplateColumns:'minmax(0,1fr) auto', gap:12, minWidth:0, fontSize:13, color:'var(--accent)', marginBottom:8 }}>
          <span style={{ display:'flex', alignItems:'flex-start', gap:6, minWidth:0 }}>
            <span style={{ background:'var(--accent)', color:'var(--white)', fontSize:9, padding:'1px 5px', letterSpacing:'0.06em', flexShrink:0 }}>{summary.coupon ? '優惠券' : '活動'}</span>
            <span style={{ minWidth:0, overflowWrap:'anywhere' }}>{(summary.coupon || summary.promotion).name}</span>
          </span>
          <span style={{ fontFamily:'var(--font-display)', whiteSpace:'nowrap' }}>−NT$ {summary.discount.toLocaleString()}</span>
        </div>
      )}
      <div style={{ display:'flex', justifyContent:'space-between', fontSize:13, color:'var(--dark)', marginBottom:14, alignItems:'center' }}>
        <span>運費 <span style={{ fontSize:10, color:'var(--dark)' }}>（{(fulfillmentMethod === 'cvs_pickup' && cvsLabel) || shippingLabels[fulfillmentMethod] || '宅配到府'}）</span></span>
        <span style={{ fontFamily:'var(--font-display)' }}>{summary.shipping === 0 ? <span style={{ color:'var(--accent)', fontFamily:'var(--font-body)' }}>{summary.isAdditionalOrder && !summary.shippingGroup?.free_shipping ? '合併出貨免收' : '免運'}</span> : `NT$ ${summary.shipping}`}</span>
      </div>
      {Number(summary.shoppingCreditAmount || 0) > 0 && (
        <div style={{ display:'flex', justifyContent:'space-between', fontSize:13, color:'var(--dark)', marginBottom:14 }}>
          <span>購物金支付</span>
          <span style={{ fontFamily:'var(--font-display)' }}>−NT$ {Number(summary.shoppingCreditAmount).toLocaleString()}</span>
        </div>
      )}
      {Number(summary.rewardCreditAmount||0)>0&&<div style={{display:'flex',justifyContent:'space-between',fontSize:13,color:'var(--dark)',marginBottom:14}}><span>返饋金支付</span><span style={{fontFamily:'var(--font-display)'}}>−NT$ {Number(summary.rewardCreditAmount).toLocaleString()}</span></div>}
      <div style={{ height:1, background:'var(--light)', marginBottom:14 }} />
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'baseline' }}>
        <span style={{ fontSize:13, fontWeight:500 }}>{Number(summary.shoppingCreditAmount || 0) + Number(summary.rewardCreditAmount || 0) > 0 ? '尚需付款' : '合計'}</span>
        <span style={{ fontFamily:'var(--font-display)', fontSize:20, fontWeight:300 }}>NT$ {Number(summary.paymentTotal ?? summary.total).toLocaleString()}</span>
      </div>
    </div>
  );
}
