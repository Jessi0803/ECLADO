const assert = require('node:assert/strict');
const { redirects } = require('../../vercel.json');
const { afterEach, test } = require('node:test');

const sitemapHandler = require('../../api/sitemap.js');
const { buildSitemap, fetchActiveProducts } = sitemapHandler;

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
});

async function readSitemap() {
  let sitemap;
  const response = {
    setHeader() {},
    status(code) { assert.equal(code, 200); return this; },
    send(body) { sitemap = body; },
  };
  await sitemapHandler({ method: 'GET' }, response);
  return sitemap;
}

test('sitemap reads products through the public storefront RPC', async () => {
  let request;
  global.fetch = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        products: [
          { name: 'Respiration Ampoule', name_zh: '呼吸安瓶' },
          { name: 'Rebalancing Toner', name_zh: '平衡爽膚水' },
        ],
      }),
    };
  };

  const products = await fetchActiveProducts();

  assert.equal(request.url.endsWith('/rest/v1/rpc/get_storefront_catalog'), true);
  assert.equal(request.options.method, 'POST');
  assert.equal(request.options.body, '{}');
  assert.equal(products.length, 2);
});

test('sitemap includes storefront product URLs', () => {
  const sitemap = buildSitemap([
    { slug: 'fixed-respiration-url', name: 'Renamed Respiration Ampoule', name_zh: '呼吸安瓶' },
    { name: 'Rebalancing Toner', name_zh: '平衡爽膚水' },
    { slug: 'private-event-product', name: 'Private Event Product', publication_status: 'event_only' },
    { slug: 'member-only-product', name: 'Member-only Product', publication_status: 'active', member_only: true },
  ]);

  assert.match(sitemap, /https:\/\/ecladotaiwan\.com\/products\/fixed-respiration-url/);
  assert.doesNotMatch(sitemap, /products\/renamed-respiration-ampoule/);
  assert.match(sitemap, /https:\/\/ecladotaiwan\.com\/products\/rebalancing-toner/);
  assert.match(sitemap, /https:\/\/ecladotaiwan\.com\/shop\/category\/toner/);
  assert.match(sitemap, /https:\/\/ecladotaiwan\.com\/shop\/series\/cell/);
  assert.doesNotMatch(sitemap, /private-event-product|member-only-product/);
});

test('sitemap rejects malformed storefront responses', async () => {
  global.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
  });

  await assert.rejects(fetchActiveProducts(), /invalid product payload/);
});

test('sitemap lists canonical public course URLs from the published courses RPC', async () => {
  const firstId = '006110e8-f670-43fb-9886-b5b1410c00f4';
  const secondId = '916dbd8c-1cfa-43c2-9f70-a2edd45dc089';
  global.fetch = async (url, options) => {
    if (url.endsWith('/rest/v1/rpc/get_storefront_catalog')) {
      return Response.json({ products: [{ slug: 'test-toner' }] });
    }
    assert.ok(url.endsWith('/rest/v1/rpc/get_published_courses'));
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), { p_id: null });
    return Response.json([
      { id: firstId, slug: 'sensitive-skin-care' },
      { id: secondId, slug: null },
    ]);
  };

  const sitemap = await readSitemap();

  assert.ok(sitemap.includes('<loc>https://ecladotaiwan.com/courses</loc>'));
  assert.ok(sitemap.includes('<loc>https://ecladotaiwan.com/courses/sensitive-skin-care</loc>'));
  assert.ok(sitemap.includes(`<loc>https://ecladotaiwan.com/courses/${secondId}</loc>`));
  assert.ok(sitemap.includes('<loc>https://ecladotaiwan.com/products/test-toner</loc>'));
  assert.doesNotMatch(sitemap, new RegExp(`${firstId}|course-invitation|/register`));
});

test('a malformed course response is rejected without affecting storefront URLs', async () => {
  global.fetch = async url => url.endsWith('/get_storefront_catalog')
    ? Response.json({ products: [{ slug: 'test-toner' }] })
    : Response.json({ courses: [] });

  const sitemap = await readSitemap();
  assert.ok(sitemap.includes('<loc>https://ecladotaiwan.com/products/test-toner</loc>'));
  assert.ok(sitemap.includes('<loc>https://ecladotaiwan.com/courses</loc>'));
  assert.doesNotMatch(sitemap, /<loc>[^<]+\/courses\//);
});

test('sitemap lists only the eight canonical journal articles', () => {
  const sitemap = buildSitemap();
  const articlePaths = [...sitemap.matchAll(/<loc>https:\/\/ecladotaiwan\.com(\/journal\/[^<]+)<\/loc>/g)]
    .map(match => match[1]);
  const journalRedirects = redirects.filter(redirect => redirect.source.startsWith('/journal/'));

  assert.equal(journalRedirects.length, 6);
  assert.deepEqual(new Set(articlePaths), new Set([
    '/journal/double-cleansing-guide',
    '/journal/ampoule-mask-routine',
    ...journalRedirects.map(redirect => redirect.destination),
  ]));
  assert.equal(articlePaths.length, 8);
  assert.ok(journalRedirects.every(redirect => !articlePaths.includes(redirect.source)));
});
