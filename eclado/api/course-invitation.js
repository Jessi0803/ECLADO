const { injectSeoDocument, escapeHtml } = require('./_seo.js');
const { publicInvitedCourse, courseShare, siteOrigin, loadCourseTemplate } = require('./_course-share.js');

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).end();
  }
  try {
    const course = await publicInvitedCourse(req.query.invite);
    if (!course) {
      return res.status(404).send(req.method === 'HEAD' ? '' : '<!doctype html><html lang="zh-TW"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>課程邀請連結已失效 | ECLADO</title></head><body><h1>邀請連結已失效，請向邀請人索取有效連結。</h1><a href="/courses">返回專業教育</a></body></html>');
    }
    const seo = {
      ...courseShare(course),
      description: String(course.overview || '').trim().slice(0, 160)
        || '查看課程內容與上課資訊，透過專屬邀請連結完成報名。',
      // Preserve the invitation source when a student opens the share card.
      path: `${siteOrigin()}/course-invitation?invite=${encodeURIComponent(req.query.invite)}`,
      robots: 'noindex,nofollow,noarchive',
    };
    const html = injectSeoDocument(await loadCourseTemplate(), seo,
      `<main class="seo-shell"><h1>${escapeHtml(course.name)}</h1><p>${escapeHtml(seo.description)}</p></main>`);
    return res.status(200).send(req.method === 'HEAD' ? '' : html);
  } catch {
    res.setHeader('Retry-After', '60');
    return res.status(503).send(req.method === 'HEAD' ? '' : '課程資料暫時無法載入，請稍後再試。');
  }
};
