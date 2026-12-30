import React, { useState } from 'react';
import {
  EVIDENCE_STATUS_LABELS,
  formatRenewalMoney,
  RENEWAL_STATUS_LABELS,
  renewalPeriodLabel,
  renewalQualificationText,
  renewalQuarterLabel,
} from '../../domain/professionalRenewals.js';
import { formatTaiwanDate } from '../../domain/professionalSales.js';
import {
  deleteProfessionalAwardEvidence,
  submitProfessionalRenewal,
  uploadProfessionalAwardEvidence,
  validateRenewalEvidenceFile,
} from '../../services/professionalRenewals.js';

const emptyForm = { studentName: '', completedOn: '', consentAcknowledged: false };

export default function ProfessionalRenewalPanel({ user, renewal, loading, error, isMobile, onReload }) {
  const [form, setForm] = useState(emptyForm);
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [messageType, setMessageType] = useState('success');
  const [renewalMessage, setRenewalMessage] = useState('');
  const assessment = renewal?.assessment || {};
  const period = renewal?.period;
  const periodLabel = renewalPeriodLabel(period);
  const application = renewal?.currentApplication || (!periodLabel && renewal?.latestApplication);
  const previousApplication = periodLabel && !application ? renewal?.latestApplication : null;
  const previousPeriodLabel = renewalPeriodLabel(previousApplication);
  const evidence = renewal?.evidence || [];
  const provisionalCount = Number(assessment.student_provisional_count) || 0;

  if (loading) return <p style={{ padding:'22px 0', color:'var(--dark)', fontSize:13 }}>正在載入續約資料…</p>;
  if (error) return <div role="alert" style={{ border:'1px solid #fecaca', color:'#991b1b', padding:14 }}>{error}</div>;
  if (!renewal) return null;

  async function submitRenewal() {
    if (!window.confirm(`確定送出 ${periodLabel || `${renewal.currentYear + 1} 年度`}續約申請？送出後不可撤回。`)) return;
    setBusy('application'); setRenewalMessage('');
    const { error: submitError } = await submitProfessionalRenewal();
    setBusy('');
    setRenewalMessage(submitError ? `送出失敗：${submitError.message}` : '續約申請已送出。');
    if (!submitError) await onReload();
  }

  async function saveEvidence(event) {
    event.preventDefault();
    const formElement = event.currentTarget;
    setMessageType('error');
    if (!form.studentName.trim()) return setMessage('請填寫學員姓名。');
    if (!form.completedOn) return setMessage('請填寫結業日期。');
    if (!form.consentAcknowledged) return setMessage('請先確認已告知學員資料用途。');
    const fileError = validateRenewalEvidenceFile(file);
    if (fileError) return setMessage(fileError);
    setBusy('evidence'); setMessage('');
    const { error: saveError } = await uploadProfessionalAwardEvidence(user.uid, {
      ...form,
      studentName: form.studentName.trim(),
    }, file);
    setBusy('');
    setMessageType(saveError ? 'error' : 'success');
    setMessage(saveError ? `儲存失敗：${saveError.message}` : '學員獎狀資料已送出，核准前僅列入暫估。');
    if (!saveError) {
      setForm(emptyForm); setFile(null);
      formElement.reset();
      await onReload();
    }
  }

  async function removeEvidence(item) {
    if (!window.confirm('確定刪除這筆待審核資料？')) return;
    setBusy(item.id); setMessage('');
    const { error: deleteError } = await deleteProfessionalAwardEvidence(item);
    setMessageType(deleteError ? 'error' : 'success');
    setBusy(''); setMessage(deleteError ? `刪除失敗：${deleteError.message}` : '資料已刪除。');
    if (!deleteError) await onReload();
  }

  const fieldStyle = { display:'grid', gridTemplateColumns:'minmax(0, 1fr)', gap:5, fontSize:12, color:'var(--dark)' };
  const inputStyle = { border:'1px solid var(--light)', padding:'11px 12px', fontSize:13, fontFamily:'var(--font-body)', width:'100%', minWidth:0, minHeight:44, boxSizing:'border-box', background:'var(--white)' };
  return (
    <section aria-label="專業資格續約" style={{ borderTop:'1px solid var(--black)', paddingTop:24, marginBottom:isMobile ? 34 : 44 }}>
      <p style={{ fontSize:10, color:'var(--accent)', letterSpacing:'0.18em', textTransform:'uppercase', marginBottom:6 }}>Professional Renewal</p>
      <h2 style={{ fontFamily:'var(--font-display)', fontSize:isMobile ? 24 : 30, fontWeight:300, marginBottom:18 }}>專業資格續約</h2>
      {periodLabel && <p style={{ margin:'0 0 12px', fontSize:13, color:'var(--dark)' }}>採計期間　{periodLabel}</p>}

      <div style={{ border:'1px solid var(--light)', padding:isMobile ? 16 : 22, marginBottom:18 }}>
        <div style={{ display:'grid', gridTemplateColumns:isMobile ? '1fr 1fr' : 'repeat(4, 1fr)', gap:14 }}>
          <div><small>{periodLabel ? '本期累計' : '年度累計'}</small><div>{formatRenewalMoney(assessment.annual_sales_amount)}</div></div>
          <div><small>{periodLabel ? '本期暫估門檻' : '年度暫估門檻'}</small><div>{formatRenewalMoney(assessment.annual_threshold)}</div></div>
          <div><small>尚差</small><div>{formatRenewalMoney(assessment.annual_remaining_amount)}</div></div>
          <div><small>品牌專班學員</small><div>{periodLabel ? `${Number(assessment.student_approved_count) || 0} 位已核准` : `${provisionalCount} 位（暫估）`}</div>
            {periodLabel && <small>{provisionalCount} 位（含待審）</small>}</div>
        </div>
        <p style={{ fontSize:12, color:'var(--dark)', marginTop:14, lineHeight:1.7 }}>{renewalQualificationText(assessment, Boolean(periodLabel))}</p>
        {periodLabel && assessment.quarters?.length > 0 && <details style={{ marginTop:12, fontSize:12 }}>
          <summary style={{ cursor:'pointer' }}>各段採購進度</summary>
          {assessment.quarters.map(quarter => <div key={quarter.quarter_start} style={{ display:'flex', flexWrap:'wrap', gap:'4px 12px', marginTop:8 }}>
            <strong>{renewalQuarterLabel(quarter)}</strong>
            <span>採購 {formatRenewalMoney(quarter.sales_amount)}</span>
            <span>門檻 {formatRenewalMoney(quarter.threshold_amount)}</span>
          </div>)}
        </details>}
      </div>

      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:16, flexWrap:'wrap', marginBottom:24 }}>
        <div>
          <div style={{ fontSize:13 }}>
            {period?.manual_review ? '到期，待人工判定。審核前保留師資身分。'
              : application ? `${periodLabel ? '' : `${application.renewal_year} 年度：`}${RENEWAL_STATUS_LABELS[application.status] || application.status}`
              : periodLabel ? '本期尚未申請' : `${renewal.currentYear + 1} 年度尚未申請`}
          </div>
          {previousPeriodLabel && <p style={{ fontSize:12, color:'var(--dark)', margin:'5px 0 0' }}>
            {previousPeriodLabel}　{RENEWAL_STATUS_LABELS[previousApplication.status] || previousApplication.status}
          </p>}
          {renewalMessage && <p role="status" style={{ fontSize:12, color:renewalMessage.includes('失敗') ? '#b91c1c' : '#166534', marginTop:10 }}>{renewalMessage}</p>}
        </div>
        {!renewal.currentApplication && renewal.applicationWindowOpen && (
          <button type="button" onClick={submitRenewal} disabled={busy === 'application'} style={{ border:'none', background:'var(--black)', color:'var(--white)', padding:'11px 18px', cursor:'pointer' }}>
            {busy === 'application' ? '送出中…' : periodLabel ? '送出續約申請' : '送出下一年度續約申請'}
          </button>
        )}
        {!period?.manual_review && !renewal.currentApplication && !renewal.applicationWindowOpen && <span style={{ fontSize:11, color:'var(--dark)' }}>
          申請期間：{periodLabel ? renewalPeriodLabel({ ...period, period_start:period.application_open_on }) : '10/1–12/31'}
        </span>}
      </div>

      <h3 style={{ fontSize:16, fontWeight:500, marginBottom:12 }}>品牌專班學員獎狀</h3>
      <form onSubmit={saveEvidence} style={{ display:'grid', gridTemplateColumns:isMobile ? 'minmax(0, 1fr)' : 'minmax(0, 1fr) 160px', gap:10, border:'1px solid var(--light)', padding:isMobile ? 14 : 18 }}>
        <label style={fieldStyle}>
          學員姓名
          <input placeholder="請輸入中文與英文全名" value={form.studentName} onChange={e => setForm(v => ({ ...v, studentName:e.target.value }))} maxLength={100} style={inputStyle} />
        </label>
        <label style={fieldStyle}>
          結業日期
          <input type="date" value={form.completedOn} onChange={e => setForm(v => ({ ...v, completedOn:e.target.value }))} style={inputStyle} />
        </label>
        <label style={fieldStyle}>
          獎狀圖片
          <input type="file" accept="image/jpeg,image/png,image/webp" onChange={e => setFile(e.target.files?.[0] || null)} style={inputStyle} />
        </label>
        <button type="submit" disabled={busy === 'evidence'} style={{ alignSelf:'end', minHeight:44, border:'none', background:'var(--black)', color:'var(--white)', padding:11, cursor:'pointer' }}>{busy === 'evidence' ? '上傳中…' : '新增資料'}</button>
        <label style={{ gridColumn:'1 / -1', fontSize:11, color:'var(--dark)', lineHeight:1.6 }}>
          <input type="checkbox" checked={form.consentAcknowledged} onChange={e => setForm(v => ({ ...v, consentAcknowledged:e.target.checked }))} />{' '}
          我已告知學員其姓名與獎狀影像將用於 ECLADO 專業資格續約審核。
        </label>
      </form>

      {message && <p role={messageType === 'error' ? 'alert' : 'status'} style={{ fontSize:12, color:messageType === 'error' ? '#b91c1c' : '#166534', marginTop:10 }}>{message}</p>}
      <div style={{ marginTop:14 }}>
        {evidence.length === 0 ? <p style={{ fontSize:12, color:'var(--dark)' }}>{periodLabel ? '本期' : '本年度'}尚無學員獎狀資料。</p> : evidence.map(item => (
          <div key={item.id} style={{ display:'grid', gridTemplateColumns:isMobile ? 'minmax(0, 1fr) auto auto' : 'minmax(0, 1fr) 140px 120px 44px', columnGap:10, alignItems:'center', minHeight:isMobile ? 60 : undefined, padding:isMobile ? '8px 0' : '11px 0', borderBottom:'1px solid var(--light)', fontSize:12 }}>
            <span style={{ overflowWrap:'anywhere' }}>{item.student_name}{periodLabel
              ? isMobile && <small style={{ display:'block', marginTop:3 }}>{formatTaiwanDate(item.completed_on)}</small>
              : <> <span style={{ whiteSpace:'nowrap' }}>· {item.assessment_year} 年</span></>}</span>
            {!isMobile && <span>{periodLabel ? formatTaiwanDate(item.completed_on) : item.completed_on}</span>}
            <span style={{ whiteSpace:'nowrap', gridColumn:isMobile && item.status !== 'pending' ? '2 / -1' : undefined, justifySelf:isMobile ? 'end' : undefined }}>{EVIDENCE_STATUS_LABELS[item.status] || item.status}</span>
            {item.status === 'pending' && (
              <button type="button" disabled={busy === item.id} onClick={() => removeEvidence(item)} style={{ minWidth:isMobile ? 44 : undefined, minHeight:isMobile ? 44 : undefined, padding:0, border:'none', background:'none', color:'#b91c1c', fontSize:'inherit', textAlign:'right', cursor:'pointer' }}>
                刪除
              </button>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
