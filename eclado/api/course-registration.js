const { injectSeoDocument, escapeHtml } = require('./_seo.js');
const { publicCourse, courseShare, siteOrigin, loadCourseTemplate } = require('./_course-share.js');

// Share only public course information. Member identity, eligibility, orders and
// payment state remain in the existing authenticated frontend after hydration.
module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive');
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).end();
  }
  try {
    const course = await publicCourse(req.query.id);
    if (!course) {
      return res.status(404).send(req.method === 'HEAD' ? '' : '<!doctype html><html lang="zh-TW"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>找不到課程 | ECLADO</title></head><body><h1>找不到此課程，或課程尚未上架。</h1><a href="/courses">返回專業教育</a></body></html>');
    }
    const seo = {
      ...courseShare(course),
      title: `${course.name}｜課程報名 | ECLADO`,
      description: String(course.overview || '').trim().slice(0, 160) || '查看課程內容與上課資訊，登入會員完成報名及付款。',
      // Keep the registration entry, including UUID links already shared.
      path: `${siteOrigin()}/courses/${encodeURIComponent(req.query.id)}/register`,
      robots: 'noindex,nofollow,noarchive',
    };
    const html = injectSeoDocument(await loadCourseTemplate(), seo,
      `<main class="seo-shell"><a href="/courses">返回專業教育</a><h1>${escapeHtml(course.name)}</h1><p>${escapeHtml(seo.description)}</p><p>登入會員查看報名與付款資訊。</p></main>`);
    return res.status(200).send(req.method === 'HEAD' ? '' : html);
  } catch {
    res.setHeader('Retry-After', '60');
    return res.status(503).send(req.method === 'HEAD' ? '' : '課程資料暫時無法載入，請稍後再試。');
  }
};
