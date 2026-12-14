import { expect, test } from '@playwright/test';
import { mockEcladoApis, mockProducts } from './support/eclado-mocks';

for (const guide of [
  {
    article: 'double-cleansing-guide', category: 'cleansing', categoryLabel: '看全部清潔卸妝商品',
    heading: '卸妝膏和潔面乳怎麼選？', categoryTitle: '清潔卸妝', productCategory: '清潔',
    productSlug: 'perfect-cleansing-smoothie-balm', productName: '完美潔面卸妝膏',
    articleProductSlug: 'enhancer-mild-cleanser',
  },
  {
    article: 'ampoule-mask-routine', category: 'ampoule-serum', categoryLabel: '看全部安瓶精華商品',
    heading: '安瓶和精華怎麼選？', categoryTitle: '安瓶精華', productCategory: '精華',
    productSlug: 'cell-phyto-anti-wrinkle-serum', productName: '記憶多肽精華',
    articleProductSlug: 'azulene-cure-solution-ampoule',
  },
]) {
  test(`保養文章連到分類與商品，分類直接顯示商品清單（${guide.category}）`, async ({ page }, testInfo) => {
    await mockEcladoApis(page, {
      products: [{ ...mockProducts[0], slug: guide.productSlug, name_zh: guide.productName, category: guide.productCategory }],
    });
    const articlePath = `/journal/${guide.article}`;
    const categoryPath = `/shop/category/${guide.category}`;
    const productPath = `/products/${guide.productSlug}`;

    await page.goto(articlePath);
    const articleLinks = page.locator('.journal-article-body .journal-recommendations');
    const productCards = articleLinks.locator('.journal-product-card');
    await expect(productCards).toHaveCount(2);
    await expect(articleLinks.locator('.journal-product-note')).toHaveCount(2);
    await expect(articleLinks.locator('.journal-product-action')).toHaveText(['查看商品 ↗', '查看商品 ↗']);
    await expect(productCards.and(page.locator(`[href="${productPath}"]`))).toBeVisible();
    await expect(productCards.and(page.locator(`[href="/products/${guide.articleProductSlug}"]`))).toBeVisible();
    if (guide.category === 'cleansing') {
      const table = page.getByRole('table', { name: '卸妝後是否需要再洗臉' });
      await expect(table.getByRole('row')).toHaveCount(4);
      await table.screenshot({ path: testInfo.outputPath('decision-table.png') });
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await articleLinks.screenshot({ path: testInfo.outputPath('article-links.png') });
    const categoryButton = articleLinks.getByRole('link', { name: guide.categoryLabel });
    await expect(categoryButton).toHaveClass('journal-category-link');
    await categoryButton.click();
    await expect(page).toHaveURL(new RegExp(`${categoryPath}$`));

    await expect(page.getByRole('heading', { level: 1 })).toHaveText(guide.categoryTitle);
    await expect(page.getByRole('heading', { name: guide.heading })).toHaveCount(0);
    const productLink = page.locator('.g4lg').getByRole('link', { name: `查看${guide.productName}` });
    await expect(productLink).toHaveAttribute('href', productPath);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('category-list.png') });
    await productLink.click();
    await expect(page).toHaveURL(new RegExp(`${productPath}$`));
  });
}
