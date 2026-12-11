import { AuthSessionMissingError } from '@supabase/supabase-js';
import { isRetryableAuthRead, retryAuthRead } from './auth.js';
import { supabase } from './supabase.js';
import { optimizeDocumentImageFile } from '../utils/imageOptimization.js';

export const PROFESSIONAL_CERTIFICATE_BUCKET = 'professional-certificates';
export const PROFESSIONAL_CERTIFICATE_MAX_FILES = 3;
export const PROFESSIONAL_CERTIFICATE_MAX_SIZE = 5 * 1024 * 1024;
export const PROFESSIONAL_CERTIFICATE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

export function validateProfessionalCertificateFiles(files = []) {
  if (files.length > PROFESSIONAL_CERTIFICATE_MAX_FILES) {
    return `證照圖片最多 ${PROFESSIONAL_CERTIFICATE_MAX_FILES} 張。`;
  }
  for (const file of files) {
    if (!PROFESSIONAL_CERTIFICATE_TYPES.includes(file.type)) {
      return `「${file.name}」格式不支援，請使用 JPG、PNG 或 WebP。`;
    }
    if (!file.size || file.size > PROFESSIONAL_CERTIFICATE_MAX_SIZE) {
      return `「${file.name}」檔案需小於 5 MB。`;
    }
  }
  return '';
}

async function notifyProfessionalApplication(applicationId) {
  try {
    const { data } = await supabase.auth.getSession();
    const accessToken = data?.session?.access_token;
    if (!accessToken) throw new Error('Authenticated session unavailable');
    const response = await fetch('/api/professional-application-admin-notice', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ applicationId }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body?.error || `HTTP ${response.status}`);
    }
  } catch (error) {
    // The application is authoritative and must remain successful even if the
    // administrator email provider is temporarily unavailable.
    console.error('[professional application admin notice]', error.message || String(error));
  }
}

export async function createProfessionalApplication(application, certificateFiles = []) {
  const validationError = validateProfessionalCertificateFiles(certificateFiles);
  if (validationError) return { data: null, error: new Error(validationError) };

  const auth = await retryAuthRead(() => supabase.auth.getUser());
  if (isRetryableAuthRead(auth)) {
    return { data: null, error: new Error('暫時無法確認登入狀態，請確認網路連線後再送出。') };
  }
  if (auth.error) return { data: null, error: auth.error };
  const userId = auth.data?.user?.id;
  if (!userId || userId !== application.user_id) return { data: null, error: new AuthSessionMissingError() };

  const applicationId = crypto.randomUUID();
  const uploadedPaths = [];
  const certificateMetadata = [];

  for (const file of certificateFiles) {
    let optimizedImage;
    try {
      optimizedImage = await optimizeDocumentImageFile(file);
    } catch (optimizationError) {
      if (uploadedPaths.length) {
        await supabase.storage.from(PROFESSIONAL_CERTIFICATE_BUCKET).remove(uploadedPaths);
      }
      return { data: null, error: new Error(`證照圖片處理失敗：${optimizationError.message || '請重新選擇圖片後重試'}`) };
    }
    const extension = optimizedImage.file.type === 'image/jpeg' ? 'jpg' : 'webp';
    const storagePath = `${userId}/${applicationId}/${crypto.randomUUID()}.${extension}`;
    const { error: uploadError } = await supabase.storage
      .from(PROFESSIONAL_CERTIFICATE_BUCKET)
      .upload(storagePath, optimizedImage.file, {
        cacheControl: '3600',
        contentType: optimizedImage.file.type,
        upsert: false,
      });
    if (uploadError) {
      if (uploadedPaths.length) {
        await supabase.storage.from(PROFESSIONAL_CERTIFICATE_BUCKET).remove(uploadedPaths);
      }
      return { data: null, error: new Error(`證照圖片上傳失敗：${uploadError.message || '請稍後再試'}`) };
    }
    uploadedPaths.push(storagePath);
    certificateMetadata.push({
      storage_path: storagePath,
      original_name: file.name,
      mime_type: optimizedImage.file.type,
      file_size: optimizedImage.file.size,
    });
  }

  const result = await supabase.rpc('submit_professional_application_with_certificates', {
    p_studio_name: application.studio_name,
    p_contact_name: application.contact_name,
    p_phone: application.phone,
    p_address: application.address,
    p_social_media: application.social_media,
    p_certificate: application.certificate,
    p_application_id: applicationId,
    p_certificates: certificateMetadata,
    p_invoice_company_name: application.invoice_company_name || null,
    p_invoice_tax_id: application.invoice_tax_id || null,
  });
  if (result.error || !result.data) {
    if (uploadedPaths.length) {
      await supabase.storage.from(PROFESSIONAL_CERTIFICATE_BUCKET).remove(uploadedPaths);
    }
    return result;
  }

  await notifyProfessionalApplication(result.data);
  return result;
}

export async function fetchProfessionalApplicationStatus(userId) {
  return supabase
    .from('professional_applications')
    .select('status')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
}
