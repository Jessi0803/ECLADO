import { expect, test } from '@playwright/test';
import { SKINCARE_GUIDE_ARTICLES } from '../src/data/skincareGuideArticles.js';
import { mockEcladoApis } from './support/eclado-mocks';

const previewArticles = [
  { slug: 'winter-barrier-skincare', tables: 2, figures: 2, comparisons: [3, 4], products: 7 },
  { slug: 'winter-face-cream-guide', tables: 1, figures: 2, comparisons: [4, 2], products: 5 },
  { slug: 'essence-series-skincare-uses', tables: 1, figures: 4, comparisons: [2, 3, 4], products: 4 },
  { slug: 'eclado-product-combination-guide', tables: 3, figures: 6, comparisons: [2, 4, 4], products: 8 },
  { slug: 'after-sun-seven-day-routine', tables: 1, figures: 3, comparisons: [3], products: 6 },
  { slug: 'three-overlooked-skincare-habits', tables: 1, figures: 1, comparisons: [2], products: 5 },
];

for (const preview of previewArticles) {
  test(`PDF 新專欄保留圖表、商品卡與延伸閱讀：${preview.slug}`, async ({ page }, testInfo) => {
    const article = SKINCARE_GUIDE_ARTICLES.find(item => item.slug === preview.slug)!;
    await mockEcladoApis(page);
    await page.goto('/journal');
    await expect(page.locator('.journal-list-grid > a')).toHaveCount(8);
    await page.locator(`a[href="/journal/${article.slug}"]`).click();
    await expect(page).toHaveURL(`/journal/${article.slug}`);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(article.title);
    await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', article.excerpt);
    await expect(page.locator('article table')).toHaveCount(preview.tables);
    const tableTitles = article.sections.flatMap(section => section.blocks)
      .filter(block => typeof block !== 'string' && block.type === 'table')
      .map(block => (block as { caption: string }).caption);
    await expect(page.locator('.journal-data-table > .journal-table-title + table')).toHaveCount(preview.tables);
    for (const title of tableTitles) {
      await expect(page.getByRole('table', { name: title, exact: true })).toBeVisible();
    }
    await expect(page.locator('article figure')).toHaveCount(preview.figures);
    const comparisons = page.locator('article .journal-product-comparison');
    await expect(comparisons).toHaveCount(preview.comparisons.length);
    for (const [index, count] of preview.comparisons.entries()) {
      const comparison = comparisons.nth(index);
      await expect(comparison.locator('li img[src$="-cutout.webp"]')).toHaveCount(count);
      await expect(comparison.locator('li .journal-comparison-copy > span:first-child')).toHaveCount(count);
    }
    await expect(page.locator('.journal-products-grid a')).toHaveCount(preview.products);
    await expect(page.locator('.journal-related-grid a')).toHaveCount(3);
    await expect(page.locator('.journal-related-grid a').first()).toHaveAttribute('href', '/journal/double-cleansing-guide');
    for (const product of article.relatedProducts) {
      await expect(page.locator('.journal-products-grid a').filter({ hasText: product.name })).toHaveAttribute('href', `/products/${product.slug}`);
    }
    await expect(page.locator('.journal-product-collection a')).toHaveAttribute('href', article.productCollection?.href || '/shop');
    for (const image of await page.locator('article img').all()) {
      await image.scrollIntoViewIfNeeded();
      await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    await page.screenshot({ path: testInfo.outputPath('article.png'), fullPage: true });
  });
}

test('乳霜對照在桌機與手機並列膚況與乳霜，完整說明佔整列', async ({ page }) => {
  await mockEcladoApis(page);
  await page.goto('/journal/winter-face-cream-guide');
  const table = page.getByRole('table', { name: '膚況與乳霜對照' });
  const columns = table.getByRole('columnheader');
  const summaries = table.locator('.journal-table-summary-details');

  await expect(columns).toHaveText(['膚況', 'ECLADO 乳霜']);
  await expect(summaries).toHaveCount(4);
  for (const summary of await summaries.all()) {
    const cell = summary.getByRole('cell');
    await expect(cell).toBeVisible();
    await expect(cell.locator('p')).toHaveCount(2);
    expect((await cell.boundingBox())!.width).toBeGreaterThan((await table.boundingBox())!.width - 2);
  }
});

test('由商品卡進入實際商品頁並返回原專欄，乳霜總覽開啟正確的分類', async ({ page }) => {
  const article = SKINCARE_GUIDE_ARTICLES.find(item => item.slug === 'winter-face-cream-guide')!;
  const catalogCreams = [
    { slug: 'moisture-supplement-cream', name: 'Moisture Supplement Cream', name_zh: '保濕補水霜', product_list_image_scale: 0.83 },
    { slug: 'respiration-snow-cream', name: 'Respiration Snow Cream', name_zh: '呼吸雪霜', product_list_image_scale: 0.76 },
  ];
  await mockEcladoApis(page, {
    products: catalogCreams.map((product, index) => ({
      ...product,
      id: index + 1,
      category: '乳霜',
      price: 1580,
      stock: 5,
      active: true,
      image_url: article.relatedProducts.find(item => item.slug === product.slug)!.catalogImage,
    })),
  });
  await page.goto(`/journal/${article.slug}`);
  const standardImage = page.locator('.journal-products-grid a[href="/products/a-c-pimpeel-cream"] > img');
  const standardHeight = (await standardImage.boundingBox())!.height;
  for (const product of catalogCreams) {
    const frame = page.locator(`.journal-products-grid a[href="/products/${product.slug}"] .journal-product-catalog-image`);
    await expect(frame).toHaveCSS('aspect-ratio', '16 / 9');
    expect((await frame.boundingBox())!.height).toBeCloseTo(standardHeight);
    await expect(frame.locator('img')).toHaveCSS('transform', `matrix(${product.product_list_image_scale}, 0, 0, ${product.product_list_image_scale}, 0, 0)`);
  }
  await page.locator('.journal-products-grid a').filter({ hasText: '保濕補水霜' }).click();
  await expect(page).toHaveURL('/products/moisture-supplement-cream');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('保濕補水霜');
  await page.getByRole('button', { name: '返回商品列表' }).click();
  await expect(page).toHaveURL(`/journal/${article.slug}`);
  await page.getByRole('link', { name: '看全部乳霜商品' }).click();
  await expect(page).toHaveURL('/shop/category/cream');
  await expect(page.getByRole('heading', { name: '乳霜', exact: true })).toBeVisible();
});
