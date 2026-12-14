import { expect, test } from '@playwright/test';
import { mockEcladoApis } from './support/eclado-mocks';
import { ARCHIVED_JOURNAL_ARTICLES } from '../src/data/journalArchive';
import { JOURNAL_ARTICLES } from '../src/data/journalArticles';
import { HERO_SLIDES } from '../src/data/homeContent';
import vercelConfig from '../vercel.json';

const redirects = vercelConfig.redirects.filter(redirect => redirect.source.startsWith('/journal/'));
const canonicalOrigin = 'https://ecladotaiwan.com';
const publishedPaths = JOURNAL_ARTICLES.map(article => `/journal/${article.slug}`);
const archivedPaths = ARCHIVED_JOURNAL_ARTICLES.map(article => `/journal/${article.slug}`);

test('六篇舊文完整封存，各自永久轉址至不同新文章', () => {
  expect(archivedPaths).toHaveLength(6);
  expect(ARCHIVED_JOURNAL_ARTICLES.every(article => article.sections.length > 0)).toBe(true);
  expect(publishedPaths).toHaveLength(8);
  expect(redirects.map(redirect => redirect.source)).toEqual(archivedPaths);
  expect(new Set(redirects.map(redirect => redirect.destination))).toEqual(new Set(publishedPaths.slice(2)));
  expect(redirects.every(redirect => redirect.statusCode === 301)).toBe(true);
  expect(JOURNAL_ARTICLES.some(article => archivedPaths.includes(`/journal/${article.slug}`))).toBe(false);
});

test('首頁第二張輪播的「查看保養分享」改連保養專欄', async ({ page }, testInfo) => {
  await mockEcladoApis(page);
  await page.goto('/');
  await page.getByRole('button', { name: '查看首頁輪播第 2 張', exact: true }).click();
  const cta = page.getByRole('button', { name: '查看保養分享', exact: true });
  await expect(cta).toBeVisible();
  await expect(page.locator('.home-hero')).toContainText(HERO_SLIDES[1].sub);
  await page.screenshot({ path: testInfo.outputPath('home-journal-button.png') });
  await cta.click();
  await expect(page).toHaveURL('/journal');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('保養專欄');
  await expect(page.locator('.journal-list-grid > a')).toHaveCount(8);
  await expect.poll(() => page.locator('.journal-list-grid img').evaluateAll(images => (
    images.every(image => image instanceof HTMLImageElement && image.complete && image.naturalWidth > 0)
  ))).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('journal-list.png') });
});

test('文章清單與每篇延伸閱讀只連向已公開的文章', async ({ page }) => {
  await mockEcladoApis(page);
  await page.goto('/');
  const homePaths = await page.locator('a[href^="/journal/"]').evaluateAll(links => links.map(link => link.getAttribute('href')));
  expect(new Set(homePaths)).toEqual(new Set(publishedPaths));

  await page.goto('/journal');
  const listPaths = await page.locator('.journal-list-grid > a').evaluateAll(links => links.map(link => link.getAttribute('href')));
  expect(listPaths).toEqual(publishedPaths);

  for (const path of publishedPaths) {
    await page.goto(path);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', canonicalOrigin + path);
    const articleLinks = await page.locator('a[href^="/journal/"]').evaluateAll(links => links.map(link => link.getAttribute('href')));
    expect(articleLinks).not.toHaveLength(0);
    expect(articleLinks.every(link => publishedPaths.includes(link ?? ''))).toBe(true);
  }
});

test('舊網址回傳 301，新網址直接回傳文章及 canonical', async ({ page, request }) => {
  await mockEcladoApis(page);
  for (const { source, destination } of redirects) {
    const oldPage = await request.get(`${source}?utm_source=old-link`, { maxRedirects: 0 });
    expect(oldPage.status()).toBe(301);
    expect(oldPage.headers().location).toBe(`${destination}?utm_source=old-link`);

    const newPage = await page.goto(source);
    expect(newPage?.status()).toBe(200);
    await expect(page).toHaveURL(destination);
    await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', canonicalOrigin + destination);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      JOURNAL_ARTICLES.find(article => `/journal/${article.slug}` === destination)!.title,
    );
  }
});
