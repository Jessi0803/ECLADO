const taipeiInput = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const courseTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23',
});

export function toTaipeiInput(value) {
  return value ? taipeiInput.format(new Date(value)).replace(' ', 'T') : '';
}

export function formatCourseTime(course) {
  return courseTime.formatRange(new Date(course.starts_at), new Date(course.ends_at));
}

export function formatCourseDuration(course) {
  const minutes = Math.round((Date.parse(course.ends_at) - Date.parse(course.starts_at)) / 60_000);
  if (!Number.isFinite(minutes) || minutes <= 0) return '';

  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return ['約', hours && `${hours} 小時`, remainder && `${remainder} 分鐘`].filter(Boolean).join(' ');
}

export function formatCoursePrice(value) {
  return `NT$ ${Number(value).toLocaleString('zh-TW')}`;
}

const COURSE_PARTICIPANT_LABELS = {
  pro_self: '美容師本人', instructor_self: '師資本人', delegated: '師資代報', invited_self: '邀請報名',
};

export function courseParticipantLabel(item, payerRole = item.payer_role) {
  if (payerRole === 'distributor' && item.kind === 'instructor_self') return '經銷商本人';
  if (payerRole === 'distributor' && item.kind === 'delegated') return '經銷商代報';
  return COURSE_PARTICIPANT_LABELS[item.kind];
}

export function canDelegateCourseRegistration(role) {
  return role === 'instructor' || role === 'distributor';
}

export function canRegisterForCourses(role) {
  return role === 'pro' || canDelegateCourseRegistration(role);
}

export const COURSE_REGISTRATION_LABELS = {
  pending: '已報名', active: '已報名', cancelled: '已取消', expired: '付款已逾期',
};

export const COURSE_PAYMENT_LABELS = {
  free: '免費報名', pending: '待付款', paid: '已付款', expired: '付款已逾期', failed: '未建立付款單', review: '收款待人工確認', hold: '付款暫停，請聯繫客服', cancelled: '付款已取消',
};

export function courseRegistrationPaymentLabel(item, paidMethodLabel) {
  if (item.full_discount) return '全額折抵';
  if (item.kind === 'instructor_self') return item.payer_role === 'distributor' ? '經銷商免費報名' : '師資免費報名';
  if (item.benefit_free) return '師資權益免費報名';
  if (item.payment_status === 'paid' && paidMethodLabel) return `${paidMethodLabel}${COURSE_PAYMENT_LABELS.paid}`;
  return COURSE_PAYMENT_LABELS[item.payment_status];
}


export function isCourseRegistrationOpen(course, now = Date.now()) {
  return Boolean(course && Date.parse(course.starts_at) > now
    && (!course.registration_opens_at || Date.parse(course.registration_opens_at) <= now));
}

export function courseRegistrationNotice(course, now = Date.now()) {
  if (!course?.registration_opens_at || Date.parse(course.registration_opens_at) <= now) return '';
  return `預計於 ${taipeiInput.format(new Date(course.registration_opens_at)).replaceAll('-', '/')} 開放報名（台北時間）`;
}

export function getCoursePaymentDeadline(course) {
  return Date.parse(course?.starts_at) - 30 * 60_000;
}
