import React, { useId } from 'react';
import { formatCoursePrice } from '../../domain/courses.js';

export default function CourseCouponFields({ coupon, disabled = false }) {
  const id = useId();
  if (!coupon.active) return null;
  return <section className="course-coupon" aria-label="課程優惠碼">
    <label htmlFor={id}>優惠碼（選填）</label>
    <div className="course-coupon-controls">
      <input id={id} value={coupon.input} maxLength={64} autoCapitalize="characters" autoCorrect="off" spellCheck={false}
        aria-describedby={`${id}-feedback`} disabled={disabled} onChange={event => coupon.change(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); if (!disabled && !coupon.loading) coupon.apply(); } }} />
      <button type="button" disabled={disabled || coupon.loading} onClick={coupon.apply}>{coupon.loading ? '驗證中…' : '套用'}</button>
      {coupon.code && <button type="button" className="course-coupon-remove" disabled={disabled} onClick={coupon.clear}>移除</button>}
    </div>
    <div id={`${id}-feedback`}>
      {coupon.error && <p role="alert">{coupon.error}</p>}
      {coupon.quote && <p className="course-coupon-applied" role="status">已套用「{coupon.quote.coupon.name}」，折抵 {formatCoursePrice(coupon.quote.discount_twd)}。{coupon.total === 0 && '本次全額折抵，無需付款。'}</p>}
    </div>
  </section>;
}

export function CourseDiscountSummary({ original, discount = 0, total, label = '應付金額' }) {
  return <>
    {discount > 0 && <div className="course-discount-summary" aria-label="課程優惠明細">
      <p><span>原價</span><span>{formatCoursePrice(original)}</span></p>
      <p className="course-discount-amount"><span>優惠折抵</span><span>− {formatCoursePrice(discount)}</span></p>
    </div>}
    <p className="course-registration-total">{label}<strong>{formatCoursePrice(total)}</strong></p>
  </>;
}
