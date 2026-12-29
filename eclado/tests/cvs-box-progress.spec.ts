import { expect, test } from '@playwright/test';
import { mockEcladoApis } from './support/eclado-mocks';

test.skip(process.env.VITE_CVS_PICKUP_ENABLED !== 'true', '僅在隔離超商取貨測試執行');

const memberId = '11111111-1111-4111-8111-111111111111';
const orderId = 'ECL-CVS-BOX-PROGRESS';
const store = { carrier: 'family', code: '002816', name: '測試門市', address: '新北市測試路 1 號' };
const boxOne = { box: 1, tracking: '16000599956', status: 'shipped', updatedAt: '2026-12-28T05:30:00Z' };
const boxTwo = { box: 2, tracking: null, status: 'pending', updatedAt: null };
const partial = { store, balance: 0, boxCount: 2, shippedCount: 1, packages: [boxOne, boxTwo] };
const pending = { ...partial, shippedCount: 0, packages: [{ ...boxTwo, box: 1 }, boxTwo] };
const completed = { ...partial, shippedCount: 2, packages: [
  { ...boxOne, status: 'at_store' },
  { ...boxTwo, tracking: '16000599957', status: 'shipped', updatedAt: '2026-12-29T05:30:00Z' },
] };
const order = {
  id: orderId, status: 'paid', fulfillment_method: 'cvs_pickup', member: '測試收件人',
  subtotal: 3980, discount: 0, total: 4040, created_at: '2026-12-28T03:30:00Z',
  items: [{ id: 2, product_id: 2, name: '胜肽修護精華液', qty: 1, price: 3980 }],
};

test('會員訂單顯示部分出貨並區分各箱貨態', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: {
      id: memberId, email: 'checkout@example.test', user_metadata: { name: '測試會員' },
      app_metadata: { provider: 'email' }, aud: 'authenticated', role: 'authenticated',
      created_at: '2026-05-01',
    },
    profiles: [{ id: memberId, email: 'checkout@example.test', name: '測試會員', role: 'consumer' }],
    orders: [{ ...order, user_id: memberId }],
  });
  await page.route('**/rest/v1/rpc/cvs_public_shipment', route => {
    expect(route.request().postDataJSON()).toEqual({ p_order_id: orderId });
    expect(route.request().headers().authorization).toBe('Bearer mock-access-token');
    return route.fulfill({ json: partial });
  });
  await page.goto('/account');
  await expect(page.getByText('部分出貨', { exact: true })).toBeVisible();
  const first = page.getByRole('listitem').filter({ hasText: '第 1 箱' });
  const second = page.getByRole('listitem').filter({ hasText: '第 2 箱' });
  await expect(first).toContainText('已寄出');
  await expect(first).toContainText(boxOne.tracking);
  await expect(second).toContainText('待寄出');
  await expect(second).not.toContainText('物流單號');
  await page.getByText('部分出貨', { exact: true }).locator('../..').screenshot({ path: test.info().outputPath('member-box-progress.png') });
});

test('訪客重新查詢後顯示各箱不同的配送進度', async ({ page }) => {
  await mockEcladoApis(page);
  let shipments = 0;
  const result = () => ({
    ok: true, paymentState: 'paid', guestAccessToken: 'guest-progress-e2e', instruction: null,
    order: { ...order, status: shipments === 2 ? 'shipped' : 'paid', cvs_shipment: [pending, partial, completed][shipments] },
  });
  await page.route('**/api/orders/guest-lookup', route => route.fulfill({ json: result() }));
  await page.route('**/api/orders/guest-details', route => {
    expect(route.request().postDataJSON()).toMatchObject({ orderNo: orderId, guestAccessToken: 'guest-progress-e2e' });
    shipments = Math.min(shipments + 1, 2);
    return route.fulfill({ json: result() });
  });
  await page.goto('/order-lookup');
  await page.getByLabel('訪客查詢碼').fill('ABCDE-12345');
  await page.getByLabel('結帳手機號碼').fill('0912345678');
  await page.getByRole('button', { name: '查看訂單' }).click();
  await expect(page.getByText('待寄出', { exact: false })).toHaveCount(2);
  await page.getByRole('button', { name: '更新訂單狀態' }).click();
  await expect(page.getByText('部分出貨', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '更新訂單狀態' }).click();
  await expect(page.getByText('部分出貨', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('listitem').filter({ hasText: '第 1 箱' })).toContainText('已到店');
  await expect(page.getByRole('listitem').filter({ hasText: '第 2 箱' })).toContainText('已寄出');
  await expect(page.getByRole('listitem').filter({ hasText: '第 2 箱' })).toContainText('16000599957');
  await page.getByRole('heading', { name: '物流狀態' }).locator('..').screenshot({ path: test.info().outputPath('guest-box-progress.png') });
});
