import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('實際預渲染會移除遮蔽邀請 API 的舊靜態頁，保留其他會員頁', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'eclado-invitation-build-'));
  const cwd = process.cwd(), previousFetch = globalThis.fetch;
  try {
    await mkdir(join(directory, 'dist'));
    await mkdir(join(directory, 'src/data'), { recursive: true });
    await writeFile(join(directory, 'dist/index.html'), '<html><head><title>Fixture</title></head><body><div id="root"></div></body></html>');
    await writeFile(join(directory, 'dist/course-invitation.html'), 'STALE_INVITATION_PAGE');
    await writeFile(join(directory, 'src/data/journalArticles.js'), 'export const JOURNAL_ARTICLES=[]; export const JOURNAL_DISCLAIMER="";');
    globalThis.fetch = async url => {
      assert.match(String(url), /\/rest\/v1\/rpc\/get_storefront_catalog$/);
      return new Response(JSON.stringify({ products: [{ id:1, slug:'fixture-product', name_zh:'測試商品', category:'清潔卸妝', series:'清潔', price:100, publication_status:'active' }], variants: [] }));
    };
    process.chdir(directory);
    await import('../../scripts/prerender-seo.mjs');
    await assert.rejects(access(join(directory, 'dist/course-invitation.html')), { code: 'ENOENT' });
    await assert.rejects(access(join(directory, 'dist/course-invitation/index.html')), { code: 'ENOENT' });
    assert.match(await readFile(join(directory, 'dist/login.html'), 'utf8'), /會員與購物服務/);
    assert.match(await readFile(join(directory, 'dist/index.html'), 'utf8'), /id="root"/);
    const education = await readFile(join(directory, 'dist/courses.html'), 'utf8');
    assert.match(education, /og:title" content="專業教育 \| ECLADO"/);
    assert.match(education, /og:description" content="認識 ECLADO 專業師資與美容課程/);
    assert.match(education, /og:image" content="https:\/\/ecladotaiwan.com\/assets\/images\/faculty\/education-hero.webp/);
    assert.match(education, /canonical" href="https:\/\/ecladotaiwan.com\/courses"/);
    const event = await readFile(join(directory, 'dist/events/limited.html'), 'utf8');
    assert.match(event, /og:title" content="活動限定商品｜ECLADO"/);
    assert.match(event, /og:description" content="探索 ECLADO 活動限定保養選品/);
    assert.match(event, /og:image" content="https:\/\/ecladotaiwan.com\/assets\/images\/shop-hero-cleansing-wide.png/);
    assert.match(event, /canonical" href="https:\/\/ecladotaiwan.com\/events\/limited"/);
    assert.match(event, /name="robots" content="noindex,nofollow,noarchive"/);
    assert.doesNotMatch(event, /測試商品|fixture-product|會員與購物服務/);
    const config = JSON.parse(await readFile(new URL('../../vercel.json', import.meta.url), 'utf8'));
    assert.equal(config.rewrites.some(route => route.source === '/courses'), false, '教育總覽由自己的靜態 HTML 提供，不能改寫回首頁');
    for (const html of [education,event]) assert.equal((html.match(/property="og:title"/g)||[]).length,1);
  } finally {
    process.chdir(cwd);
    globalThis.fetch = previousFetch;
    await rm(directory, { recursive: true, force: true });
  }
});
