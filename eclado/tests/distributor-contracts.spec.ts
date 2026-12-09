import { expect, test } from '@playwright/test';
import { adminProductRows, adminProfileRows, mockEcladoApis } from './support/eclado-mocks';

const dealer = { ...adminProfileRows[0], id:'distributor-ui', role:'distributor', name:'經銷測試會員' };
const admin = {
  id:'admin-contracts', email:'admin@example.test', user_metadata:{ name:'管理員' }, app_metadata:{ provider:'email' },
  aud:'authenticated', role:'authenticated', created_at:'2026-05-01T00:00:00Z',
};
const contract = { membership_id:'membership-1', started_on:'2026-09-19', plan:'mixed', multiplier:0.75, quarter_total:42000 };

test('會員詳情沿用資格起始日設定方案並顯示季度進度', async ({ page }, testInfo) => {
  await mockEcladoApis(page, {
    authUser:admin, profiles:[dealer], products:adminProductRows, backofficeAccess:{ role:'admin', permissions:['members.read','members.write','orders.read'] },
  });
  let saved = false;
  await page.route('**/rest/v1/rpc/get_admin_distributor_contract', route => route.fulfill({ json:saved ? contract : { ...contract, plan:null } }));
  await page.route('**/rest/v1/rpc/save_admin_distributor_plan', route => {
    expect(route.request().postDataJSON()).toEqual({ p_membership_id:'membership-1', p_plan:'mixed' });
    saved = true;
    return route.fulfill({ json:contract });
  });
  await page.goto('/admin');
  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name:'開啟選單' }).click();
  await page.locator('.app-sidebar button:not(.sidebar-star)').filter({ hasText:'會員管理' }).first().click();
  await page.locator('.admin-members-table td[data-label="姓名"]').filter({ hasText:dealer.name }).click();
  const section = page.getByRole('region', { name:'經銷簽約方案' });
  await expect(section.getByText(/方案生效日.*2026\/09\/19/)).toBeVisible();
  await section.getByLabel('簽約方案').selectOption('mixed');
  await section.getByRole('button', { name:'儲存方案' }).click();
  await expect(section.getByText('目前 7.5 折 · 當季累積 NT$ 42,000')).toBeVisible();
  await expect(section.getByRole('status')).toHaveText('已儲存經銷簽約方案。');
  await expect(section.getByText('帶入舊單採計金額')).toHaveCount(0);
  expect(await section.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await section.screenshot({ path:testInfo.outputPath('distributor-contract.jpg') });
});

const variants = [{ id:101, product_id:1, sku:'SKU-101', size:'100ml', price:2000, pro_price:1000, stock:50, is_default:true, sort_order:0, active:true }];
const products = adminProductRows.map(product => ({ ...product, distributor_price_multiplier:null, pricing_defaults:{ instructor:0.7, distributor:0.65, staff:0.5 } }));

test('經銷購物車顯示件數不足，補滿後開放結帳', async ({ page }, testInfo) => {
  await mockEcladoApis(page, { authUser:{ ...admin, id:dealer.id }, profiles:[dealer], products, productVariants:variants });
  await page.route('**/rest/v1/rpc/get_my_distributor_contract', route => route.fulfill({ json:contract }));
  await page.route('**/rest/v1/rpc/quote_order_pricing', route => {
    const qty = route.request().postDataJSON().p_items[0].qty;
    if (qty < 10) return route.fulfill({ status:400, json:{ code:'22023', message:`小額混發首單須滿 10 件，尚差 ${10-qty} 件。` } });
    return route.fulfill({ json:{ subtotal:qty*750, discount:0, shipping:120, total:qty*750+120,
      items:[{ ...variants[0], variant_id:101, qty, unit_price:750 }] } });
  });
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('test-cart-loaded')) {
      localStorage.setItem('eclado_cart_v1', JSON.stringify([{ id:1, variantId:101, qty:9 }]));
      sessionStorage.setItem('test-cart-loaded','1');
    }
  });
  await page.goto('/cart');
  await expect(page.getByText('經銷簽約方案 小額混發')).toBeVisible();
  const progress = page.getByTestId('cart-shipping-progress');
  await expect(progress).toContainText('尚差 1 件');
  const checkout = page.getByRole('button', { name:'前往結帳', exact:true });
  await expect(checkout).toBeDisabled();
  await progress.screenshot({ path:testInfo.outputPath('distributor-minimum.jpg') });
  await page.getByRole('button', { name:'+', exact:true }).click();
  await expect(checkout).toBeEnabled();
});

test('經銷代客單顯示合約折數並鎖定一般商品單價', async ({ page }, testInfo) => {
  await mockEcladoApis(page, { authUser:admin, profiles:[dealer], products, productVariants:variants,
    backofficeAccess:{ role:'admin', permissions:['orders.read','orders.write','members.read','catalog.read'] } });
  await page.route('**/rest/v1/rpc/get_admin_distributor_contract', route => route.fulfill({ json:contract }));
  await page.route('**/rest/v1/rpc/quote_assisted_order', route => {
    const qty = route.request().postDataJSON().p_payload.items[0].qty;
    if (qty < 10) return route.fulfill({ status:400, json:{ code:'22023', message:'小額混發首單須滿 10 件，尚差 9 件。' } });
    return route.fulfill({ json:{ price_modes_supported:true, subtotal:7500, discount:0, shipping:120, total:7620,
      payment_amount:7620, default_shipping:120, distributor_contract:contract, items:[{ variant_id:101, unit_price:750 }] } });
  });
  await page.goto('/admin');
  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name:'開啟選單' }).click();
  await page.locator('.app-sidebar button:not(.sidebar-star)').filter({ hasText:'訂單管理' }).first().click();
  await page.getByRole('button', { name:'新增代客訂單' }).click();
  const dialog = page.getByRole('dialog', { name:'新增代客訂單' });
  await dialog.getByLabel('客戶類型').selectOption('member');
  await dialog.getByLabel('選擇會員').selectOption(dealer.id);
  const planLabel = dialog.getByText('經銷簽約方案 小額混發 · 7.5 折');
  await expect(planLabel).toBeVisible();
  await dialog.getByLabel('商品 1', { exact:true }).selectOption('1');
  await expect(dialog.getByText('小額混發首單須滿 10 件，尚差 9 件。')).toBeVisible();
  await dialog.getByLabel('數量 1').fill('10');
  await expect(dialog.getByText('商品 1 後端單價：NT$ 750')).toBeVisible();
  await expect(dialog.getByLabel('成交單價 1')).not.toBeEditable();
  await planLabel.screenshot({ path:testInfo.outputPath('distributor-assisted.jpg') });
});
