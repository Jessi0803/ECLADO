import React, { useEffect, useRef, useState } from 'react';
import { getAdminCourseGuestPaymentIssues, retryCourseGuestFulfillment, resolveCourseGuestPaymentIssue } from '../../services/courses.js';
import { formatCoursePrice } from '../../domain/courses.js';

const labels = {
  fulfillment_failed: '已收款，報名建立需要重試', already_registered: '已收款，但已有另一筆報名',
  identity_mismatch: '已收款，會員資料需要確認', late_payment: '截止後或課程下架後收款', duplicate_payment: '收到另一筆付款，需確認退款',
};
export default function CourseGuestPaymentIssues({ courseId = null, onOpenCourse }) {
  const [rows, setRows] = useState([]), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [request, setRequest] = useState(0), [selected, setSelected] = useState(null), [note, setNote] = useState('');
  const mounted = useRef(false), operation = useRef(false);
  useEffect(() => {
    mounted.current = true; let version = 0;
    async function load() {
      const current = ++version;
      try { const data = await getAdminCourseGuestPaymentIssues(courseId); if (mounted.current && current === version) { setRows(data); setError(''); } }
      catch { if (mounted.current && current === version) setError('無法查詢已收款待處理紀錄，請重新載入。'); }
    }
    const focus = () => { if (document.visibilityState === 'visible') load(); };
    load(); const timer = setInterval(focus, 60000); window.addEventListener('focus', focus);
    return () => { mounted.current = false; version++; clearInterval(timer); window.removeEventListener('focus', focus); };
  }, [courseId, request]);
  async function act(task) {
    if (operation.current) return; operation.current = true; setBusy(true); setError('');
    try { await task(); if (mounted.current) { setSelected(null); setNote(''); setRequest(n => n + 1); } }
    catch { if (mounted.current) setError('操作尚未完成，請稍後重新確認。'); }
    finally { operation.current = false; if (mounted.current) setBusy(false); }
  }
  if (!rows.length && !error && !selected) return null;
  const hasZero = rows.some(item => item.amount_twd === 0);
  return <section className="procurement-section-card admin-course-guest-issues" aria-label={hasZero ? '報名待處理' : '已收款待處理'}>
    <h3>{hasZero ? '報名待處理' : '已收款待處理'}（{rows.length} 筆）</h3>
    <p>{hasZero ? '包含全額折抵的報名建立異常，請確認後重新處理；零元報名不需付款。' : '這些付款已保留收款紀錄，請勿要求學員再次付款。未付款申請不列入此處或報名名單。'}</p>
    {error && <p className="procurement-error" role="alert">{error}</p>}
    <button className="admin-secondary-btn" type="button" disabled={busy} onClick={() => setRequest(n => n + 1)}>{hasZero ? '重新查詢報名異常' : '重新查詢收款異常'}</button>
    <ul className="admin-course-cases">{rows.map(item => <li key={item.id}>
      <strong>{item.amount_twd === 0 ? '全額折抵，報名建立需要確認' : labels[item.reason] || '收款需要確認'}</strong>
      <p>{item.course_name} · {formatCoursePrice(item.amount_twd)}</p><p>{item.name} · {item.email}</p>
      <p>{item.amount_twd === 0 ? '報名申請' : '付款申請'}：{item.draft_id}{item.paid_at && ` · 收款確認：${new Date(item.paid_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei' })}`}</p>
      {item.provider_order_no && <p>銀行付款單號：{item.provider_order_no}</p>}
      <div className="admin-course-actions">
        {onOpenCourse && <button className="admin-secondary-btn" type="button" onClick={() => onOpenCourse(item.course_id)}>查看該課程</button>}
        {item.fulfillment_state === 'failed' && <button className="admin-secondary-btn" type="button" disabled={busy}
          onClick={() => act(() => retryCourseGuestFulfillment(item.draft_id))}>重新處理報名</button>}
        <button className="admin-secondary-btn" type="button" disabled={busy} onClick={() => { setSelected(item); setNote(''); }}>記錄人工確認結果</button>
      </div>
    </li>)}</ul>
    {selected && <form className="admin-course-editor" onSubmit={event => { event.preventDefault(); act(() => resolveCourseGuestPaymentIssue(selected.id, note)); }}>
      <p>此操作僅保存人工處理紀錄，不會自動退款、建立報名或更改收款金額。</p>
      <label>人工確認結果<textarea required maxLength={500} rows={3} value={note} disabled={busy} onChange={event => setNote(event.target.value)} /></label>
      <div className="admin-course-actions"><button className="admin-primary-btn" disabled={busy || !note.trim()}>儲存確認結果</button>
        <button className="admin-secondary-btn" type="button" disabled={busy} onClick={() => setSelected(null)}>返回</button></div>
    </form>}
  </section>;
}
