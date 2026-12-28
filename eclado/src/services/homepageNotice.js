import { supabase } from './supabase.js';
import { optimizeProductImageFile } from '../utils/imageOptimization.js';

export const HOMEPAGE_NOTICE_MAX_SLIDES = 5;
export const HOMEPAGE_NOTICE_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
export const HOMEPAGE_NOTICE_SOURCE_MB = 5;

const bucket = supabase.storage.from('homepage-notice-images');
const fields = 'enabled,slides,version';

export function fetchHomepageNotice({ publishedOnly = false, signal } = {}) {
  let query = supabase.from('homepage_notice').select(fields).eq('id', true);
  if (publishedOnly) query = query.eq('enabled', true);
  if (signal) query = query.abortSignal(signal);
  return publishedOnly ? query.maybeSingle() : query.single();
}

export function homepageNoticeImageUrl(path) {
  return bucket.getPublicUrl(path).data.publicUrl;
}

export async function prepareHomepageNoticeImage(file) {
  if (!HOMEPAGE_NOTICE_IMAGE_TYPES.includes(file.type) || !file.size) {
    throw new Error('請選擇有效的 JPG、PNG 或 WebP 圖片。');
  }
  if (file.size > HOMEPAGE_NOTICE_SOURCE_MB * 1024 * 1024) {
    throw new Error(`單張原圖須在 ${HOMEPAGE_NOTICE_SOURCE_MB} MB 以內。`);
  }
  const { file: optimized } = await optimizeProductImageFile(file);
  if (optimized.size > 2_000_000) throw new Error('圖片壓縮後超過 2 MB，請換用較小的圖片。');
  return { id: crypto.randomUUID(), name: file.name, file: optimized };
}

export async function saveHomepageNotice({ enabled, slides, version }) {
  let userId;
  if (slides.some(({ image }) => image?.file)) {
    const { data, error } = await supabase.auth.getSession();
    userId = data.session?.user?.id;
    if (error || !userId) throw new Error('請重新登入後再儲存設定。');
  }

  const payload = [];
  const uploadedPaths = new Set();
  for (const { image, title, content, button_text, button_href } of slides) {
    let path = image?.path ?? null;
    if (image?.file) {
      const extension = image.file.type === 'image/jpeg' ? 'jpg' : 'webp';
      path = `${userId}/${image.id}.${extension}`;
      if (!uploadedPaths.has(path)) {
        const { error } = await bucket.upload(path, image.file, { contentType: image.file.type, upsert: false });
        // Immutable paths let a draft retry after a successful upload with a lost response.
        if (error && error.status !== 409 && !['409', 'Duplicate', 'ResourceAlreadyExists'].includes(String(error.statusCode))) {
          throw new Error(`圖片上傳失敗（${image.name}）。`);
        }
        uploadedPaths.add(path);
      }
    }
    payload.push({ image_path: path, title, content, button_text, ...(button_href ? { button_href } : {}) });
  }

  const { data, error } = await supabase.rpc('save_homepage_notice_slides', {
    p_enabled: enabled,
    p_slides: payload,
    p_expected_version: version,
  });
  if (error) throw error;
  return data;
}
