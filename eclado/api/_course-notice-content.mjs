const classTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone: 'Asia/Taipei', dateStyle: 'medium', timeStyle: 'short', hourCycle: 'h23',
});

export const COURSE_NOTICE_BODY_LIMIT = 2300;
export const COURSE_NOTICE_IMAGE_LIMIT = 4;
export const COURSE_NOTICE_IMAGE_MAX_BYTES = 1_000_000;
export const COURSE_NOTICE_IMAGE_BUCKET = 'course-notice-images';

export function courseNoticeSubject(payload) {
  const type = payload.after_class === true ? '課後通知' : payload.automatic ? '課前提醒' : '課程通知';
  const title = courseNoticeBody({ ...payload, message: payload.title }).trim();
  return title || `ECLADO｜${type}｜${payload.name}`;
}

export function courseNoticeClassDetails(course) {
  const time = classTime.formatRange(new Date(course.starts_at), new Date(course.ends_at));
  return [`上課時間：${time}（台北時間）`, course.zoom_url && `Zoom 會議：${course.zoom_url}`].filter(Boolean);
}

export function courseNoticeBody(payload) {
  const message = payload.message || '';
  if (!payload.without_zoom) return message;
  return message
    .replace(/\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)*zoom\.(?:us|com)\/[^\s<>"'，。！？、；：）】「」]*/giu, '')
    .replace(/^[ \t]*Zoom[ \t]*(?:會議|連結)[：:][ \t]*(?:\r?\n|$)/gim, '')
    .trim();
}

export function courseNoticeMessage(payload) {
  const subject = courseNoticeSubject(payload);
  const addClassDetails = !payload.after_class && !payload.full_message && !payload.without_zoom;
  const details = addClassDetails ? courseNoticeClassDetails(payload) : [];
  const delegated = addClassDetails ? '請自行將上課資訊及 Zoom 連結轉知您代報名的參加者。' : '請將這則通知轉知您代報名的參加者。';
  const text = [subject, ...details,
    courseNoticeBody(payload), payload.delegated && delegated].filter(Boolean).join('\n\n');
  return { subject, text };
}
