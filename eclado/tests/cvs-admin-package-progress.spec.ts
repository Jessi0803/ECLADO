import { expect, test } from '@playwright/test';
import { adminOrderRows, mockEcladoApis } from './support/eclado-mocks';

test.skip(process.env.VITE_CVS_PICKUP_ENABLED !== 'true', '僅在隔離超商取貨測試執行');

const authUser = {
  id: 'admin-user-1', email: 'admin@example.test', user_metadata: { name: '測試管理員' },
  app_metadata: { provider: 'email' }, aud: 'authenticated', role: 'authenticated', created_at: '2026-05-01',
};

test('後台包裹只顯示最新貨態，歷程依箱放在已出貨下方', async ({ page }) => {
  const store = { provider: 'ecpay', carrier: '7eleven', code: '238669', name: '測試門市', address: '測試門市地址' };
  const order = { ...adminOrderRows[1], status: 'shipped', fulfillment_method: 'cvs_pickup', cvs_store: store };
  await mockEcladoApis(page, { orders: [order], backofficeAccess: { role: 'admin', permissions: ['orders.read'] }, authUser });
  let refreshed = false;
  await page.route('**/rest/v1/rpc/get_admin_cvs_dispatch_summary', route => route.fulfill({ json: {
    [order.id]: { boxCount: 2, shippedCount: 2, returnedCount: 0, returnPending: false, hasException: refreshed },
  } }));
  const events = [
    { status: 'shipped', updatedAt: '2026-12-28T03:00:00Z' },
    { status: 'in_transit', updatedAt: '2026-12-28T07:00:00Z' },
    { status: 'at_store', updatedAt: '2026-12-28T08:00:00Z' },
    { status: 'picked_up', updatedAt: '2026-12-28T10:00:00Z' },
  ];
  await page.route('**/rest/v1/rpc/get_admin_cvs_package_progress', route => {
    expect(route.request().postDataJSON()).toEqual({ p_order_id: order.id });
    const firstHistory = events.slice(0, refreshed ? 4 : 3);
    return route.fulfill({ json: [
      { box: 1, ...firstHistory.at(-1), events: firstHistory },
      { box: 2, ...events[1], status: refreshed ? 'exception' : 'in_transit', events: events.slice(0, 2) },
    ] });
  });
  await page.route('**/rest/v1/rpc/get_admin_order_status_history', route => route.fulfill({ json: [
    { from_status: 'paid', to_status: 'shipped', changed_at: events[0].updatedAt },
  ] }));
  await page.route('**/rest/v1/rpc/cvs_reconcile_health', route => route.fulfill({ json: null }));
  await page.route('**/rest/v1/rpc/cvs_manage_shipment', route => route.fulfill({ json: {
    store, firstBoxShipping: 0, balance: 0, boxes: ['TESTTRACK01', 'TESTTRACK02'], attempts: [], exceptions: [],
  } }));
  await page.route('**/api/cvs-pickup/ecpay-shipment', route => route.fulfill({ json: { shipments: [
    { box: 1, logisticsId: '123456780' }, { box: 2, logisticsId: '123456781' },
  ] } }));
  await page.goto('/admin');
  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name: '開啟選單' }).click();
  await page.getByRole('button', { name: '訂單管理', exact: true }).click();
  await page.getByText(order.id, { exact: true }).click();

  const logistics = page.getByRole('region', { name: '包裹物流' });
  const firstBox = logistics.getByRole('region', { name: '第 1 箱', exact: true });
  const secondBox = logistics.getByRole('region', { name: '第 2 箱', exact: true });
  await expect(firstBox).toContainText('已到店');
  await expect(firstBox).not.toContainText('配送中');
  await expect(firstBox.locator('time')).toHaveAttribute('datetime', events[2].updatedAt);
  await expect(secondBox).toContainText('配送中');

  const history = page.getByRole('region', { name: '訂單狀態紀錄' });
  const branches = history.getByRole('region', { name: '逐箱貨態紀錄' });
  await expect(branches.locator('..')).toContainText('已出貨');
  await expect(branches.locator('details').nth(0)).toContainText('已到店');
  await expect(branches.locator('details').nth(1)).not.toContainText('已到店');
  refreshed = true;
  await logistics.getByRole('button', { name: '更新貨態', exact: true }).click();
  await expect(firstBox).toContainText('已取貨');
  await expect(secondBox).toContainText('配送異常');
  await expect(page.getByRole('row').filter({ hasText: order.id }).getByText('配送異常', { exact: true })).toHaveCount(1);
  await expect(firstBox).not.toContainText('已到店');
  await expect(branches.locator('details').nth(0)).toContainText('已取貨');
  await expect(branches.locator('details').nth(0)).toContainText('已到店');
  await logistics.screenshot({ path: test.info().outputPath('admin-package-latest.png') });
  await history.screenshot({ path: test.info().outputPath('admin-package-history.png') });
});

test('全箱退回才顯示待點收，手動確認前不寫入退貨狀態', async ({ page }) => {
  const store = { provider: 'ecpay', carrier: 'family', code: '002816', name: '測試門市', address: '測試門市地址' };
  const order = { ...adminOrderRows[1], status: 'shipped', fulfillment_method: 'cvs_pickup', cvs_store: store };
  let allReturned = false;
  const changes: Record<string, unknown>[] = [];
  await mockEcladoApis(page, { orders: [order], authUser, backofficeAccess: { role: 'admin', permissions: ['orders.read', 'orders.write'] },
    onOrderUpdate: patch => changes.push(patch),
  });
  await page.route('**/rest/v1/rpc/get_admin_cvs_dispatch_summary', route => {
    expect(route.request().postDataJSON()).toEqual({ p_order_ids: [order.id] });
    const confirmed = changes.some(patch => patch.status === 'returned');
    return route.fulfill({ json: { [order.id]: {
      boxCount: 2, shippedCount: 2, returnedCount: allReturned ? 2 : 1,
      returnPending: allReturned && !confirmed, hasException: false,
    } } });
  });
  await page.route('**/rest/v1/rpc/get_admin_cvs_package_progress', route => route.fulfill({ json: [
    { box: 1, status: 'returned', updatedAt: '2026-12-29T04:00:00Z' },
    { box: 2, status: allReturned ? 'returned' : 'returning', updatedAt: '2026-12-29T05:00:00Z' },
  ] }));
  await page.route('**/rest/v1/rpc/cvs_reconcile_health', route => route.fulfill({ json: null }));
  await page.route('**/rest/v1/rpc/cvs_manage_shipment', route => route.fulfill({ json: {
    store, firstBoxShipping: 60, balance: 0, boxes: ['TESTTRACK01', 'TESTTRACK02'], attempts: [], exceptions: [],
  } }));
  await page.route('**/api/cvs-pickup/ecpay-shipment', route => route.fulfill({ json: { shipments: [] } }));

  await page.goto('/admin');
  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name: '開啟選單' }).click();
  await page.getByRole('button', { name: '訂單管理', exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: order.id });
  await row.getByText(order.id, { exact: true }).click();
  const logistics = page.getByRole('region', { name: '包裹物流' });
  await expect(logistics.getByRole('region', { name: '第 1 箱' })).toContainText('已退回');
  await expect(logistics.getByRole('region', { name: '第 2 箱' })).toContainText('退回中');
  await expect(row.getByText('有箱退回', { exact: true })).toHaveCount(1);
  await expect(row.getByText('退件待點收')).toHaveCount(0);
  await expect(logistics.getByText('退件待點收')).toHaveCount(0);
  allReturned = true;
  await logistics.getByRole('button', { name: '更新貨態', exact: true }).click();
  await expect(logistics.getByRole('status')).toContainText('2／2 箱已退回');
  await expect(row.getByText('退件待點收', { exact: true })).toHaveCount(1);
  await expect(row.getByText('有箱退回', { exact: true })).toHaveCount(0);
  await expect(row.getByRole('combobox')).toHaveValue('shipped');
  expect(changes).toHaveLength(0);
  await logistics.screenshot({ path: test.info().outputPath('returns-pending-packages.png') });

  const details = page.getByRole('dialog', { name: '訂單詳情' });
  await details.locator('select').filter({ has: page.getByRole('option', { name: '已出貨', exact: true }) }).selectOption('returned');
  const confirmation = page.getByRole('dialog', { name: /確認將訂單標記為退貨/ });
  await expect(confirmation).toContainText('請先確認所有退件均已點收並驗貨。');
  expect(changes).toHaveLength(0);
  await confirmation.getByRole('button', { name: '確認退貨', exact: true }).click();
  await expect.poll(() => changes.map(patch => patch.status)).toEqual(['returned']);
  await expect(logistics.getByText('退件待點收')).toHaveCount(0);
});

test('綠界標籤建好後仍各自待寄，到第一箱交寄才顯示部分出貨', async ({ page }) => {
  const store = { provider: 'ecpay', carrier: '7eleven', code: '238669', name: '測試門市', address: '測試門市地址' };
  const order = { ...adminOrderRows[1], status: 'paid', fulfillment_method: 'cvs_pickup', cvs_store: store };
  let firstDispatched = false;
  await mockEcladoApis(page, { orders: [order], authUser, backofficeAccess: { role: 'admin', permissions: ['orders.read', 'orders.write'] } });
  await page.route('**/rest/v1/rpc/get_admin_cvs_dispatch_summary', route => route.fulfill({ json: {
    [order.id]: { boxCount: 2, shippedCount: Number(firstDispatched), returnedCount: 0, returnPending: false, hasException: false },
  } }));
  await page.route('**/rest/v1/rpc/get_admin_cvs_package_progress', route => route.fulfill({ json: [
    { box: 1, status: firstDispatched ? 'shipped' : 'pending', updatedAt: firstDispatched ? '2026-12-29T04:00:00Z' : null },
    { box: 2, status: 'pending', updatedAt: null },
  ] }));
  await page.route('**/rest/v1/rpc/cvs_reconcile_health', route => route.fulfill({ json: null }));
  await page.route('**/rest/v1/rpc/cvs_manage_shipment', route => route.fulfill({ json: {
    store, firstBoxShipping: 60, balance: 0, boxes: ['TESTTRACK01', 'TESTTRACK02'], attempts: [], exceptions: [],
  } }));
  await page.route('**/api/cvs-pickup/ecpay-shipment', route => route.fulfill({ json: { shipments: [
    { box: 1, logisticsId: '123456780' }, { box: 2, logisticsId: '123456781' },
  ] } }));
  await page.goto('/admin');
  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name: '開啟選單' }).click();
  await page.getByRole('button', { name: '訂單管理', exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: order.id });
  await expect(row.getByRole('combobox').locator('option[value="shipped"]')).toHaveCount(0);
  await page.getByRole('button', { name: '批次編輯', exact: true }).click();
  await page.getByRole('checkbox', { name: `選取訂單 ${order.id}` }).check();
  await expect(page.getByRole('combobox', { name: '批次目標狀態' }).locator('option[value="shipped"]')).toHaveCount(0);
  await row.getByText(order.id, { exact: true }).click();
  const logistics = page.getByRole('region', { name: '包裹物流' });
  await expect(logistics.getByText('待寄出', { exact: true })).toHaveCount(2);
  await expect(page.getByRole('button', { name: '確認出貨', exact: true })).toHaveCount(0);
  firstDispatched = true;
  await logistics.getByRole('button', { name: '更新貨態', exact: true }).click();
  await expect(row.getByText('部分出貨 1／2', { exact: true })).toHaveCount(1);
  await expect(logistics.getByRole('region', { name: '第 1 箱' })).toContainText('已寄出');
  await expect(logistics.getByRole('region', { name: '第 2 箱' })).toContainText('待寄出');
  await expect(row.getByRole('combobox')).toHaveValue('paid');
});
