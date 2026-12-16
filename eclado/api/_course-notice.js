function coursePaymentReminderMessage(payload, origin = 'https://ecladotaiwan.com') {
  const at = value => new Date(value).toLocaleString('zh-TW', { timeZone:'Asia/Taipei', hour12:false });
  const subject = `ECLADO｜${payload.final ? '課程最後付款提醒' : '課程付款提醒'}｜${payload.name}`;
  const url = new URL(`/courses/${payload.course_id}/register`, origin).href;
  const text = [subject, '您的課程報名已受理，目前尚未完成付款，請於開課前 30 分鐘完成付款。',
    `課程：${payload.name}`, `上課時間：${at(payload.starts_at)}（台北時間）`,
    `參加者：${payload.participants.join('、')}`, `應付金額：NT$ ${Number(payload.total_twd).toLocaleString('zh-TW')}`,
    `付款截止：${at(payload.payment_due_at)}（台北時間）`,
    payload.final && '這是開課前的最後付款提醒，付款將於開課前 30 分鐘截止。付款截止後仍保留報名。如仍希望參加課程，請主動聯繫客服；如需取消報名，也請聯繫客服協助。',
    `繼續付款：${url}`, '如已完成付款，請先查詢付款狀態；若仍有疑問，歡迎聯繫客服。'].filter(Boolean).join('\n\n');
  return { subject, text };
}
const courseNoticeImageBucket = 'course-notice-images';
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const imagePathPattern = new RegExp(`^${uuid}/${uuid}/${uuid}\\.jpg$`);

function isCourseNoticeStorageRequest(base, target, method) {
  const root = `${base}/storage/v1/object/`;
  if (method === 'POST') return target === `${root}sign/${courseNoticeImageBucket}`;
  const downloadRoot = `${root}${courseNoticeImageBucket}/`;
  return method === 'GET' && target.startsWith(downloadRoot) && imagePathPattern.test(target.slice(downloadRoot.length));
}

async function getCourseNoticeImages(paths, { line, env, fetchImpl, timeoutMs, maxBytes }) {
  const storage = `${env.SUPABASE_URL}/storage/v1`;
  const key = env.SUPABASE_SERVICE_ROLE_KEY || env.SUPABASE_SERVICE_KEY;
  const options = {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  };
  const check = response => {
    if (response.ok) return true;
    if ([400, 404].includes(response.status)) return false;
    throw new Error('notice_image_storage_unavailable');
  };

  if (line) {
    const response = await fetchImpl(`${storage}/object/sign/${courseNoticeImageBucket}`, {
      ...options, method: 'POST', headers: { ...options.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ paths, expiresIn: 30 * 24 * 60 * 60 }),
    });
    if (!check(response)) return null;
    const signed = await response.json();
    const images = paths.map(path => {
      const signedURL = signed.find(entry => entry.path === path && !entry.error)?.signedURL;
      const prefix = `/object/sign/${courseNoticeImageBucket}/${path}?token=`;
      if (!signedURL?.startsWith(prefix) || !/^[A-Za-z0-9_.-]+$/.test(signedURL.slice(prefix.length))) return null;
      const url = storage + signedURL;
      // Stored JPEGs also fit LINE's 1 MB preview limit.
      return { type: 'image', originalContentUrl: url, previewImageUrl: url };
    });
    return images.every(Boolean) ? images : null;
  }

  const attachments = await Promise.all(paths.map(async (path, index) => {
    const response = await fetchImpl(`${storage}/object/${courseNoticeImageBucket}/${path}`, { ...options, method: 'GET' });
    if (!check(response)) return null;
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length < 4 || bytes.length > maxBytes || bytes.subarray(0, 3).toString('hex') !== 'ffd8ff') return null;
    return {
      filename: `course-notice-${index + 1}.jpg`, content_id: `course-notice-${index + 1}`,
      content_type: 'image/jpeg', content: bytes.toString('base64'),
    };
  }));
  return attachments.every(Boolean) ? attachments : null;
}

module.exports = { coursePaymentReminderMessage, imagePathPattern, isCourseNoticeStorageRequest, getCourseNoticeImages };
