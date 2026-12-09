import React, { useEffect, useState } from 'react';
import { formatFold } from '../../domain/memberPricing.js';
import { formatMoney, formatTaiwanDate } from '../../domain/professionalSales.js';
import { getAdminDistributorContract, saveAdminDistributorPlan } from '../../services/distributorContracts.js';

const controls = { display:'flex', alignItems:'center', flexWrap:'wrap', gap:8 };
const field = { border:'1px solid var(--border)', padding:'6px 8px', fontSize:12, background:'var(--white)', minWidth:0 };
const button = { background:'var(--dark)', color:'var(--white)', border:0, padding:'6px 14px', fontSize:11, cursor:'pointer' };
const labels = { wholesale:'批發', mixed:'小額混發' };

export default function DistributorContractSection({ memberId, startedOn, canWrite }) {
  const [contract, setContract] = useState(null);
  const [plan, setPlan] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);

  useEffect(() => {
    let active = true;
    getAdminDistributorContract(memberId).then(({ data, error }) => {
      if (!active) return;
      if (error) {
        setNotice({ error:true, text:'暫時無法讀取經銷簽約方案。' });
        return;
      }
      setContract(data);
      setPlan(data?.plan || '');
    });
    return () => { active = false; };
  }, [memberId, startedOn]);

  async function save(event) {
    event.preventDefault();
    if (!contract?.membership_id || !plan || busy) return;
    setBusy(true);
    const { data, error } = await saveAdminDistributorPlan(contract.membership_id, plan);
    if (!error) setContract(data);
    setNotice(error ? { error:true, text:error.message } : { text:'已儲存經銷簽約方案。' });
    setBusy(false);
  }

  return <section aria-label="經銷簽約方案" style={{ marginTop:20, paddingTop:18, borderTop:'1px solid var(--border)', fontSize:12 }}>
    <div style={{ fontSize:11, color:'var(--mid)', marginBottom:12, letterSpacing:'0.08em' }}>經銷簽約方案</div>
    <p style={{ marginBottom:10 }}>方案生效日　{formatTaiwanDate(contract?.started_on || startedOn)}</p>
    {canWrite ? <form onSubmit={save} style={controls}>
      <label>簽約方案　<select value={plan} onChange={event => setPlan(event.target.value)} style={field}>
        <option value="">選擇方案</option>
        {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      <button type="submit" disabled={busy || !contract || !plan || plan === contract.plan} style={button}>儲存方案</button>
    </form> : <p>{labels[contract?.plan] || '尚未登記'}</p>}
    {contract?.plan && <p style={{ marginTop:10 }}>目前 {formatFold(contract.multiplier)} 折{contract.plan === 'mixed' && ` · 當季累積 ${formatMoney(contract.quarter_total)}`}</p>}
    {notice && <p role={notice.error ? 'alert' : 'status'} style={{ marginTop:8, color:notice.error ? 'var(--red)' : 'var(--green)' }}>{notice.text}</p>}
  </section>;
}
