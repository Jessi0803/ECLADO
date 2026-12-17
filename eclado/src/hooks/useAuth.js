import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LINE_LOGIN_PENDING_KEY,
  COURSE_LINE_RETURN_KEY,
  loginReturnPath,
  courseActivationReturnPath,
  consumePostLoginPage,
} from '../app/authSession.js';
import { PAGE_PATHS } from '../app/routes.js';
import {
  cleanAuthCallbackFromUrl,
  getAuthCallbackErrorMessage,
  getSession,
  getCoursePasswordSetupRequired,
  hasAuthCallbackInUrl,
  isEmailVerificationCallback,
  isMissingAuthSession,
  isPasswordRecoveryUrl,
  onAuthStateChange,
  retryAuthRead,
  sbError,
  signOut,
} from '../services/auth.js';
import {
  fetchMemberProfile,
  hasProfessionalApplication,
} from '../services/membership.js';
import { getMyDistributorContract } from '../services/distributorContracts.js';

export default function useAuth(setPageState, pathname) {
  const [user, setUser] = useState(null);
  const profileLoadSequence = useRef(0);
  const profileLoading = useRef(false);
  const resolvedProfileUserId = useRef(null);
  const sessionUserId = useRef(null);
  const refreshRequest = useRef(null);
  const profileNeedsRetry = useRef(false);
  const previousPath = useRef(pathname);
  const [authReady, setAuthReady] = useState(false);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [showProBanner, setShowProBanner] = useState(false);

  const clearUser = useCallback(({ expired = false } = {}) => {
    if (sessionUserId.current) setSessionExpired(expired);
    sessionUserId.current = null;
    profileLoadSequence.current++;
    profileLoading.current = false;
    profileNeedsRetry.current = false;
    resolvedProfileUserId.current = null;
    setUser(null);
    setShowProBanner(false);
    setAuthReady(true);
  }, []);

  const onSessionMissing = useCallback(expectedUserId => {
    if (sessionUserId.current === expectedUserId) clearUser({ expired: true });
  }, [clearUser]);

  const loadUser = useCallback(async supabaseUser => {
    const sequence = ++profileLoadSequence.current;
    sessionUserId.current = supabaseUser.id;
    profileLoading.current = true;
    // Keep the current screen mounted during same-member background refreshes.
    if (resolvedProfileUserId.current !== supabaseUser.id) {
      setAuthReady(false);
      setUser(null);
      setShowProBanner(false);
    }
    const profile = await retryAuthRead(() => fetchMemberProfile(supabaseUser.id));
    if (sequence !== profileLoadSequence.current) return;
    if (profile.error && profile.error.code !== 'PGRST116') {
      profileLoading.current = false;
      profileNeedsRetry.current = true;
      return;
    }
    const { data } = profile;
    const displayName = data?.name
      || supabaseUser.user_metadata?.full_name
      || supabaseUser.user_metadata?.name
      || supabaseUser.email?.split('@')[0]
      || 'LINE 用戶';
    const role = data?.role || 'consumer';

    setUser(previous => ({
      distributorContract: role === 'distributor' && previous?.uid === supabaseUser.id ? previous.distributorContract : null,
      name: displayName,
      email: supabaseUser.email || '',
      role,
      isPro: role === 'pro',
      uid: supabaseUser.id,
      lineBound: Boolean(data?.line_user_id?.trim()),
      studioName: data?.studio_name || '',
      studioContactName: data?.studio_contact_name || '',
      studioPhone: data?.studio_phone || '',
      studioAddress: data?.studio_address || '',
      defaultInvoiceCompanyName: data?.default_invoice_company_name || '',
      defaultInvoiceTaxId: data?.default_invoice_tax_id || '',
    }));
    // Reconcile stored products only after this session's member role is known.
    resolvedProfileUserId.current = supabaseUser.id;
    profileLoading.current = false;
    profileNeedsRetry.current = false;
    setSessionExpired(false);
    setAuthReady(true);

    if (role === 'distributor') {
      const { data: contract, error } = await getMyDistributorContract();
      if (!error && sequence === profileLoadSequence.current) {
        setUser(previous => previous?.uid === supabaseUser.id && previous.role === 'distributor'
          ? { ...previous, distributorContract: contract } : previous);
      }
    }

    if (role === 'consumer') {
      const seenKey = `eclado_pro_banner_${supabaseUser.id}`;
      if (!localStorage.getItem(seenKey)) {
        const hasApplication = await hasProfessionalApplication(supabaseUser.id);
        if (!hasApplication && sequence === profileLoadSequence.current) setShowProBanner(true);
      }
    }
  }, []);

  const checkSession = useCallback((refreshProfile = false) => {
    const sequence = profileLoadSequence.current;
    if (!refreshRequest.current) {
      refreshRequest.current = retryAuthRead(getSession).finally(() => { refreshRequest.current = null; });
    }
    return refreshRequest.current.then(({ data, error }) => {
      if (sequence !== profileLoadSequence.current) return;
      if (error && !isMissingAuthSession(error)) return;
      const currentUser = data?.session?.user;
      if (!currentUser || error) {
        clearUser({ expired: true });
        return;
      }
      const alreadyLoading = profileLoading.current && sessionUserId.current === currentUser.id;
      const needsProfile = refreshProfile || profileNeedsRetry.current || resolvedProfileUserId.current !== currentUser.id;
      if (!alreadyLoading && needsProfile) return loadUser(currentUser);
    });
  }, [clearUser, loadUser]);

  const refreshUser = useCallback(() => checkSession(true), [checkSession]);

  useEffect(() => {
    let cancelled = false;
    const startedAsLineLoginCallback = window.location.pathname === '/line-callback'
      || sessionStorage.getItem(LINE_LOGIN_PENDING_KEY) === '1';
    let lineLoginRedirectDone = false;
    let lineLoginNextPage = null;

    function getLineLoginNextPage() {
      if (!lineLoginNextPage) {
        lineLoginNextPage = consumePostLoginPage();
      }
      return lineLoginNextPage;
    }

    async function finishLineLoginRedirect(session) {
      if (lineLoginRedirectDone) return;
      lineLoginRedirectDone = true;
      if (session?.user) await loadUser(session.user);
      sessionStorage.removeItem(LINE_LOGIN_PENDING_KEY);
      const nextPage = getLineLoginNextPage();
      const returnPath = courseActivationReturnPath(window.location.search) || loginReturnPath(sessionStorage.getItem(COURSE_LINE_RETURN_KEY));
      sessionStorage.removeItem(COURSE_LINE_RETURN_KEY);
      // Older activation emails can still target /login. Trust server-owned account state,
      // rather than the email's route, before allowing a new guest past password setup.
      if (returnPath && session?.user?.app_metadata?.course_invitation_signup === true
          && courseActivationReturnPath(window.location.search)) {
        const {data: needsPassword, error} = await getCoursePasswordSetupRequired();
        if (error) {
          sessionStorage.setItem('eclado_auth_notice', 'error:暫時無法確認會員設定，請稍後重新開啟啟用信。');
          cleanAuthCallbackFromUrl('/login');
          setPageState('login');
          return;
        }
        if (needsPassword) {
          const id = new URLSearchParams(window.location.search).get('course_activation');
          cleanAuthCallbackFromUrl('/reset-password?course_activation=' + id);
          setPageState('reset-password');
          return;
        }
      }
      if (returnPath && session?.user) {
        window.location.replace(returnPath);
        return;
      }
      cleanAuthCallbackFromUrl(PAGE_PATHS[nextPage] || '/account', nextPage === 'checkout'
        ? { page: 'checkout', checkoutPaymentOrderNo: '' } : { page: nextPage });
      setPageState(nextPage);
    }

    async function finishAuthCallback() {
      if (!hasAuthCallbackInUrl()) return;
      try {
        const authError = getAuthCallbackErrorMessage();
        if (authError) {
          sessionStorage.removeItem(LINE_LOGIN_PENDING_KEY);
          sessionStorage.setItem('eclado_auth_notice', `error:${authError}`);
          cleanAuthCallbackFromUrl('/login');
          if (!cancelled) setPageState('login');
          return;
        }

        const { data, error } = await retryAuthRead(getSession);
        const session = data?.session;
        if (cancelled) return;
        if (error) {
          sessionStorage.removeItem(LINE_LOGIN_PENDING_KEY);
          sessionStorage.setItem('eclado_auth_notice', `error:${sbError(error.message)}`);
          cleanAuthCallbackFromUrl('/login');
          setPageState('login');
          return;
        }
        if (isPasswordRecoveryUrl()) {
          cleanAuthCallbackFromUrl('/reset-password' + (courseActivationReturnPath(window.location.search)
            ? '?course_activation=' + new URLSearchParams(window.location.search).get('course_activation') : ''));
          setPageState('reset-password');
          return;
        }

        const isLineLoginCallback = window.location.pathname === '/line-callback'
          || sessionStorage.getItem(LINE_LOGIN_PENDING_KEY) === '1'
          || startedAsLineLoginCallback;

        if (session?.user) {
          const activation = courseActivationReturnPath(window.location.search);
          if (activation) { await finishLineLoginRedirect(session); return; }
          if (isLineLoginCallback) {
            await finishLineLoginRedirect(session);
            return;
          }
          if (isEmailVerificationCallback()) {
            await loadUser(session.user);
            sessionStorage.setItem('eclado_auth_notice', 'email_verified');
            cleanAuthCallbackFromUrl('/login');
            setPageState('login');
            return;
          }
          await finishLineLoginRedirect(session);
        }
      } finally {
        if (!cancelled && !profileLoading.current) setAuthReady(true);
      }
    }

    finishAuthCallback();

    const initialSequence = profileLoadSequence.current;
    retryAuthRead(getSession).then(({ data, error }) => {
      if (cancelled || hasAuthCallbackInUrl()) return;
      if (initialSequence !== profileLoadSequence.current) return;
      if (error && !isMissingAuthSession(error)) return;
      const session = data?.session;
      const isPendingLineLogin = window.location.pathname === '/line-callback'
        || sessionStorage.getItem(LINE_LOGIN_PENDING_KEY) === '1'
        || startedAsLineLoginCallback;
      if (session?.user) {
        if (isPendingLineLogin) finishLineLoginRedirect(session);
        else loadUser(session.user);
      }
      if (!profileLoading.current) setAuthReady(true);
    });

    const { data: { subscription } } = onAuthStateChange(async (event, session) => {
      if (event === 'PASSWORD_RECOVERY' || isPasswordRecoveryUrl()) {
        cleanAuthCallbackFromUrl('/reset-password' + (courseActivationReturnPath(window.location.search)
            ? '?course_activation=' + new URLSearchParams(window.location.search).get('course_activation') : ''));
        setPageState('reset-password');
      } else if (event === 'SIGNED_IN' && courseActivationReturnPath(window.location.search)) {
        await finishLineLoginRedirect(session);
      } else if (
        event === 'SIGNED_IN'
        && (
          startedAsLineLoginCallback
          || window.location.pathname === '/line-callback'
          || sessionStorage.getItem(LINE_LOGIN_PENDING_KEY) === '1'
        )
      ) {
        await finishLineLoginRedirect(session);
      } else if (event === 'SIGNED_IN' && isEmailVerificationCallback()) {
        if (session?.user) await loadUser(session.user);
        sessionStorage.setItem('eclado_auth_notice', 'email_verified');
        cleanAuthCallbackFromUrl('/login');
        setPageState('login');
      } else if (event === 'SIGNED_IN' && hasAuthCallbackInUrl()) {
        await finishLineLoginRedirect(session);
      }

      if (session?.user) loadUser(session.user);
      else if (event === 'SIGNED_OUT') clearUser({ expired: true });
      if (event !== 'INITIAL_SESSION' && !hasAuthCallbackInUrl() && !profileLoading.current) setAuthReady(true);
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [clearUser, loadUser, setPageState]);

  useEffect(() => {
    const visible = () => document.visibilityState === 'visible' && !hasAuthCallbackInUrl();
    const refresh = () => { if (visible()) refreshUser().catch(() => {}); };
    const check = () => { if (visible()) checkSession().catch(() => {}); };
    const restore = event => { if (event.persisted) refresh(); };
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    window.addEventListener('pageshow', restore);
    document.addEventListener('visibilitychange', refresh);
    const timer = setInterval(check, 30_000);
    return () => {
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      window.removeEventListener('pageshow', restore);
      document.removeEventListener('visibilitychange', refresh);
      clearInterval(timer);
    };
  }, [checkSession, refreshUser]);

  useEffect(() => {
    if (previousPath.current === pathname) return;
    previousPath.current = pathname;
    if (!hasAuthCallbackInUrl()) checkSession().catch(() => {});
  }, [checkSession, pathname]);

  const handleSignOut = useCallback(() => {
    clearUser();
    setSessionExpired(false);
    signOut();
  }, [clearUser]);

  return {
    authReady,
    handleSignOut,
    onSessionMissing,
    refreshUser,
    sessionExpired,
    setShowProBanner,
    showProBanner,
    user,
  };
}
