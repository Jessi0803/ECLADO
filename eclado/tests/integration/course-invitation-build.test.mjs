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
  } finally {
    process.chdir(cwd);
    globalThis.fetch = previousFetch;
    await rm(directory, { recursive: true, force: true });
  }
});
