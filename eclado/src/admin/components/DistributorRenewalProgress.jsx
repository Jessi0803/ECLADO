import React, { useEffect, useState } from 'react';
import { formatFold } from '../../domain/memberPricing.js';
import { formatTaiwanDate } from '../../domain/professionalSales.js';
import { getAdminDistributorContract } from '../../services/distributorContracts.js';

const MIXED_QUARTER_THRESHOLD = 50000;
const moneyFormatter = new Intl.NumberFormat('zh-TW', { maximumFractionDigits:2 });
const money = amount => `NT$ ${moneyFormatter.format(amount)}`;
const helperStyle = { color:'var(--mid)', fontSize:12, lineHeight:1.7, marginTop:8 };

export default function DistributorRenewalProgress({ memberId, roster }) {
  const [result, setResult] = useState(null);

  useEffect(() => {
    let active = true;
    setResult(null);
    getAdminDistributorContract(memberId).then(({ data, error }) => {
      if (active) setResult({ data, error });
    }).catch(error => {
      if (active) setResult({ data:null, error });
    });
    return () => { active = false; };
  }, [memberId, roster]);

  const contract = result?.data;
  const mixed = contract?.plan === 'mixed';
  const [year, month] = (contract?.quarter_start || '').split('-').map(Number);
  const quarter = year && month ? `${year} 年 Q${Math.ceil(month / 3)}` : '本季';
  const nextQuarterEnd = year && month
    ? formatTaiwanDate(new Date(Date.UTC(year, month - 1 + 6, 0)).toISOString())
    : '';
  const total = Number(contract?.quarter_total ?? 0);
  const remaining = Math.max(0, MIXED_QUARTER_THRESHOLD - total);

  return (
    <section aria-label="經銷折扣進度" aria-busy={!result} style={{ borderTop:'1px solid var(--border)', paddingTop:12, marginBottom:14 }}>
      <h4 style={{ fontSize:13, fontWeight:600 }}>{mixed ? '小額混發折扣進度' : '經銷折扣進度'}</h4>
      {!result && <p style={helperStyle}>載入經銷折扣資料…</p>}
      {result?.error && <p style={helperStyle}>暫時無法讀取經銷折扣資料。</p>}
      {result && !result.error && !contract?.plan && <p style={helperStyle}>尚未登記經銷簽約方案。</p>}
      {contract?.plan === 'wholesale' && <p style={helperStyle}>批發方案 · 固定 {formatFold(contract.multiplier)} 折</p>}
      {mixed && <>
        <p style={helperStyle}>{quarter} · 以已付清合格商品的未折扣專業價累積。</p>
        <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit,minmax(140px,1fr))', gap:10, fontSize:13, marginTop:8 }}>
          <div>折扣採計額<br/><strong>{money(total)}</strong></div>
          <div>季度折扣門檻<br/><strong>{money(MIXED_QUARTER_THRESHOLD)}</strong></div>
          <div>目前適用折數<br/><strong>{formatFold(contract.multiplier)} 折</strong>
            {contract.carryover && <div style={{ color:'var(--mid)', fontSize:12 }}>本季沿用上季達標折數</div>}
          </div>
          <div>次季折扣延續<br/><strong style={{ color:remaining === 0 ? '#166534' : 'var(--dark)' }}>
            {remaining === 0 ? '本季已達門檻' : `本季尚差 ${money(remaining)}`}
          </strong>
            <div style={{ color:'var(--mid)', fontSize:12 }}>
              {remaining === 0
                ? <>季末仍達標，次季 6.5 折{nextQuarterEnd && <>至 <span style={{ whiteSpace:'nowrap' }}>{nextQuarterEnd}（含）</span></>}</>
                : '季末依本季累積判定'}
            </div>
          </div>
        </div>
      </>}
    </section>
  );
}
