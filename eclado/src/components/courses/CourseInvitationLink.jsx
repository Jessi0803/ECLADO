import React, { useEffect, useRef, useState } from 'react';
import { getMyInvitation, getMyInvitationRecords, invitationPath } from '../../services/courseInvitations.js';
import { COURSE_PAYMENT_LABELS } from '../../domain/courses.js';

export default function CourseInvitationLink({ courseId, user, canInvite = true }) {
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [open, setOpen] = useState(false);
  const [records, setRecords] = useState(null);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  if (!['instructor', 'staff', 'distributor'].includes(user?.role)) return null;
  const inviteeLabel = user.role === 'distributor' ? '參加者' : '學生';

  async function create() {
    if (busy) return;
    setBusy(true); setMessage('');
    try {
      const invite = await getMyInvitation(courseId);
      if (mounted.current) setUrl(new URL(invitationPath(invite.code), window.location.origin).href);
    } catch { if (mounted.current) setMessage('無法取得邀請連結，請稍後再試。'); }
    finally { if (mounted.current) setBusy(false); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(url); setMessage('已複製邀請連結。'); }
    catch { setMessage('請選取下方連結複製。'); }
  }
  async function loadRecords(nextOffset = 0) {
    if (loading) return;
    setOpen(true); setLoading(true); setError('');
    try {
      const data = await getMyInvitationRecords(courseId, nextOffset);
      if (mounted.current) { setRecords(data); setOffset(nextOffset); }
    } catch { if (mounted.current) setError('無法載入邀請報名紀錄，請稍後重試。'); }
    finally { if (mounted.current) setLoading(false); }
  }

  return <section className="course-invitation-share" aria-label="專屬課程邀請">
    <h2>邀請{inviteeLabel}報名</h2>
    {canInvite && <>
      <p>分享專屬連結，邀請{inviteeLabel}自行完成報名與付款。同一連結可供多人使用。</p>
      {!url ? <button type="button" disabled={busy} onClick={create}>{busy ? '取得中…' : '取得專屬報名連結'}</button>
        : <div className="course-invitation-share-controls">
          <label>專屬報名連結<input readOnly value={url} onFocus={e => e.target.select()} /></label>
          <button type="button" onClick={copy}>複製邀請連結</button>
        </div>}
      {message && <p role="status">{message}</p>}
    </>}
    <button className="course-invitation-records-toggle" type="button" aria-expanded={open} aria-controls="course-invitation-records" disabled={loading}
      onClick={() => open ? setOpen(false) : loadRecords(0)}><span aria-hidden="true">{open ? '▾' : '▸'}</span> 查看邀請報名紀錄{records && `（${records.total} 人）`}</button>
    {open && <section id="course-invitation-records" className="course-invitation-records" aria-label="我的邀請報名紀錄" aria-busy={loading}>
      {loading && <p role="status">載入紀錄中…</p>}
      {error && <p role="alert">{error}</p>}
      {records && !records.rows.length ? <p>目前尚無邀請報名紀錄。</p> : records && <ul>
        {records.rows.map((row, index) => <li key={`${offset + index}:${row.name}`}>
          <strong>{row.name}</strong>
          <span>報名時間：{new Date(row.registered_at).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false })}（台北時間）</span>
          <span>付款狀態：{COURSE_PAYMENT_LABELS[row.payment_status] || '待確認'}</span>
        </li>)}
      </ul>}
      <div className="course-invitation-records-actions">
        <button type="button" disabled={loading} onClick={() => loadRecords(offset)}>重新整理</button>
        {offset > 0 && <button type="button" disabled={loading} onClick={() => loadRecords(offset - 50)}>上一頁</button>}
        {records && offset + records.rows.length < records.total && <button type="button" disabled={loading} onClick={() => loadRecords(offset + 50)}>下一頁</button>}
      </div>
    </section>}
  </section>;
}
