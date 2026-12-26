const SITE_ORIGIN = 'https://ecladotaiwan.com';
const { resolveSupabaseAnonKey, resolveSupabaseUrl } = require('./_supabase-env.js');
const { isPublicCatalogProduct } = require('./_seo.js');
const { fetchPublishedCourses, publicCoursePath } = require('./_course-share.js');

const STATIC_PATHS = [
  { path: '/', changefreq: 'weekly', priority: '1.0' },
  { path: '/shop', changefreq: 'daily', priority: '0.9' },
  { path: '/courses', changefreq: 'weekly', priority: '0.7' },
  { path: '/journal', changefreq: 'monthly', priority: '0.7' },
  { path: '/journal/double-cleansing-guide', changefreq: 'monthly', priority: '0.6' },
  { path: '/journal/ampoule-mask-routine', changefreq: 'monthly', priority: '0.6' },
  { path: '/journal/winter-barrier-skincare', changefreq: 'monthly', priority: '0.6' },
  { path: '/journal/winter-face-cream-guide', changefreq: 'monthly', priority: '0.6' },
  { path: '/journal/essence-series-skincare-uses', changefreq: 'monthly', priority: '0.6' },
  { path: '/journal/eclado-product-combination-guide', changefreq: 'monthly', priority: '0.6' },
  { path: '/journal/after-sun-seven-day-routine', changefreq: 'monthly', priority: '0.6' },
  { path: '/journal/three-overlooked-skincare-habits', changefreq: 'monthly', priority: '0.6' },
  { path: '/about', changefreq: 'monthly', priority: '0.6' },
  { path: '/info', changefreq: 'monthly', priority: '0.5' },
  { path: '/contact', changefreq: 'monthly', priority: '0.5' },
  { path: '/privacy', changefreq: 'yearly', priority: '0.3' },
];

const SHOP_FILTER_PATHS = [
  '/shop/category/cleansing', '/shop/category/toner', '/shop/category/ampoule-serum',
  '/shop/category/cream', '/shop/category/mask', '/shop/category/sun-makeup',
  '/shop/category/other', '/shop/category/trial', '/shop/category/professional', '/shop/series',
  '/shop/series/cleansing', '/shop/series/micro-essence', '/shop/series/professional-kits',
  '/shop/series/air-jet', '/shop/series/rescuer', '/shop/series/mask', '/shop/series/deep',
  '/shop/series/extra', '/shop/series/cell', '/shop/series/ac', '/shop/series/respiration',
  '/shop/series/trial', '/shop/series/special',
].map(path => ({ path, changefreq: 'weekly', priority: '0.7' }));

function escapeXml(value = '') {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function getProductSlug(name) {
  return String(name || '')
    .normalize('NFKD')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9\u3400-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeLastModified(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

async function fetchActiveProducts() {
  const supabaseUrl = resolveSupabaseUrl({ allowVite: true });
  const anonKey = resolveSupabaseAnonKey({ allowVite: true });
  const response = await fetch(`${supabaseUrl}/rest/v1/rpc/get_storefront_catalog`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${anonKey}`,
      'Content-Type': 'application/json',
    },
    body: '{}',
    cache: 'no-store',
  });
  if (!response.ok) throw new Error(`Supabase storefront catalog HTTP ${response.status}`);
  const payload = await response.json();
  if (!Array.isArray(payload?.products)) {
    throw new Error('Supabase storefront catalog returned an invalid product payload');
  }
  return payload.products;
}

function renderUrl({ path, lastmod, changefreq, priority }) {
  return [
    '  <url>',
    `    <loc>${escapeXml(`${SITE_ORIGIN}${path}`)}</loc>`,
    lastmod ? `    <lastmod>${escapeXml(lastmod)}</lastmod>` : null,
    changefreq ? `    <changefreq>${changefreq}</changefreq>` : null,
    priority ? `    <priority>${priority}</priority>` : null,
    '  </url>',
  ].filter(Boolean).join('\n');
}

function buildSitemap(products = [], courses = []) {
  const productEntries = products
    .filter(isPublicCatalogProduct)
    .map(product => {
      const slug = String(product.slug || '').trim()
        || getProductSlug(product.name || product.name_zh);
      if (!slug) return null;
      return {
        path: `/products/${encodeURIComponent(slug)}`,
        lastmod: normalizeLastModified(product.updated_at),
        changefreq: 'weekly',
        priority: '0.8',
      };
    })
    .filter(Boolean);
  const courseEntries = courses.map(course => ({
    path: publicCoursePath(course), changefreq: 'weekly', priority: '0.7',
  }));
  const entries = [...STATIC_PATHS, ...SHOP_FILTER_PATHS, ...productEntries, ...courseEntries];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
    ...entries.map(renderUrl),
    '</urlset>',
    '',
  ].join('\n');
}

module.exports = async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).end('Method Not Allowed');
  }

  const [products, courses] = await Promise.allSettled([
    fetchActiveProducts(), fetchPublishedCourses(),
  ]);
  if (products.status === 'rejected') {
    console.error('[sitemap] unable to load active products:', products.reason.message);
  }
  if (courses.status === 'rejected') {
    console.error('[sitemap] unable to load published courses:', courses.reason.message);
  }

  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).send(buildSitemap(products.value, courses.value));
};

module.exports.buildSitemap = buildSitemap;
module.exports.fetchActiveProducts = fetchActiveProducts;
module.exports.getProductSlug = getProductSlug;
