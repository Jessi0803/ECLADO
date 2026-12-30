import React from 'react';
import {
  formatMoney,
  formatQuarterPeriod,
  PROFESSIONAL_ROLE_LABELS,
  professionalQuarterKey,
  quarterTitle,
} from '../domain/professionalSales.js';

const divider = 'var(--light, var(--border))';
const rowStyle = {
  display:'flex', justifyContent:'space-between', alignItems:'baseline', flexWrap:'wrap', gap:'4px 12px',
  padding:'11px 2px', borderBottom:`1px solid ${divider}`, fontSize:12, color:'var(--dark)',
};

export default function RenewalPurchaseSummary({ purchase, compact = false, isMobile = false }) {
  const recent = purchase.segments.at(-1);
  const Heading = compact ? 'h4' : 'h2';

  return (
    <>
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'baseline', flexWrap:'wrap', gap:10, marginBottom:16 }}>
        <div>
          <Heading style={compact
            ? { fontSize:16, fontWeight:600 }
            : { fontFamily:'var(--font-display)', fontSize:isMobile ? 24 : 30, fontWeight:300 }}>
            續約採購統計
          </Heading>
          <p style={{ fontSize:13, color:'var(--dark)', margin:'8px 0 0' }}>採計期間　{formatQuarterPeriod(purchase)}</p>
        </div>
        <span style={{ fontSize:11, color:'var(--dark)' }}>{PROFESSIONAL_ROLE_LABELS[purchase.role] || purchase.role}</span>
      </div>
      {recent ? (
        <div style={{ border:`1px solid ${divider}`, background:'var(--off-white, var(--off))',
          padding:compact ? 16 : isMobile ? 18 : 24, marginBottom:12,
          display:'flex', justifyContent:'space-between', alignItems:'flex-start', flexWrap:'wrap', gap:12 }}>
          <div>
            <div style={{ fontSize:13, color:'var(--dark)', marginBottom:6 }}>第 {recent.segment_number} 段　{formatQuarterPeriod(recent)}</div>
            <div style={{ fontSize:11, color:'var(--dark)' }}>{recent.effective_days} 個有效資格日 · {recent.order_count} 筆有效訂單</div>
          </div>
          <div style={{ textAlign:isMobile ? 'left' : 'right' }}>
            <div style={{ fontFamily:'var(--font-display, inherit)', fontSize:compact ? 24 : isMobile ? 28 : 34,
              fontWeight:compact ? 500 : 300, color:'var(--black, var(--dark))' }}>{formatMoney(recent.sales_amount)}</div>
            {Number(recent.offline_sales_amount) > 0 && <div style={{ marginTop:3, fontSize:11, color:'var(--dark)' }}>含線下採購 {formatMoney(recent.offline_sales_amount)}</div>}
          </div>
        </div>
      ) : <p style={{ fontSize:13, color:'var(--dark)' }}>本期尚無有效採計日。</p>}
      {purchase.segments.slice(0, -1).reverse().map(segment => (
        <div key={segment.segment_start} style={rowStyle}>
          <span>第 {segment.segment_number} 段　{formatQuarterPeriod(segment)}</span>
          <span>{formatMoney(segment.sales_amount)}</span>
        </div>
      ))}
    </>
  );
}

export function RenewalPurchaseHistory({ sales }) {
  const purchase = sales.renewalPurchase;
  const history = sales.quarters.filter(quarter => {
    const outside = (quarter.period_end_exclusive && quarter.period_end_exclusive <= purchase.period_start)
      || (quarter.period_start && quarter.period_start >= purchase.period_end_exclusive);
    return outside && (quarter.sales_amount > 0 || quarter.offline_sales_amount > 0 || quarter.order_count > 0);
  });
  if (history.length === 0) return null;

  return (
    <details style={{ marginTop:14, fontSize:12 }}>
      <summary style={{ cursor:'pointer' }}>歷史採購與線下補登</summary>
      {history.map(quarter => {
        const onlyOffline = quarter.offline_sales_amount > 0 && quarter.offline_sales_amount === quarter.sales_amount;
        return <div key={professionalQuarterKey(quarter)} style={rowStyle}>
          <span>{quarterTitle(quarter)} · {formatQuarterPeriod(quarter)}</span>
          <span>{onlyOffline && '線下補登 '}{formatMoney(quarter.sales_amount)}
            {!onlyOffline && quarter.offline_sales_amount > 0 && `（含線下補登 ${formatMoney(quarter.offline_sales_amount)}）`}
          </span>
        </div>;
      })}
    </details>
  );
}
