import { expect, test } from '@playwright/test';
import { mockEcladoApis, mockProducts } from './support/eclado-mocks';

for (const guide of [
  {
    article: 'double-cleansing-guide', category: 'cleansing', categoryLabel: '看全部清潔卸妝商品',
    heading: '卸妝膏和潔面乳怎麼選？', articleLabel: '卸妝後還要洗臉嗎？', productCategory: '清潔',
    productSlug: 'perfect-cleansing-smoothie-balm', productName: '完美潔面卸妝膏',
    articleProductSlug: 'enhancer-mild-cleanser',
  },
  {
    article: 'ampoule-mask-routine', category: 'ampoule-serum', categoryLabel: '看全部安瓶精華商品',
    heading: '安瓶和精華怎麼選？', articleLabel: '安瓶、精華與面膜的保養順序', productCategory: '精華',
    productSlug: 'cell-phyto-anti-wrinkle-serum', productName: '記憶多肽精華',
    articleProductSlug: 'azulene-cure-solution-ampoule',
  },
]) {
  test(`保養文章和分類提供相互導覽及商品連結（${guide.category}）`, async ({ page }, testInfo) => {
    await mockEcladoApis(page, {
      products: [{ ...mockProducts[0], slug: guide.productSlug, name_zh: guide.productName, category: guide.productCategory }],
    });
    const articlePath = `/journal/${guide.article}`;
    const categoryPath = `/shop/category/${guide.category}`;
    const productPath = `/products/${guide.productSlug}`;

    await page.goto(articlePath);
    const articleLinks = page.locator('.journal-article-body .storefront-content-links');
    await expect(articleLinks.locator(`a[href="${productPath}"]`)).toBeVisible();
    await expect(articleLinks.locator(`a[href="/products/${guide.articleProductSlug}"]`)).toBeVisible();
    if (guide.category === 'cleansing') {
      const table = page.getByRole('table', { name: '卸妝後是否需要再洗臉' });
      await expect(table.getByRole('row')).toHaveCount(4);
      await table.screenshot({ path: testInfo.outputPath('decision-table.png') });
    }
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await articleLinks.screenshot({ path: testInfo.outputPath('article-links.png') });
    await articleLinks.getByRole('link', { name: guide.categoryLabel }).click();
    await expect(page).toHaveURL(new RegExp(`${categoryPath}$`));

    const section = page.getByRole('region', { name: guide.heading });
    await expect(section.getByRole('link', { name: guide.articleLabel })).toHaveAttribute('href', articlePath);
    const productLink = section.getByRole('link', { name: guide.productName });
    await expect(productLink).toHaveAttribute('href', productPath);
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await section.screenshot({ path: testInfo.outputPath('category-guide.png') });
    await productLink.click();
    await expect(page).toHaveURL(new RegExp(`${productPath}$`));
  });
}
