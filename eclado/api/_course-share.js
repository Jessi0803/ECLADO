const { resolveSupabaseUrl, resolveSupabaseAnonKey, resolveSiteUrl } = require('./_supabase-env.js');
const fs = require('node:fs/promises');
const path = require('node:path');

const COURSE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const validSlug = value => typeof value === 'string' && value.length >= 3 && value.length <= 100
  && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && !['admin','api','edit','login','new','register'].includes(value);

function siteOrigin() {
  const url = new URL(resolveSiteUrl());
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid public site URL');
  return url.origin;
}

async function fetchPublishedCourses(id = null) {
  const response = await fetch(`${resolveSupabaseUrl({ allowVite: true })}/rest/v1/rpc/get_published_courses`, {
    method: 'POST',
    headers: { apikey: resolveSupabaseAnonKey({ allowVite: true }), 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_id: id }), redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Public course lookup unavailable');
  const rows = await response.json();
  if (!Array.isArray(rows)) throw new Error('Invalid public course response');
  // The public RPC enforces publication and its scheduled time, without an admin key.
  return rows;
}

async function publicCourse(id) {
  if (typeof id !== 'string') return null;
  if (!COURSE_ID.test(id)) {
    if (!validSlug(id)) return null;
    const lookup = await fetch(`${resolveSupabaseUrl({ allowVite: true })}/rest/v1/rpc/resolve_course_slug`, {
      method: 'POST', headers: { apikey: resolveSupabaseAnonKey({ allowVite: true }), 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_slug: id }), redirect: 'error', signal: AbortSignal.timeout(5000),
    });
    if (!lookup.ok) throw new Error('Course URL lookup unavailable');
    id = await lookup.json();
    if (!id) return null;
    if (typeof id !== 'string' || !COURSE_ID.test(id)) throw new Error('Invalid course URL response');
  }
  const rows = await fetchPublishedCourses(id);
  return rows.find(course => course.id?.toLowerCase() === id.toLowerCase()) || null;
}

async function publicInvitedCourse(code) {
  if (typeof code !== 'string' || !/^[a-f0-9]{32}$/.test(code)) return null;
  const response = await fetch(`${resolveSupabaseUrl({ allowVite: true })}/rest/v1/rpc/get_course_invitation`, {
    method: 'POST',
    headers: { apikey: resolveSupabaseAnonKey({ allowVite: true }), 'Content-Type': 'application/json' },
    body: JSON.stringify({ p_code: code }), redirect: 'error', signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('Public invitation lookup unavailable');
  const invitation = await response.json();
  if (!invitation) return null;
  if (typeof invitation.course_id !== 'string' || !COURSE_ID.test(invitation.course_id)) {
    throw new Error('Invalid public invitation response');
  }
  // The invitation RPC verifies the source is still enabled and qualified.
  // Fetch only the published course fields used by the existing share preview.
  return publicCourse(invitation.course_id);
}

async function loadCourseTemplate() {
  // Protected Preview must use its matching build, without fetching production.
  if (process.env.VERCEL_ENV === 'preview') {
    return fs.readFile(path.join(__dirname, '..', 'dist', 'index.html'), 'utf8');
  }
  const response = await fetch(`${siteOrigin()}/`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('Site template unavailable');
  return response.text();
}

function publicCoursePath(course) {
  return `/courses/${encodeURIComponent(course.slug || course.id)}`;
}

function courseShare(course) {
  return {
    title: `${course.name} | ECLADO`,
    description: String(course.overview || '').trim().slice(0, 160) || '探索 ECLADO 專業課程、上課時間與費用。',
    path: siteOrigin() + publicCoursePath(course),
    image: course.image_path ? `${siteOrigin()}/api/course-share-image?id=${encodeURIComponent(course.id)}` : `${siteOrigin()}/assets/images/hero-cover.jpg`,
  };
}

module.exports = { fetchPublishedCourses, publicCourse, publicInvitedCourse, publicCoursePath, courseShare, siteOrigin, loadCourseTemplate };
