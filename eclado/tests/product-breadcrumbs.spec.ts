import { expect, test } from '@playwright/test';
import { mockEcladoApis, mockProducts } from './support/eclado-mocks';

const seriesPath = '/shop/series/cell';
const cases = [
  { entry: '/shop/category/cleansing', category: '清潔', label: '清潔卸妝', target: '/shop/category/cleansing' },
  { entry: '/shop/category/mask', category: '安瓶面膜', label: '面膜', target: '/shop/category/mask' },
  { entry: seriesPath, category: '清潔', label: '記憶 系列', target: seriesPath },
  { entry: '/shop/series', category: '清潔', label: '所有系列', target: '/shop/series' },
  { entry: '/shop', category: '清潔', label: '全部商品', target: '/shop' },
  { entry: null, category: '清潔', label: '清潔卸妝', target: '/shop/category/cleansing' },
  { entry: null, category: '安瓶面膜', label: '全部商品', target: '/shop' },
];

for (const { entry, category, label, target } of cases) {
  test(`商品麵包屑從「${entry ?? '直接開啟'}」連到「${label}」`, async ({ page }) => {
    const product = { ...mockProducts[0], slug: 'breadcrumb-product', category, series: 'Cell' };
    await mockEcladoApis(page, { products: [product] });

    const productPath = `/products/${product.slug}`;
    const productLink = page.getByRole('link', { name: `查看${product.name_zh}` });
    await page.goto(entry ?? productPath);
    if (entry) await productLink.click();
    await expect(page).toHaveURL(new RegExp(`${productPath}$`));

    const breadcrumb = page.getByRole('navigation', { name: '麵包屑' });
    const shopLink = breadcrumb.getByRole('link', { name: label });
    await expect(breadcrumb.locator('[aria-current="page"]')).toHaveText(product.name_zh);
    await expect(shopLink).toHaveAttribute('href', target);

    if (entry === seriesPath) {
      await page.reload();
      await expect(shopLink).toHaveAttribute('href', target);
      await page.getByRole('button', { name: '返回商品列表' }).click();
      await expect(page).toHaveURL(new RegExp(`${seriesPath}$`));
      await page.goForward();
      await expect(shopLink).toHaveAttribute('href', target);
    }

    await expect.poll(() => page.locator('head script[data-eclado-json-ld]').evaluateAll(scripts => (
      scripts.map(script => JSON.parse(script.textContent || '{}'))
        .find(schema => schema['@type'] === 'BreadcrumbList')?.itemListElement[1]
    ))).toEqual({
      '@type': 'ListItem', name: label, position: 2,
      item: `https://ecladotaiwan.com${target}`,
    });

    await shopLink.click();
    await expect(page).toHaveURL(new RegExp(`${target}$`));
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(label);
    await expect(productLink).toBeVisible();
  });
}
