import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Badge, TypeBadge } from '../components/StatusIndicators.jsx';
import OrderMemberAssignmentDialog from '../components/OrderMemberAssignmentDialog.jsx';
import HistoricalOrderDialog from '../components/HistoricalOrderDialog.jsx';
import { orderBelongsToMember } from '../domain/mappers.js';
import usePanelHistory from '../hooks/usePanelHistory.js';
import MemberNoteSection from '../components/MemberNoteSection.jsx';
import MemberShoppingCreditSection from '../components/MemberShoppingCreditSection.jsx';
import InstructorStudentSection from '../components/InstructorStudentSection.jsx';
import ProfessionalQuarterSection from '../components/ProfessionalQuarterSection.jsx';
import DistributorContractSection from '../components/DistributorContractSection.jsx';
import { supabase } from '../../services/supabase.js';
import { PROFESSIONAL_CERTIFICATE_BUCKET } from '../../services/professionalApplications.js';
import { MEMBER_TIERS } from '../../domain/catalog.jsx';

const APP_STATUS_LABEL = { pending: '待審核', approved: '已核准', rejected: '已拒絕' };
const APP_SOURCE_LABEL = { registration: '註冊申請', upgrade: '事後申請', standalone: '表單申請' };
const APP_STATUS_COLOR = { pending: '#b8860b', approved: '#2e7d32', rejected: '#c62828' };
const APP_STATUS_BG = { pending: '#fff8e1', approved: '#e8f5e9', rejected: '#ffebee' };
const VALID_ORDER_COUNT_LABEL = '有效訂單數';

function ApplicationCertificateImages({ certificates = [] }) {
  const [previews, setPreviews] = useState([]);
  const [previewError, setPreviewError] = useState('');
  const certificateList = Array.isArray(certificates) ? certificates : [];
  const certificateKey = certificateList
    .map(certificate => `${certificate.storage_path}:${certificate.sort_order}:${certificate.original_name}`)
    .join('|');

  useEffect(() => {
    let active = true;
    const sorted = [...certificateList].sort((a, b) => Number(a.sort_order || 0) - Number(b.sort_order || 0));
    if (!sorted.length) {
      setPreviews([]);
      setPreviewError('');
      return () => { active = false; };
    }
    setPreviews([]);
    setPreviewError('');
    Promise.all(sorted.map(async certificate => {
      const { data, error } = await supabase.storage
        .from(PROFESSIONAL_CERTIFICATE_BUCKET)
        .createSignedUrl(certificate.storage_path, 300);
      if (error || !data?.signedUrl) throw error || new Error('無法建立預覽網址');
      return { ...certificate, signedUrl: data.signedUrl };
    })).then(items => {
      if (active) setPreviews(items);
    }).catch(error => {
      if (active) setPreviewError(error?.message || '證照圖片載入失敗');
    });
    return () => { active = false; };
  }, [certificateKey]);

  if (!certificateList.length) {
    return <div style={{ fontSize:12, color:'var(--mid)' }}>未上傳證照圖片</div>;
  }
  if (previewError) {
    return <div style={{ fontSize:12, color:'var(--red)' }}>證照圖片載入失敗：{previewError}</div>;
  }
  if (!previews.length) {
    return <div style={{ fontSize:12, color:'var(--mid)' }}>證照圖片載入中…</div>;
  }
  return (
    <div style={{ display:'flex', flexWrap:'wrap', gap:10 }}>
      {previews.map((certificate, index) => (
        <a key={certificate.id || certificate.storage_path} href={certificate.signedUrl} target="_blank" rel="noreferrer" style={{ display:'block', width:160, maxWidth:'100%', minWidth:0, color:'inherit', textDecoration:'none' }}>
          <img src={certificate.signedUrl} alt={`證照圖片 ${index + 1}`} style={{ display:'block', width:'100%', height:120, objectFit:'contain', border:'1px solid var(--border)', background:'var(--white)' }} />
          <div title={certificate.original_name} style={{ marginTop:4, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', color:'var(--mid)', fontSize:10 }}>{certificate.original_name || `證照圖片 ${index + 1}`}</div>
        </a>
      ))}
    </div>
  );
}

function appsForMember(applications, memberId) {
  if (!memberId) return [];
  // 虛擬會員（未綁帳號的申請）：id 格式為 'app:<applicationId>'，直接對 application.id
  if (typeof memberId === 'string' && memberId.startsWith('app:')) {
    const appId = memberId.slice(4);
    return applications.filter(a => a.id === appId);
  }
  return applications
    .filter(a => a.user_id === memberId)
    .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));
}

function memberHasPendingApp(applications, memberId) {
  return appsForMember(applications, memberId).some(a => a.status === 'pending');
}

function normalizeMemberSearch(value) {
  return String(value || '').trim().toLocaleLowerCase('zh-TW');
}

function normalizePhone(value) {
  return String(value || '').replace(/\D/g, '');
}

function applicationsForMember(applications, member) {
  if (!member) return [];
  const memberEmail = normalizeMemberSearch(member.email);
  const related = applications.filter(application => (
    application.user_id === member.id
    || (memberEmail && normalizeMemberSearch(application.user_email) === memberEmail)
    || (typeof member.id === 'string' && member.id === `app:${application.id}`)
  ));
  return [...new Map(related.map(application => [application.id, application])).values()]
    .sort((a, b) => {
      const statusPriority = { pending: 3, approved: 2, rejected: 1 };
      const priorityDifference = (statusPriority[b.status] || 0) - (statusPriority[a.status] || 0);
      if (priorityDifference) return priorityDifference;
      return new Date(b.created_at || 0) - new Date(a.created_at || 0);
    });
}

export default function Members({
  members, orders = [], products = [],
  applications = [], applicationsLoading = false, applicationsError = '',
  onChangeMemberRole, onChangeMembershipStart, onSaveSalesAdjustment, onUpdateApplicationStatus, onSendApplicationNotice, onDeleteMember, currentAdminUserId = '', onAssignGuestOrder, defaultFilter = 'all',
  focusMemberId = '', backToOrderId = '', onOpenOrder, onClearCrossLink, memberNotes = {}, onSaveMemberNote,
  canManageShoppingCredit = false, canManageInstructorStudents = false, onCreateHistoricalOrder, onCreateAssistedOrder,
}) {
  const [filter, setFilter] = useState(defaultFilter);
  const [searchQuery, setSearchQuery] = useState('');
  const [selected, setSelected] = useState(null);
  const [typeNotice, setTypeNotice] = useState('');
  const [deleteNotice, setDeleteNotice] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [reviewingId, setReviewingId] = useState('');
  const [applicationNotice, setApplicationNotice] = useState(null);
  const [assignmentOpen, setAssignmentOpen] = useState(false);
  const [historicalOrderOpen, setHistoricalOrderOpen] = useState(false);
  const [assignmentNotice, setAssignmentNotice] = useState('');
  const [savingTypeId, setSavingTypeId] = useState('');
  const focusedMemberRef = useRef('');
  const closeDetails = usePanelHistory(!!selected, () => { setSelected(null); onClearCrossLink?.(); });

  useEffect(() => { setFilter(defaultFilter); }, [defaultFilter]);

  // 從訂單詳情跳過來時直接開啟該會員（同一位只自動開一次）。
  useEffect(() => {
    if (!focusMemberId || focusedMemberRef.current === focusMemberId) return;
    const target = members.find(member => member.id === focusMemberId);
    if (!target) return;
    focusedMemberRef.current = focusMemberId;
    openMemberDetails(target);
  }, [focusMemberId, members]);

  useEffect(() => {
    if (!selected) return;
    const fresh = members.find(m => m.id === selected.id);
    if (fresh) setSelected(fresh);
  }, [members]);

  const pendingAppCount = applications.filter(a => a.status === 'pending').length;

  const filtered = useMemo(() => {
    const roleFiltered = filter === 'all'
      ? members
      : filter === 'app_pending'
        ? members.filter(m => memberHasPendingApp(applications, m.id) || m.type === 'pending')
        : members.filter(m => m.type === filter);
    const query = normalizeMemberSearch(searchQuery);
    if (!query) return roleFiltered;

    const phoneQuery = normalizePhone(query);
    return roleFiltered.filter(member => {
      const relatedApplications = applicationsForMember(applications, member);
      const searchableText = [
        member.id, member.name, member.email, member.phone,
        member.studioName, member.studioContactName, member.studioPhone, member.studioAddress,
      ]
        .concat(relatedApplications.flatMap(application => [
          application.contact_name,
          application.phone,
          application.studio_name,
        ]))
        .map(normalizeMemberSearch)
        .join(' ');
      return searchableText.includes(query)
        || (phoneQuery.length > 0 && [member.phone, member.studioPhone, ...relatedApplications.map(application => application.phone)]
          .some(phone => normalizePhone(phone).includes(phoneQuery)));
    });
  }, [applications, filter, members, searchQuery]);

  const filteredMembers = filtered.filter(member => !String(member.id).startsWith('app:'));
  const lineMemberCount = filteredMembers.filter(member => member.lineUserId?.trim()).length;
  const emailMemberCount = filteredMembers.length - lineMemberCount;
  const applicationOnlyCount = filtered.length - filteredMembers.length;
  const memberCountLabel = filter === 'app_pending' ? '待審核會員' : MEMBER_TIERS[filter]?.label || '會員';

  const memberOrders = selected
    ? orders.filter(order => orderBelongsToMember(order, selected.id))
    : [];

  const selectedApps = selected ? appsForMember(applications, selected.id) : [];
  const latestApp = selectedApps[0] || null;
  const selectedPending = selected ? memberHasPendingApp(applications, selected.id) : false;

  function openMemberDetails(member) {
    setSelected(member);
    setTypeNotice('');
    setDeleteNotice('');
    setApplicationNotice(null);
    setAssignmentOpen(false);
    setHistoricalOrderOpen(false);
    setAssignmentNotice('');
  }

  async function changeType(id, type) {
    if (typeof id === 'string' && id.startsWith('app:')) {
      setTypeNotice('此申請尚未綁定會員帳號，請在下方「美容師申請」區塊按「核准」或「拒絕」。');
      return;
    }
    if (type === 'pro' && memberHasPendingApp(applications, id)) {
      setTypeNotice('此會員有審核中的美容師申請，請在下方「美容師申請」區塊按「核准」。');
      return;
    }
    if (!onChangeMemberRole) return;
    setTypeNotice('');
    setSavingTypeId(id);
    const result = await onChangeMemberRole(id, type);
    setSavingTypeId('');
    if (!result?.ok) setTypeNotice(result?.message || '會員類型更新失敗，請稍後再試。');
  }

  async function reviewApplication(appId, status) {
    if (!onUpdateApplicationStatus) return;
    setTypeNotice('');
    setApplicationNotice(null);
    setReviewingId(appId);
    const result = await onUpdateApplicationStatus(appId, status);
    setReviewingId('');
    if (result?.message) setApplicationNotice({ ok: result.ok, text: result.message });
  }

  async function resendApplicationNotice(appId) {
    if (!onSendApplicationNotice) return;
    setApplicationNotice(null);
    setReviewingId(appId);
    const result = await onSendApplicationNotice(appId);
    setReviewingId('');
    if (result?.message) setApplicationNotice({ ok: result.ok, text: result.message });
  }

  async function deleteMember(member) {
    if (!onDeleteMember || !member) return;
    if (typeof member.id === 'string' && member.id.startsWith('app:')) {
      setDeleteNotice('此筆是未綁定帳號的申請資料，請在美容師申請區塊核准或拒絕。');
      return;
    }
    const name = member.name || member.email || member.id;
    if (!confirm(`確定要刪除會員「${name}」嗎？\n\n此操作會同步刪除 Supabase Auth 帳號與會員資料，無法還原。歷史訂單會保留。`)) return;
    setDeletingId(member.id);
    setDeleteNotice('');
    const error = await onDeleteMember(member);
    setDeletingId('');
    if (error) {
      setDeleteNotice(error);
      return;
    }
    setSelected(null);
  }

  return (
    <div className={'detail-grid' + (selected ? '' : ' no-panel')}>
      <div>
        <div className="members-page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
          <div className="members-page-heading">
            <h1 style={{ fontFamily: 'var(--font-d)', fontSize: 28, fontWeight: 400 }}>會員管理</h1>
            {pendingAppCount > 0 && (
              <p style={{ fontSize: 12, color: 'var(--mid)', marginTop: 4 }}>{pendingAppCount} 筆美容師申請待審核</p>
            )}
          </div>
          <div className="members-filter-tabs" style={{ display: 'flex', gap: 0, border: '1px solid var(--border)', background: 'var(--white)', flexWrap: 'wrap' }}>
            {[['all','全部'], ['app_pending','待審核申請'], ['consumer','一般'], ['pro','美容師'], ['instructor','師資'], ['distributor','經銷商'], ['staff','內部人員']].map(([val, label]) => (
              <button className="members-filter-tab" key={val} onClick={() => setFilter(val)} style={{
                padding: '8px 16px', border: 'none', fontSize: 12, letterSpacing: '0.04em',
                background: filter === val ? 'var(--dark)' : 'transparent',
                color: filter === val ? '#fff' : 'var(--mid)',
                cursor: 'pointer', transition: 'all 0.15s', position: 'relative',
                display: 'flex', alignItems: 'center', gap: 6,
              }}>
                {label}
                {val === 'app_pending' && pendingAppCount > 0 && (
                  <span className="admin-filter-count-badge">{pendingAppCount}</span>
                )}
              </button>
            ))}
          </div>
        </div>

        <div className="members-search-controls">
          <div className="members-search-field">
            <span aria-hidden="true">⌕</span>
            <input
              type="search"
              aria-label="搜尋會員"
              autoComplete="off"
              placeholder="搜尋姓名、聯絡人、美容院、Email、手機或會員編號"
              value={searchQuery}
              onChange={event => setSearchQuery(event.target.value)}
            />
            {searchQuery && (
              <button type="button" aria-label="清除會員搜尋" onClick={() => setSearchQuery('')}>清除</button>
            )}
          </div>
          <div className="members-search-result" aria-live="polite" aria-atomic="true">
            <div className="members-search-counts">
              <span>LINE 會員 {lineMemberCount} 位</span>
              <span>Email 會員 {emailMemberCount} 位</span>
              <span>共 {filteredMembers.length} 位{memberCountLabel}</span>
            </div>
            {applicationOnlyCount > 0 && <div>另有 {applicationOnlyCount} 筆尚未建立會員帳號的申請</div>}
          </div>
        </div>

        {applicationsError && (
          <div style={{ background: 'oklch(0.60 0.18 25 / 0.08)', border: '1px solid oklch(0.60 0.18 25 / 0.3)', padding: '12px 16px', marginBottom: 16, fontSize: 12, color: 'var(--red)', lineHeight: 1.7 }}>
            ⚠ {applicationsError}
          </div>
        )}

        <div className="table-scroll" style={{ background: 'var(--white)', border: '1px solid var(--border)' }}>
          <table className="responsive-admin-table admin-members-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
            <colgroup>
              <col className="members-col-name" />
              <col className="members-col-email" />
              <col className="members-col-phone" />
              <col className="members-col-type" />
              <col className="members-col-application" />
              <col className="members-col-orders" />
              <col className="members-col-total" />
              <col className="members-col-joined" />
              <col className="members-col-action" />
            </colgroup>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)', background: 'var(--off)' }}>
                {['姓名', 'Email', '電話', '類型', '申請', VALID_ORDER_COUNT_LABEL, '消費總額', '加入日期', '操作'].map(h => (
                  <th key={h} style={{ padding: '12px 14px', textAlign: 'left', fontSize: 11, color: 'var(--mid)', fontWeight: 400, letterSpacing: '0.08em', whiteSpace: 'nowrap' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 && (
                <tr className="members-empty-row">
                  <td colSpan={9}>
                    {searchQuery.trim()
                      ? `找不到符合「${searchQuery.trim()}」的會員`
                      : '目前沒有符合篩選條件的會員'}
                  </td>
                </tr>
              )}
              {filtered.map(m => {
                const application = applicationsForMember(applications, m)[0] || null;
                const contactName = String(m.studioContactName || application?.contact_name || '').trim();
                const studioName = String(m.studioName || application?.studio_name || '').trim();
                const profileName = String(m.name || '').trim();
                const showProfileName = contactName
                  && normalizeMemberSearch(contactName) !== normalizeMemberSearch(profileName);
                const displayName = contactName || profileName;
                const isLineMember = Boolean(m.lineUserId?.trim());
                const applicationPhone = String(application?.phone || '').trim();
                const studioPhone = String(m.studioPhone || '').trim();
                const displayPhone = studioPhone || applicationPhone || m.phone || '';
                return (
                <tr key={m.id} onClick={() => openMemberDetails(m)} style={{ borderBottom: '1px solid var(--border)', cursor: 'pointer', background: selected?.id === m.id ? 'var(--off)' : 'transparent', transition: 'background 0.1s' }}
                onMouseEnter={e => { if (selected?.id !== m.id) e.currentTarget.style.background = 'var(--off)'; }}
                onMouseLeave={e => { if (selected?.id !== m.id) e.currentTarget.style.background = 'transparent'; }}>
                  <td data-label="姓名" className="member-identity-cell" style={{ padding: '13px 14px' }}>
                    <div className="member-identity-primary">
                      <span>{displayName}</span>
                      {isLineMember && (
                        <img className="member-line-icon" src="/assets/icons/line-login.png" width="18" height="18" alt="LINE 會員" title="LINE 會員" />
                      )}
                    </div>
                    {studioName && <div className="member-identity-studio">{studioName}</div>}
                    {showProfileName && (
                      <div className="member-identity-profile">
                        {isLineMember ? 'LINE 名稱' : '會員名稱'}：{profileName}
                      </div>
                    )}
                  </td>
                  <td data-label="Email" title={m.email} style={{ padding: '13px 14px', fontSize: 12, color: 'var(--mid)' }}>{m.email}</td>
                  <td data-label="電話" className="member-phone-cell" style={{ padding: '13px 14px' }}>
                    <div>{displayPhone || '—'}</div>
                    {(studioPhone || applicationPhone) && <div className="member-phone-source">美容院聯絡</div>}
                  </td>
                  <td data-label="類型" style={{ padding: '13px 14px' }}><TypeBadge type={m.type} /></td>
                  <td data-label="申請" style={{ padding: '13px 14px', fontSize: 11 }}>
                    {(() => {
                      if (!application) return <span style={{ color: 'var(--light)' }}>—</span>;
                      return (
                        <span style={{ padding: '3px 8px', background: APP_STATUS_BG[application.status] || '#f5f5f5', color: APP_STATUS_COLOR[application.status] || '#555' }}>
                          {APP_STATUS_LABEL[application.status] || application.status}
                        </span>
                      );
                    })()}
                  </td>
                  <td data-label={VALID_ORDER_COUNT_LABEL} style={{ padding: '13px 14px', fontSize: 13 }}>{m.validOrderCount ?? '—'}</td>
                  <td data-label="消費總額" style={{ padding: '13px 14px', fontSize: 13, fontWeight: 500 }}>NT$ {m.total.toLocaleString()}</td>
                  <td data-label="加入日期" style={{ padding: '13px 14px', fontSize: 12, color: 'var(--mid)', whiteSpace: 'nowrap' }}>{m.joined}</td>
                  <td data-label="操作" style={{ padding: '13px 14px' }}>
                    <div className="member-row-actions">
                      <select className="member-type-select" aria-label={`${m.name}會員類型`} value={m.type} disabled={savingTypeId === m.id} onChange={e => { e.stopPropagation(); changeType(m.id, e.target.value); }} onClick={e => e.stopPropagation()} style={{ padding: '7px 8px', fontSize: 11, border: '1px solid var(--border)', background: 'var(--white)', color: 'var(--dark)', cursor: savingTypeId === m.id ? 'wait' : 'pointer', outline: 'none' }}>
                        <option value="consumer">一般會員</option>
                        <option value="pro" disabled={memberHasPendingApp(applications, m.id)}>美容師{memberHasPendingApp(applications, m.id) ? '（請先審核）' : ''}</option>
                        <option value="instructor">師資</option>
                        <option value="distributor">經銷商</option>
                        <option value="staff">內部人員</option>
                        <option value="pending">審核中</option>
                      </select>
                      <button
                        type="button"
                        className="member-details-button"
                        aria-label={`查看${m.name}詳情`}
                        onClick={event => { event.stopPropagation(); openMemberDetails(m); }}
                      >
                        詳細
                      </button>
                    </div>
                  </td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Member detail */}
      {selected && (
        <>
        <button type="button" className="detail-panel-backdrop" aria-label="關閉會員詳情" onClick={closeDetails} />
        <div className="detail-panel" role="dialog" aria-modal="true" aria-label="會員詳情" style={{ background: 'var(--white)', border: '1px solid var(--border)', padding: '24px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 24 }}>
            <div><button type="button" className="detail-panel-mobile-back" onClick={closeDetails}>← 返回</button><h3 style={{ fontSize: 15, fontWeight: 500 }}>會員詳情</h3></div>
            <button type="button" aria-label="關閉會員詳情" onClick={closeDetails} style={{ background: 'none', border: 'none', fontSize: 18, color: 'var(--mid)', cursor: 'pointer' }}>×</button>
          </div>
          {backToOrderId && selected.id === focusMemberId && onOpenOrder && (
            <button type="button" onClick={() => onOpenOrder(backToOrderId, '', '')} style={{ background: 'none', border: 'none', padding: 0, marginBottom: 16, fontSize: 12, color: 'var(--blue)', cursor: 'pointer' }}>← 回到訂單 {backToOrderId}</button>
          )}
          <div style={{ display: 'flex', align: 'center', gap: 14, marginBottom: 24 }}>
            <div style={{ width: 48, height: 48, background: 'var(--off)', border: '1px solid var(--border)', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 18, fontWeight: 400, fontFamily: 'var(--font-d)' }}>
              {selected.name[0]}
            </div>
            <div>
              <div style={{ fontSize: 15, fontWeight: 500, marginBottom: 4 }}>{selected.name}</div>
              <TypeBadge type={selected.type} />
            </div>
          </div>
          {[['Email', selected.email], ['電話', selected.phone], ['加入日期', selected.joined], ['訂單數', `${selected.orders} 筆`], ['消費總額', `NT$ ${selected.total.toLocaleString()}`]].map(([label, val]) => (
            <div key={label} style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0', borderBottom: '1px solid var(--border)', fontSize: 13 }}>
              <span style={{ color: 'var(--mid)', fontSize: 12 }}>{label}</span>
              <span style={{ fontWeight: 400 }}>{val}</span>
            </div>
          ))}
          {!(typeof selected.id === 'string' && selected.id.startsWith('app:')) && (
            <>
              <MemberShoppingCreditSection memberId={selected.id} canManage={canManageShoppingCredit} />
              {(selected.type === 'instructor' || selected.type === 'pro') && (
                <InstructorStudentSection key={selected.id} member={selected} members={members} canManage={canManageInstructorStudents} />
              )}
              <MemberNoteSection memberId={selected.id} note={memberNotes[String(selected.id)]} onSave={onSaveMemberNote} />
            </>
          )}
          {selected.professionalSales?.memberships?.length > 0 && (
            <ProfessionalQuarterSection
              sales={selected.professionalSales}
              onChangeStart={onChangeMembershipStart}
              onSaveAdjustment={onSaveSalesAdjustment}
            />
          )}
          {selected.type === 'distributor' && <DistributorContractSection key={selected.id}
            memberId={selected.id} startedOn={selected.professionalSales?.currentMembership?.started_on}
            canWrite={Boolean(onChangeMembershipStart)} />}
          {selected.cert && (
            <div style={{ marginTop: 16, padding: '12px', background: 'var(--off)', border: '1px solid var(--border)' }}>
              <div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 4, letterSpacing: '0.08em' }}>證書資料</div>
              <div style={{ fontSize: 13, color: 'var(--dark)' }}>{selected.cert}</div>
            </div>
          )}

          {(onAssignGuestOrder || onCreateHistoricalOrder || onCreateAssistedOrder) && !(typeof selected.id === 'string' && selected.id.startsWith('app:')) && (
            <div style={{ marginTop: 18, paddingTop: 16, borderTop: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', gap: 8 }}>
                {onAssignGuestOrder && <button type="button" onClick={() => setAssignmentOpen(true)} style={{ flex: 1, minWidth: 0, padding: '10px 8px', border: '1px solid var(--dark)', background: 'var(--white)', color: 'var(--dark)', cursor: 'pointer', fontSize: 12 }}>匯入訪客訂單</button>}
                {onCreateHistoricalOrder && <button type="button" onClick={() => setHistoricalOrderOpen(true)} style={{ flex: 1, minWidth: 0, padding: '10px 8px', border: '1px solid var(--dark)', background: 'var(--dark)', color: 'var(--white)', cursor: 'pointer', fontSize: 12 }}>補登歷史訂單</button>}
                {onCreateAssistedOrder && <button type="button" onClick={() => onCreateAssistedOrder(selected)} style={{ flex: 1, minWidth: 0, padding: '10px 8px', border: '1px solid var(--dark)', background: 'var(--dark)', color: 'var(--white)', cursor: 'pointer', fontSize: 12 }}>代客開單</button>}
              </div>
              {assignmentNotice && <div style={{ marginTop: 10, padding: '9px 10px', background: 'var(--off)', color: 'var(--green)', fontSize: 11 }}>{assignmentNotice}</div>}
            </div>
          )}

          <div style={{ marginTop: 20, paddingTop: 20, borderTop: '1px solid var(--border)' }}>
            <div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 12, letterSpacing: '0.08em' }}>美容師申請</div>
            {applicationsLoading ? (
              <p style={{ fontSize: 12, color: 'var(--mid)' }}>載入申請資料…</p>
            ) : selectedApps.length === 0 ? (
              <p style={{ fontSize: 12, color: 'var(--mid)', lineHeight: 1.7 }}>尚無美容師申請紀錄。</p>
            ) : latestApp && (
              <div style={{ padding: '14px', background: 'var(--off)', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
                  <span style={{ fontSize: 11, padding: '3px 10px', background: APP_STATUS_BG[latestApp.status] || '#f5f5f5', color: APP_STATUS_COLOR[latestApp.status] || '#555' }}>
                    {APP_STATUS_LABEL[latestApp.status] || latestApp.status}
                  </span>
                  <span style={{ fontSize: 11, color: 'var(--mid)' }}>{APP_SOURCE_LABEL[latestApp.source] || latestApp.source || '—'}</span>
                </div>
                {[
                  ['皮膚管理院', latestApp.studio_name],
                  ['聯絡人', latestApp.contact_name],
                  ['電話', latestApp.phone],
                  ['地址', latestApp.address],
                  ['社群帳號', latestApp.social_media],
                  ['公司抬頭', latestApp.invoice_company_name],
                  ['統一編號', latestApp.invoice_tax_id],
                  ['證書說明', latestApp.certificate],
                  ['申請時間', latestApp.created_at ? new Date(latestApp.created_at).toLocaleString('zh-TW') : '—'],
                ].map(([label, val]) => val ? (
                  <div key={label} style={{ marginBottom: 10 }}>
                    <div style={{ fontSize: 10, color: 'var(--mid)', marginBottom: 2 }}>{label}</div>
                    <div style={{ fontSize: 12, lineHeight: 1.6, wordBreak: 'break-all' }}>{val}</div>
                  </div>
                ) : null)}
                <div style={{ marginBottom:10 }}>
                  <div style={{ fontSize:10, color:'var(--mid)', marginBottom:6 }}>證照圖片</div>
                  <ApplicationCertificateImages certificates={latestApp.professional_application_certificates || []} />
                </div>
                {latestApp.status === 'pending' && onUpdateApplicationStatus && (
                  <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
                    <button type="button" disabled={reviewingId === latestApp.id} onClick={() => reviewApplication(latestApp.id, 'approved')} style={{ flex: 1, padding: '10px 0', fontSize: 12, background: 'var(--dark)', color: '#fff', border: 'none', cursor: reviewingId === latestApp.id ? 'wait' : 'pointer', opacity: reviewingId === latestApp.id ? 0.6 : 1 }}>核准</button>
                    <button type="button" disabled={reviewingId === latestApp.id} onClick={() => reviewApplication(latestApp.id, 'rejected')} style={{ flex: 1, padding: '10px 0', fontSize: 12, background: 'var(--white)', color: 'var(--dark)', border: '1px solid var(--border)', cursor: reviewingId === latestApp.id ? 'wait' : 'pointer', opacity: reviewingId === latestApp.id ? 0.6 : 1 }}>拒絕</button>
                  </div>
                )}
                {['approved', 'rejected'].includes(latestApp.status) && onSendApplicationNotice && (
                  <button type="button" disabled={reviewingId === latestApp.id} onClick={() => resendApplicationNotice(latestApp.id)} style={{ width: '100%', marginTop: 12, padding: '9px 0', fontSize: 11, background: 'var(--white)', color: 'var(--dark)', border: '1px solid var(--border)', cursor: reviewingId === latestApp.id ? 'wait' : 'pointer', opacity: reviewingId === latestApp.id ? 0.6 : 1 }}>
                    {reviewingId === latestApp.id ? '發送中…' : '重新發送審核通知'}
                  </button>
                )}
                {applicationNotice && (
                  <p style={{ marginTop: 10, fontSize: 11, lineHeight: 1.6, color: applicationNotice.ok ? 'var(--green)' : 'var(--red)' }}>{applicationNotice.text}</p>
                )}
                {selectedApps.length > 1 && (
                  <p style={{ fontSize: 11, color: 'var(--mid)', marginTop: 12 }}>另有 {selectedApps.length - 1} 筆歷史申請</p>
                )}
              </div>
            )}
          </div>

          {typeNotice && (
            <p style={{ marginTop: 12, fontSize: 12, color: 'var(--red)', lineHeight: 1.6 }}>{typeNotice}</p>
          )}
          <div style={{ marginTop: 20 }}>
            <div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 10, letterSpacing: '0.08em' }}>變更會員類型（內部調整）</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button disabled={savingTypeId === selected.id} onClick={() => changeType(selected.id, 'consumer')} style={{ flex: 1, padding: '9px', fontSize: 11, background: selected.type === 'consumer' ? 'var(--dark)' : 'none', color: selected.type === 'consumer' ? '#fff' : 'var(--dark)', border: '1px solid var(--border)', cursor: savingTypeId === selected.id ? 'wait' : 'pointer' }}>一般會員</button>
              <button onClick={() => changeType(selected.id, 'pro')} disabled={selectedPending || savingTypeId === selected.id} title={selectedPending ? '請在上方申請區塊核准' : ''} style={{ flex: 1, padding: '9px', fontSize: 11, background: selected.type === 'pro' ? 'var(--dark)' : 'none', color: selected.type === 'pro' ? '#fff' : 'var(--dark)', border: '1px solid var(--border)', cursor: selectedPending ? 'not-allowed' : savingTypeId === selected.id ? 'wait' : 'pointer', opacity: selectedPending ? 0.45 : 1 }}>美容師</button>
              <button disabled={savingTypeId === selected.id} onClick={() => changeType(selected.id, 'instructor')} style={{ flex: 1, padding: '9px', fontSize: 11, background: selected.type === 'instructor' ? 'var(--dark)' : 'none', color: selected.type === 'instructor' ? '#fff' : 'var(--dark)', border: '1px solid var(--border)', cursor: savingTypeId === selected.id ? 'wait' : 'pointer' }}>師資</button>
              <button disabled={savingTypeId === selected.id} onClick={() => changeType(selected.id, 'distributor')} style={{ flex: 1, padding: '9px', fontSize: 11, background: selected.type === 'distributor' ? 'var(--dark)' : 'none', color: selected.type === 'distributor' ? '#fff' : 'var(--dark)', border: '1px solid var(--border)', cursor: savingTypeId === selected.id ? 'wait' : 'pointer' }}>經銷商</button>
              <button disabled={savingTypeId === selected.id} onClick={() => changeType(selected.id, 'staff')} style={{ flex: 1, padding: '9px', fontSize: 11, background: selected.type === 'staff' ? 'var(--dark)' : 'none', color: selected.type === 'staff' ? '#fff' : 'var(--dark)', border: '1px solid var(--border)', cursor: savingTypeId === selected.id ? 'wait' : 'pointer' }}>內部人員</button>
            </div>
          </div>

          {/* 歷史訂單 */}
          <div style={{ marginTop: 24, paddingTop: 20, borderTop: '1px solid var(--border)' }}>
            <div style={{ fontSize: 11, color: 'var(--mid)', marginBottom: 12, letterSpacing: '0.08em' }}>
              歷史訂單（{memberOrders.length}）
            </div>
            {memberOrders.length === 0 ? (
              <div style={{ fontSize: 12, color: 'var(--mid)', padding: '16px 0', textAlign: 'center' }}>尚無訂單</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, maxHeight: 280, overflowY: 'auto' }}>
                {memberOrders.map(o => {
                  const Row = onOpenOrder ? 'button' : 'div';
                  return (
                  <Row
                    key={o.id}
                    {...(onOpenOrder ? { type: 'button', onClick: () => onOpenOrder(o.id, selected.id, selected.name), 'aria-label': `查看訂單 ${o.id}` } : {})}
                    style={{ padding: '10px 12px', border: '1px solid var(--border)', background: 'var(--off)', textAlign: 'left', width: '100%', cursor: onOpenOrder ? 'pointer' : 'default', font: 'inherit', color: 'inherit', display: 'block' }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                      <span style={{ fontSize: 11, fontWeight: 500, color: 'var(--dark)' }}>{o.id}</span>
                      {o.orderSource === 'historical_manual'
                        ? <span style={{ padding: '3px 9px', fontSize: 10, color:o.status === 'cancelled' ? 'var(--mid)' : 'var(--green)', background:o.status === 'cancelled' ? 'var(--off)' : 'oklch(0.65 0.18 145 / 0.10)' }}>{o.status === 'cancelled' ? '歷史補登 · 已取消' : '歷史補登 · 已完成'}</span>
                        : <Badge status={o.status} />}
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11, color: 'var(--mid)' }}>
                      <span>{o.date}</span>
                      <span style={{ color: 'var(--dark)', fontWeight: 500 }}>NT$ {o.total.toLocaleString()}</span>
                    </div>
                  </Row>
                  );
                })}
              </div>
            )}
          </div>

          {onDeleteMember && selected.id !== currentAdminUserId && !(typeof selected.id === 'string' && selected.id.startsWith('app:')) && (
            <div style={{ marginTop: 24, padding: '16px', border: '1px solid oklch(0.60 0.18 25 / 0.28)', background: 'oklch(0.60 0.18 25 / 0.06)' }}>
              <div style={{ fontSize: 11, color: 'var(--red)', marginBottom: 8, letterSpacing: '0.08em' }}>刪除會員</div>
              {deleteNotice && (
                <p style={{ marginBottom: 10, fontSize: 12, color: 'var(--red)', lineHeight: 1.6 }}>{deleteNotice}</p>
              )}
              <button
                type="button"
                onClick={() => deleteMember(selected)}
                disabled={deletingId === selected.id}
                style={{ width: '100%', padding: '10px 0', fontSize: 12, background: 'var(--white)', color: 'var(--red)', border: '1px solid oklch(0.60 0.18 25 / 0.45)', cursor: deletingId === selected.id ? 'wait' : 'pointer' }}
              >
                {deletingId === selected.id ? '刪除中…' : '刪除會員'}
              </button>
            </div>
          )}
          {assignmentOpen && (
            <OrderMemberAssignmentDialog
              orders={orders}
              presetMember={selected}
              onAssign={onAssignGuestOrder}
              onClose={result => {
                setAssignmentOpen(false);
                if (result?.ok) setAssignmentNotice(`已匯入訂單 ${result.order_id}。`);
              }}
            />
          )}
          {historicalOrderOpen && (
            <HistoricalOrderDialog
              member={selected}
              products={products}
              onCreate={onCreateHistoricalOrder}
              onClose={result => {
                setHistoricalOrderOpen(false);
                if (result?.ok) setAssignmentNotice(`已補登歷史訂單 ${result.orderId}。`);
              }}
            />
          )}
        </div>
        </>
      )}
    </div>
  );
}
