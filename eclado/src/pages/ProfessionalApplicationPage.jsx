import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CHECKOUT_LOGIN_REDIRECT_KEY,
  LOGIN_NOTICE_KEY,
  POST_LOGIN_PAGE_KEY,
  PROFESSIONAL_DRAFT_RETURN,
  PROFESSIONAL_LOGIN_NOTICE,
  SESSION_EXPIRED_NOTICE,
} from '../app/authSession.js';
import { getMemberRole } from '../domain/catalog.jsx';
import useIsMobile from '../hooks/useIsMobile.js';
import { fetchLatestProApplication } from '../services/membership.js';
import { isMissingAuthSession } from '../services/auth.js';
import {
  clearProfessionalApplicationDraft,
  readProfessionalApplicationDraft,
  saveProfessionalApplicationDraft,
} from '../services/professionalApplicationDraft.js';
import {
  createProfessionalApplication,
  PROFESSIONAL_CERTIFICATE_MAX_FILES,
  validateProfessionalCertificateFiles,
} from '../services/professionalApplications.js';

function CertificateFilePreview({ file, index, onRemove }) {
  const [previewUrl, setPreviewUrl] = useState('');

  useEffect(() => {
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <div style={{ display:'grid', gridTemplateColumns:'72px minmax(0, 1fr) auto', alignItems:'center', gap:12, padding:'9px', border:'1px solid var(--light)', background:'var(--off-white)' }}>
      {previewUrl
        ? <img src={previewUrl} alt={`待上傳證照圖片 ${index + 1}`} style={{ display:'block', width:72, height:58, objectFit:'contain', border:'1px solid var(--light)', background:'var(--white)' }} />
        : <div style={{ width:72, height:58, background:'var(--white)', border:'1px solid var(--light)' }} />}
      <div style={{ minWidth:0 }}>
        <div title={file.name} style={{ overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap', fontSize:12 }}>{file.name}</div>
        <div style={{ marginTop:4, color:'var(--mid)', fontSize:10 }}>{(file.size / 1024 / 1024).toFixed(2)} MB</div>
      </div>
      <button type="button" onClick={onRemove} style={{ flex:'0 0 auto', border:'none', background:'none', color:'#b64032', cursor:'pointer', fontFamily:'var(--font-body)', fontSize:11 }}>移除</button>
    </div>
  );
}

const EMPTY_FORM = {
  studioName: '', contactName: '', phone: '', address: '', socialMedia: '',
  invoiceCompanyName: '', invoiceTaxId: '', certificate: '',
};

export default function ProfessionalApplicationPage({ setPage, user, authReady, sessionExpired, onSessionMissing, onUserUpdated }) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [submitted, setSubmitted] = useState(false);
  const [certificateFiles, setCertificateFiles] = useState([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [access, setAccess] = useState(null);
  const formOwner = useRef(null);
  const draft = useRef(null);
  const navigation = useRef(setPage);
  navigation.current = setPage;
  const userId = user?.uid;
  const memberName = user?.name || '';
  const role = getMemberRole(user);
  const accessReady = authReady && !!userId && access?.userId === userId && access.role === role;
  const blocked = access?.blocked;
  if (accessReady && !blocked && !submitted) {
    const edited = certificateFiles.length > 0 || Object.entries(form).some(([key, value]) => (
      value !== (key === 'contactName' ? memberName : '')
    ));
    draft.current = edited ? { ownerId: userId, form, certificateFiles } : null;
  } else if (userId && draft.current?.ownerId !== userId) {
    draft.current = null;
  }
  const isMobile = useIsMobile();
  const inputStyle = { width:'100%', border:'none', borderBottom:'1px solid var(--light)', padding:'10px 0', fontSize:14, fontFamily:'var(--font-body)', outline:'none', background:'none', color:'var(--black)', boxSizing:'border-box' };
  const field = key => e => setForm(prev => ({ ...prev, [key]: e.target.value }));

  const openLogin = useCallback(async (expired, isCurrent = () => true) => {
    const snapshot = draft.current;
    const savedInBrowser = snapshot ? await saveProfessionalApplicationDraft(snapshot) : false;
    if (!isCurrent()) return;
    const notice = expired ? SESSION_EXPIRED_NOTICE : PROFESSIONAL_LOGIN_NOTICE;
    if (snapshot) sessionStorage.removeItem(CHECKOUT_LOGIN_REDIRECT_KEY);
    sessionStorage.setItem(POST_LOGIN_PAGE_KEY, snapshot ? PROFESSIONAL_DRAFT_RETURN : 'professional-apply');
    sessionStorage.setItem(LOGIN_NOTICE_KEY, snapshot
      ? notice + (savedInBrowser ? '已保留您填寫的資料和照片。' : '這個頁面暫時保留了資料和照片，請使用 Email 登入。')
      : notice);
    navigation.current('login');
  }, []);

  function selectCertificateFiles(event) {
    const selectedFiles = Array.from(event.target.files || []);
    const existingKeys = new Set(certificateFiles.map(file => `${file.name}:${file.size}:${file.lastModified}:${file.type}`));
    const additions = selectedFiles.filter(file => {
      const key = `${file.name}:${file.size}:${file.lastModified}:${file.type}`;
      if (existingKeys.has(key)) return false;
      existingKeys.add(key);
      return true;
    });
    const nextFiles = [...certificateFiles, ...additions];
    const validationError = validateProfessionalCertificateFiles(nextFiles);
    if (validationError) {
      setSubmitError(validationError);
      event.target.value = '';
      return;
    }
    setCertificateFiles(nextFiles);
    setSubmitError('');
    // Allow selecting another file (or the same file after removing it) in a
    // later picker interaction instead of replacing the current batch.
    event.target.value = '';
  }

  useEffect(() => {
    if (!authReady) return;
    let alive = true;
    async function checkAccess() {
      if (!userId) {
        await openLogin(sessionExpired, () => alive);
        return;
      }
      if (['pro', 'instructor', 'distributor', 'staff'].includes(role)) {
        setAccess({ userId, role, blocked: 'pro' });
        return;
      }
      if (role === 'pending') {
        setAccess({ userId, role, blocked: 'pending' });
        return;
      }
      const [app, savedDraft] = await Promise.all([
        fetchLatestProApplication(userId),
        formOwner.current !== userId ? readProfessionalApplicationDraft(userId) : null,
      ]);
      if (!alive) return;
      if (formOwner.current !== userId) {
        formOwner.current = userId;
        setForm(savedDraft?.form || { ...EMPTY_FORM, contactName: memberName });
        setCertificateFiles(savedDraft?.certificateFiles || []);
        setSubmitError('');
        setSubmitting(false);
        setSubmitted(false);
      }
      setAccess({ userId, role, blocked: app?.status === 'pending' ? 'pending' : null });
    }
    checkAccess();
    return () => { alive = false; };
  }, [authReady, memberName, openLogin, role, sessionExpired, userId]);

  async function handleSubmit(e) {
    e.preventDefault();
    if (!accessReady || blocked || submitting) return;
    setSubmitting(true);
    setSubmitError('');
    const existing = await fetchLatestProApplication(user.uid);
    if (existing?.status === 'pending') {
      setSubmitError('您已有審核中的申請，請至會員專區查看。');
      setSubmitting(false);
      return;
    }
    const invoiceCompanyName = form.invoiceCompanyName.trim();
    const invoiceTaxId = form.invoiceTaxId.trim();
    if ((invoiceCompanyName || invoiceTaxId) && (!invoiceCompanyName || !/^\d{8}$/.test(invoiceTaxId))) {
      setSubmitError('公司抬頭與統一編號請一併填寫，統一編號需為 8 位數字。');
      setSubmitting(false);
      return;
    }
    const { error } = await createProfessionalApplication({
      studio_name: form.studioName,
      contact_name: form.contactName,
      phone: form.phone,
      address: form.address,
      social_media: form.socialMedia,
      invoice_company_name: invoiceCompanyName,
      invoice_tax_id: invoiceTaxId,
      certificate: form.certificate,
      user_id: user.uid,
      user_email: user.email || null,
      status: 'pending',
      source: 'standalone',
    }, certificateFiles);
    if (error) {
      setSubmitting(false);
      if (isMissingAuthSession(error)) onSessionMissing(userId);
      else setSubmitError(error.message || '送出失敗，請稍後再試。');
      return;
    }
    draft.current = null;
    setSubmitting(false);
    setSubmitted(true);
    await clearProfessionalApplicationDraft(userId);
    if (onUserUpdated) await onUserUpdated();
    window.scrollTo(0, 0);
  }

  const labelStyle = { fontSize:14, color:'var(--dark)', display:'block', marginBottom:8 };
  const twoCol = { display:'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: isMobile ? '28px' : '28px 40px' };

  return (
    <div style={{ paddingTop:68, minHeight:'100vh', background:'var(--white)' }}>
      <div style={{ background:'var(--black)', padding: isMobile ? '40px 20px' : '52px 32px', color:'var(--white)' }}>
        <div style={{ maxWidth:900, margin:'0 auto' }}>
          <div style={{ display:'flex', gap:18, flexWrap:'wrap', marginBottom:24 }}>
            <button onClick={() => window.history.back()} style={{ background:'none', border:'none', color:'rgba(255,255,255,0.78)', cursor:'pointer', fontSize:12, letterSpacing:'0.08em', fontFamily:'var(--font-body)', padding:0 }}>← 返回</button>
          </div>
          <p style={{ fontSize:10, letterSpacing:'0.28em', color:'var(--accent)', textTransform:'uppercase', marginBottom:12 }}>Professional Membership</p>
          <h1 style={{ fontFamily:'var(--font-display)', fontSize:'clamp(22px,3vw,34px)', fontWeight:300, lineHeight:1.2, marginBottom:14 }}>申請成為專業會員</h1>
          <p style={{ fontSize:14, color:'rgba(255,255,255,0.62)', lineHeight:1.8, maxWidth:560 }}>請填寫以下基本資料，完成後我們將盡快與您聯繫，協助開立客戶資料、提供產品目錄與報價內容。</p>
        </div>
      </div>

      <div style={{ maxWidth:900, margin:'0 auto', padding: isMobile ? '36px 20px 60px' : '48px 32px 72px' }}>
        {!accessReady ? (
          <p style={{ fontSize:14, color:'var(--dark)', padding:'24px 0' }}>載入中…</p>
        ) : blocked === 'pro' ? (
          <div style={{ border:'1px solid var(--light)', background:'var(--off-white)', padding:'28px' }}>
            <h2 style={{ fontFamily:'var(--font-display)', fontSize:22, fontWeight:300, marginBottom:10 }}>您已是專業會員</h2>
            <p style={{ fontSize:14, lineHeight:1.8, marginBottom:20, color:'var(--dark)' }}>無需重複申請，可至會員專區查看帳戶資訊。</p>
            <button type="button" onClick={() => setPage('account')} style={{ background:'var(--black)', color:'var(--white)', border:'none', padding:'12px 28px', fontSize:12, letterSpacing:'0.12em', cursor:'pointer', fontFamily:'var(--font-body)' }}>前往會員專區</button>
          </div>
        ) : blocked === 'pending' ? (
          <div style={{ border:'1px solid var(--accent)', background:'var(--accent-tint)', padding:'28px' }}>
            <h2 style={{ fontFamily:'var(--font-display)', fontSize:22, fontWeight:300, marginBottom:10 }}>申請審核中</h2>
            <p style={{ fontSize:14, lineHeight:1.8, marginBottom:20, color:'var(--dark)' }}>我們正在審核您的美容師會員申請，通過後將自動開通專業價與院線商品購買資格。</p>
            <button type="button" onClick={() => setPage('account')} style={{ background:'var(--black)', color:'var(--white)', border:'none', padding:'12px 28px', fontSize:12, letterSpacing:'0.12em', cursor:'pointer', fontFamily:'var(--font-body)' }}>前往會員專區</button>
          </div>
        ) : submitted ? (
          <div style={{ border:'1px solid #b7ddb7', background:'#f0faf0', padding:'28px', color:'#2d6a2d' }}>
            <h2 style={{ fontFamily:'var(--font-display)', fontSize:24, fontWeight:300, color:'#1f5f1f', marginBottom:10 }}>申請資料已送出</h2>
            <p style={{ fontSize:14, lineHeight:1.8, marginBottom:20 }}>我們已收到您的專業會員申請資料，審核通過後將開通美容師會員功能。</p>
            <button type="button" onClick={() => setPage('account')} style={{ background:'var(--black)', color:'var(--white)', border:'none', padding:'12px 28px', fontSize:12, letterSpacing:'0.12em', cursor:'pointer', fontFamily:'var(--font-body)' }}>前往會員專區</button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} style={{ display:'flex', flexDirection:'column', gap:28 }}>

            <div>
              <label style={labelStyle}>① 皮膚管理院 / 工作室名稱</label>
              <input type="text" value={form.studioName} onChange={field('studioName')} required
                onFocus={e=>e.target.style.borderBottomColor='var(--dark)'}
                onBlur={e=>e.target.style.borderBottomColor='var(--light)'}
                style={inputStyle} />
            </div>

            <div style={twoCol}>
              <div>
                <label style={labelStyle}>② 聯絡人姓名</label>
                <input type="text" value={form.contactName} onChange={field('contactName')} required
                  onFocus={e=>e.target.style.borderBottomColor='var(--dark)'}
                  onBlur={e=>e.target.style.borderBottomColor='var(--light)'}
                  style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>③ 聯絡電話</label>
                <input type="tel" value={form.phone} onChange={field('phone')} required placeholder="09xx-xxx-xxx"
                  onFocus={e=>e.target.style.borderBottomColor='var(--dark)'}
                  onBlur={e=>e.target.style.borderBottomColor='var(--light)'}
                  style={inputStyle} />
              </div>
            </div>

            <div>
              <label style={labelStyle}>④ 收件地址</label>
              <input type="text" value={form.address} onChange={field('address')} required
                onFocus={e=>e.target.style.borderBottomColor='var(--dark)'}
                onBlur={e=>e.target.style.borderBottomColor='var(--light)'}
                style={inputStyle} />
            </div>

            <div>
              <label style={labelStyle}>⑤ 店家社群帳號 IG 或 Facebook（任一即可）</label>
              <input type="text" value={form.socialMedia} onChange={field('socialMedia')} required placeholder="@帳號名稱 或 https://..."
                onFocus={e=>e.target.style.borderBottomColor='var(--dark)'}
                onBlur={e=>e.target.style.borderBottomColor='var(--light)'}
                style={inputStyle} />
            </div>

            <div style={twoCol}>
              <div>
                <label style={labelStyle}>⑥ 公司抬頭（選填）</label>
                <input type="text" aria-label="公司抬頭（選填）" value={form.invoiceCompanyName} onChange={field('invoiceCompanyName')} maxLength={120}
                  onFocus={e=>e.target.style.borderBottomColor='var(--dark)'}
                  onBlur={e=>e.target.style.borderBottomColor='var(--light)'}
                  style={inputStyle} />
              </div>
              <div>
                <label style={labelStyle}>⑦ 統一編號（選填）</label>
                <input type="text" aria-label="統一編號（選填）" inputMode="numeric" value={form.invoiceTaxId} maxLength={8}
                  onChange={e => setForm(prev => ({ ...prev, invoiceTaxId:e.target.value.replace(/\D/g, '').slice(0, 8) }))}
                  onFocus={e=>e.target.style.borderBottomColor='var(--dark)'}
                  onBlur={e=>e.target.style.borderBottomColor='var(--light)'}
                  style={inputStyle} />
              </div>
            </div>

            <div>
              <label style={labelStyle}>⑧ 美容相關證書（請填寫證書名稱或描述）</label>
              <textarea value={form.certificate} onChange={field('certificate')} required rows="3"
                placeholder="例：美容丙級技術士證照、美容師執照..."
                onFocus={e=>e.target.style.borderColor='var(--dark)'}
                onBlur={e=>e.target.style.borderColor='var(--light)'}
                style={{ ...inputStyle, resize:'vertical', border:'1px solid var(--light)', padding:'12px', lineHeight:1.7, borderBottom:'1px solid var(--light)' }} />
            </div>

            <div>
              <label style={labelStyle}>⑨ 證照圖片（選填，最多 {PROFESSIONAL_CERTIFICATE_MAX_FILES} 張）</label>
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                multiple
                onChange={selectCertificateFiles}
                aria-describedby="certificate-image-help"
                style={{ ...inputStyle, padding:'12px 0', cursor:'pointer' }}
              />
              <p id="certificate-image-help" style={{ marginTop:8, color:'var(--mid)', fontSize:11, lineHeight:1.6 }}>
                支援 JPG、PNG、WebP，單張不超過 5 MB。
              </p>
              {certificateFiles.length > 0 && (
                <div style={{ display:'grid', gap:8, marginTop:12 }}>
                  {certificateFiles.map((file, index) => (
                    <CertificateFilePreview
                      key={`${file.name}-${file.size}-${file.lastModified}-${file.type}`}
                      file={file}
                      index={index}
                      onRemove={() => setCertificateFiles(files => files.filter((_, fileIndex) => fileIndex !== index))}
                    />
                  ))}
                </div>
              )}
            </div>

            {submitError && <p style={{ fontSize:13, color:'#c0392b', marginTop:4 }}>{submitError}</p>}
            <div style={{ display:'flex', gap:12, flexWrap:'wrap', paddingTop:8 }}>
              <button type="submit" disabled={submitting} style={{ background:'var(--black)', color:'var(--white)', border:'none', padding:'15px 40px', fontSize:12, letterSpacing:'0.18em', cursor:submitting?'not-allowed':'pointer', fontFamily:'var(--font-body)', fontWeight:500, opacity:submitting?0.6:1 }}>{submitting ? '送出中…' : '送出申請'}</button>
              <button type="button" onClick={() => setPage('login')} style={{ background:'none', color:'var(--dark)', border:'1px solid var(--light)', padding:'15px 32px', fontSize:12, letterSpacing:'0.12em', cursor:'pointer', fontFamily:'var(--font-body)' }}>返回會員登入</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

// ─── APP ──────────────────────────────────────────────────────────────────────
