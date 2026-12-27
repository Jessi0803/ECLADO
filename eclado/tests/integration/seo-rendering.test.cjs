const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const productPageHandler = require('../../api/product-page.js');
const shopPageHandler = require('../../api/shop-page.js');
const { resolveSupabaseUrl } = require('../../api/_supabase-env.js');
const {
  LEGACY_PRODUCT_SLUGS,
  injectSeoDocument,
  productSeo,
  renderProductBody,
} = require('../../api/_seo.js');

const template = '<!doctype html><html><head><title>Fallback</title></head><body><div id="root"></div><script src="/assets/main.js"></script></body></html>';

test('SEO renderer places product content and metadata in initial HTML', async () => {
  const product = {
    slug: 'test-toner', name: 'Test Toner', name_zh: '測試化妝水', description: '商品說明',
    category: '化妝水', series: 'Deep', size: '500ml', price: 1200, stock: 3,
    image_url: '/assets/test.png', features: ['保濕膚感'], ingredients: '玻尿酸', skin_type: '一般膚質',
  };
  const seo = await productSeo(product);
  const html = injectSeoDocument(template, seo, await renderProductBody(product));

  assert.match(html, /<title>測試化妝水｜ECLADO<\/title>/);
  assert.match(html, /<meta name="description"/);
  assert.match(html, /<link rel="canonical" href="https:\/\/ecladotaiwan\.com\/products\/test-toner">/);
  assert.match(html, /<meta property="og:title"/);
  assert.match(html, /"@type":"Product"/);
  assert.equal(seo.jsonLd[0].offers.price, 1200);
  assert.match(html, /"@type":"BreadcrumbList"/);
  assert.match(html, /<h1>測試化妝水<\/h1>/);
  assert.match(html, /<h2>商品描述<\/h2><p>商品說明<\/p>/);
  assert.match(html, /<a href="\/shop">/);
  assert.match(html, /<script src="\/assets\/main\.js"><\/script>/);
});

test('product breadcrumbs share the same category target in HTML and structured data', async () => {
  const cases = [
    [{ category: '清潔' }, '清潔卸妝', '/shop/category/cleansing'],
    [{ category: '化妝水' }, '化妝水', '/shop/category/toner'],
    [{ category: '精華液' }, '安瓶精華', '/shop/category/ampoule-serum'],
    [{ category: '眼霜' }, '乳霜', '/shop/category/cream'],
    [{ category: '面膜' }, '面膜', '/shop/category/mask'],
    [{ category: '底妝' }, '防曬底妝', '/shop/category/sun-makeup'],
    [{ category: '其他' }, '其他', '/shop/category/other'],
    [{ category: '試用包', is_pro_only: true }, '試用包', '/shop/category/trial'],
    [{ category: '院線課程儀器（含試用包）', series: '試用包' }, '試用包', '/shop/category/trial'],
    [{ category: '急救安瓶', is_pro_only: true }, '院線課程儀器', '/shop/category/professional'],
    [{ category: '急救安瓶', isProOnly: true }, '院線課程儀器', '/shop/category/professional'],
    [{ category: '安瓶面膜' }, '全部商品', '/shop'],
    [{ category: '保養' }, '全部商品', '/shop'],
    [{ category: '' }, '全部商品', '/shop'],
    [{}, '全部商品', '/shop'],
  ];

  for (const [fields, name, path] of cases) {
    const product = { slug: 'test-product', name_zh: '測試商品', ...fields };
    const nav = (await renderProductBody(product)).match(/<nav [^>]+aria-label="麵包屑">.*?<\/nav>/)[0];
    assert.ok(nav.includes(`<a href="${path}">${name}</a>`), JSON.stringify(fields));
    const { jsonLd } = await productSeo(product);
    const schema = jsonLd.find(item => item['@type'] === 'BreadcrumbList');
    assert.deepEqual(schema.itemListElement[1], {
      '@type': 'ListItem', position: 2, name, item: `https://ecladotaiwan.com${path}`,
    }, JSON.stringify(fields));
  }
});

test('product pages without a public offer keep breadcrumbs but omit Product markup', async () => {
  const product = { slug: 'ac-jet-ampoule', name_zh: '屏護舒緩安瓶' };
  for (const pricing of [{ price: 0 }, { price: 1200, is_pro_only: true }]) {
    const item = { ...product, ...pricing };
    const { jsonLd } = await productSeo(item);
    assert.deepEqual(jsonLd.map(schema => schema['@type']), ['BreadcrumbList']);
    assert.doesNotMatch(await renderProductBody(item), /seo-price/);
  }
});

test('legacy slugs and Vercel routing preserve real redirect and 404 handling', () => {
  assert.equal(Object.keys(LEGACY_PRODUCT_SLUGS).length, 42);
  assert.equal(LEGACY_PRODUCT_SLUGS['平衡爽膚水'], 'rebalancing-toner');

  const config = JSON.parse(readFileSync(path.join(process.cwd(), 'vercel.json'), 'utf8'));
  assert.deepEqual(config.redirects.find(rule => rule.source === '/products'), {
    source: '/products', destination: '/shop', statusCode: 301,
  });
  assert.deepEqual(config.rewrites.find(rule => rule.source === '/products/:slug'), {
    source: '/products/:slug', destination: '/api/product-page?slug=:slug',
  });
  assert.equal(config.rewrites.some(rule => rule.source === '/(.*)'), false);
});

function responseRecorder() {
  return {
    headers: {}, statusCode: 200, body: '',
    setHeader(name, value) { this.headers[name] = value; },
    status(code) { this.statusCode = code; return this; },
    send(body = '') { this.body = body; return this; },
    end(body = '') { this.body = body; return this; },
  };
}

test('product links prefer the active primary image, then legacy images, then the ECLADO logo', async (t) => {
  const base = resolveSupabaseUrl({ allowVite: true });
  const storageImages = `${base}/storage/v1/object/public/product-images`;
  const cases = [
    { id: 1, slug: 'with-primary', image_url: '/legacy.jpg', image_urls: ['/gallery.jpg'],
      expected: `${storageImages}/products/asset-1/%E9%A6%96%E5%9C%96%20new.webp` },
    { id: 2, slug: 'with-legacy', image_url: '/legacy.jpg', image_urls: ['/gallery.jpg'],
      expected: 'https://ecladotaiwan.com/legacy.jpg' },
    { id: 3, slug: 'with-legacy-gallery', image_urls: ['', '/gallery.jpg'],
      expected: 'https://ecladotaiwan.com/gallery.jpg' },
    { id: 4, slug: 'without-primary-or-legacy', expected: 'https://ecladotaiwan.com/assets/images/logo.jpg' },
    { id: 5, slug: 'new-product', expected: `${storageImages}/products/asset-5/primary.webp` },
  ];
  t.mock.method(globalThis, 'fetch', async url => {
    if (String(url) === `${base}/rest/v1/rpc/get_storefront_catalog`) {
      return { ok: true, json: async () => ({
        products: cases.map(({ expected, ...product }) => ({ ...product, name_zh: '測試商品' })),
        images: [
          { product_id: 1, active: true, is_primary: false, storage_path: 'products/asset-1/detail.webp' },
          { product_id: 1, active: true, is_primary: true, storage_path: 'products/asset-1/首圖 new.webp' },
          { product_id: 2, active: false, is_primary: true, storage_path: 'products/asset-2/inactive.webp' },
          { product_id: 4, active: true, is_primary: false, storage_path: 'products/asset-4/detail.webp' },
          { product_id: 5, active: true, is_primary: true, storage_path: 'products/asset-5/primary.webp' },
        ],
      }) };
    }
    return { ok: true, text: async () => template };
  });

  for (const { slug, expected } of cases) {
    const res = responseRecorder();
    await productPageHandler({ method: 'GET', query: { slug } }, res);
    assert.equal(res.statusCode, 200, slug);
    assert.equal(res.body.match(/<meta property="og:image" content="([^"]+)">/)?.[1], expected, slug);
    assert.equal(res.body.match(/<meta name="twitter:image" content="([^"]+)">/)?.[1], expected, slug);
  }

  const shop = responseRecorder();
  await shopPageHandler({ method: 'GET', query: {} }, shop);
  assert.equal(shop.statusCode, 200);
  assert.equal(shop.body.match(/<meta property="og:image" content="([^"]+)">/)?.[1],
    'https://ecladotaiwan.com/assets/images/shop-hero-cleansing-wide.png');
});

test('product fallback returns HTTP 301 for legacy slugs', async () => {
  const res = responseRecorder();
  await productPageHandler({ method: 'GET', query: { slug: encodeURIComponent('平衡爽膚水') }, headers: {} }, res);
  assert.equal(res.statusCode, 301);
  assert.equal(res.headers.Location, '/products/rebalancing-toner');
});

test('product fallback returns HTTP 404 and noindex for unknown products', async () => {
  const originalFetch = global.fetch;
  global.fetch = async url => String(url).includes('/rest/v1/rpc/get_storefront_catalog')
    ? { ok: true, json: async () => ({ products: [] }) }
    : { ok: true, text: async () => template };
  try {
    const res = responseRecorder();
    await productPageHandler({ method: 'GET', query: { slug: 'missing-product' }, headers: { host: 'example.test', 'x-forwarded-proto': 'https' } }, res);
    assert.equal(res.statusCode, 404);
    assert.match(res.body, /<meta name="robots" content="noindex,nofollow">/);
    assert.match(res.body, /<h1>找不到此商品<\/h1>/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('the trial pack category serves a text list across legacy and migrated catalog data', async () => {
  const originalFetch = global.fetch;
  const legacyCategory = '院線課程儀器（含試用包）';
  const sample = {
    category: legacyCategory, series: '試用包', publication_status: 'active',
    is_pro_only: true, image_url: '/assets/sample.png', size: '2g × 50 包',
  };
  const products = [
    { ...sample, id: 1, slug: 'legacy-sample', name_zh: '舊分類試用包' },
    { ...sample, id: 2, slug: 'migrated-sample', name_zh: '已搬移試用包', category: '試用包' },
    { ...sample, id: 3, slug: 'gift-sample', name_zh: '贈品試用包', publication_status: 'gift_only' },
    { id: 4, slug: 'instrument', name_zh: '院線儀器', category: legacyCategory, is_pro_only: true },
  ];
  global.fetch = async url => String(url).includes('/rest/v1/rpc/get_storefront_catalog')
    ? { ok: true, json: async () => ({ products }) }
    : { ok: true, text: async () => template };
  try {
    const trial = responseRecorder();
    const professional = responseRecorder();
    await shopPageHandler({ method: 'GET', query: { view: 'category', slug: 'trial' } }, trial);
    await shopPageHandler({ method: 'GET', query: { view: 'category', slug: 'professional' } }, professional);
    assert.match(trial.body, /<h1>試用包<\/h1>/);
    assert.match(trial.body, /<li><a href="\/products\/legacy-sample">舊分類試用包<\/a> · 2g × 50 包<\/li>/);
    assert.match(trial.body, /<li><a href="\/products\/migrated-sample">已搬移試用包<\/a>/);
    assert.doesNotMatch(trial.body, /<img|贈品試用包|院線儀器/);
    assert.match(professional.body, /<h1>院線課程儀器<\/h1>/);
    assert.match(professional.body, /<a href="\/products\/instrument">院線儀器<\/a>/);
    assert.doesNotMatch(professional.body, /舊分類試用包|已搬移試用包|贈品試用包/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('public HTML drops a product as soon as it becomes member-only and the section shell has no product data', async () => {
  const originalFetch = global.fetch;
  let memberOnly = false;
  global.fetch = async url => String(url).includes('/rest/v1/rpc/get_storefront_catalog')
    ? { ok: true, json: async () => ({ products: [{
      id: 1, slug: 'changing-toner', name_zh: '轉換測試化妝水', category: '化妝水',
      publication_status: 'active', member_only: memberOnly,
    }] }) }
    : { ok: true, text: async () => template };
  try {
    const product = { method: 'GET', query: { slug: 'changing-toner' } };
    const category = { method: 'GET', query: { view: 'category', slug: 'toner' } };
    for (const intended of [false, true]) {
      memberOnly = intended;
      const productResponse = responseRecorder();
      const listResponse = responseRecorder();
      await productPageHandler(product, productResponse);
      await shopPageHandler(category, listResponse);
      assert.equal(productResponse.statusCode, intended ? 404 : 200);
      for (const result of [productResponse, listResponse]) {
        assert.equal(result.headers['Cache-Control'], 'no-store');
        assert.equal(result.body.includes('轉換測試化妝水'), !intended);
      }
    }
    const section = responseRecorder();
    await shopPageHandler({ method: 'GET', query: { view: 'member' } }, section);
    assert.match(section.body, /noindex,nofollow,noarchive/);
    assert.doesNotMatch(section.body, /轉換測試化妝水|changing-toner/);
  } finally {
    global.fetch = originalFetch;
  }
});

test('product template ignores request hosts and uses trusted origin without redirects', async () => {
  const originalFetch = global.fetch;
  const originalSite = process.env.PUBLIC_SITE_URL;
  process.env.PUBLIC_SITE_URL = 'https://trusted.example.test';
  const calls = [];
  global.fetch = async (url, options = {}) => {
    if (String(url).includes('/rest/v1/rpc/get_storefront_catalog')) return {
      ok: true, json: async () => ({ products: [{ id: 1, slug: 'test-toner', name_zh: '測試化妝水' }] }),
    };
    calls.push(String(url));
    assert.equal(String(url), 'https://trusted.example.test/');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    return { ok: true, text: async () => template };
  };
  try {
    for (const method of ['GET', 'HEAD']) {
      const res = responseRecorder();
      await productPageHandler({ method, query: { slug: 'test-toner' }, headers: {
        host: 'attacker.example', 'x-forwarded-host': '127.0.0.1:1234', 'x-forwarded-proto': 'http',
      } }, res);
      assert.equal(res.statusCode, 200);
      if (method === 'GET') assert.match(res.body, /<script src="\/assets\/main\.js"><\/script>/);
      else assert.equal(res.body, '');
    }
    assert.equal(calls.length, 2);
  } finally {
    global.fetch = originalFetch;
    if (originalSite === undefined) delete process.env.PUBLIC_SITE_URL; else process.env.PUBLIC_SITE_URL = originalSite;
  }
});

test('template fetch failures retain safe product HTML instead of following an external redirect', async () => {
  const originalFetch = global.fetch;
  global.fetch = async (url, options = {}) => {
    if (String(url).includes('/rest/v1/rpc/get_storefront_catalog')) return {
      ok: true, json: async () => ({ products: [{ id: 1, slug: 'test-toner', name_zh: '測試化妝水' }] }),
    };
    assert.equal(options.redirect, 'error');
    throw new TypeError('redirect blocked');
  };
  try {
    const res = responseRecorder();
    await productPageHandler({ method: 'GET', query: { slug: 'test-toner' }, headers: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /<h1>測試化妝水<\/h1>/);
    assert.doesNotMatch(res.body, /attacker/);
  } finally { global.fetch = originalFetch; }
});

test('preview templates use isolated deployment configuration rather than request headers', async () => {
  const originalFetch = global.fetch;
  const keys = ['VERCEL_ENV', 'VERCEL_BRANCH_URL', 'PUBLIC_SITE_URL', 'SUPABASE_URL', 'SUPABASE_ANON_KEY'];
  const saved = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { VERCEL_ENV: 'preview', VERCEL_BRANCH_URL: 'preview.example.test',
    SUPABASE_URL: 'https://isolated.example.test', SUPABASE_ANON_KEY: 'test-anon' });
  delete process.env.PUBLIC_SITE_URL;
  let templateReads = 0;
  global.fetch = async (url, options = {}) => {
    if (String(url).includes('/rest/v1/rpc/get_storefront_catalog')) {
      assert.equal(new URL(String(url)).host, 'isolated.example.test');
      return { ok: true, json: async () => ({ products: [] }) };
    }
    templateReads++;
    assert.equal(String(url), 'https://preview.example.test/');
    assert.equal(options.redirect, 'error');
    return { ok: true, text: async () => template };
  };
  try {
    const res = responseRecorder();
    await productPageHandler({ method: 'GET', query: { slug: 'missing' }, headers: { host: 'attacker.test' } }, res);
    assert.equal(res.statusCode, 404);
    assert.equal(templateReads, 1);
    assert.match(res.body, /<script src="\/assets\/main\.js"><\/script>/);
  } finally {
    global.fetch = originalFetch;
    for (const key of keys) if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
  }
});

test('category pages keep specific search metadata and link to public products in the grid', async () => {
  const originalFetch = global.fetch;
  global.fetch = async url => String(url).includes('/rest/v1/rpc/get_storefront_catalog')
    ? Response.json({ products: [
      { slug: 'perfect-cleansing-smoothie-balm', name_zh: '完美潔面卸妝膏', category: '清潔' },
      { slug: 'enhancer-mild-cleanser', name_zh: '限定商品', category: '清潔', member_only: true },
      { slug: 'azulene-cure-solution-ampoule', name_zh: '洋甘菊舒緩安瓶', category: '安瓶' },
    ] })
    : new Response(template);
  try {
    for (const [slug, product, title, heading] of [
      ['cleansing', 'perfect-cleansing-smoothie-balm', '清潔卸妝｜卸妝膏與潔面乳', '卸妝膏和潔面乳怎麼選？'],
      ['ampoule-serum', 'azulene-cure-solution-ampoule', '安瓶精華｜保養順序與質地選擇', '安瓶和精華怎麼選？'],
    ]) {
      const res = responseRecorder();
      await shopPageHandler({ method: 'GET', query: { view: 'category', slug } }, res);
      assert.equal(res.statusCode, 200);
      assert.ok(res.body.includes(`rel="canonical" href="https://ecladotaiwan.com/shop/category/${slug}"`));
      assert.ok(res.body.includes(`<title>${title}｜ECLADO 韓國院線保養</title>`));
      assert.ok(res.body.includes(`href="/products/${product}"`));
      assert.ok(!res.body.includes(heading));
      assert.doesNotMatch(res.body, /enhancer-mild-cleanser|限定商品/);
    }
  } finally {
    global.fetch = originalFetch;
  }
});
