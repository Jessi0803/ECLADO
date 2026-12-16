import { supabase } from './supabase.js';
import { optimizeCourseNoticeImageFile, optimizeProductImageFile } from '../utils/imageOptimization.js';
import { COURSE_UUID, isCourseSlug } from '../domain/courseUrls.js';
import { COURSE_NOTICE_IMAGE_BUCKET, COURSE_NOTICE_IMAGE_MAX_BYTES } from '../../api/_course-notice-content.mjs';

const images = supabase.storage.from('course-images');
const noticeImages = supabase.storage.from(COURSE_NOTICE_IMAGE_BUCKET);
export const COURSE_NOTICE_SOURCE_IMAGE_MB = 20;

async function courseRpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
}

export async function getPublishedCourses(key = null) {
  let id = key;
  if (key && !COURSE_UUID.test(key)) {
    if (!isCourseSlug(key)) return [];
    id = await courseRpc('resolve_course_slug', { p_slug: key });
    if (!id) return [];
  }
  return courseRpc('get_published_courses', { p_id: id });
}
export const getAdminCourses = () => courseRpc('get_admin_courses');
export const saveCourse = args => courseRpc('save_course_with_slug', args);

export async function downloadCourseImage(path) {
  const { data, error } = await images.download(path, {}, { cache: 'no-store' });
  if (error) throw error;
  return data;
}

export async function uploadCourseImage(file) {
  if (file.size > 20 * 1024 * 1024) throw new Error('請選擇 20 MB 以下的圖片');
  const { file: optimized } = await optimizeProductImageFile(file);
  if (optimized.size > 2 * 1024 * 1024) throw new Error('圖片壓縮後仍超過 2 MB，請改用較小的圖片');
  const extension = optimized.type === 'image/jpeg' ? 'jpg' : 'webp';
  const path = `${crypto.randomUUID()}.${extension}`;
  const { error } = await images.upload(path, optimized, { contentType: optimized.type, upsert: false });
  if (error) throw error;
  return path;
}

export const createCourseRegistration = args => courseRpc(args.p_coupon_code ? 'create_course_registration_with_coupon' : 'create_course_registration', args);
export const quoteCourseCoupon = args => courseRpc('quote_course_coupon', args);
export const getMyCourseStudents = id => courseRpc('get_my_course_students', { p_course_id: id });
export const getMyCourseOrders = id => courseRpc('get_my_course_orders', { p_course_id: id });
export const getAdminCourseRoster = id => courseRpc('get_admin_course_roster', { p_course_id: id });
export async function getAdminCourseGuestPaymentIssues(id = null) {
  const { data, error } = await supabase.rpc('get_admin_course_guest_payment_issues', { p_course_id: id });
  if (error?.code === 'PGRST202') return []; // Compatible while the optional draft feature is not installed.
  if (error) throw error;
  return data || [];
}
export const retryCourseGuestFulfillment = id => courseRpc('retry_course_guest_fulfillment', { p_id: id });
export const resolveCourseGuestPaymentIssue = (id, resolution) => courseRpc('resolve_course_guest_payment_issue', { p_id: id, p_resolution: resolution });
export const cancelCourseRegistration = (id, reason) => courseRpc('cancel_course_registration', {
  p_registration_id: id, p_reason: reason,
});
export const recordCourseAfterClassCase = (id, reason) => courseRpc('record_course_after_class_case', {
  p_registration_id: id, p_reason: reason,
});
export const resolveCourseManualCase = (id, resolution) => courseRpc('resolve_course_manual_case', {
  p_case_id: id, p_resolution: resolution,
});

export async function prepareCourseNoticeImage(file) {
  if (!['image/jpeg', 'image/png'].includes(file.type) || !file.size) throw new Error('請選擇有效的 JPG 或 PNG 圖片');
  if (file.size > COURSE_NOTICE_SOURCE_IMAGE_MB * 1_000_000) throw new Error(`單張原圖須在 ${COURSE_NOTICE_SOURCE_IMAGE_MB} MB 以內`);
  const { file: optimized } = await optimizeCourseNoticeImageFile(file, COURSE_NOTICE_IMAGE_MAX_BYTES);
  if (optimized.size > COURSE_NOTICE_IMAGE_MAX_BYTES) throw new Error('圖片壓縮後仍超過 1 MB，請改用較小的圖片');
  return { id: crypto.randomUUID(), file: optimized };
}

export async function queueCourseNotification(courseId, requestId, registrationIds, { title, message, afterClass, includeUnpaid, images = [] }) {
  const params = {
    p_course_id: courseId, p_request_id: requestId, p_registration_ids: registrationIds, p_message: message,
    p_title: title, p_include_unpaid: includeUnpaid,
  };
  if (!images.length) {
    return courseRpc('queue_manual_course_notification', { ...params, p_after_class: afterClass, p_full_message: true });
  }

  const { data, error: sessionError } = await supabase.auth.getSession();
  const userId = data.session?.user?.id;
  if (sessionError || !userId) throw new Error('請重新登入後再發送通知');
  const imagePaths = [];
  for (const image of images) {
    const path = `${userId}/${courseId}/${image.id}.jpg`;
    const { error } = await noticeImages.upload(path, image.file, { contentType: 'image/jpeg', upsert: false });
    // The same draft can retry after a lost upload or queue response.
    if (error && error.status !== 409 && !['409', 'Duplicate', 'ResourceAlreadyExists'].includes(String(error.statusCode))) {
      throw new Error('圖片上傳失敗，請再試一次');
    }
    imagePaths.push(path);
  }
  return courseRpc('queue_manual_course_notification_with_images', { ...params, p_image_paths: imagePaths });
}
export const getAdminCourseNotifications = (courseId, offset = 0, onlyExceptions = false) =>
  courseRpc('get_admin_course_notifications', {
    p_course_id: courseId, p_offset: offset, p_only_exceptions: onlyExceptions,
  });
export const getAdminCourseIncome = courseId => courseRpc('get_admin_course_income', { p_course_id: courseId });
export const recordCourseCaseRefund = (id, resolution, amount) =>
  courseRpc('resolve_course_case_and_record_refund', {
    p_case_id: id, p_resolution: resolution, p_refund_twd: amount,
  });
