import { useEffect, useRef, useState } from 'react';
import { LINE_LOGIN_ENABLED } from '../config/runtime.js';
import { getSession } from '../services/auth.js';

const MESSAGES = {
  bound: 'LINE 已綁定。',
  cancelled: '已取消 LINE 授權，可隨時重新綁定。',
  changed: '綁定狀態已變更，請重新整理後再確認。',
  conflict: '目前的會員帳號已綁定其他 LINE。如需協助，請聯繫客服。',
  line_in_use: '這個 LINE 已綁定其他會員帳號',
  expired: '這次 LINE 綁定未完成。若 LINE 會回到 Safari，請從 Safari 的會員中心重新綁定。綁定前請核對會員 Email，若登入了其他帳號，請先登出並用原本的 Email 登入。',
  session: '這次 LINE 綁定未完成，請重新登入。先在會員資料核對 Email，登出後用要綁定的 Email 帳號登入，再回會員中心點「綁定 LINE」。',
  unavailable: '暫時無法綁定 LINE，請稍後再試。',
};

async function requestBinding(action, userId, returnPath) {
  const { data } = await getSession();
  if (data?.session?.user?.id !== userId || !data.session.access_token) throw new Error('session');
  const response = await fetch('/api/line-bind', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
    body: JSON.stringify({ action, returnPath }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function readReturn() {
  const url = new URL(window.location.href);
  const outcome = url.searchParams.get('lineBinding');
  return outcome === 'pending' || Object.hasOwn(MESSAGES, outcome)
    ? { outcome, path: url.pathname } : null;
}

export default function useLineBinding({ user, authReady, refreshUser }) {
  const [returned] = useState(readReturn);
  const [feedback, setFeedback] = useState(null);
  const [busy, setBusy] = useState(false);
  const startInFlight = useRef(false);
  const handledReturn = useRef(false);
  const userId = user?.uid;
  const currentUser = useRef(userId);
  currentUser.current = userId;

  useEffect(() => {
    if (!LINE_LOGIN_ENABLED || !authReady || !returned || handledReturn.current) return;
    if (window.location.pathname !== returned.path) return;
    handledReturn.current = true;
    const mark = outcome => {
      const url = new URL(window.location.href);
      if (url.pathname === returned.path && url.searchParams.has('lineBinding')) {
        url.searchParams.delete('lineBinding');
        window.history.replaceState(window.history.state, '', url);
      }
      if (currentUser.current === userId) setFeedback({ userId, path: returned.path, outcome });
    };
    if (returned.outcome !== 'pending' || !userId) {
      mark(userId ? returned.outcome : 'session');
      return;
    }
    setBusy(true);
    requestBinding('finish', userId)
      .then(result => {
        if (result.bound !== true) throw new Error('unavailable');
        mark('bound');
        if (currentUser.current === userId) void Promise.resolve(refreshUser()).catch(() => {});
      })
      .catch(error => mark(error.message))
      .finally(() => setBusy(false));
  }, [authReady, refreshUser, returned, userId]);

  async function start(returnPath = window.location.pathname + window.location.search) {
    if (!LINE_LOGIN_ENABLED || !userId || user?.lineBound || startInFlight.current || busy) return;
    const path = window.location.pathname;
    startInFlight.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const { authorizeUrl } = await requestBinding('start', userId, returnPath);
      const target = new URL(authorizeUrl);
      if (target.origin !== 'https://access.line.me' || target.pathname !== '/oauth2/v2.1/authorize') {
        throw new Error('unavailable');
      }
      if (currentUser.current !== userId || window.location.pathname !== path) throw new Error('session');
      window.location.assign(target.href);
    } catch (error) {
      if (currentUser.current === userId) setFeedback({ userId, path, outcome: error.message });
    } finally {
      setBusy(false);
      startInFlight.current = false;
    }
  }

  const activeFeedback = feedback?.userId === userId && feedback?.path === window.location.pathname ? feedback : null;
  return {
    enabled: LINE_LOGIN_ENABLED && Boolean(userId),
    bound: Boolean(user?.lineBound || (feedback?.userId === userId && feedback?.outcome === 'bound')),
    returned: returned?.path === window.location.pathname,
    busy,
    lineInUse: activeFeedback?.outcome === 'line_in_use',
    accountDetailsHref: activeFeedback?.outcome === 'session'
      ? (activeFeedback.path === '/account' ? '#member-profile' : '/account')
      : null,
    error: Boolean(activeFeedback && !['bound', 'cancelled'].includes(activeFeedback.outcome)),
    message: activeFeedback ? MESSAGES[activeFeedback.outcome] || MESSAGES.unavailable : '',
    start,
  };
}
