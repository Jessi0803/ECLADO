import { courseIdFromPath, eventProductSlugFromPath } from './routes.js';

export const COURSE_LINE_RETURN_KEY = 'eclado_course_line_return';
export const SHOPPING_CREDIT_ACCOUNT_PATH = '/account#shopping-credit';

export function courseRegistrationReturnPath(path) {
  if (typeof path === 'string' && /^\/course-invitation\?invite=[a-f0-9]{32}$/.test(path)) return path;
  const courseId = courseIdFromPath(path);
  return courseId && path.endsWith('/register') ? `/courses/${courseId}/register` : null;
}

export function loginReturnPath(path) {
  const coursePath = courseRegistrationReturnPath(path);
  if (coursePath) return coursePath;
  if (path === SHOPPING_CREDIT_ACCOUNT_PATH) return path;
  if (path === '/shop/member' || path === '/shop/member/') return '/shop/member';
  if (path === '/events/limited' || path === '/events/limited/') return '/events/limited';
  const slug = eventProductSlugFromPath(path);
  return /^[a-z0-9\u3400-\u9fff-]+$/.test(slug) ? `/events/limited/${encodeURIComponent(slug)}` : null;
}

export const POST_LOGIN_PAGE_KEY = 'eclado_post_login';
export const LOGIN_NOTICE_KEY = 'eclado_login_notice';
export const CHECKOUT_LOGIN_REDIRECT_KEY = 'eclado_checkout_login_redirect';
export const LINE_LOGIN_PENDING_KEY = 'eclado_line_login_pending';
export const PROFESSIONAL_LOGIN_NOTICE = '請先登入／註冊後再申請美容師會員。';
export const SESSION_EXPIRED_NOTICE = '登入狀態已失效，請重新登入。';
export const PROFESSIONAL_DRAFT_RETURN = 'professional-application-draft';

export function consumePostLoginPage() {
  const hasProfessionalDraft = sessionStorage.getItem(POST_LOGIN_PAGE_KEY) === PROFESSIONAL_DRAFT_RETURN;
  if (hasProfessionalDraft) sessionStorage.removeItem(POST_LOGIN_PAGE_KEY);
  const requested = sessionStorage.getItem(CHECKOUT_LOGIN_REDIRECT_KEY);
  sessionStorage.removeItem(CHECKOUT_LOGIN_REDIRECT_KEY);
  if (['checkout', 'cart'].includes(requested)) return requested;
  return hasProfessionalDraft ? 'professional-apply' : 'home';
}

export function courseActivationReturnPath(search) {
  const id=new URLSearchParams(search).get('course_activation');
  return /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id||'') ? `/courses/${id}/register` : null;
}
