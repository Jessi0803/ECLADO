import React, { useEffect, useState } from 'react';
import AuthForms from '../components/auth/AuthForms.jsx';
import BackHomeButton from '../components/auth/BackHomeButton.jsx';
import {
  consumePostLoginPage,
  COURSE_LINE_RETURN_KEY,
  loginReturnPath,
  LINE_LOGIN_PENDING_KEY,
  LOGIN_NOTICE_KEY,
  SESSION_EXPIRED_NOTICE,
} from '../app/authSession.js';
import {
  upsertConsumerProfile,
} from '../services/profiles.js';
import {
  cleanAuthCallbackFromUrl,
  getAuthCallbackErrorMessage,
  getAuthRedirectUrl,
  getLineLoginErrorMessage,
  getPasswordResetRedirectUrl,
  hasAuthCallbackInUrl,
  isEmailVerificationCallback,
  requestPasswordReset,
  sbError,
  signInWithPassword,
  signUp,
} from '../services/auth.js';
import { LINE_LOGIN_ENABLED, LINE_LOGIN_URL } from '../config/runtime.js';

export default function LoginPage({ setPage, sessionExpired }) {
  const returnPath = loginReturnPath(new URLSearchParams(window.location.search).get('next'));
  const [view, setView]         = useState('login'); // 'login' | 'register' | 'forgot'
  const [email, setEmail]       = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm]   = useState('');
  const [name, setName]         = useState('');
  const [phone, setPhone]       = useState('');
  const [loading, setLoading]   = useState(false);
  const [error, setError]       = useState('');
  const [success, setSuccess]   = useState('');
  const [notice, setNotice]     = useState('');

  function reset() { setError(''); setSuccess(''); setNotice(''); }

  useEffect(() => {
    const lineError = getLineLoginErrorMessage();
    if (lineError) {
      setView('login');
      setError(lineError);
      cleanAuthCallbackFromUrl('/login');
      return;
    }
    const notice = sessionStorage.getItem('eclado_auth_notice');
    if (notice === 'email_verified') {
      sessionStorage.removeItem('eclado_auth_notice');
      setView('login');
      setSuccess('✓ Email 已驗證成功，請使用您的帳號密碼登入。');
    } else if (notice?.startsWith('error:')) {
      sessionStorage.removeItem('eclado_auth_notice');
      setView('login');
      setError(notice.slice(6));
    }
    const loginNotice = sessionStorage.getItem(LOGIN_NOTICE_KEY);
    if (loginNotice) {
      sessionStorage.removeItem(LOGIN_NOTICE_KEY);
      setView('login');
      setNotice(loginNotice);
    }
  }, []);

  // ── 登入 ──
  async function handleSignIn(e) {
    e.preventDefault(); reset(); setLoading(true);
    try {
      const { error } = await signInWithPassword({ email, password });
      if (error) { setError(sbError(error.message)); return; }
      const nextPage = consumePostLoginPage();
      if (returnPath) window.location.replace(returnPath);
      else setPage(nextPage);
    } catch(err) { setError('目前無法連線，請確認網路後再試一次。'); }
    finally { setLoading(false); }
  }

  // ── 註冊 ──
  async function handleRegister(e) {
    e.preventDefault(); reset();
    if (password !== confirm) { setError('兩次輸入的密碼不同，請重新確認。'); return; }
    setLoading(true);
    try {
      const normalizedEmail = email.trim().toLowerCase();
      const { data, error } = await signUp({
        email: normalizedEmail, password,
        options: {
          data: { name, phone, role: 'consumer' },
          emailRedirectTo: getAuthRedirectUrl(),
        }
      });
      if (error) { setError(sbError(error.message)); return; }
      if (data?.session && data?.user?.id) {
        await upsertConsumerProfile({
          id: data.user.id,
          email: normalizedEmail, name, phone,
        });
      }
      if (data?.session) {
        setSuccess('✓ 會員已建立完成，請直接登入。');
      } else {
        setSuccess('✓ 驗證信已發送！請查收 ' + normalizedEmail + ' 並點擊驗證連結後再登入。若未收到，請檢查垃圾郵件或稍後再試一次。');
      }
      setView('login');
    } catch(err) { setError('目前無法連線，請確認網路後再試一次。'); }
    finally { setLoading(false); }
  }

  // ── 忘記密碼 ──
  async function handleForgot(e) {
    e.preventDefault(); reset(); setLoading(true);
    try {
      const { error } = await requestPasswordReset(
        email,
        getPasswordResetRedirectUrl(),
      );
      if (error) { setError(sbError(error.message)); return; }
      setSuccess('✓ 密碼重設信已發送至 ' + email + '，請查收信箱。');
    } catch(err) { setError('目前無法連線，請確認網路後再試一次。'); }
    finally { setLoading(false); }
  }

  function signInWithLine() {
    if (returnPath) sessionStorage.setItem(COURSE_LINE_RETURN_KEY, returnPath);
    else sessionStorage.removeItem(COURSE_LINE_RETURN_KEY);
    sessionStorage.setItem(LINE_LOGIN_PENDING_KEY, '1');
    window.location.href = LINE_LOGIN_URL;
  }

  return (
    <div className="auth-page">
      {/* Left visual */}
      <div className="login-visual" style={{ flex:1, display:'flex', flexDirection:'column', justifyContent:'center', alignItems:'center', background:'var(--black)', padding:60, position:'relative', overflow:'hidden' }}>
        <img src="/assets/images/auth-coast.jpg" alt="" style={{ position:'absolute', top:0, left:0, width:'100%', height:'100%', objectFit:'cover', opacity:0.55 }} />
        <div style={{ position:'relative', zIndex:1, textAlign:'center' }}>
          <img src="/assets/images/ECLADO LOGO with CI_WHITE.png" alt="ECLADO Laboratory" style={{ width:190, height:'auto', display:'block', margin:'0 auto 8px' }} />
          <p style={{ fontFamily:'var(--font-display)', fontSize:30, fontWeight:500, color:'var(--white)', lineHeight:1.4, marginTop:40, marginBottom:20 }}>Professional<br />Skincare.</p>
          <p style={{ fontSize:13, color:'rgba(255,255,255,0.4)', lineHeight:1.9 }}>登入後享有完整購物體驗</p>
        </div>
      </div>

      {/* Right form */}
      <div style={{ width:'100%', height:'100%', maxWidth:480, display:'flex', flexDirection:'column', justifyContent:'safe center', padding:'60px 32px', background:'var(--white)', overflowY:'auto' }}>
        <BackHomeButton
          setPage={setPage}
          label={view === 'forgot' ? '← 返回登入' : '← 返回首頁'}
          onClick={view === 'forgot' ? () => { setView('login'); reset(); } : undefined}
        />

        <div style={{ marginBottom:28 }}>
          <img src="/assets/images/ECLADO LOGO with CI_WHITE.png" alt="ECLADO Laboratory" style={{ width:150, height:'auto', display:'block', filter:'brightness(0)', marginBottom:6 }} />
        </div>

        {/* Tabs — 登入 / 註冊 (hidden on forgot view) */}
        {view !== 'forgot' && (
          <div style={{ display:'flex', marginBottom:32, borderBottom:'1px solid var(--light)' }}>
            <button onClick={() => { setView('login'); reset(); }} style={{ background:'none', border:'none', cursor:'pointer', fontFamily:'var(--font-body)', fontSize:14, padding:'11px 0', marginRight:28, color: view==='login' ? 'var(--black)' : 'var(--dark)', borderBottom: view==='login' ? '1px solid var(--black)' : '1px solid transparent', letterSpacing:'0.04em', fontWeight: view==='login' ? 500 : 300 }}>登入</button>
            <button onClick={() => { setView('register'); reset(); }} style={{ background:'none', border:'none', cursor:'pointer', fontFamily:'var(--font-body)', fontSize:14, padding:'11px 0', marginRight:28, color: view==='register' ? 'var(--black)' : 'var(--dark)', borderBottom: view==='register' ? '1px solid var(--black)' : '1px solid transparent', letterSpacing:'0.04em', fontWeight: view==='register' ? 500 : 300 }}>註冊</button>
          </div>
        )}

        {/* 忘記密碼 header */}
        {view === 'forgot' && (
          <div style={{ marginBottom:28 }}>
            <h2 style={{ fontFamily:'var(--font-display)', fontSize:22, fontWeight:300, color:'var(--black)' }}>忘記密碼</h2>
            <p style={{ fontSize:13, color:'var(--dark)', marginTop:8, lineHeight:1.7 }}>輸入您的 Email，我們將發送密碼重設連結。</p>
          </div>
        )}

        {/* 成功訊息 */}
        {success && (
          <div style={{ background:'#f0faf0', border:'1px solid #b7ddb7', padding:'14px 16px', marginBottom:20, fontSize:13, color:'#2d6a2d', lineHeight:1.7 }}>{success}</div>
        )}

        {/* 提醒訊息 */}
        {(notice || (sessionExpired && view === 'login')) && (
          <div role="status" style={{ background:'#fffbf0', border:'1px solid #e8d9b0', padding:'14px 16px', marginBottom:20, fontSize:13, color:'#5a4a1e', lineHeight:1.7 }}>{notice || SESSION_EXPIRED_NOTICE}</div>
        )}

        {/* 錯誤訊息 */}
        {error && (
          <div style={{ background:'#fff5f5', border:'1px solid #f5c0c0', padding:'14px 16px', marginBottom:20, fontSize:13, color:'#c0392b', lineHeight:1.7 }}>{error}</div>
        )}

        <AuthForms
          confirm={confirm}
          email={email}
          loading={loading}
          name={name}
          onConfirmChange={event => setConfirm(event.target.value)}
          onEmailChange={event => setEmail(event.target.value)}
          onForgot={handleForgot}
          onForgotView={() => { setView('forgot'); reset(); }}
          onLineSignIn={LINE_LOGIN_ENABLED ? signInWithLine : null}
          onNameChange={event => setName(event.target.value)}
          onPasswordChange={event => setPassword(event.target.value)}
          onPhoneChange={event => setPhone(event.target.value)}
          onRegister={handleRegister}
          onSignIn={handleSignIn}
          password={password}
          phone={phone}
          view={view}
        />
        {view !== 'forgot' && (
          <button type="button" onClick={() => setPage('order-lookup')} style={{ display:'block', margin:'24px auto 0', background:'none', border:'none', color:'var(--dark)', fontFamily:'var(--font-body)', fontSize:12, textDecoration:'underline', textUnderlineOffset:3, cursor:'pointer' }}>
            訪客訂單查詢
          </button>
        )}
      </div>
    </div>
  );
}
