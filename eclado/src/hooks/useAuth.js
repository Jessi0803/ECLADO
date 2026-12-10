import { useCallback, useEffect, useRef, useState } from 'react';
import {
  LINE_LOGIN_PENDING_KEY,
  COURSE_LINE_RETURN_KEY,
  loginReturnPath,
  courseActivationReturnPath,
  consumeCheckoutLoginRedirectPage,
} from '../app/authSession.js';
import { PAGE_PATHS } from '../app/routes.js';
import {
  cleanAuthCallbackFromUrl,
  getAuthCallbackErrorMessage,
  getSession,
  getCoursePasswordSetupRequired,
  hasAuthCallbackInUrl,
  isEmailVerificationCallback,
  isPasswordRecoveryUrl,
  onAuthStateChange,
  sbError,
  signOut,
} from '../services/auth.js';
import {
  fetchMemberProfile,
  hasProfessionalApplication,
} from '../services/membership.js';
import { getMyDistributorContract } from '../services/distributorContracts.js';

export default function useAuth(setPageState) {
  const [user, setUser] = useState(null);
  const profileLoadSequence = useRef(0);
  const profileLoading = useRef(false);
  const resolvedProfileUserId = useRef(null);
  const [authReady, setAuthReady] = useState(false);
  const [showProBanner, setShowProBanner] = useState(false);

  const loadUser = useCallback(async supabaseUser => {
    const sequence = ++profileLoadSequence.current;
    profileLoading.current = true;
    // Keep the current screen mounted during same-member background refreshes.
    if (resolvedProfileUserId.current !== supabaseUser.id) setAuthReady(false);
    const { data } = await fetchMemberProfile(supabaseUser.id);
    if (sequence !== profileLoadSequence.current) return;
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
        if (!hasApplication) setShowProBanner(true);
      }
    }
  }, []);

  const refreshUser = useCallback(async () => {
    const { data: { session } } = await getSession();
    if (session?.user) await loadUser(session.user);
  }, [loadUser]);

  useEffect(() => {
    let cancelled = false;
    const startedAsLineLoginCallback = window.location.pathname === '/line-callback'
      || sessionStorage.getItem(LINE_LOGIN_PENDING_KEY) === '1';
    let lineLoginRedirectDone = false;
    let lineLoginNextPage = null;

    function getLineLoginNextPage() {
      if (!lineLoginNextPage) {
        lineLoginNextPage = consumeCheckoutLoginRedirectPage();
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
        ? { page: 'checkout', checkoutPaymentOrderNo: '' } : undefined);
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

        const { data: { session }, error } = await getSession();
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

    getSession().then(({ data: { session } }) => {
      if (cancelled || hasAuthCallbackInUrl()) return;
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
      else if (event === 'SIGNED_OUT') {
        profileLoadSequence.current++;
        profileLoading.current = false;
        resolvedProfileUserId.current = null;
        setUser(null);
      }
      if (!hasAuthCallbackInUrl() && !profileLoading.current) setAuthReady(true);
    });

    return () => {
      cancelled = true;
      subscription.unsubscribe();
    };
  }, [loadUser, setPageState]);

  useEffect(() => {
    const refresh = () => { refreshUser().catch(() => {}); };
    const visible = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', visible);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [refreshUser]);

  const handleSignOut = useCallback(() => {
    profileLoadSequence.current++;
    profileLoading.current = false;
    resolvedProfileUserId.current = null;
    signOut();
    setUser(null);
  }, []);

  return {
    authReady,
    handleSignOut,
    refreshUser,
    setShowProBanner,
    showProBanner,
    user,
  };
}
