import { expect, test, type Page } from '@playwright/test';
import { mockEcladoApis, mockProducts, type MockAuthUser } from './support/eclado-mocks';

async function openProductMenu(page: Page, isMobile: boolean) {
  if (isMobile) {
    await page.getByRole('button', { name: '開啟選單' }).click();
    const drawer = page.locator('.mobile-drawer');
    await drawer.getByRole('link', { name: '所有產品', exact: true }).click();
    return drawer;
  }

  const nav = page.locator('.nav-desktop');
  await nav.getByRole('link', { name: '所有產品', exact: true }).hover();
  return nav;
}

test('限定商品入口連至會員專區，並隨目前會員的商品權限更新', async ({ page, isMobile }) => {
  const staff = {
    id: 'member-shop-staff', email: 'staff@example.com', name: '測試會員', phone: '0912345678', role: 'staff',
  };
  const authUser: MockAuthUser = {
    id: staff.id, email: staff.email, user_metadata: { name: staff.name }, app_metadata: { provider: 'email' },
    aud: 'authenticated', role: 'authenticated', created_at: '2026-05-01T00:00:00.000Z',
  };
  const restrictedProduct = {
    ...mockProducts[0], id: 99, slug: 'staff-cleanser', name_zh: '內部清潔組', member_allowed_roles: ['staff'],
  };
  await mockEcladoApis(page, { authUser, profiles: [staff], products: [...mockProducts, restrictedProduct], promotions: [] });

  await page.goto('/');
  const menu = await openProductMenu(page, isMobile);
  const memberLink = menu.getByRole('link', { name: isMobile ? '內部人員限定' : '查看限定商品', exact: true });
  await expect(menu.getByText('內部人員限定', { exact: true })).toBeVisible();
  await expect(memberLink).toHaveAttribute('href', '/shop/member');
  await memberLink.click();
  await expect(page).toHaveURL('/shop/member');
  await expect(page.getByRole('heading', { name: '內部人員限定' })).toBeVisible();
  await expect(page.getByRole('link', { name: '查看內部清潔組' })).toBeVisible();
  if (isMobile) await expect(menu).toHaveCount(0);

  await page.goBack();
  await expect(page).toHaveURL('/');
  await page.goto('/shop/series');
  await expect(page.getByRole('heading', { name: '所有系列', exact: true })).toBeVisible();
  await openProductMenu(page, isMobile);
  await memberLink.click();
  await expect(page.getByRole('heading', { name: '內部人員限定' })).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { name: '所有系列', exact: true })).toBeVisible();

  await openProductMenu(page, isMobile);
  staff.role = 'consumer';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(memberLink).toHaveCount(0);
  await expect(menu.getByRole('link', { name: '安瓶精華', exact: true })).toBeVisible();
  await expect(page.locator('.shop-filter-modes').getByText('內部人員限定', { exact: true })).toHaveCount(0);
});

test('訪客的產品選單只顯示公開分類', async ({ page, isMobile }) => {
  await mockEcladoApis(page, { promotions: [] });
  await page.goto('/');
  const menu = await openProductMenu(page, isMobile);

  await expect(menu.getByRole('link', { name: '安瓶精華', exact: true })).toBeVisible();
  await expect(menu.locator('a[href="/shop/member"]')).toHaveCount(0);
});
