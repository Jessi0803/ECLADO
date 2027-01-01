import { expect, test, type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import {
  activePromotion,
  adminApplicationRows,
  adminOrderRows,
  adminProductRows,
  adminProfileRows,
  mockEcladoApis,
  type MockAuthUser,
} from './support/eclado-mocks';

function adminUser(): MockAuthUser {
  return {
    id: 'admin-user-1',
    email: 'baby90522@gmail.com',
    user_metadata: { name: '管理員' },
    app_metadata: { provider: 'email' },
    aud: 'authenticated',
    role: 'authenticated',
    created_at: '2026-05-01T00:00:00.000Z',
  };
}

function normalUser(): MockAuthUser {
  return {
    id: 'normal-user-1',
    email: 'not-admin@example.com',
    user_metadata: { name: '非管理員' },
    app_metadata: { provider: 'email' },
    aud: 'authenticated',
    role: 'authenticated',
    created_at: '2026-05-01T00:00:00.000Z',
  };
}

async function mockAdminApis(
  page: Page,
  hooks: Parameters<typeof mockEcladoApis>[1] = {},
) {
  await mockEcladoApis(page, {
    authUser: adminUser(),
    products: adminProductRows,
    orders: adminOrderRows,
    profiles: adminProfileRows,
    applications: adminApplicationRows,
    promotions: [activePromotion],
    ...hooks,
  });
}

async function openAdminSection(page: Page, name: RegExp) {
  const mobileMenu = page.getByRole('button', { name: '開啟選單' });
  if ((page.viewportSize()?.width || 0) <= 900) {
    await expect(mobileMenu).toBeVisible();
    await mobileMenu.click();
    await expect(page.locator('.app-sidebar')).toHaveClass(/\bopen\b/);
  }
  await page.locator('.app-sidebar button:not(.sidebar-star)').filter({ hasText: name }).first().click();
}

const adminProductVariants = [
  { id: 101, product_id: 1, sku: 'FOAM-200', size: '200ml', price: 1280, pro_price: 960, stock: 48, is_default: true, sort_order: 0, active: true },
  { id: 201, product_id: 2, sku: 'SERUM-30', size: '30ml', price: 3980, pro_price: 2980, stock: 2, is_default: true, sort_order: 0, active: true },
  { id: 701, product_id: 7, sku: 'NK-10', size: '3.5ml×10', price: 8800, pro_price: 6600, stock: 0, is_default: true, sort_order: 0, active: true },
];

test('只有已確認重複付款的訂單詳情顯示多收款與退款紀錄', async ({ page }, testInfo) => {
  const regular = adminOrderRows[0];
  const duplicate = adminOrderRows[1];
  let state = 'pending';
  let reference = '';
  await mockAdminApis(page, {
    backofficeAccess:{ role:'admin',permissions:['orders.read','orders.write'] },
    getOrderRefundAttention:id=>id !== duplicate.id || state === 'complete' ? null : state === 'submitted' ? 'processing' : 'pending',
  });
  const reads: string[] = [];
  const saves: Array<any> = [];
  await page.route('**/rest/v1/rpc/get_admin_storefront_payment_followups', route => {
    const { p_order_id } = route.request().postDataJSON();
    reads.push(p_order_id);
    return route.fulfill({ json: p_order_id === duplicate.id ? {
      reviews:[], issues:[],
      retained:{ order_id:duplicate.id,provider_order_no:duplicate.id,payment_method:'card',amount_cents:660000 },
      refunds:[{ order_id:duplicate.id,provider_order_no:duplicate.id+'-R2',payment_method:'apple',amount_cents:660000,
        state,refund_reference:reference }],
    } : { reviews:[],issues:[],refunds:[],retained:null } });
  });
  await page.route('**/rest/v1/rpc/record_storefront_payment_refund', route => {
    const payload=route.request().postDataJSON();
    saves.push(payload);
    state=payload.p_state;
    reference=payload.p_reference;
    return route.fulfill({ json:true });
  });
  await page.goto('/admin');
  await openAdminSection(page,/訂單管理/);
  await expect(page.getByText('付款核對與退款追蹤',{exact:true})).toHaveCount(0);
  await expect(page.getByText('最近付款異常',{exact:false})).toHaveCount(0);
  expect(reads).toEqual([]);
  const duplicateRow = page.getByRole('row').filter({ hasText:duplicate.id });
  const regularRow = page.getByRole('row').filter({ hasText:regular.id });
  await expect(duplicateRow.getByText('付款成功',{exact:true})).toBeVisible();
  await expect(duplicateRow.getByText('重複收款・待退款',{exact:true})).toBeVisible();
  await expect(regularRow.locator('.order-refund-attention')).toHaveCount(0);
  if (process.env.STOREFRONT_REFUND_SCREENSHOTS) {
    await duplicateRow.screenshot({path:testInfo.outputPath('order-refund-awaiting.png'),scale:'css'});
  }

  const detail=page.getByRole('dialog',{name:'訂單詳情'});
  const closeDetail=detail.getByRole('button',{name:'關閉訂單詳情'}).or(detail.getByRole('button',{name:'← 返回'})).filter({ visible:true }).first();
  await page.getByText(regular.id,{exact:true}).click();
  await expect.poll(() => reads.at(-1)).toBe(regular.id);
  await expect(detail.getByRole('region',{ name:'重複付款與退款紀錄' })).toHaveCount(0);
  await closeDetail.click();

  await page.getByText(duplicate.id,{exact:true}).click();
  const panel=detail.getByRole('region',{ name:'重複付款與退款紀錄' });
  await expect(panel.getByRole('heading',{name:'已確認重複付款'})).toBeVisible();
  await expect(panel.getByText('訂單有效收款 NT$ 6,600')).toBeVisible();
  await expect(panel.getByText('多收款項 NT$ 6,600')).toBeVisible();
  await panel.getByLabel('退款參考編號').fill('TEST-REFUND');
  await panel.getByRole('button',{name:'儲存退款紀錄'}).click();
  await expect(panel.locator('.order-extra-receipt-heading').getByText('退款已受理',{exact:true})).toBeVisible();
  await expect(panel).toHaveCount(1);
  await panel.screenshot({ path:`/tmp/eclado-payment-refund-detail-${testInfo.project.name}.png`,scale:'css' });
  await closeDetail.click();
  await expect(duplicateRow.getByText('退款處理中',{exact:true})).toBeVisible();
  await duplicateRow.getByText(duplicate.id,{exact:true}).click();
  await panel.getByRole('button',{name:'儲存退款紀錄'}).click();
  await expect(panel.getByRole('heading',{name:'重複付款已退款'})).toBeVisible();
  await expect(panel.getByText('訂單有效收款 NT$ 6,600')).toBeVisible();
  expect(saves).toEqual(['submitted','complete'].map(next=>({ p_provider:duplicate.id+'-R2',p_state:next,p_reference:'TEST-REFUND' })));
  await closeDetail.click();
  await expect(duplicateRow.locator('.order-refund-attention')).toHaveCount(0);
  await expect(duplicateRow.getByText('付款成功',{exact:true})).toBeVisible();
});

for (const canWrite of [true, false]) {
  test(`跨訂單重複款回到多收款項所屬明細才可登記退款，${canWrite ? '可寫' : '唯讀'}權限`, async ({ page }, testInfo) => {
    const source = adminOrderRows[0].id;
    const retained = adminOrderRows[1].id;
    await mockAdminApis(page, {
      backofficeAccess:{ role:'admin',permissions:canWrite ? ['orders.read','orders.write'] : ['orders.read'] },
      getOrderRefundAttention:id=>[source,retained].includes(id) ? 'review' : null,
    });
    const reads: string[] = [];
    await page.route('**/rest/v1/rpc/get_admin_storefront_payment_followups', route => {
      reads.push(route.request().postDataJSON().p_order_id);
      return route.fulfill({ json:{ reviews:[],issues:[],
        retained:{ order_id:retained,provider_order_no:retained,payment_method:'card',amount_cents:660000 },
        refunds:[{ order_id:source,provider_order_no:source+'-R2',payment_method:'atm',amount_cents:398000,
          state:'returning',refund_reference:'TEST-ATM-RETURN',bank_observation:'2A290' }],
      } });
    });
    await page.goto('/admin');
    await openAdminSection(page,/訂單管理/);
    const retainedRow = page.getByRole('row').filter({ hasText:retained });
    await expect(retainedRow.getByText('退款待核對',{exact:true})).toBeVisible();
    if (canWrite && process.env.STOREFRONT_REFUND_SCREENSHOTS) {
      await retainedRow.screenshot({path:testInfo.outputPath('order-refund-review.png'),scale:'css'});
    }
    await page.getByText(retained,{exact:true}).click();
    const detail=page.getByRole('dialog',{name:'訂單詳情'});
    const panel=detail.getByRole('region',{name:'重複付款與退款紀錄'});
    await expect(panel.getByText('訂單有效收款 NT$ 6,600')).toBeVisible();
    await expect(panel.getByText('多收款項 NT$ 3,980')).toBeVisible();
    await expect(panel.getByText('退款失敗，返還中',{exact:true})).toBeVisible();
    await expect(panel.getByText('永豐回傳退款失敗。請核對退款參考編號，確認是否為本筆退款。',{exact:true})).toBeVisible();
    await expect(panel.getByRole('button',{name:'儲存退款紀錄'})).toHaveCount(0);
    await panel.getByRole('button',{name:'查看關聯訂單 '+source,exact:true}).click();
    await expect.poll(() => reads.at(-1)).toBe(source);
    await expect(panel.getByText('退款參考編號 TEST-ATM-RETURN',{exact:true})).toBeVisible();
    if (canWrite) {
      await expect(panel.getByRole('button',{name:'儲存退款紀錄'})).toBeDisabled();
      await expect(panel.getByLabel('退款參考編號',{exact:true})).toHaveAttribute('readonly','');
      const result = panel.getByRole('combobox',{name:'銀行退款結果',exact:true});
      await expect(result).toHaveValue('');
      if (process.env.STOREFRONT_REFUND_SCREENSHOTS) {
        await panel.screenshot({ path:testInfo.outputPath('refund-detail.png') });
      }
      await result.selectOption('failed');
      await expect(panel.getByRole('button',{name:'儲存退款紀錄'})).toBeEnabled();
    } else {
      await expect(panel.getByRole('button',{name:'儲存退款紀錄'})).toHaveCount(0);
    }
  });
}

test('系統設定重新載入沿用白底框線按鈕且只重新讀取設定', async ({ page }) => {
  await mockAdminApis(page, { backofficeAccess: { role:'admin', permissions:['member_pricing.manage'] } });
  let reads = 0; let saves = 0;
  await page.route('**/rest/v1/rpc/get_admin_member_pricing', route => {
    reads += 1;
    return route.fulfill({ json:{ multipliers:{ instructor:0.7, distributor:0.65, staff:0.5 } } });
  });
  await page.route('**/rest/v1/rpc/save_member_pricing', route => { saves += 1; return route.fulfill({ json:{} }); });
  await page.goto('/admin');
  await openAdminSection(page, /系統設定/);
  await expect(page.getByLabel('師資預設折數')).toHaveValue('7');
  const reload = page.getByRole('button', { name:'重新載入', exact:true });
  await expect(reload).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(reload).toHaveCSS('border-top-style', 'solid');
  await expect(reload).toHaveCSS('color', 'rgb(26, 26, 24)');
  await page.getByLabel('師資預設折數').fill('8');
  const previousReads = reads;
  await reload.click();
  await expect(page.getByLabel('師資預設折數')).toHaveValue('7');
  expect(reads).toBe(previousReads + 1); expect(saves).toBe(0);
});

test('後台登入權限：非管理員擋下，管理員可進入', async ({ page }) => {
  await mockEcladoApis(page, {
    signInUser: normalUser(),
    products: adminProductRows,
    orders: adminOrderRows,
    profiles: adminProfileRows,
    applications: adminApplicationRows,
  });

  await page.goto('/admin');
  await expect(page.getByText('管理後台 · 請登入')).toBeVisible();
  await page.locator('input[type="email"]').fill('not-admin@example.com');
  await page.locator('input[type="password"]').fill('password123');
  await page.getByRole('button', { name: '進入後台' }).click();
  await expect(page.getByText('此帳號無後台權限')).toBeVisible();

  await page.close();
});

test('儀表板只查摘要，等待期間不顯示零元並在切換頁面後讀取訂單列表', async ({ page }) => {
  await mockAdminApis(page);
  const fullReads: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (/\/rest\/v1\/(orders|profiles|professional_applications)$/.test(path)
      || /\/rpc\/get_admin_(catalog|order_payment_details|inventory_allocations|professional_sales|shipping_groups|member_notes|order_notes)$/.test(path)) fullReads.push(path);
  });
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/rest/v1/rpc/get_admin_dashboard', async route => {
    await ready;
    await route.fallback();
  });
  await page.goto('/admin');
  await expect(page.getByText('載入儀表板資料中…')).toBeVisible();
  await expect(page.getByText('NT$ 0', { exact: true })).toHaveCount(0);
  expect(fullReads).toEqual([]);
  release();
  await expect(page.getByTestId('dashboard-data')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByText('E2E-ORDER-001')).toBeVisible();
  expect(fullReads).toEqual([]);
  await openAdminSection(page, /訂單管理/);
  await expect(page.getByRole('heading', { name: '訂單管理', exact: true })).toBeVisible();
  await expect(page.getByText('E2E-ORDER-001')).toBeVisible();
  expect(fullReads).toEqual([]);
  await openAdminSection(page, /儀表板/);
  await expect(page.getByTestId('dashboard-data')).toHaveAttribute('aria-busy', 'false');
});

test('儀表板美容師分布可切換期間、查看名單與開啟會員資料', async ({ page }, testInfo) => {
  await mockAdminApis(page);
  const details: Array<{ p_period: string; p_bucket: number; p_page: number }> = [];
  await page.route('**/rest/v1/rpc/get_admin_beautician_orders', async route => {
    const filters = route.request().postDataJSON();
    if (filters.p_bucket !== null) {
      details.push(filters);
      const totals: Record<number, number> = { [-1]: 10, [-2]: 60, 1: 27, 2: 3 };
      const dates: Record<number, string> = { [-2]: '2026-11-20', 1: '2026-12-04', 2: '2026-12-19' };
      const member = {
        id: 'user-line-1', name: 'LINE 會員', startedOn: '2026-06-20',
        orderCount: Math.max(0, filters.p_bucket), lastOrderOn: dates[filters.p_bucket] ?? null,
      };
      return route.fulfill({ json: {
        total: filters.p_period === 'all' && filters.p_bucket === 1 ? 20 : totals[filters.p_bucket],
        pageSize: 25,
        members: filters.p_bucket === -2
          ? [member, ...Array.from({ length: 24 }, (_, index) => ({
            ...member, id: `member-${index + 2}`, name: `測試會員 ${index + 2}`,
          }))]
          : [member],
      } });
    }
    return route.fulfill({ json: {
      asOf: '2026-12-22', recentStartsOn: '2026-11-23', totalMembers: 100, unknownStartMembers: 3,
      groups: [
        { bucket: 0, all: 10, recent: 70 }, { bucket: 1, all: 20, recent: 27 },
        { bucket: 2, all: 30, recent: 3 }, { bucket: 6, all: 40, recent: 0 },
      ],
      recentZeroGroups: { neverOrdered: 10, previouslyOrdered: 60 },
      months: [0, 2, 6, 4, 5, 3].map((orderingMembers, index) => ({
        month: `2026-${String(index + 7).padStart(2, '0')}`, orderingMembers, eligibleMembers: index ? 10 : 0,
      })),
    } });
  });
  await page.goto('/');
  await page.goto('/admin');
  const cumulative = page.getByRole('button', { name: '累計', exact: true });
  const recent = page.getByRole('button', { name: '近 30 天', exact: true });
  await expect(cumulative).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('list', { name: '近 30 天 0 筆細分' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '6 筆以上 40 位 · 40%' })).toBeVisible();
  await expect(page.getByText(/另有 3 位缺少可確認/)).toBeVisible();
  const trend = page.getByRole('list', { name: '各月美容師下單率' });
  await expect(trend.getByRole('listitem')).toHaveCount(6);
  await expect(trend.getByRole('listitem').last()).toHaveText('12月30%3/10 位');
  const [revenueBox, beauticianBox, stockBox] = await Promise.all([
    page.getByTestId('dashboard-revenue-panel').boundingBox(),
    page.locator('.beautician-orders-panels').boundingBox(),
    page.getByTestId('dashboard-low-stock-panel').boundingBox(),
  ]);
  expect(beauticianBox!.y).toBeGreaterThan(revenueBox!.y + revenueBox!.height);
  expect(stockBox!.y).toBeGreaterThan(beauticianBox!.y + beauticianBox!.height);
  expect(details).toEqual([]);
  await recent.click();
  await expect(recent).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('2026-11-23 ～ 2026-12-22 · 共 100 位')).toBeVisible();
  await expect(page.getByRole('button', { name: '0 筆 70 位 · 70%' })).toBeVisible();
  const zeroGroups = page.getByRole('list', { name: '近 30 天 0 筆細分' });
  await expect(zeroGroups.getByRole('button', { name: '取得資格後從未下單 10 位' })).toBeVisible();
  await expect(zeroGroups.getByRole('button', { name: '以前買過、近 30 天沒下單 60 位' })).toBeVisible();
  await expect(trend.getByRole('listitem').last()).toHaveText('12月30%3/10 位');
  await page.getByTestId('dashboard-data').screenshot({ path: testInfo.outputPath('beautician-dashboard.png') });
  await page.locator('.beautician-orders-panels').screenshot({ path: testInfo.outputPath('beautician-orders.png') });
  const bucket = page.getByRole('button', { name: '1 筆 27 位 · 27%' });
  await bucket.click();
  const dialog = page.getByRole('dialog', { name: '近 30 天 1 筆會員名單' });
  await expect(dialog.getByRole('row', { name: 'LINE 會員 2026-06-20 1' })).toBeVisible();
  expect(details[0]).toEqual({ p_period: '30days', p_bucket: 1, p_page: 1 });
  await dialog.getByRole('button', { name: '下一頁' }).click();
  await expect(dialog.getByText('第 2 / 2 頁')).toBeVisible();
  await expect(dialog.getByRole('row', { name: 'LINE 會員 2026-06-20 1' })).toBeVisible();
  expect(details[1]).toEqual({ p_period: '30days', p_bucket: 1, p_page: 2 });
  await dialog.screenshot({ path: testInfo.outputPath('beautician-members.png') });
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/admin$/);
  await expect(recent).toHaveAttribute('aria-pressed', 'true');
  await expect(bucket).toBeFocused();

  await zeroGroups.getByRole('button', { name: '取得資格後從未下單 10 位' }).click();
  const never = page.getByRole('dialog', { name: '取得資格後從未下單 · 會員名單' });
  await expect(never.getByRole('row', { name: 'LINE 會員 2026-06-20 0' })).toBeVisible();
  expect(details.at(-1)).toEqual({ p_period: '30days', p_bucket: -1, p_page: 1 });
  await never.getByRole('button', { name: '關閉' }).click();

  await zeroGroups.getByRole('button', { name: '以前買過、近 30 天沒下單 60 位' }).click();
  const previous = page.getByRole('dialog', { name: '以前買過、近 30 天沒下單 · 會員名單' });
  await expect(previous.getByRole('columnheader', { name: '最後購買日' })).toBeVisible();
  await expect(previous.getByRole('row', { name: 'LINE 會員 2026-06-20 0 2026-11-20' })).toBeVisible();
  expect(details.at(-1)).toEqual({ p_period: '30days', p_bucket: -2, p_page: 1 });
  const heading = previous.getByRole('heading');
  const closeButton = previous.getByRole('button', { name: '關閉' });
  const headerPositions = () => Promise.all([heading.boundingBox(), closeButton.boundingBox()]);
  await previous.screenshot({ path: testInfo.outputPath('beautician-previous-members.png') });
  const beforeScroll = await headerPositions();
  await previous.locator('.beautician-group-body').evaluate(body => { body.scrollTop = body.scrollHeight; });
  await expect(previous.getByRole('row', { name: /^測試會員 25 / })).toBeInViewport();
  await expect(heading).toBeInViewport({ ratio: 1 });
  await expect(closeButton).toBeInViewport({ ratio: 1 });
  expect(await headerPositions()).toEqual(beforeScroll);
  await previous.screenshot({ path: testInfo.outputPath('beautician-previous-members-scrolled.png') });
  await closeButton.click();
  await expect(previous).toHaveCount(0);

  await page.getByRole('button', { name: '2～5 筆 3 位 · 3%' }).click();
  const repeat = page.getByRole('dialog', { name: '近 30 天 2～5 筆會員名單' });
  await expect(repeat.getByRole('columnheader', { name: '最後購買日' })).toBeVisible();
  await expect(repeat.getByRole('row', { name: 'LINE 會員 2026-06-20 2 2026-12-19' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(repeat).toHaveCount(0);

  await cumulative.click();
  await page.getByRole('button', { name: '1 筆 20 位 · 20%' }).click();
  const cumulativeOnce = page.getByRole('dialog', { name: '累計 1 筆會員名單' });
  await expect(cumulativeOnce.getByRole('columnheader', { name: '最後購買日' })).toBeVisible();
  await expect(cumulativeOnce.getByRole('row', { name: 'LINE 會員 2026-06-20 1 2026-12-04' })).toBeVisible();
  await cumulativeOnce.screenshot({ path: testInfo.outputPath('beautician-cumulative-once.png') });
  await cumulativeOnce.getByRole('button', { name: '關閉' }).click();
  await recent.click();

  await bucket.click();
  await dialog.getByRole('button', { name: 'LINE 會員' }).click();
  await expect(page.getByRole('heading', { name: '會員管理', exact: true })).toBeVisible();
  const memberDetails = page.getByRole('dialog', { name: '會員詳情' });
  await expect(memberDetails.getByText('line-member@example.com')).toBeVisible();
  await page.goBack();
  await expect(memberDetails).toHaveCount(0);
  await expect(page).toHaveURL(/\/admin$/);
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
});

test('儀表板缺少會員讀取權限時不讀美容師統計', async ({ page }) => {
  await mockAdminApis(page, { backofficeAccess: { role: 'admin', permissions: ['orders.read'] } });
  let reads = 0;
  page.on('request', request => {
    if (request.url().endsWith('/rpc/get_admin_beautician_orders')) reads += 1;
  });
  await page.goto('/admin');
  await expect(page.getByTestId('dashboard-data')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByRole('heading', { name: '美容師有效訂單分布' })).toHaveCount(0);
  expect(reads).toBe(0);
});

test('儀表板摘要失敗可重試且不退回完整資料查詢', async ({ page }) => {
  await mockAdminApis(page);
  let attempts = 0;
  let orderReads = 0;
  page.on('request', request => { if (new URL(request.url()).pathname === '/rest/v1/orders') orderReads += 1; });
  await page.route('**/rest/v1/rpc/get_admin_dashboard', async route => {
    attempts += 1;
    if (attempts === 1) return route.fulfill({ status: 500, json: { message: 'Unavailable' } });
    return route.fallback();
  });
  await page.goto('/admin');
  await expect(page.getByRole('alert')).toContainText('無法載入儀表板');
  await expect(page.getByText('NT$ 0', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '重新載入', exact: true }).click();
  await expect(page.getByText('E2E-ORDER-001')).toBeVisible();
  expect(attempts).toBe(2);
  expect(orderReads).toBe(0);
});

test('後台重整等待權限時顯示狀態且不提前載入資料', async ({ page }) => {
  await mockAdminApis(page);
  let releaseAccess!: () => void;
  const accessReady = new Promise<void>(resolve => { releaseAccess = resolve; });
  let catalogReads = 0;
  await page.route('**/rest/v1/rpc/get_admin_catalog', async route => {
    catalogReads += 1;
    await route.fallback();
  });
  await page.route('**/rest/v1/rpc/get_my_backoffice_access', async route => {
    await accessReady;
    await route.fallback();
  });
  await page.goto('/admin');
  await expect(page.getByRole('status')).toHaveText('正在確認後台登入權限…');
  await expect(page.locator('.app-sidebar')).toHaveCount(0);
  expect(catalogReads).toBe(0);
  releaseAccess();
  await expect(page.getByRole('heading', { name: '儀表板' })).toBeVisible();
  await expect(page.getByText('E2E-ORDER-001')).toBeVisible();
  await page.reload();
  await expect(page.getByText('E2E-ORDER-001')).toBeVisible();
  await openAdminSection(page, /訂單管理/);
  await expect(page.getByRole('heading', { name: '訂單管理', exact: true })).toBeVisible();
});

test('後台登入權限：管理員 session 可進入儀表板', async ({ page }) => {
  await mockAdminApis(page);

  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: '儀表板' })).toBeVisible();
  await expect(page.getByText('baby90522@gmail.com')).toBeVisible();
  await expect(page.getByText('E2E-ORDER-001')).toBeVisible();
  await expect(page.getByText('ECL-20260504-0044')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '待補商品', exact: true })).toHaveCount(0);
});

test('導覽列可將頁面加入常用並依原本選單順序顯示', async ({ page }) => {
  const saves: string[][] = [];
  await mockAdminApis(page, { sidebarFavorites: null, onSidebarFavoritesSave: favorites => saves.push(favorites) });
  await page.goto('/admin');
  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name: '開啟選單' }).click();
  const sidebar = page.locator('.app-sidebar');

  await expect(sidebar.getByText('常用', { exact: true })).toHaveCount(0);
  await sidebar.getByRole('button', { name: '將會員管理加入常用' }).click();
  await sidebar.getByRole('button', { name: '將訂單管理加入常用' }).click();
  await expect(sidebar.getByText('常用', { exact: true })).toBeVisible();
  await expect.poll(() => saves).toEqual([['members'], ['members', 'orders']]);

  const labels = await sidebar.locator('nav > div').first().locator('button:not(.sidebar-star)').allInnerTexts();
  expect(labels.map(label => label.trim())).toEqual(['訂單管理', '會員管理']);
  await expect(sidebar.getByRole('button', { name: '將訂單管理移出常用' })).toHaveAttribute('aria-pressed', 'true');

  await sidebar.getByRole('button', { name: '將訂單管理移出常用' }).click();
  await expect.poll(() => saves.at(-1)).toEqual(['members']);
  await expect(sidebar.locator('nav > div').nth(1).getByText('訂單管理')).toBeVisible();
});

test('導覽列會載入帳號已存的常用並隱藏沒有權限的頁面', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: adminUser(),
    backofficeAccess: { role: 'order_staff', permissions: ['orders.read', 'orders.write'] },
    orders: adminOrderRows,
    sidebarFavorites: ['members', 'orders'],
  });
  await page.goto('/admin');
  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name: '開啟選單' }).click();
  const favoritesGroup = page.locator('.app-sidebar nav > div').first();
  await expect(favoritesGroup.getByText('常用')).toBeVisible();
  await expect(favoritesGroup.getByText('訂單管理')).toBeVisible();
  await expect(page.locator('.app-sidebar').getByText('會員管理')).toHaveCount(0);
});

test('只有最高管理員能看到待補商品管理', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: { ...adminUser(), email: 'k0919933386@gmail.com' },
    backofficeAccess: {
      role: 'super_admin',
      permissions: [
        'catalog.read', 'catalog.write', 'orders.read', 'orders.write',
        'members.read', 'members.write', 'promotions.manage', 'procurement.manage',
        'analytics.read', 'audit_logs.read', 'notifications.send', 'backorders.manage',
      ],
    },
    products: adminProductRows,
    orders: adminOrderRows,
    profiles: adminProfileRows,
    applications: adminApplicationRows,
  });

  await page.goto('/admin');
  await expect(page.getByText('最高管理員')).toBeVisible();
  await openAdminSection(page, /待補商品/);
  await expect(page.getByRole('heading', { name: '待補商品' })).toBeVisible();
});

test('商品小編只載入商品且無法看到營運、會員、叫貨與進貨成本', async ({ page }) => {
  const requestedUrls: string[] = [];
  let savedRequest: Record<string, any> | null = null;
  page.on('request', request => {
    if (request.url().includes('/rest/v1/')) requestedUrls.push(request.url());
  });
  await mockEcladoApis(page, {
    authUser: { ...adminUser(), id: 'catalog-editor-1', email: 'editor@example.com' },
    backofficeAccess: {
      role: 'catalog_editor',
      permissions: ['catalog.read', 'catalog.write'],
    },
    products: adminProductRows.map(product => product.id === 2 ? {
      ...product,
      features: ['多重胜肽複合修護', '深層長效補水'],
    } : product),
    productVariants: adminProductVariants.map(variant => ({
      ...variant,
      procurement_unit_cost_usd: 12.34,
    })),
    orders: adminOrderRows,
    profiles: adminProfileRows,
    applications: adminApplicationRows,
    onProductWithVariantsSave: request => { savedRequest = request; },
  });

  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: '商品 & 庫存' })).toBeVisible();
  await expect(page.getByText('商品小編')).toBeVisible();
  for (const menuName of ['儀表板', '訂單管理', '叫貨管理', '活動管理', '會員管理', '操作紀錄', '營業分析']) {
    await expect(page.getByRole('button', { name: menuName, exact: true })).toHaveCount(0);
  }

  expect(requestedUrls.some(url => url.includes('/rpc/get_admin_catalog'))).toBe(true);
  for (const forbiddenPath of [
    '/orders', '/profiles', '/professional_applications',
    '/rpc/get_admin_order_payment_methods', '/rpc/get_admin_order_payment_details',
    '/rpc/get_procurement_management_data',
  ]) {
    expect(requestedUrls.some(url => url.includes(forbiddenPath))).toBe(false);
  }

  const productRow = page.getByText('胜肽修護精華液').locator('xpath=ancestor::tr');
  await productRow.getByRole('button', { name: '編輯' }).click();
  const panel = page.locator('.detail-panel');
  await expect(panel.getByText('進貨 USD', { exact: true })).toHaveCount(0);
  await expect(panel.getByLabel(/進貨 USD 單價/)).toHaveCount(0);
  const featureTop = await panel.getByText('商品特色', { exact: true }).evaluate(element => element.getBoundingClientRect().top);
  const descriptionTop = await panel.getByText('商品描述', { exact: true }).evaluate(element => element.getBoundingClientRect().top);
  expect(featureTop).toBeLessThan(descriptionTop);
  await expect(panel.getByRole('textbox', { name: '商品特色 1', exact: true })).toHaveValue('多重胜肽複合修護');
  await panel.getByRole('textbox', { name: '商品特色 1', exact: true }).fill('多重胜肽集中修護');
  await panel.getByRole('button', { name: '+ 新增特色' }).click();
  await panel.getByRole('textbox', { name: '商品特色 3', exact: true }).fill('提升肌膚保水度');
  await panel.getByLabel('規格 1 市場價').fill('4100');
  await panel.getByRole('button', { name: '儲存' }).click();

  await expect.poll(() => savedRequest).not.toBeNull();
  expect(savedRequest?.p_product?.features).toEqual([
    '多重胜肽集中修護',
    '深層長效補水',
    '提升肌膚保水度',
  ]);
  expect(savedRequest?.p_variants?.[0]).not.toHaveProperty('procurement_unit_cost_usd');
});

test('尚未確認重複收款時，詳情只顯示該筆的收款核對紀錄', async ({ page }) => {
  const order = adminOrderRows[0];
  await mockAdminApis(page);
  await page.route('**/rest/v1/rpc/get_admin_storefront_payment_followups', route => route.fulfill({json:{
    retained:null,refunds:[],reviews:[],issues:[{ order_id:order.id,provider_order_no:order.id,issue:'late_payment' }],
  }}));
  await page.goto('/admin');
  await openAdminSection(page,/訂單管理/);
  await page.getByText(order.id,{exact:true}).click();
  const detail=page.getByRole('dialog',{name:'訂單詳情'});
  await detail.getByText('收款核對紀錄',{exact:true}).click();
  await expect(detail.getByText('訂單結束後收到款項',{exact:false})).toBeVisible();
  await expect(detail.getByRole('region',{name:'重複付款與退款紀錄'})).toHaveCount(0);
  await expect(detail.getByRole('button',{name:'儲存退款紀錄'})).toHaveCount(0);
});

test('訂單管理以 user_id 區分訪客與一般會員', async ({ page }) => {
  const guestOrder = {
    ...adminOrderRows[0],
    id: 'E2E-GUEST-ORDER-001',
    member: '訪客買家',
    email: 'guest@example.com',
    phone: '0933333444',
    user_id: null,
  };
  await mockAdminApis(page, { orders: [...adminOrderRows, guestOrder] });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);

  await expect(page.locator('th', { hasText: '訂購人' })).toHaveCount(1);
  const guestRow = page.getByRole('row').filter({ hasText: 'E2E-GUEST-ORDER-001' });
  await expect(guestRow.getByText('訪客', { exact: true })).toBeVisible();
  const memberRow = page.getByRole('row').filter({ hasText: 'E2E-ORDER-001' });
  await expect(memberRow.getByText('一般會員', { exact: true })).toBeVisible();

  await guestRow.click();
  const details = page.getByRole('dialog', { name: '訂單詳情' });
  await expect(details.getByText('訂購人', { exact: true })).toBeVisible();
  await expect(details.getByText('訪客', { exact: true })).toBeVisible();
});

test('叫貨管理可多選商品、查看庫存、計算雙幣別並匯出三種格式', async ({ page }, testInfo) => {
  let savedRequest: Record<string, unknown> | undefined;
  await mockAdminApis(page, { onPurchaseOrderSave: request => { savedRequest = request; } });
  await page.goto('/admin');
  await openAdminSection(page, /叫貨管理/);

  await expect(page.getByRole('heading', { name: '叫貨管理' })).toBeVisible();
  await page.getByRole('button', { name: /建立叫貨單/ }).click();
  await page.getByRole('button', { name: /選擇商品/ }).click();

  const picker = page.getByRole('dialog', { name: '選擇叫貨商品' });
  await expect(picker.getByText('E-96A · 氧氣泡泡 · 120g')).toBeVisible();
  await expect(picker.getByText('庫存 11')).toBeVisible();
  const missingCost = picker.getByText('239 · 精萃防曬乳 · 50g').locator('xpath=ancestor::label');
  await expect(missingCost.getByText('進貨成本 尚未設定')).toBeVisible();
  await expect(missingCost.locator('input[type="checkbox"]')).toBeDisabled();
  await picker.getByText('E-96A · 氧氣泡泡 · 120g').click();
  await picker.getByText('F-63 · VONO煥膚組 · 1set').click();
  await picker.getByRole('button', { name: '加入 2 項商品' }).click();

  await page.getByLabel('氧氣泡泡 數量').fill('10');
  await page.getByLabel('VONO煥膚組 數量').fill('5');
  await page.getByLabel('美金兌台幣匯率').fill('32.5');
  await expect(page.getByText('USD$194.45')).toBeVisible();
  await expect(page.getByText('NT$6,320')).toBeVisible();
  await expect(page.getByLabel('收件地址')).toHaveValue(/우리무역/);

  await page.getByRole('button', { name: '確認建立' }).click();
  await expect(page.getByRole('heading', { name: 'PO-20260827-0001' })).toBeVisible();
  await expect(page.getByText('待下單').first()).toBeVisible();
  expect(savedRequest?.p_order).toMatchObject({ shipping_address: { address_text: expect.any(String) } });
  expect(savedRequest?.p_order).not.toHaveProperty('supplier_id');
  expect(savedRequest?.p_items).toEqual(expect.arrayContaining([
    expect.objectContaining({ product_variant_id: 1 }),
    expect.objectContaining({ product_variant_id: 3 }),
  ]));
  expect(Object.keys((savedRequest?.p_order as { shipping_address: Record<string, unknown> }).shipping_address)).toEqual(['address_text']);
  await expect(page.getByRole('button', { name: '永久刪除' })).toBeVisible();
  await expect(page.getByLabel('叫貨單狀態').locator('option[value="cancelled"]')).toHaveCount(0);
  await page.getByRole('button', { name: '編輯' }).click();
  await expect(page.getByRole('heading', { name: '編輯 PO-20260827-0001' })).toBeVisible();
  await expect(page.getByRole('button', { name: '儲存變更' })).toBeVisible();
  await expect(page.getByRole('button', { name: '儲存草稿' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '確認建立' })).toHaveCount(0);
  await page.getByRole('button', { name: '儲存變更' }).click();
  await expect(page.getByText('待下單').first()).toBeVisible();
  await page.getByRole('button', { name: '預覽與匯出' }).click();

  const preview = page.getByRole('dialog', { name: '叫貨單預覽' });
  await expect(preview.getByText('PURCHASE ORDER')).toBeVisible();
  await expect(preview.getByText('Total:', { exact: true })).toBeVisible();
  await expect(preview.getByText('TWD Estimated Total')).toHaveCount(0);
  await expect(preview.getByText('Exchange Rate')).toHaveCount(0);
  for (const [buttonName, extension] of [['匯出 Excel', '.xlsx'], ['匯出 PNG', '.png'], ['匯出 PDF', '.pdf']] as const) {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      preview.getByRole('button', { name: buttonName }).click(),
    ]);
    expect(download.suggestedFilename()).toContain(extension);
    await download.saveAs(testInfo.outputPath(`purchase-order${extension}`));
  }
});

test('叫貨單草稿可不填地址儲存並永久刪除，後期狀態不可降級後刪除', async ({ page }) => {
  const deletedIds: number[] = [];
  await mockAdminApis(page, { onPurchaseOrderDelete: id => deletedIds.push(id) });
  await page.goto('/admin');
  await openAdminSection(page, /叫貨管理/);
  await page.getByRole('button', { name: /建立叫貨單/ }).click();
  await page.getByRole('button', { name: /選擇商品/ }).click();
  const picker = page.getByRole('dialog', { name: '選擇叫貨商品' });
  await picker.getByText('E-96A · 氧氣泡泡 · 120g').click();
  await picker.getByRole('button', { name: '加入 1 項商品' }).click();
  await page.getByLabel('收件地址').fill('');
  await page.getByRole('button', { name: '儲存草稿' }).click();

  await expect(page.getByRole('heading', { name: 'PO-20260827-0001' })).toBeVisible();
  await expect(page.getByText('請填寫收件地址。')).toHaveCount(0);
  page.once('dialog', async dialog => {
    expect(dialog.message()).toContain('PO-20260827-0001');
    await dialog.accept();
  });
  await page.getByRole('button', { name: '永久刪除' }).click();
  await expect(page.getByRole('heading', { name: '叫貨管理' })).toBeVisible();
  await expect(page.getByText('尚未建立叫貨單')).toBeVisible();
  expect(deletedIds).toEqual([1]);

  await page.getByRole('button', { name: /建立叫貨單/ }).click();
  await page.getByRole('button', { name: /選擇商品/ }).click();
  await page.getByRole('dialog', { name: '選擇叫貨商品' }).getByText('F-63 · VONO煥膚組 · 1set').click();
  await page.getByRole('dialog', { name: '選擇叫貨商品' }).getByRole('button', { name: '加入 1 項商品' }).click();
  await page.getByRole('button', { name: '確認建立' }).click();
  const status = page.getByLabel('叫貨單狀態');
  await status.selectOption('ordered');
  await expect(status.locator('option[value="draft"]')).toHaveCount(0);
  await expect(status.locator('option[value="pending"]')).toHaveCount(0);
  await expect(status.locator('option[value="cancelled"]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '永久刪除' })).toHaveCount(0);
});

test('後台側邊欄將操作紀錄歸在會員分類', async ({ page }) => {
  await mockAdminApis(page);

  await page.goto('/admin');
  if ((page.viewportSize()?.width || 0) <= 900) {
    await page.getByRole('button', { name: '開啟選單' }).click();
  }

  const navGroups = page.locator('.app-sidebar nav > div');
  const operationsGroup = navGroups.filter({ has: page.getByText('營運', { exact: true }) });
  const membersGroup = navGroups.filter({ has: page.getByText('會員', { exact: true }) });

  await expect(operationsGroup.getByRole('button', { name: '操作紀錄', exact: true })).toHaveCount(0);
  await expect(membersGroup.getByRole('button', { name: '操作紀錄', exact: true })).toBeVisible();
  await membersGroup.getByRole('button', { name: '操作紀錄', exact: true }).click();
  await expect(page.getByRole('heading', { name: '操作紀錄' })).toBeVisible();
});

test('後台切換左側導覽時主內容自動回到頂部', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 700 });
  await mockAdminApis(page, { profiles: [
    ...adminProfileRows,
    ...Array.from({ length: 12 }, (_, index) => ({ ...adminProfileRows[0], id: `scroll-member-${index}`, name: `捲動測試會員 ${index}`, email: `scroll-${index}@example.test` })),
  ] });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await expect(page.locator('.app-main').getByText('捲動測試會員 0', { exact: true })).toHaveCount(1);
  await page.evaluate(() => {
    const main = document.querySelector('.app-main');
    if (main) main.scrollTop = main.scrollHeight;
    window.scrollTo(0, document.documentElement.scrollHeight);
  });
  await expect.poll(() => page.evaluate(() => Math.max(window.scrollY, document.querySelector('.app-main')?.scrollTop || 0))).toBeGreaterThan(0);

  await openAdminSection(page, /商品 & 庫存/);
  await expect.poll(() => page.evaluate(() => ({
    windowTop: window.scrollY,
    mainTop: document.querySelector('.app-main')?.scrollTop || 0,
  }))).toEqual({ windowTop: 0, mainTop: 0 });
});

test('儀表板最新訂單的查看全部會前往訂單管理', async ({ page }) => {
  await mockAdminApis(page);

  await page.goto('/admin');
  await page.getByRole('button', { name: '查看全部' }).click();

  await expect(page.getByRole('heading', { name: '訂單管理' })).toBeVisible();
  await expect(page.getByRole('button', { name: '全部', exact: true }).first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('E2E-ORDER-001')).toBeVisible();
  await expect(page.getByText('E2E-ORDER-002')).toBeVisible();

  await openAdminSection(page, /商品 & 庫存/);
  await openAdminSection(page, /訂單管理/);
  await expect(page.getByRole('button', { name: '全部', exact: true }).first()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('E2E-ORDER-001')).toBeVisible();
  await expect(page.getByText('E2E-ORDER-002')).toBeVisible();
});

test('後台資料為空時維持空狀態，不顯示本機示範商品、會員或訂單', async ({ page }) => {
  await mockAdminApis(page, {
    products: [],
    orders: [],
    profiles: [],
    applications: [],
  });

  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: '儀表板' })).toBeVisible();
  await expect(page.getByText('NT$ 0').first()).toBeVisible();
  await expect(page.getByText('ECL-20260504-0044')).toHaveCount(0);
  await expect(page.getByText('深層清潔泡沫洗面乳')).toHaveCount(0);
  await expect(page.getByText('林小美')).toHaveCount(0);
});

test('後台權限以資料庫 allow-list 為準，不再只相信管理員 Email', async ({ page }) => {
  await mockAdminApis(page, {
    authUser: adminUser(),
    adminAccess: false,
  });

  await page.goto('/admin');
  await expect(page.getByText('管理後台 · 請登入')).toBeVisible();
  await expect(page.getByRole('heading', { name: '儀表板' })).toHaveCount(0);
});

test('商品、訂單與會員列表響應式切換，詳情使用抽屜且不撐寬頁面', async ({ page }) => {
  await mockAdminApis(page, { productVariants: adminProductVariants });
  await page.goto('/admin');

  const assertDrawer = async (label: string) => {
    const drawer = page.getByRole('dialog', { name: label });
    await expect(drawer).toBeVisible();
    if (label === '訂單詳情') await expect(drawer.getByText('商品明細', { exact: true })).toBeVisible();
    await expect(drawer).toHaveCSS('position', 'fixed');
    const layout = await drawer.evaluate(element => ({
      position: getComputedStyle(element).position,
      width: element.getBoundingClientRect().width,
      viewportWidth: window.innerWidth,
      pageWidth: document.documentElement.scrollWidth,
    }));
    expect(layout.position).toBe('fixed');
    expect(layout.width).toBeLessThanOrEqual(layout.viewportWidth + 0.5);
    expect(layout.pageWidth).toBeLessThanOrEqual(layout.viewportWidth + 0.5);
  };

  const assertResponsiveList = async () => {
    const table = page.locator('.responsive-admin-table').first();
    await expect(table.locator('tbody tr').first()).toBeVisible();
    const layout = await table.evaluate(element => ({
      viewportWidth: window.innerWidth,
      headDisplay: getComputedStyle(element.querySelector('thead')!).display,
      rowDisplay: getComputedStyle(element.querySelector('tbody tr')!).display,
      pageWidth: document.documentElement.scrollWidth,
    }));
    expect(layout.pageWidth).toBeLessThanOrEqual(layout.viewportWidth + 0.5);
    if (layout.viewportWidth <= 1180) {
      expect(layout.headDisplay).toBe('none');
      expect(layout.rowDisplay).toBe('grid');
    } else {
      expect(layout.headDisplay).not.toBe('none');
      expect(layout.rowDisplay).toBe('table-row');
    }
  };

  await openAdminSection(page, /商品 & 庫存/);
  await assertResponsiveList();
  const productRow = page.getByText('胜肽修護精華液').locator('xpath=ancestor::tr');
  const productColumns = await productRow.evaluate(row => {
    const cells = Array.from(row.querySelectorAll('td'));
    const styleOf = (index: number) => {
      const cell = cells[index];
      const style = getComputedStyle(cell);
      return {
        width: cell.getBoundingClientRect().width,
        whiteSpace: style.whiteSpace,
        overflow: style.overflow,
        textOverflow: style.textOverflow,
      };
    };
    return {
      viewportWidth: window.innerWidth,
      category: styleOf(1),
      series: styleOf(2),
      productType: styleOf(6),
    };
  });
  if (productColumns.viewportWidth > 1180) {
    expect(productColumns.productType.width).toBeGreaterThanOrEqual(80);
    expect(productColumns.productType.whiteSpace).toBe('nowrap');
    expect(productColumns.category).toMatchObject({
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    });
    expect(productColumns.series).toMatchObject({
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
    });
  }
  await productRow.getByRole('button', { name: '編輯' }).click();
  await assertDrawer('編輯商品');
  await page.getByRole('dialog', { name: '編輯商品' }).getByRole('button', { name: '關閉商品編輯' }).click();
  await expect(page.getByRole('dialog', { name: '編輯商品' })).toHaveCount(0);

  await openAdminSection(page, /訂單管理/);
  await expect(page.getByRole('heading', { name: '訂單管理', exact: true })).toBeVisible();
  await assertResponsiveList();
  const orderViewport = page.viewportSize()!;
  if (orderViewport.width <= 900) await page.setViewportSize({ ...orderViewport, width: 320 });
  const search = page.getByRole('searchbox', { name: '搜尋訂單' });
  for (const label of ['批次編輯', '結束編輯']) {
    const button = page.getByRole('button', { name: label, exact: true });
    await expect(button).toBeVisible();
    const inputBox = (await search.boundingBox())!;
    const buttonBox = (await button.boundingBox())!;
    expect(Math.abs(inputBox.y + inputBox.height / 2 - buttonBox.y - buttonBox.height / 2)).toBeLessThan(1);
    expect(inputBox.x + inputBox.width).toBeLessThan(buttonBox.x);
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await button.click();
  }
  if (orderViewport.width <= 900) await page.setViewportSize(orderViewport);
  await page.getByText('E2E-ORDER-001').first().click();
  await assertDrawer('訂單詳情');
  const orderDialog = page.getByRole('dialog', { name: '訂單詳情' });
  if ((page.viewportSize()?.width || 0) <= 900) {
    await expect(orderDialog.locator('button[aria-label="關閉訂單詳情"]')).toBeHidden();
    await orderDialog.getByRole('button', { name: '← 返回' }).click();
  } else {
    await orderDialog.getByRole('button', { name: '關閉訂單詳情' }).click();
  }

  await openAdminSection(page, /會員管理/);
  await expect(page.getByRole('heading', { name: '會員管理', exact: true })).toBeVisible();
  await assertResponsiveList();
  await page.locator('.admin-members-table td[data-label="姓名"]').filter({ hasText: /^測試會員$/ }).click();
  await assertDrawer('會員詳情');
  await page.getByRole('dialog', { name: '會員詳情' }).getByRole('button', { name: '關閉會員詳情' }).click();
});

test('手機上一頁會關閉後台詳情，商品未儲存時先確認', async ({ page }) => {
  await mockAdminApis(page, { productVariants: adminProductVariants });
  await page.goto('/admin');

  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-ORDER-001').first().click();
  const orderDetails = page.getByRole('dialog', { name: '訂單詳情' });
  await expect(orderDetails).toBeVisible();
  if ((page.viewportSize()?.width || 0) <= 900) {
    await expect(orderDetails.getByRole('button', { name: '← 返回' })).toBeVisible();
  }
  await page.goBack();
  await expect(orderDetails).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '訂單管理' })).toBeVisible();

  await openAdminSection(page, /會員管理/);
  await page.locator('.admin-members-table td[data-label="姓名"]').filter({ hasText: /^測試會員$/ }).click();
  const memberDetails = page.getByRole('dialog', { name: '會員詳情' });
  await expect(memberDetails).toBeVisible();
  await page.goBack();
  await expect(memberDetails).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '會員管理' })).toBeVisible();

  await openAdminSection(page, /商品 & 庫存/);
  await page.getByText('胜肽修護精華液').locator('xpath=ancestor::tr').getByRole('button', { name: '編輯' }).click();
  const productEditor = page.getByRole('dialog', { name: '編輯商品' });
  await productEditor.getByLabel('中文名稱').fill('尚未儲存的名稱');

  page.once('dialog', dialog => dialog.dismiss());
  await page.goBack();
  await expect(productEditor).toBeVisible();

  page.once('dialog', dialog => dialog.accept());
  await page.goBack();
  await expect(productEditor).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '商品 & 庫存' })).toBeVisible();
});

test('儀表板顯示待處理資訊，點待審核申請可前往會員審核列表', async ({ page }) => {
  await mockAdminApis(page);

  await page.goto('/admin');
  await expect(page.getByText('可安排後續出貨')).toBeVisible();
  await expect(page.getByText('點擊前往會員管理審核')).toBeVisible();
  await expect(page.getByText('胜肽修護精華液').first()).toBeVisible();

  await page.getByText('點擊前往會員管理審核').click();
  await expect(page.getByRole('heading', { name: '會員管理' })).toBeVisible();
  await expect(page.getByText('審核中會員')).toBeVisible();
});

test('儀表板六個月柱狀圖皆有有效背景色，歷史月份使用透明度', async ({ page }) => {
  await mockAdminApis(page);
  await page.goto('/admin');
  // Month labels identify each bar without depending on the current calendar month.
  const months = page.getByTestId('dashboard-revenue-panel').locator('span').filter({ hasText: /^\d+月$/ });
  await expect(months).toHaveCount(6);
  for (let index = 0; index < 6; index += 1) {
    const bar = months.nth(index).locator('..').locator('div').first();
    await expect(bar).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    await expect(bar).toHaveCSS('opacity', index === 5 ? '1' : '0.25');
  }
});

test('儀表板營業額與庫存警示固定上下排列，庫存內容獨立水平捲動', async ({ page }) => {
  const lowStockProducts = Array.from({ length: 10 }, (_, index) => ({
    ...adminProductRows[index % adminProductRows.length],
    id: 100 + index,
    name_zh: `低庫存測試商品 ${index + 1}`,
    stock: 0,
    min_stock: 3,
  }));
  await mockAdminApis(page, { products: lowStockProducts });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/admin');

  const revenuePanel = page.getByTestId('dashboard-revenue-panel');
  const stockPanel = page.getByTestId('dashboard-low-stock-panel');
  const stockScroll = page.getByTestId('dashboard-low-stock-scroll');
  const revenueBox = await revenuePanel.boundingBox();
  const stockBox = await stockPanel.boundingBox();

  expect(revenueBox).not.toBeNull();
  expect(stockBox).not.toBeNull();
  expect(stockBox!.y).toBeGreaterThan(revenueBox!.y + revenueBox!.height);
  expect(Math.abs(stockBox!.x - revenueBox!.x)).toBeLessThan(2);
  expect(Math.abs(stockBox!.width - revenueBox!.width)).toBeLessThan(2);

  const overflow = await stockScroll.evaluate(element => ({
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
    pageScrollWidth: document.documentElement.scrollWidth,
    pageClientWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.scrollWidth).toBeGreaterThan(overflow.clientWidth);
  expect(overflow.pageScrollWidth).toBeLessThanOrEqual(overflow.pageClientWidth);
});

test('訂單列表由伺服器分頁與搜尋，啟動不讀明細或完整資料', async ({ page }) => {
  const rows = Array.from({length:63},(_,i)=>({...adminOrderRows[0], id:`PAGE-${String(i).padStart(3,'0')}`, status:'paid', payment_method:'atm'}));
  await mockAdminApis(page,{orders:rows});
  const queries: Record<string,any>[]=[];
  let detailReads=0; let fullReads=0;
  page.on('request',request=>{
    const path=new URL(request.url()).pathname;
    if(path.endsWith('/get_admin_orders_page')) queries.push(request.postDataJSON());
    if(path.endsWith('/get_admin_order_detail')) detailReads++;
    if(path==='/rest/v1/orders'||path==='/rest/v1/profiles'||/\/rpc\/get_admin_(order_payment_details|inventory_allocations|catalog|shipping_groups)$/.test(path))fullReads++;
  });
  await page.goto('/admin'); await openAdminSection(page,/訂單管理/);
  const table=page.locator('.admin-orders-table tbody');
  await expect(table.locator('tr')).toHaveCount(50);
  await expect(page.getByRole('navigation',{name:'訂單分頁'})).toContainText('共 63 筆 · 第 1 / 2 頁');
  expect(detailReads).toBe(0); expect(fullReads).toBe(0);
  await page.getByRole('button', { name: '批次編輯', exact: true }).click();
  await page.getByRole('checkbox', { name: '全選本頁' }).check();
  await expect(page.getByText('已選 50 筆')).toBeVisible();
  await page.getByRole('button',{name:'下一頁',exact:true}).click();
  await expect(table.locator('tr')).toHaveCount(13);
  await expect(page.getByText('已選 0 筆')).toBeVisible();
  await expect(page.getByText('PAGE-062',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'下一頁',exact:true})).toBeDisabled();
  await page.getByLabel('搜尋訂單',{exact:true}).fill('PAGE-001');
  await expect(table.locator('tr')).toHaveCount(1);
  await expect(page.getByText('PAGE-001',{exact:true})).toBeVisible();
  await expect(page.getByRole('navigation',{name:'訂單分頁'})).toContainText('第 1 / 1 頁');
  expect(queries.at(-1)).toMatchObject({p_page:1,p_search:'PAGE-001'});
  await page.getByText('PAGE-001',{exact:true}).click();
  await expect(page.getByRole('dialog',{name:'訂單詳情'}).getByText('商品明細',{exact:true})).toBeVisible();
  expect(detailReads).toBe(1); expect(fullReads).toBe(0);
});

test('訂單多選更新前須確認，逐筆寫入並回報部分失敗', async ({ page }) => {
  const rows = ['BULK-OK', 'BULK-STALE', 'BULK-BLOCKED', 'BULK-CURRENT', 'BULK-HISTORY'].map((id, index) => ({
    ...adminOrderRows[0], id, status: index === 3 ? 'preparing' : 'paid',
    order_source: index === 4 ? 'historical_manual' : 'online',
  }));
  const writes: string[] = [];
  await mockAdminApis(page, {
    orders: rows, onOrderUpdate: (_, url) => writes.push(new URL(url).searchParams.get('id') || ''),
  });
  await page.route('**/rest/v1/orders?**', async route => {
    const query = new URL(route.request().url()).searchParams;
    if (route.request().method() === 'PATCH' && query.get('id') === 'eq.BULK-BLOCKED') {
      return route.fulfill({ status: 400, json: { message: '庫存規則阻擋此更新' } });
    }
    if (route.request().method() === 'PATCH' && query.get('id') === 'eq.BULK-STALE') {
      expect(query.get('status')).toBe('eq.paid');
      return route.fulfill({ json: [] });
    }
    await route.fallback();
  });
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  const edit = page.getByRole('button', { name: '批次編輯', exact: true });
  const finish = page.getByRole('button', { name: '結束編輯', exact: true });
  const firstOrder = page.getByRole('checkbox', { name: '選取訂單 BULK-OK' });
  const selectPage = page.getByRole('checkbox', { name: '全選本頁' });
  await expect(edit).toHaveAttribute('aria-expanded', 'false');
  await expect(firstOrder).toHaveCount(0);
  await expect(selectPage).toHaveCount(0);
  await edit.click();
  await expect(finish).toHaveAttribute('aria-expanded', 'true');
  await firstOrder.check();
  await finish.click();
  await expect(firstOrder).toHaveCount(0);
  await expect(selectPage).toHaveCount(0);
  await edit.click();
  await expect(firstOrder).not.toBeChecked();
  await firstOrder.check();
  await expect(page.getByRole('dialog', { name: '訂單詳情' })).toHaveCount(0);
  await expect(selectPage).toHaveJSProperty('indeterminate', true);
  await selectPage.check();
  await expect(page.getByText('已選 4 筆')).toBeVisible();
  await expect(page.getByRole('checkbox', { name: '選取訂單 BULK-HISTORY' })).toHaveCount(0);
  await page.getByRole('combobox', { name: '批次目標狀態' }).selectOption('preparing');
  const update = page.getByRole('button', { name: '批次更新' });
  const dialog = page.getByRole('dialog', { name: '確認批次更新訂單狀態' });
  await update.click();
  await expect(dialog).toContainText('將 3 筆訂單改為「備貨中」');
  await dialog.getByRole('button', { name: '返回' }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toEqual([]);

  await update.click();
  await dialog.getByRole('button', { name: '確認更新' }).click();
  await expect(page.getByText(/成功 1 筆，失敗 2 筆/)).toBeVisible();
  await expect(page.getByText(/BULK-STALE：訂單已變更/)).toBeVisible();
  await expect(page.getByText('BULK-BLOCKED：庫存規則阻擋此更新')).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'BULK-OK' }).getByRole('combobox')).toHaveValue('preparing');
  await expect(page.getByText('已選 2 筆')).toBeVisible();
  expect(writes).toEqual(['eq.BULK-OK']);

  await page.getByRole('button', { name: '已付款', exact: true }).click();
  await expect(page.getByRole('checkbox', { name: '選取訂單 BULK-BLOCKED' })).not.toBeChecked();
  await expect(page.getByText('已選 0 筆')).toBeVisible();
});

test('訂單批次出貨逐筆使用托運單號，缺少單號時保留原狀態', async ({ page }) => {
  const orders = ['BULK-SHIP', 'BULK-NO-TRACKING', 'BULK-PICKUP'].map(id => ({
    ...adminOrderRows[1], id, status: 'preparing', tracking: '',
    fulfillment_method: id === 'BULK-PICKUP' ? 'onsite_pickup' : 'delivery',
  }));
  const notices: Record<string, unknown>[] = [];
  await mockAdminApis(page, { orders, onLinePush: body => notices.push(body) });
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByRole('button', { name: '批次編輯', exact: true }).click();
  await page.getByRole('checkbox', { name: '全選本頁' }).check();
  const target = page.getByRole('combobox', { name: '批次目標狀態' });
  await expect(target.locator('option[value="shipped"]')).toHaveCount(0);
  await page.getByRole('checkbox', { name: '選取訂單 BULK-PICKUP' }).uncheck();
  await target.selectOption('shipped');
  await page.getByRole('button', { name: '批次更新' }).click();
  const dialog = page.getByRole('dialog', { name: '確認批次更新訂單狀態' });
  await dialog.getByLabel('BULK-SHIP', { exact: true }).fill('SF987654321');
  await dialog.getByRole('button', { name: '確認更新' }).click();
  await expect(page.getByText(/成功 1 筆，失敗 1 筆/)).toBeVisible();
  await expect(page.getByText(/BULK-NO-TRACKING：請先輸入順豐托運單號/)).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'BULK-NO-TRACKING' }).getByRole('combobox')).toHaveValue('preparing');
  expect(notices).toEqual([expect.objectContaining({ orderId: 'BULK-SHIP', tracking: 'SF987654321', type: 'shipment' })]);
});

test('訂單批次標記已付款會先按個別訂單確認收款，再嘗試更新狀態', async ({ page }) => {
  const orders = [
    { ...adminOrderRows[0], status: 'unpaid' },
    { ...adminOrderRows[1], status: 'unpaid' },
  ];
  const actions: string[] = [];
  await mockAdminApis(page, {
    orders,
    onOrderUpdate: (_, url) => {
      const query = new URL(url).searchParams;
      actions.push(`更新:${query.get('id')}:${query.get('status')}`);
    },
  });
  await page.route('**/rest/v1/rpc/get_admin_reward_payment_requirement', route =>
    route.fulfill({ json: { applicable: true, confirmed: false } }));
  await page.route('**/rest/v1/rpc/confirm_admin_instructor_reward_payment', route => {
    const body = route.request().postDataJSON();
    expect(body.p_confirmed).toBe(true);
    actions.push(`收款:${body.p_order_id}`);
    return body.p_order_id === orders[1].id
      ? route.fulfill({ status: 400, json: { message: '收款確認失敗' } })
      : route.fulfill({ json: { confirmed: true } });
  });
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByRole('button', { name: '批次編輯', exact: true }).click();
  await page.getByRole('checkbox', { name: '全選本頁' }).check();
  await page.getByRole('combobox', { name: '批次目標狀態' }).selectOption('paid');
  await page.getByRole('button', { name: '批次更新' }).click();
  const dialog = page.getByRole('dialog', { name: '確認批次更新訂單狀態' });
  await expect(dialog).toContainText('請確認每筆訂單均已收到全額應付款項');
  expect(actions).toEqual([]);
  await dialog.getByRole('button', { name: '確認更新' }).click();
  await expect(page.getByText(/成功 1 筆，失敗 1 筆/)).toBeVisible();
  await expect(page.getByText('E2E-ORDER-002：收款確認失敗', { exact: true })).toBeVisible();
  expect(actions).toEqual(['收款:E2E-ORDER-001', '更新:eq.E2E-ORDER-001:eq.unpaid', '收款:E2E-ORDER-002']);
});

test('僅有訂單讀取權限時不顯示訂單多選操作', async ({ page }) => {
  await mockAdminApis(page, { backofficeAccess: { role: 'order_staff', permissions: ['orders.read'] } });
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await expect(page.getByText('E2E-ORDER-001', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '批次編輯', exact: true })).toHaveCount(0);
  await expect(page.getByRole('group', { name: '訂單批次操作' })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /選取訂單/ })).toHaveCount(0);
});

test('只有訂單權限時不讀取會員選單或顯示歸戶操作', async ({ page }) => {
  await mockAdminApis(page, { backofficeAccess:{role:'admin',permissions:['orders.read','orders.write']},
    orders:[{...adminOrderRows[0],user_id:null}] });
  let profileReads=0;
  page.on('request',request=>{if(new URL(request.url()).pathname==='/rest/v1/profiles')profileReads++;});
  await page.goto('/admin'); await openAdminSection(page,/訂單管理/);
  await page.getByText('E2E-ORDER-001',{exact:true}).click();
  const panel=page.getByRole('dialog',{name:'訂單詳情'});
  await expect(panel.getByText('商品明細',{exact:true})).toBeVisible();
  await expect(panel.getByRole('button',{name:'歸戶至會員',exact:true})).toHaveCount(0);
  expect(profileReads).toBe(0);
});

test('訂單明細載入完成沿用原側欄，不再次播放進場動畫', async ({ page }) => {
  await mockAdminApis(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/rest/v1/rpc/get_admin_order_detail', async route => {
    await gate;
    await route.fallback();
  });
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-ORDER-001', { exact: true }).click();
  const panel = page.getByRole('dialog', { name: '訂單詳情' });
  await expect(panel.getByRole('status')).toHaveText('載入訂單詳情中…');
  const originalPanel = await panel.elementHandle();
  const backdrop = await page.getByRole('button', { name: '關閉訂單詳情', exact: true }).first().elementHandle();
  release();
  await expect(panel.getByText('商品明細', { exact: true })).toBeVisible();
  expect(await originalPanel!.evaluate(node => node.isConnected && node === document.querySelector('[role="dialog"][aria-label="訂單詳情"]'))).toBe(true);
  expect(await backdrop!.evaluate(node => node.isConnected)).toBe(true);
  await expect(panel.getByRole('status')).toHaveCount(0);
});

test('訂單明細慢回應在關閉或切換訂單後不會覆蓋目前詳情', async ({ page }) => {
  await mockAdminApis(page);
  let release!:()=>void; const gate=new Promise<void>(resolve=>{release=resolve;});
  await page.route('**/rest/v1/rpc/get_admin_order_detail',async route=>{
    if(route.request().postDataJSON()?.p_order_id==='E2E-ORDER-001')await gate;
    await route.fallback();
  });
  await page.goto('/admin'); await openAdminSection(page,/訂單管理/);
  await page.getByText('E2E-ORDER-001',{exact:true}).click();
  const panel=page.getByRole('dialog',{name:'訂單詳情'});
  await expect(panel.getByRole('status')).toHaveText('載入訂單詳情中…');
  await panel.getByRole('button',{name:'← 返回',exact:true}).click();
  await expect(panel).toHaveCount(0);
  await page.getByText('E2E-ORDER-002',{exact:true}).click();
  await expect(panel.getByText('商品明細',{exact:true})).toBeVisible();
  await expect(panel.getByText('E2E-ORDER-002',{exact:true})).toBeVisible();
  release();
  await expect(panel.getByText('E2E-ORDER-001',{exact:true})).toHaveCount(0);
  await page.goBack(); await expect(panel).toHaveCount(0);
});

test('訂單列表與明細失敗可各自重試且不顯示假空資料', async ({ page }) => {
  await mockAdminApis(page); let listReads=0; let detailReads=0;
  await page.route('**/rest/v1/rpc/get_admin_orders_page',route=>{
    if(++listReads===1)return route.fulfill({status:500,json:{message:'Unavailable'}});
    return route.fallback();
  });
  await page.route('**/rest/v1/rpc/get_admin_order_detail',route=>{
    if(++detailReads===1)return route.fulfill({status:500,json:{message:'Unavailable'}});
    return route.fallback();
  });
  await page.goto('/admin'); await openAdminSection(page,/訂單管理/);
  await expect(page.getByRole('alert')).toContainText('無法載入訂單列表');
  await expect(page.getByText('目前沒有訂單',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'重新載入列表'}).click();
  await page.getByText('E2E-ORDER-001',{exact:true}).click();
  const panel=page.getByRole('dialog',{name:'訂單詳情'});
  await expect(panel.getByRole('alert')).toContainText('無法載入訂單詳情');
  await expect(panel.getByRole('button',{name:'列印訂單'})).toHaveCount(0);
  await panel.getByRole('button',{name:'重新載入詳情'}).click();
  await expect(panel.getByText('商品明細',{exact:true})).toBeVisible();
});

test('訂單管理可查看明細並更新狀態', async ({ page }) => {
  const orderUpdates: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    onOrderUpdate: update => orderUpdates.push(update),
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  if ((page.viewportSize()?.width || 0) > 900) {
    await expect(page.getByRole('columnheader', { name: '付款方式' })).toBeVisible();
    await expect(page.getByRole('columnheader', { name: '付款狀態' })).toBeVisible();
  }
  await expect(page.getByText('虛擬帳號匯款').first()).toBeVisible();
  await expect(page.getByText('付款失敗').first()).toBeVisible();
  await expect(page.getByText('付款碼')).toHaveCount(0);
  await expect(page.getByText('E2E-ORDER-001').first()).toBeVisible();
  await page.getByText('E2E-ORDER-001').click();
  const detailPanel = page.getByRole('dialog', { name: '訂單詳情' });
  await expect(detailPanel).toBeVisible();
  await expect(detailPanel.getByText('30ml', { exact: true })).toBeVisible();
  await detailPanel.getByText('付款狀態', { exact: true }).click();
  await expect(detailPanel.getByText('付款嘗試：2 次')).toBeVisible();
  await expect(detailPanel.getByText('金流狀態：1C500').first()).toBeVisible();
  await expect(detailPanel.getByText('金流說明：授權未完成').first()).toBeVisible();

  await page.locator('.detail-panel select').selectOption('paid');

  await expect.poll(() => orderUpdates.some(update => update.status === 'paid')).toBe(true);
  expect(await page.getByRole('button', { name: '已付款' }).evaluate(button => button.style.background)).toBe('var(--dark)');
  await expect(page.getByRole('cell', { name: 'E2E-ORDER-001' })).toBeVisible();
  await expect(page.getByText('已付款').first()).toBeVisible();
});

test('代客訂單退貨須在頁面內確認，取消維持原狀態', async ({ page }) => {
  const order = { ...adminOrderRows[0], order_source: 'admin_assisted', status: 'shipped' };
  const updates: Record<string, unknown>[] = [];
  const nativeDialogs: string[] = [];
  page.on('dialog', async dialog => {
    nativeDialogs.push(dialog.type());
    await dialog.dismiss();
  });
  await mockAdminApis(page, { orders: [order], onOrderUpdate: patch => updates.push(patch) });
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);

  const row = page.getByRole('row').filter({ hasText: order.id });
  const listStatus = row.getByRole('combobox');
  const confirmation = page.getByRole('dialog', { name: '確認將訂單標記為退貨？' });
  await listStatus.selectOption('returned');
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByText(order.id, { exact: false })).toBeVisible();
  await expect(confirmation.getByText(/回補此訂單已扣除的庫存/)).toBeVisible();
  await expect(confirmation.getByText(/仍在原效期內的金額會退回會員帳戶/)).toBeVisible();
  await expect(confirmation.getByText(/代客單標記退貨後，無法直接改回已出貨/)).toBeVisible();
  await expect(listStatus).toHaveValue('shipped');
  expect(updates).toEqual([]);

  const cancel = confirmation.getByRole('button', { name: '取消', exact: true });
  await expect(cancel).toBeFocused();
  await cancel.click();
  await expect(confirmation).toBeHidden();
  await expect(listStatus).toHaveValue('shipped');
  await expect(listStatus).toBeFocused();
  expect(updates).toEqual([]);

  await row.getByText(order.id, { exact: true }).click();
  const detailStatus = page.getByRole('dialog', { name: '訂單詳情' }).getByRole('combobox').first();
  await detailStatus.selectOption('returned');
  await expect(confirmation).toBeVisible();
  await expect(detailStatus).toHaveValue('shipped');
  expect(updates).toEqual([]);
  await confirmation.getByRole('button', { name: '確認退貨' }).click();
  await expect.poll(() => updates).toEqual([{ status: 'returned' }]);
  await expect(confirmation).toBeHidden();
  await expect(detailStatus).toHaveValue('returned');
  expect(nativeDialogs).toEqual([]);
});

test('狀態變更紀錄放在物流追蹤下方，直接出貨時只列出實際狀態', async ({ page }, testInfo) => {
  const history = [{ from_status: 'unpaid', to_status: 'paid', changed_at: '2026-05-21T03:00:00Z' }];
  const initialLabels = ['訂單建立 · E2E-ORDER-002', '已付款 · 信用卡'];
  const initialTimes = ['2026/05/21 10:00:00', '2026/05/21 11:00:00'];
  const shippedLabel = '已出貨 · SF111222333';
  const shippedTime = '2026/05/21 13:30:00';
  await mockAdminApis(page, {
    orders: [adminOrderRows[1]],
    onOrderUpdate: update => {
      if (update.status === 'shipped') {
        history.push({ from_status: 'paid', to_status: 'shipped', changed_at: '2026-05-21T05:30:00Z' });
      }
      if (update.status === 'delivered') {
        history.push({ from_status: 'shipped', to_status: 'delivered', changed_at: '2026-05-22T07:30:00Z' });
      }
    },
  });
  await page.route('**/rest/v1/rpc/get_admin_order_status_history', route => route.fulfill({ json: history }));
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-ORDER-002', { exact: true }).click();
  const panel = page.getByRole('dialog', { name: '訂單詳情' });
  const timeline = panel.getByRole('region', { name: '訂單狀態紀錄', exact: true });
  const entries = timeline.getByRole('listitem');
  const labels = entries.locator(':scope > span');
  const times = entries.locator('time');
  const paymentSummary = panel.getByText('付款狀態', { exact: true });
  const paymentMethod = panel.getByText(/^付款方式：/);
  await expect(panel.getByText('訂單時程', { exact: true })).toHaveCount(0);
  await expect(labels).toHaveText(initialLabels);
  await expect(times).toHaveText(initialTimes);
  await expect(paymentSummary).toBeVisible();
  await expect(paymentMethod).toBeHidden();
  await paymentSummary.click();
  await expect(paymentMethod).toBeVisible();
  await paymentSummary.click();
  await expect(paymentMethod).toBeHidden();

  await panel.getByPlaceholder('輸入順豐托運單號（必填）').fill('SF111222333');
  await panel.getByRole('button', { name: '確認出貨' }).click();
  await expect(labels).toHaveText([...initialLabels, shippedLabel]);
  await expect(times).toHaveText([...initialTimes, shippedTime]);
  await panel.getByRole('combobox').first().selectOption('delivered');
  await expect(labels).toHaveText([...initialLabels, shippedLabel, '已到貨']);
  await expect(times).toHaveText([...initialTimes, shippedTime, '2026/05/22 15:30:00']);
  const tracking = panel.getByRole('link', { name: 'SF111222333', exact: true });
  const items = panel.getByText('商品明細', { exact: true });
  await expect(tracking).toBeVisible();
  const [trackingBox, historyBox, itemsBox] = await Promise.all([
    tracking.boundingBox(), timeline.boundingBox(), items.boundingBox(),
  ]);
  expect(trackingBox!.y + trackingBox!.height).toBeLessThan(historyBox!.y);
  expect(historyBox!.y + historyBox!.height).toBeLessThan(itemsBox!.y);
  await expect(paymentMethod).toBeHidden();
  await timeline.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath('order-status-history.png') });
});

test('狀態變更紀錄保留自取和補登時間，舊單缺少歷程時顯示已知紀錄', async ({ page }) => {
  await mockAdminApis(page, {
    orders: [
      { ...adminOrderRows[0], status: 'delivered', shipped_at: '2026-05-21T03:00:00Z' },
      { ...adminOrderRows[1], fulfillment_method: 'onsite_pickup', status: 'picked_up' },
      { ...adminOrderRows[0], id: 'HISTORICAL-TIMELINE', order_source: 'historical_manual', status: 'delivered' },
    ],
  });
  await page.route('**/rest/v1/rpc/get_admin_order_status_history', route => route.fulfill({
    json: route.request().postDataJSON().p_order_id === 'E2E-ORDER-002' ? [
      { from_status: 'preparing', to_status: 'ready_for_pickup', changed_at: '2026-05-21T03:00:00Z' },
      { from_status: 'ready_for_pickup', to_status: 'picked_up', changed_at: '2026-05-21T05:00:00Z' },
    ] : [],
  }));
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  const panel = page.getByRole('dialog', { name: '訂單詳情' });
  const timeline = panel.getByRole('region', { name: '訂單狀態紀錄', exact: true });
  const entries = timeline.getByRole('listitem');
  const labels = entries.locator(':scope > span');
  const times = entries.locator('time');
  const closePanel = () => panel.getByRole('button', {
    name: (page.viewportSize()?.width || 0) > 900 ? '關閉訂單詳情' : '← 返回',
    exact: true,
  }).click();
  await page.getByText('E2E-ORDER-001', { exact: true }).click();
  await expect(labels).toHaveText(['訂單建立 · E2E-ORDER-001']);
  await expect(times).toHaveText(['2026/05/21 09:00:00']);
  await expect(timeline.getByText('尚無狀態變更紀錄。')).toBeVisible();
  await closePanel();

  await page.getByText('E2E-ORDER-002', { exact: true }).click();
  await expect(labels).toHaveText(['訂單建立 · E2E-ORDER-002', '可取貨', '已取貨']);
  await expect(times).toHaveText(['2026/05/21 10:00:00', '2026/05/21 11:00:00', '2026/05/21 13:00:00']);
  await closePanel();

  await page.getByText('HISTORICAL-TIMELINE', { exact: true }).click();
  await expect(labels).toHaveText(['補登建立 · HISTORICAL-TIMELINE']);
  await expect(times).toHaveText(['2026/05/21 09:00:00']);
});

test('訂單付款區分 API 成功與信用卡內層 3D 失敗，顯示銀行碼與查核建議', async ({ page }) => {
  await mockAdminApis(page);
  await page.route('**/rest/v1/rpc/get_admin_order_payment_diagnostics', route => route.fulfill({ json: [
    { id:'query-1',attempt_no:2,source:'query',api_service:'OrderQuery',api_status:'S',api_message_code:'S0000',pay_status:'1C200',recorded_at:'2026-10-23T02:10:00Z' },
    { id:'failure-1',attempt_no:2,source:'notify',api_service:'OrderPayQuery',api_status:'S',api_message_code:'S0000',transaction_status:'F',transaction_type:'PayOut',transaction_message_code:'E2720',auth_response_code:'N7',recorded_at:'2026-10-23T02:00:00Z' },
  ] }));
  await page.goto('/admin'); await openAdminSection(page,/訂單管理/);
  await page.getByText('E2E-ORDER-001',{exact:true}).click();
  const panel=page.getByRole('dialog',{name:'訂單詳情'});
  const diagnostics=panel.getByRole('region',{name:'永豐付款診斷'});
  await panel.getByText('付款狀態', { exact: true }).click();
  await expect(diagnostics.getByText('最近明確資訊：信用卡 3D 驗證失敗')).toBeVisible();
  await expect(diagnostics.getByText('API 執行：成功（S） · S0000 處理成功',{exact:true}).first()).toBeVisible();
  await expect(diagnostics.getByText('內層交易結果：失敗（F） · E2720 3D 驗證失敗',{exact:true}).first()).toBeVisible();
  await expect(diagnostics.getByText('信用卡回應碼：N7（規格未列出對照，需向永豐確認）').first()).toBeVisible();
  await expect(diagnostics.getByText(/無法僅憑此碼判定簡訊或密碼輸入有誤/).first()).toBeVisible();
  await diagnostics.getByText('查看銀行診斷紀錄（最近 2 筆）',{exact:true}).click();
  await expect(diagnostics.getByText('銀行交易狀態：1C200 · 待付款')).toBeVisible();
  await diagnostics.scrollIntoViewIfNeeded();
  await page.screenshot({path: test.info().outputPath('sinopac-diagnostics.png')});
});

test('付款診斷顯示永豐建單備註長度錯誤', async ({ page }) => {
  await mockAdminApis(page);
  await page.route('**/rest/v1/rpc/get_admin_order_payment_diagnostics', route => route.fulfill({ json: [
    { id:'create-1', attempt_no:1, source:'create', api_service:'OrderCreate', api_status:'F', api_message_code:'E1401', recorded_at:'2026-11-06T18:54:49Z' },
  ] }));
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-ORDER-001', { exact:true }).click();
  await page.getByRole('dialog', { name: '訂單詳情' }).getByText('付款狀態', { exact: true }).click();
  const diagnostics = page.getByRole('region', { name:'永豐付款診斷' });
  await expect(diagnostics.getByText('觀測來源：建立付款單 · OrderCreate')).toBeVisible();
  await expect(diagnostics.getByText('API 執行：失敗（F） · E1401 備註長度錯誤')).toBeVisible();
});

test('付款診斷顯示 API 認證失敗，並保留訂單已付款的事實', async ({ page }) => {
  await mockAdminApis(page,{orders:adminOrderRows.map(row=>row.id==='E2E-ORDER-001'?{...row,status:'paid'}:row)});
  await page.route('**/rest/v1/rpc/get_admin_order_payment_diagnostics',route=>route.fulfill({json:[
    {id:'auth-1',attempt_no:2,source:'query',api_service:'OrderQuery',failure_kind:'bank_http',http_status:401,recorded_at:'2026-10-23T02:00:00Z'},
  ]}));
  await page.goto('/admin'); await openAdminSection(page,/訂單管理/);
  await page.getByText('E2E-ORDER-001',{exact:true}).click();
  await page.getByRole('dialog', { name: '訂單詳情' }).getByText('付款狀態', { exact: true }).click();
  const diagnostics=page.getByRole('region',{name:'永豐付款診斷'});
  await expect(diagnostics.getByText('最近明確資訊：永豐 API 認證未通過')).toBeVisible();
  await expect(diagnostics.getByText('永豐 HTTP 狀態：401')).toBeVisible();
  await expect(diagnostics.getByText(/訂單目前已有付款紀錄/)).toBeVisible();
  await expect(diagnostics.getByText(/不能據此判定刷卡失敗/).first()).toBeVisible();
});

test('診斷服務未部署時仍能查看原訂單，舊紀錄不捏造失敗原因', async ({ page }) => {
  await mockAdminApis(page);
  let fail=true;
  await page.route('**/rest/v1/rpc/get_admin_order_payment_diagnostics',route=>fail
    ? route.fulfill({status:404,json:{code:'PGRST202',message:'not installed'}})
    : route.fulfill({json:[]}));
  await page.goto('/admin'); await openAdminSection(page,/訂單管理/);
  await page.getByText('E2E-ORDER-001',{exact:true}).click();
  const panel=page.getByRole('dialog',{name:'訂單詳情'});
  await expect(panel.getByText('商品明細',{exact:true})).toBeVisible();
  await panel.getByText('付款狀態', { exact: true }).click();
  await expect(panel.getByRole('region',{name:'永豐付款診斷'})).toContainText('詳細銀行診斷暫時無法載入');
  if ((page.viewportSize()?.width || 0) > 900) await panel.getByRole('button',{name:'關閉訂單詳情',exact:true}).click();
  else await panel.getByRole('button',{name:'← 返回',exact:true}).click();
  fail=false;
  await page.getByText('E2E-ORDER-001',{exact:true}).click();
  await expect(panel.getByText('商品明細', { exact: true })).toBeVisible();
  await panel.getByText('付款狀態', { exact: true }).click();
  await expect(panel.getByRole('region', { name: '永豐付款診斷' })).toContainText('尚無詳細銀行診斷。');
  await expect(panel.getByRole('region', { name: '永豐付款診斷' })).not.toContainText('最近明確資訊：');
});

test('訂單詳情顯示合併出貨批次、未付款提醒與人工處理警示', async ({ page }) => {
  const groupId = '11111111-2222-4333-8444-555555555555';
  await mockAdminApis(page, {
    shippingGroups: [{
      order_id: 'E2E-ORDER-002',
      shipping_group: {
        id: groupId,
        status: 'locked',
        original_order_id: 'E2E-ORDER-002',
        original_shipping_amount: 120,
        effective_total: 4000,
        valid_order_count: 1,
        pending_order_count: 1,
        free_shipping: false,
        shipping_refunded: true,
        requires_manual_review: true,
        below_minimum_warning: true,
        orders: [
          { id:'E2E-ORDER-002', status:'paid', effective_amount:4000, is_valid:true },
          { id:'E2E-ORDER-PENDING', status:'unpaid', effective_amount:2000, is_valid:false },
        ],
      },
    }],
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-ORDER-002').first().click();
  const section = page.getByTestId('admin-combined-shipping');
  await expect(section).toContainText('合併出貨');
  await expect(section).toContainText('已鎖定');
  await expect(section).toContainText('仍有 1 張未付款訂單');
  await expect(section).toContainText('曾達免運並退回購物金');
  await expect(section).toContainText('E2E-ORDER-PENDING');
});

test('批次出貨在有未付款訂單時被擋下，付款後一次出貨並只發一則通知', async ({ page }) => {
  const groupId = '22222222-3333-4444-8555-666666666666';
  const shipCalls: Record<string, unknown>[] = [];
  const notices: Record<string, unknown>[] = [];
  const orderPatches: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const groupOrders = [
    { id:'E2E-ORDER-001', status:'preparing', effective_amount:11730, is_valid:true },
    { id:'E2E-ORDER-002', status:'unpaid', effective_amount:2200, is_valid:false },
    { id:'E2E-ORDER-SHIPPED', status:'shipped', effective_amount:1500, is_valid:true },
  ];
  await mockAdminApis(page, {
    profiles: adminProfileRows,
    shippingGroups: [{
      order_id: 'E2E-ORDER-001',
      shipping_group: {
        id: groupId, status:'locked', original_order_id:'E2E-ORDER-001',
        original_shipping_amount:120, effective_total:13930, valid_order_count:2,
        pending_order_count:1, free_shipping:false, shipping_refunded:false,
        requires_manual_review:false, below_minimum_warning:false,
        orders: groupOrders,
      },
    }],
    onShipShippingGroup: payload => shipCalls.push(payload),
    onLinePush: payload => notices.push(payload),
    onOrderEmail: payload => notices.push(payload),
    onOrderUpdate: (patch, url) => orderPatches.push({
      id: decodeURIComponent(new URL(url).searchParams.get('id') || '').replace(/^eq\./, ''),
      patch,
    }),
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-ORDER-001').first().click();
  const section = page.getByTestId('admin-combined-shipping');
  await expect(section).toContainText('此批次已有 1 張單獨出貨');
  await expect(section).toContainText('此批次還有 1 張未付款訂單');
  await expect(section.getByRole('button', { name: '批次出貨' })).toBeDisabled();

  groupOrders[1].status = 'paid';
  await page.reload();
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-ORDER-001').first().click();
  await section.getByLabel('批次順豐托運單號').fill('SF-BATCH-001');
  await section.getByRole('button', { name: '批次出貨' }).click();

  await expect(section).toContainText('已批次出貨 2 張訂單');
  await expect(section).toContainText('跳過已出貨 1 張');
  expect(shipCalls).toHaveLength(1);
  expect(shipCalls[0]).toMatchObject({ p_group_id: groupId, p_tracking: 'SF-BATCH-001' });
  // 不論走 LINE 或 Email 備援，整批只發一則
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({ type: 'shipment', tracking: 'SF-BATCH-001' });
  expect(notices[0].orderIds).toEqual(['E2E-ORDER-001', 'E2E-ORDER-002']);
  const notified = orderPatches.filter(entry => entry.patch.shipment_notification_sent_at);
  expect(notified.map(entry => entry.id).sort()).toEqual(['E2E-ORDER-001', 'E2E-ORDER-002']);
});

test('未付款狀態依付款方式區分信用卡與虛擬帳號匯款', async ({ page }) => {
  await mockAdminApis(page, {
    orders: [
      {
        ...adminOrderRows[0],
        id: 'E2E-ATM-PENDING',
        payment_method: 'atm',
        status: 'awaiting_confirm',
      },
      {
        ...adminOrderRows[1],
        id: 'E2E-CARD-UNPAID',
        payment_method: 'card',
        status: 'unpaid',
      },
      {
        ...adminOrderRows[1],
        id: 'E2E-CARD-LEGACY-PENDING',
        payment_method: 'card',
        status: 'awaiting_confirm',
      },
    ],
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);

  const cardRow = page.getByRole('row').filter({ hasText: 'E2E-CARD-UNPAID' });
  await expect(cardRow.locator('select')).toHaveValue('unpaid');
  await expect(cardRow.locator('option[value="awaiting_confirm"]')).toHaveCount(0);
  await expect(cardRow.locator('select')).toHaveCSS('border-top-style', 'none');

  const atmRow = page.getByRole('row').filter({ hasText: 'E2E-ATM-PENDING' });
  await expect(atmRow.locator('select')).toHaveValue('awaiting_confirm');
  await expect(atmRow.locator('option[value="unpaid"]')).toHaveCount(0);

  await page.getByRole('button', { name: /未付款/ }).click();
  await expect(page.getByText('E2E-CARD-UNPAID')).toBeVisible();
  await expect(page.getByText('E2E-CARD-LEGACY-PENDING')).toBeVisible();
  await expect(page.getByText('E2E-ATM-PENDING')).toHaveCount(0);

  await page.getByRole('button', { name: /等待匯款/ }).click();
  await expect(page.getByText('E2E-ATM-PENDING')).toBeVisible();
  await expect(page.getByText('E2E-CARD-UNPAID')).toHaveCount(0);
  await expect(page.getByText('E2E-CARD-LEGACY-PENDING')).toHaveCount(0);
});

test('訂單詳情顯示優惠券名稱與遮罩代碼', async ({ page }) => {
  await mockAdminApis(page, {
    orders: [{
      ...adminOrderRows[0],
      id:'E2E-COUPON-ORDER',
      subtotal:3980,
      discount:500,
      total:3600,
      coupon_campaign_id:'coupon-1',
      coupon_name:'新客複合券',
      coupon_code_mask:'WEL****',
      promotion_name:null,
    }],
  });
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-COUPON-ORDER').click();
  await expect(page.getByText('優惠券折抵（新客複合券 · WEL****）')).toBeVisible();
});

for (const wallets of [
  { name:'僅返饋金', shopping:0, reward:1320, payment:4300 },
  { name:'雙錢包', shopping:300, reward:1320, payment:4000 },
  { name:'舊單無錢包', shopping:0, reward:undefined, payment:5620 },
]) {
  test(`訂單詳情錢包明細：${wallets.name}`, async ({ page }) => {
    await mockAdminApis(page, { orders:[{
      ...adminOrderRows[0], id:'E2E-REWARD-TENDER', subtotal:5500, discount:0, shipping:120,
      total:5620, shopping_credit_amount:wallets.shopping,
      reward_credit_amount:wallets.reward, payment_amount:wallets.payment,
    }] });
    await page.goto('/admin');
    await openAdminSection(page, /訂單管理/);
    await page.getByText('E2E-REWARD-TENDER', { exact:true }).click();
    const panel=page.getByRole('dialog', { name:'訂單詳情' });
    await expect(panel.getByText('師資返饋金支付', { exact:true })).toHaveCount(wallets.reward ? 1 : 0);
    await expect(panel.getByText('購物金支付', { exact:true })).toHaveCount(wallets.shopping ? 1 : 0);
    if(wallets.reward) await expect(panel.getByText('−NT$ 1,320', { exact:true })).toBeVisible();
    if(wallets.shopping) await expect(panel.getByText('−NT$ 300', { exact:true })).toBeVisible();
    await expect(panel.getByText(`NT$ ${wallets.payment.toLocaleString('en-US')}`, { exact:true })).toBeVisible();
    await expect(panel.getByText('尚需付款', { exact:true })).toHaveCount(wallets.reward || wallets.shopping ? 1 : 0);
  });
}

test('訂單詳情分開顯示訂單總額、購物金支付與尚需付款', async ({ page }) => {
  await mockAdminApis(page, {
    orders: [{
      ...adminOrderRows[0],
      id: 'E2E-SHOPPING-CREDIT-ORDER',
      subtotal: 5500,
      discount: 0,
      total: 5620,
      shopping_credit_amount: 300,
      payment_amount: 5320,
      pricing_snapshot: { shipping: 120, shopping_credit_amount: 300, payment_amount: 5320 },
    }],
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-SHOPPING-CREDIT-ORDER').click();
  const detailPanel = page.getByRole('dialog', { name: '訂單詳情' });
  await expect(detailPanel.getByText('訂單總額')).toBeVisible();
  await expect(detailPanel.getByText('NT$ 5,620')).toBeVisible();
  await expect(detailPanel.getByText('購物金支付')).toBeVisible();
  await expect(detailPanel.getByText('−NT$ 300')).toBeVisible();
  await expect(detailPanel.getByText('尚需付款')).toBeVisible();
  await expect(detailPanel.getByText('NT$ 5,320')).toBeVisible();
});

test('訂單詳情顯示發票快照並可獨立儲存人工發票號碼', async ({ page }) => {
  const invoiceSaves: Array<{ orderId: string; invoiceNumber: string | null }> = [];
  await mockAdminApis(page, {
    orders: [{
      ...adminOrderRows[0],
      id: 'E2E-INVOICE-ORDER',
      invoice_type: 'company',
      invoice_company_name: '測試美容有限公司',
      invoice_tax_id: '12345678',
      invoice_number: null,
    }],
    onInvoiceNumberSave: (orderId, invoiceNumber) => invoiceSaves.push({ orderId, invoiceNumber }),
  });
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-INVOICE-ORDER').click();
  const panel = page.getByRole('dialog', { name: '訂單詳情' });
  await expect(panel.getByText('公司', { exact: true })).toBeVisible();
  await expect(panel.getByText('測試美容有限公司')).toBeVisible();
  await expect(panel.getByText('12345678', { exact:true })).toBeVisible();
  await panel.getByLabel('發票號碼').fill('ab12345678');
  await panel.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(panel.getByRole('status').filter({ hasText: '發票號碼已儲存。' })).toBeVisible();
  expect(invoiceSaves).toEqual([{ orderId:'E2E-INVOICE-ORDER', invoiceNumber:'AB12345678' }]);
});

test('舊訂單沒有發票欄位時仍可開啟並顯示未記錄', async ({ page }) => {
  await mockAdminApis(page, { orders: [adminOrderRows[0]] });
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-ORDER-001').click();
  const panel = page.getByRole('dialog', { name: '訂單詳情' });
  await expect(panel.getByText('未記錄', { exact: true })).toBeVisible();
});

test('訂單列印只呈現歷史快照與顧客可見資訊', async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => { document.body.dataset.printCalled = 'true'; };
  });
  await mockAdminApis(page, {
    orders: [{
      ...adminOrderRows[0],
      id: 'E2E-PRINT-ORDER',
      member: '列印測試顧客',
      items: [
        { product_id: 2, sku: 'E-3', name: '平衡爽膚水', size: '1000ml', qty: 2, unit_price: 2150, line_total: 4300 },
        { product_id: 99, sku: 'GIFT-1', name: '試用包', size: '3ml', qty: 1, unit_price: 0, line_total: 0, is_gift: true },
      ],
      subtotal: 4300,
      discount: 300,
      total: 3900,
      invoice_type: 'company',
      invoice_company_name: '列印測試有限公司',
      invoice_tax_id: '87654321',
      invoice_number: 'AB12345678',
      note: '請隨貨附上明細',
      admin_note: '內部敏感備註不可外流',
      pricing_snapshot: {
        shipping: 0,
        shopping_credit_discount: 100,
        studio_name: '歷史美容院快照',
      },
    }],
    memberNotes: [{
      user_id: 'user-consumer-1',
      note: '會員內部備註不可外流',
      updated_by_email: 'admin@example.com',
      updated_at: '2026-09-23T02:00:00.000Z',
    }],
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-PRINT-ORDER').click();
  await page.getByRole('dialog', { name: '訂單詳情' }).getByRole('button', { name: '列印訂單' }).click();

  const preview = page.getByRole('dialog', { name: '訂單列印預覽' });
  await expect(preview).toBeVisible();
  await expect(preview.getByText('E2E-PRINT-ORDER')).toBeVisible();
  await expect(preview.getByText('歷史美容院快照')).toBeVisible();
  await expect(preview.getByText('平衡爽膚水')).toBeVisible();
  await expect(preview.getByText('1000ml')).toBeVisible();
  await expect(preview.getByText('購物金支付')).toBeVisible();
  await expect(preview.getByText('-NT$ 100')).toBeVisible();
  await expect(preview.getByText('NT$ 3,800')).toBeVisible();
  await expect(preview.getByText('列印測試有限公司')).toBeVisible();
  await expect(preview.getByText('87654321')).toBeVisible();
  await expect(preview.getByText('AB12345678')).toBeVisible();
  await expect(preview.getByText('請隨貨附上明細')).toBeVisible();
  await expect(preview.getByText('會員內部備註不可外流')).toHaveCount(0);
  await expect(preview.getByText('內部敏感備註不可外流')).toHaveCount(0);

  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => document.body.classList.add('eclado-order-printing'));
  await expect(page.locator('#root')).toHaveCSS('display', 'none');
  await expect(preview.locator('.order-print-actions')).toHaveCSS('display', 'none');
  await expect(preview.locator('.order-print-document')).toBeVisible();
  await page.evaluate(() => document.body.classList.remove('eclado-order-printing'));
  await page.emulateMedia({ media: 'screen' });

  await preview.getByRole('button', { name: '列印', exact: true }).click();
  await expect.poll(() => page.locator('body').getAttribute('data-print-called')).toBe('true');
  await preview.getByRole('button', { name: '關閉' }).click();
  await expect(preview).toHaveCount(0);
});

test('舊訂單缺少新快照欄位仍可開啟列印預覽', async ({ page }) => {
  await mockAdminApis(page, { orders: [adminOrderRows[0]] });
  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-ORDER-001').click();
  await page.getByRole('dialog', { name: '訂單詳情' }).getByRole('button', { name: '列印訂單' }).click();
  const preview = page.getByRole('dialog', { name: '訂單列印預覽' });
  await expect(preview.getByText('E2E-ORDER-001')).toBeVisible();
  await expect(preview.getByText('胜肽修護精華液')).toBeVisible();
  await expect(preview.getByText('購物金支付')).toHaveCount(0);
  await expect(preview.getByText('發票資訊')).toHaveCount(0);
});

test('訂單全部分欄排除已取消，已取消分欄仍可查閱', async ({ page }) => {
  await mockAdminApis(page, { orders: [
    { ...adminOrderRows[0], id: 'E2E-ACTIVE-ORDER', status: 'paid' },
    { ...adminOrderRows[0], id: 'E2E-CANCELLED-ORDER', status: 'cancelled' },
    { ...adminOrderRows[0], id: 'E2E-RETURNED-ORDER', status: 'returned' },
  ] });
  await page.goto('/admin');await openAdminSection(page, /訂單管理/);
  const filters = page.getByLabel('訂單狀態篩選');
  await filters.getByRole('button', { name: '全部', exact: true }).click();
  await expect(page.getByText('E2E-ACTIVE-ORDER', { exact: true })).toBeVisible();
  await expect(page.getByText('E2E-RETURNED-ORDER', { exact: true })).toBeVisible();
  await expect(page.getByText('E2E-CANCELLED-ORDER', { exact: true })).toHaveCount(0);
  await filters.getByRole('button', { name: '已取消', exact: true }).click();
  await expect(page.getByText('E2E-CANCELLED-ORDER', { exact: true })).toBeVisible();
  await expect(page.getByText('E2E-ACTIVE-ORDER', { exact: true })).toHaveCount(0);
  await filters.getByRole('button', { name: '全部', exact: true }).click();
  await expect(page.getByText('E2E-CANCELLED-ORDER', { exact: true })).toHaveCount(0);
});

test('訂單管理可依狀態與待補庫存篩選', async ({ page }) => {
  await mockAdminApis(page, {
    orders: [
      ...adminOrderRows,
      {
        ...adminOrderRows[0],
        id: 'E2E-PREORDER-003',
        status: 'paid',
        items: [{ name: '預購測試商品', qty: 1, price: 1280, stock_at_order: 0, fulfillment_type: 'preorder' }],
      },
    ],
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByRole('button', { name: '全部' }).first().click();
  await page.getByRole('button', { name: /含待補/ }).click();

  await expect(page.getByText('E2E-PREORDER-003')).toBeVisible();
  await expect(page.getByText('E2E-ORDER-002')).toHaveCount(0);
});

test('已付款與備貨中訂單詳情顯示逐項現貨與缺少數量', async ({ page }) => {
  await mockAdminApis(page, {
    inventoryAllocations: [
      { order_id: 'E2E-PAID-ALLOCATION', item_index: 0, requested_qty: 2, allocated_qty: 2, backorder_qty: 0, state: 'allocated', source: 'payment_allocation' },
      { order_id: 'E2E-PAID-ALLOCATION', item_index: 1, requested_qty: 5, allocated_qty: 2, backorder_qty: 3, state: 'partial', source: 'payment_allocation' },
    ],
    orders: [
      {
        ...adminOrderRows[1],
        id: 'E2E-PAID-ALLOCATION',
        status: 'paid',
        items: [
          { name: '現貨商品', qty: 2, price: 1000, stock_at_order: 8, fulfillment_type: 'in_stock' },
          { name: '部分待補商品', qty: 5, price: 500, stock_at_order: 5, fulfillment_type: 'in_stock' },
        ],
      },
      {
        ...adminOrderRows[0],
        id: 'E2E-UNPAID-NO-ALLOCATION',
        status: 'unpaid',
        payment_method: 'card',
        items: [{ name: '未付款商品', qty: 3, price: 500, stock_at_order: 1 }],
      },
    ],
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-PAID-ALLOCATION').click();

  const panel = page.locator('.detail-panel');
  await expect(panel.getByText('現貨 2')).toHaveCount(2);
  await expect(panel.getByText('缺少 0')).toBeVisible();
  await expect(panel.getByText('缺少 3')).toBeVisible();

  if ((page.viewportSize()?.width || 0) <= 900) {
    await panel.getByRole('button', { name: '← 返回' }).click();
  } else {
    await panel.getByRole('button', { name: '關閉訂單詳情' }).click();
  }
  await page.getByRole('button', { name: '未付款' }).click();
  await expect(page.getByText('庫存狀態', { exact: true })).toHaveCount(0);
  await expect(page.getByText('未配置', { exact: true })).toHaveCount(0);
  await expect(page.getByText('E2E-UNPAID-NO-ALLOCATION')).toBeVisible();
  await page.getByText('E2E-UNPAID-NO-ALLOCATION').click();
  await expect(page.locator('.detail-panel').getByTestId('order-item-inventory-allocation')).toHaveCount(0);
});

test('待補商品頁依付款順序執行 FIFO 並支援部分分配', async ({ page }) => {
  const allocationRequests: number[] = [];
  await mockAdminApis(page, {
    backofficeAccess: {
      role: 'super_admin',
      permissions: [
        'catalog.read', 'catalog.write', 'orders.read', 'orders.write',
        'members.read', 'members.write', 'promotions.manage', 'procurement.manage',
        'analytics.read', 'audit_logs.read', 'notifications.send', 'backorders.manage',
      ],
    },
    backorders: [{
      variant_id: 201,
      product_id: 2,
      sku: 'SERUM-30',
      product_name: '胜肽修護精華液',
      variant_name: '30ml',
      available_stock: 3,
      total_backorder_qty: 5,
      order_count: 2,
      orders: [
        { allocation_id: 1, order_id: 'E2E-FIFO-FIRST', member: '第一位', order_status: 'paid', requested_qty: 2, allocated_qty: 0, backorder_qty: 2, priority_at: '2026-09-01T01:00:00Z' },
        { allocation_id: 2, order_id: 'E2E-FIFO-SECOND', member: '第二位', order_status: 'preparing', requested_qty: 3, allocated_qty: 0, backorder_qty: 3, priority_at: '2026-09-01T02:00:00Z' },
      ],
    }],
    onBackorderAllocate: id => allocationRequests.push(id),
  });

  page.on('dialog', dialog => dialog.accept());
  await page.goto('/admin');
  await openAdminSection(page, /待補商品/);

  await expect(page.getByRole('heading', { name: '待補商品' })).toBeVisible();
  await expect(page.getByText('待補總件數').locator('..').getByText('5')).toBeVisible();
  await expect(page.getByText('E2E-FIFO-FIRST')).toBeVisible();
  await expect(page.getByText('E2E-FIFO-SECOND')).toBeVisible();
  await page.getByRole('button', { name: '依 FIFO 分配' }).click();

  await expect.poll(() => allocationRequests).toEqual([201]);
  await expect(page.getByText('已依 FIFO 分配 3 件，共更新 2 張訂單。')).toBeVisible();
  await expect(page.getByText('E2E-FIFO-FIRST')).toHaveCount(0);
  await expect(page.getByText('E2E-FIFO-SECOND')).toBeVisible();
  await expect(page.getByRole('button', { name: '目前無庫存' })).toBeDisabled();
});

test('客訂自取訂單不顯示地址與托運欄位並可完成取貨流程', async ({ page }) => {
  const orderUpdates: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    orders: [{
      ...adminOrderRows[1],
      id: 'E2E-PICKUP-001',
      status: 'preparing',
      fulfillment_method: 'onsite_pickup',
      address: '',
      items: [{ name: '客訂商品', qty: 1, price: 6382, is_custom_order: true }],
    }],
    onOrderUpdate: update => orderUpdates.push(update),
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await expect(page.getByRole('button', { name: '可取貨' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '已取貨' })).toHaveCount(0);
  await page.getByRole('button', { name: '備貨中' }).click();
  await expect(page.locator('.order-pickup-label')).toHaveCSS('margin-left', '10px');
  await page.getByText('E2E-PICKUP-001').click();

  const panel = page.locator('.detail-panel');
  await expect(panel.getByText('客訂自取 · 不需收件地址與托運單號')).toBeVisible();
  await expect(panel.getByText('收件地址', { exact: true })).toHaveCount(0);
  await expect(panel.getByText('托運單號', { exact: true })).toHaveCount(0);
  await expect(panel.getByPlaceholder(/順豐托運單號/)).toHaveCount(0);
  await expect(panel.locator('option[value="ready_for_pickup"]')).toHaveText('可取貨');
  await expect(panel.locator('option[value="picked_up"]')).toHaveText('已取貨');
  await expect(panel.locator('option[value="shipped"]')).toHaveCount(0);

  await panel.locator('select').selectOption('ready_for_pickup');
  await expect.poll(() => orderUpdates.some(update => update.status === 'ready_for_pickup')).toBe(true);
  await expect(page.getByRole('button', { name: '已出貨' })).toHaveAttribute('aria-pressed', 'true');
  await panel.locator('select').selectOption('picked_up');
  await expect.poll(() => orderUpdates.some(update => update.status === 'picked_up')).toBe(true);
  await expect(page.getByRole('button', { name: '已到貨' })).toHaveAttribute('aria-pressed', 'true');
});

test('已出貨與已到貨篩選包含對應的自取狀態', async ({ page }) => {
  await mockAdminApis(page, {
    orders: [
      { ...adminOrderRows[0], id: 'E2E-SHIPPED', status: 'shipped' },
      { ...adminOrderRows[0], id: 'E2E-READY', status: 'ready_for_pickup', fulfillment_method: 'onsite_pickup' },
      { ...adminOrderRows[0], id: 'E2E-DELIVERED', status: 'delivered' },
      { ...adminOrderRows[0], id: 'E2E-PICKED', status: 'picked_up', fulfillment_method: 'onsite_pickup' },
    ],
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByRole('button', { name: '已出貨' }).click();
  await expect(page.getByText('E2E-SHIPPED')).toBeVisible();
  await expect(page.getByText('E2E-READY')).toBeVisible();
  await expect(page.getByText('E2E-DELIVERED')).toHaveCount(0);

  await page.getByRole('button', { name: '已到貨' }).click();
  await expect(page.getByText('E2E-DELIVERED')).toBeVisible();
  await expect(page.getByText('E2E-PICKED')).toBeVisible();
  await expect(page.getByText('E2E-SHIPPED')).toHaveCount(0);
});

test('訂單管理可取消訂單並同步 cancelled 狀態', async ({ page }) => {
  const orderUpdates: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    orders: [{ ...adminOrderRows[0], status: 'paid' }],
    onOrderUpdate: update => orderUpdates.push(update),
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByRole('button', { name: '已付款' }).click();
  await page.getByText('E2E-ORDER-001').click();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: '取消訂單' }).click();

  await expect.poll(() => orderUpdates.some(update => update.status === 'cancelled')).toBe(true);
  await expect(page.getByRole('button', { name: /已取消/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: '已取消', exact: true })).toBeVisible();
  await expect(page.locator('.detail-panel').getByText('已取消', { exact: true })).toBeVisible();
  await expect(page.locator('.detail-panel select')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '取消訂單' })).toHaveCount(0);
});

test('已取消且未付款的訂單可經二次確認後永久刪除', async ({ page }) => {
  const deletedOrderIds: string[] = [];
  await mockAdminApis(page, {
    orders: [{ ...adminOrderRows[0], status: 'cancelled', paid_at: null }],
    onCancelledOrderDelete: orderId => deletedOrderIds.push(orderId),
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByRole('button', { name: '已取消' }).click();
  await page.getByText('E2E-ORDER-001').click();
  page.once('dialog', dialog => {
    expect(dialog.message()).toContain('無法復原');
    dialog.accept();
  });
  await page.getByRole('button', { name: '永久刪除訂單' }).click();

  await expect.poll(() => deletedOrderIds).toEqual(['E2E-ORDER-001']);
  await expect(page.getByText('E2E-ORDER-001')).toHaveCount(0);
  await expect(page.locator('.detail-panel')).toHaveCount(0);
});

test('曾付款後取消的訂單保留帳務紀錄且不可永久刪除', async ({ page }) => {
  await mockAdminApis(page, {
    orders: [{ ...adminOrderRows[1], status: 'cancelled', paid_at: '2026-05-21T02:00:00.000Z' }],
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByRole('button', { name: '已取消' }).click();
  await page.getByText('E2E-ORDER-002').click();

  await expect(page.getByText('此訂單曾付款，為保留帳務與稽核紀錄不可永久刪除。')).toBeVisible();
  await expect(page.getByRole('button', { name: '永久刪除訂單' })).toHaveCount(0);
});

test('訂單改為已付款會送出 LINE 付款通知，LINE 失敗時改寄 Email', async ({ page }) => {
  const linePushes: Record<string, unknown>[] = [];
  const orderEmails: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    orders: [{ ...adminOrderRows[1], status: 'awaiting_confirm' }],
    onLinePush: body => linePushes.push(body),
    onOrderEmail: body => orderEmails.push(body),
    linePushError: '測試推播失敗',
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText('E2E-ORDER-002').click();
  await page.locator('.detail-panel select').selectOption('paid');

  await expect.poll(() => linePushes.length).toBe(1);
  expect(linePushes[0]).toMatchObject({
    type: 'payment_paid',
    lineUserId: 'U1234567890',
    orderId: 'E2E-ORDER-002',
  });
  await expect(page.getByText('Email 付款完成通知已送出。')).toBeVisible();
  expect(orderEmails).toContainEqual(expect.objectContaining({
    type: 'payment_paid',
    orderId: 'E2E-ORDER-002',
  }));
});

test('出貨可寫入托運單號並送出 LINE 通知', async ({ page }) => {
  const orderUpdates: Record<string, unknown>[] = [];
  const linePushes: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    onOrderUpdate: update => orderUpdates.push(update),
    onLinePush: body => linePushes.push(body),
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByRole('button', { name: '已付款' }).click();
  await page.getByText('E2E-ORDER-002').click();
  await page.getByPlaceholder('輸入順豐托運單號（必填）').fill('SF987654321');
  await page.getByRole('button', { name: '確認出貨' }).click();

  await expect(page.getByText('LINE 出貨通知已送出。')).toBeVisible();
  await expect(page.getByText('目前：')).toBeVisible();
  await expect(page.getByText('SF987654321')).toBeVisible();
  await expect(page.getByRole('link', { name: 'SF987654321' })).toHaveAttribute(
    'href',
    'https://htm.sf-express.com/tw/tc/',
  );
  await expect(page.getByText(/通知已發送：/)).toBeVisible();
  await expect.poll(() => orderUpdates.some(update =>
    update.status === 'shipped' && update.tracking === 'SF987654321',
  )).toBe(true);
  await expect.poll(() => orderUpdates.some(update =>
    typeof update.shipment_notification_sent_at === 'string'
      && update.shipment_notification_channel === 'line',
  )).toBe(true);
  expect(linePushes).toContainEqual(expect.objectContaining({
    type: 'shipment',
    lineUserId: 'U1234567890',
    orderId: 'E2E-ORDER-002',
    tracking: 'SF987654321',
  }));

  await page.getByRole('button', { name: '重新發送出貨通知' }).click();
  await expect.poll(() => linePushes.length).toBe(2);
});

test('未填托運單號不能確認出貨或發送通知', async ({ page }) => {
  const orderUpdates: Record<string, unknown>[] = [];
  const linePushes: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    onOrderUpdate: update => orderUpdates.push(update),
    onLinePush: body => linePushes.push(body),
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByRole('button', { name: '已付款' }).click();
  await page.getByText('E2E-ORDER-002').click();
  await page.getByRole('button', { name: '確認出貨' }).click();

  await expect(page.getByText('請輸入順豐托運單號，再確認出貨。')).toBeVisible();
  expect(orderUpdates.some(update => update.status === 'shipped')).toBe(false);
  expect(linePushes).toHaveLength(0);
});

test('已有成功通知紀錄時不會自動重複發送', async ({ page }) => {
  const linePushes: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    orders: [{
      ...adminOrderRows[1],
      status: 'preparing',
      tracking: 'SF-DUPLICATE-GUARD',
      shipped_at: '2026-05-21T03:00:00.000Z',
      shipment_notification_sent_at: '2026-05-21T03:01:00.000Z',
      shipment_notification_channel: 'line',
    }],
    onLinePush: body => linePushes.push(body),
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByRole('button', { name: '備貨中' }).click();
  await page.getByText('E2E-ORDER-002').click();
  await page.locator('.detail-panel select').selectOption('shipped');

  await expect(page.getByText(/出貨通知已於.*發送/)).toBeVisible();
  expect(linePushes).toHaveLength(0);
});

test('沒有 LINE 綁定的訂單出貨會送出 Email 通知', async ({ page }) => {
  const orderUpdates: Record<string, unknown>[] = [];
  const orderEmails: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    orders: [{ ...adminOrderRows[0], status: 'paid', tracking: '' }],
    onOrderUpdate: update => orderUpdates.push(update),
    onOrderEmail: body => orderEmails.push(body),
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByRole('button', { name: '已付款' }).click();
  await page.getByText('E2E-ORDER-001').click();
  await page.getByPlaceholder('輸入順豐托運單號（必填）').fill('SF111222333');
  await page.getByRole('button', { name: '確認出貨' }).click();

  await expect(page.getByText('Email 出貨通知已送出。')).toBeVisible();
  await expect.poll(() => orderUpdates.some(update =>
    update.status === 'shipped' && update.tracking === 'SF111222333',
  )).toBe(true);
  expect(orderEmails).toContainEqual(expect.objectContaining({
    type: 'shipment',
    email: 'member@example.com',
    orderId: 'E2E-ORDER-001',
    tracking: 'SF111222333',
  }));
});

test('商品庫存可在規格表格修改並透過交易式 RPC 儲存', async ({ page }) => {
  let savedRequest: Record<string, any> | null = null;
  await mockAdminApis(page, {
    productVariants: adminProductVariants,
    onProductWithVariantsSave: request => { savedRequest = request; },
  });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  await expect(page.getByText('胜肽修護精華液').first()).toBeVisible();
  await page.getByText('胜肽修護精華液').locator('xpath=ancestor::tr').getByRole('button', { name: '編輯' }).click();
  await page.getByLabel('規格 1 庫存').fill('12');
  await page.getByLabel('規格 1 啟用贈品庫存').check();
  await page.getByLabel('贈品庫存', { exact: true }).fill('8');
  await page.getByLabel('贈品低庫存警示').fill('2');
  await page.getByRole('button', { name: '儲存', exact: true }).click();

  await expect.poll(() => savedRequest).not.toBeNull();
  expect(savedRequest?.p_variants?.[0]).toMatchObject({
    id: '201', stock: 12, gift_enabled: true,
    gift_stock: 8, gift_min_stock: 2,
  });
});

test('贈品庫存分頁同時顯示一般商品與贈品專用商品的獨立庫存', async ({ page }) => {
  const giftProduct = { ...adminProductRows[0], id:88, name:'Travel Gift', name_zh:'旅行組贈品', publication_status:'gift_only' };
  await mockAdminApis(page, {
    products:[...adminProductRows, giftProduct],
    productVariants:[
      { ...adminProductVariants[0], gift_enabled:true, gift_stock:8, gift_min_stock:2 },
      { id:8801, product_id:88, sku:'GIFT-TRAVEL', size:'1組', price:0, pro_price:0, stock:0, active:true, is_default:true, gift_enabled:true, gift_stock:20, gift_min_stock:3 },
    ],
  });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  await page.getByRole('button', { name:'贈品庫存 (2)' }).click();
  const table = page.getByRole('table');
  await expect(table.getByText(adminProductVariants[0].sku)).toBeVisible();
  await expect(table.getByText('GIFT-TRAVEL')).toBeVisible();
  await expect(table.getByText('一般商品')).toBeVisible();
  await expect(table.getByText('贈品專用商品')).toBeVisible();
});

test('庫存盤點涵蓋一般與贈品庫存、版本衝突、完整填寫及完成後唯讀', async ({ page }) => {
  const updates: Record<string, unknown>[] = [];
  const completed: string[] = [];
  await mockAdminApis(page, {
    inventoryCountConflictOnce: true,
    inventoryCountItems: [
      {
        id: 1,
        session_id: '',
        product_variant_id: 201,
        product_name: '胜肽修護精華液',
        variant_name: '30ml',
        sku: 'SERUM-30',
        inventory_type: 'sale',
        system_stock_snapshot: 6,
        onsite_allocated_snapshot: 4,
        expected_physical_snapshot: 10,
        actual_quantity: null,
        variance: null,
        version: 0,
      },
      {
        id: 2,
        session_id: '',
        product_variant_id: 201,
        product_name: '胜肽修護精華液',
        variant_name: '30ml',
        sku: 'SERUM-30',
        inventory_type: 'gift',
        system_stock_snapshot: 2,
        onsite_allocated_snapshot: 0,
        expected_physical_snapshot: 2,
        actual_quantity: null,
        variance: null,
        version: 0,
      },
    ],
    onInventoryCountUpdate: payload => updates.push(payload),
    onInventoryCountComplete: sessionId => completed.push(sessionId),
  });

  await page.goto('/admin');
  await openAdminSection(page, /庫存盤點/);
  await expect(page.getByRole('heading', { name: '庫存盤點' })).toBeVisible();
  await page.getByRole('button', { name: '建立盤點單' }).click();
  await page.getByLabel('盤點名稱').fill('9/24 全倉盤點');
  await page.locator('form').getByRole('button', { name: '建立盤點單' }).click();

  await expect(page.getByRole('heading', { name: '9/24 全倉盤點' })).toBeVisible();
  await expect(page.getByText('盤點單已建立，項目範圍與系統庫存已凍結。')).toBeVisible();
  const countTable = page.getByRole('table');
  await expect(countTable.getByText('一般庫存', { exact: true })).toBeVisible();
  await expect(countTable.getByText('贈品庫存', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: '完成盤點' }).click();
  await page.getByRole('dialog', { name: '完成盤點？' }).getByRole('button', { name: '確認完成盤點' }).click();
  await expect(page.getByText('仍有 2 項尚未盤點，請全部填寫後再完成。')).toBeVisible();
  expect(completed).toHaveLength(0);

  const saleInput = page.getByLabel('胜肽修護精華液 30ml 一般庫存實際數量');
  await saleInput.fill('8');
  await saleInput.press('Enter');
  await expect(page.getByText('盤點資料已由其他工作階段更新，請重新整理後再試')).toBeVisible();
  await page.locator('.inventory-count-stats button').first().click();
  const saleRetryInput = page.getByLabel('胜肽修護精華液 30ml 一般庫存實際數量');
  await expect(saleRetryInput).toHaveValue('10');

  await saleRetryInput.fill('8');
  await saleRetryInput.press('Enter');
  await expect(page.locator('tr').filter({ has: saleRetryInput }).locator('.variance-loss')).toHaveText('-2');

  const giftInput = page.getByLabel('胜肽修護精華液 30ml 贈品庫存實際數量');
  await giftInput.fill('3');
  await giftInput.press('Enter');
  await expect(page.locator('tr').filter({ has: giftInput }).locator('.variance-gain')).toHaveText('+1');

  await page.getByRole('button', { name: '完成盤點' }).click();
  await page.getByRole('dialog', { name: '完成盤點？' }).getByRole('button', { name: '確認完成盤點' }).click();
  await expect(page.getByText('盤點已完成，共更新 2 項，並記錄 2 件訂單待處理短缺。')).toBeVisible();
  await expect(page.getByText(/已完成 ·/)).toBeVisible();
  await expect(page.locator('.inventory-count-table input')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '盤點造成的訂單待處理' })).toBeVisible();
  await expect(page.getByText('E2E-ORDER-RESERVED · 2 件')).toBeVisible();

  expect(updates.map(update => update.p_expected_version)).toEqual([0, 1, 0]);
  expect(completed).toEqual(['inventory-count-session-1']);
});

test('商品庫存可依庫存狀態篩選', async ({ page }) => {
  await mockAdminApis(page);

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);

  const table = page.locator('.table-scroll').first();
  await expect(table.getByText('深層清潔泡沫洗面乳')).toBeVisible();
  await expect(table.getByText('胜肽修護精華液')).toBeVisible();
  await expect(table.getByText('NK細胞活化安瓶')).toBeVisible();

  await page.getByLabel('庫存狀態篩選').selectOption('low');
  await expect(table.getByText('胜肽修護精華液')).toBeVisible();
  await expect(table.getByText('深層清潔泡沫洗面乳')).toHaveCount(0);
  await expect(table.getByText('NK細胞活化安瓶')).toHaveCount(0);

  await page.getByLabel('庫存狀態篩選').selectOption('out');
  await expect(table.getByText('NK細胞活化安瓶')).toBeVisible();
  await expect(table.getByText('胜肽修護精華液')).toHaveCount(0);

  await page.getByLabel('庫存狀態篩選').selectOption('ok');
  await expect(table.getByText('深層清潔泡沫洗面乳')).toBeVisible();
  await expect(table.getByText('NK細胞活化安瓶')).toHaveCount(0);
});

test('商品庫存可依中文或英文名稱搜尋，並與庫存狀態共同篩選', async ({ page }) => {
  await mockAdminApis(page);

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);

  const table = page.locator('.table-scroll').first();
  const search = page.getByLabel('搜尋商品名稱');

  await search.fill('胜肽');
  await expect(table.getByText('胜肽修護精華液')).toBeVisible();
  await expect(table.getByText('深層清潔泡沫洗面乳')).toHaveCount(0);
  await expect(table.getByText('NK細胞活化安瓶')).toHaveCount(0);

  await search.fill('  deep cleansing  ');
  await expect(table.getByText('深層清潔泡沫洗面乳')).toBeVisible();
  await expect(table.getByText('胜肽修護精華液')).toHaveCount(0);

  await page.getByLabel('庫存狀態篩選').selectOption('low');
  await expect(table.getByText('目前沒有符合名稱搜尋與庫存條件的商品')).toBeVisible();

  await search.fill('PEPTIDE');
  await expect(table.getByText('胜肽修護精華液')).toBeVisible();
});

test('商品管理可編輯名稱、規格價格與院線限定並透過 RPC 儲存', async ({ page }) => {
  let savedRequest: Record<string, any> | null = null;
  await mockAdminApis(page, {
    productVariants: adminProductVariants,
    onProductWithVariantsSave: request => { savedRequest = request; },
  });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  const productRow = page.getByText('胜肽修護精華液').locator('xpath=ancestor::tr');
  await productRow.getByRole('button', { name: '編輯' }).click();

  const panel = page.locator('.detail-panel');
  await panel.getByLabel('中文名稱').fill('胜肽全效修護精華液');
  await panel.getByLabel('規格 1 市場價').fill('4200');
  await panel.getByLabel('規格 1 專業價').fill('3100');
  await expect(productRow.getByText('記憶', { exact: true })).toBeVisible();
  const series = panel.getByLabel('系列分類');
  await expect(series.locator('option:checked')).toHaveText('記憶');
  await expect(series.getByRole('option', { name: '呼吸' })).toHaveAttribute('value', 'SOS');
  await series.selectOption({ label: '呼吸' });
  await panel.getByLabel('規格 1 客訂規格').check();
  await panel.getByLabel(/院線限定/).check();
  await panel.getByRole('button', { name: '儲存' }).click();

  await expect.poll(() => savedRequest).not.toBeNull();
  expect(savedRequest?.p_product).toMatchObject({
    id: 2,
    name_zh: '胜肽全效修護精華液',
    series: 'SOS',
    is_pro_only: true,
  });
  expect(savedRequest?.p_variants?.[0]).toMatchObject({ price: 4200, pro_price: 3100, is_custom_order: true });
});

test('商品規格編輯改為多列卡片且窄畫面不需水平滑動', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 932 });
  await mockAdminApis(page, { productVariants: adminProductVariants });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  await page.getByText('胜肽修護精華液').locator('xpath=ancestor::tr').getByRole('button', { name: '編輯' }).click();

  const panel = page.getByRole('dialog', { name: '編輯商品' });
  const card = panel.locator('.catalog-variant-card').first();
  await expect(card).toBeVisible();
  await expect(card.getByText('規格名稱', { exact: true })).toBeVisible();
  await expect(card.getByText('販售庫存', { exact: true })).toBeVisible();
  await expect(card.getByText('預設規格', { exact: true })).toBeVisible();

  const layout = await panel.evaluate(element => ({ clientWidth: element.clientWidth, scrollWidth: element.scrollWidth }));
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
  const [nameBox, skuBox, priceBox, proPriceBox, stockBox] = await Promise.all([
    panel.getByLabel('規格 1 名稱').boundingBox(),
    panel.getByLabel('規格 1 SKU').boundingBox(),
    panel.getByLabel('規格 1 市場價').boundingBox(),
    panel.getByLabel('規格 1 專業價').boundingBox(),
    panel.getByLabel('規格 1 庫存').boundingBox(),
  ]);
  expect(nameBox).not.toBeNull();
  expect(skuBox).not.toBeNull();
  expect(priceBox).not.toBeNull();
  expect(proPriceBox).not.toBeNull();
  expect(stockBox).not.toBeNull();
  expect(Math.abs(skuBox!.y - nameBox!.y)).toBeLessThanOrEqual(1);
  expect(priceBox!.y).toBeGreaterThan(nameBox!.y);
  expect(Math.abs(proPriceBox!.y - priceBox!.y)).toBeLessThanOrEqual(1);
  expect(stockBox!.y).toBeGreaterThanOrEqual(priceBox!.y);

  await page.setViewportSize({ width: 1280, height: 900 });
  const [desktopNameBox, desktopPriceBox, desktopProPriceBox, desktopStockBox, desktopCostBox] = await Promise.all([
    panel.getByLabel('規格 1 名稱').boundingBox(),
    panel.getByLabel('規格 1 市場價').boundingBox(),
    panel.getByLabel('規格 1 專業價').boundingBox(),
    panel.getByLabel('規格 1 庫存').boundingBox(),
    panel.getByLabel('規格 1 進貨 USD 單價').boundingBox(),
  ]);
  expect(desktopNameBox).not.toBeNull();
  expect(desktopPriceBox).not.toBeNull();
  expect(desktopProPriceBox).not.toBeNull();
  expect(desktopStockBox).not.toBeNull();
  expect(desktopCostBox).not.toBeNull();
  expect(desktopPriceBox!.width).toBeLessThan(desktopNameBox!.width);
  for (const numericBox of [desktopProPriceBox, desktopStockBox, desktopCostBox]) {
    expect(Math.abs(numericBox!.y - desktopPriceBox!.y)).toBeLessThanOrEqual(1);
  }
});

test('商品管理可從本機上傳圖片並以規格 RPC 建立草稿', async ({ page }) => {
  let savedRequest: Record<string, any> | null = null;
  let savedImagesRequest: Record<string, any> | null = null;
  await mockAdminApis(page, {
    productVariants: adminProductVariants,
    onProductWithVariantsSave: request => { savedRequest = request; },
    onProductImagesSave: request => { savedImagesRequest = request; },
  });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  await page.getByRole('button', { name: '+ 新增商品' }).click();

  const panel = page.locator('.detail-panel');
  await panel.getByLabel('中文名稱').fill('E2E 新商品');
  await panel.getByLabel('英文名稱').fill('E2E New Product');
  await panel.getByLabel('規格 1 名稱').fill('50ml');
  await panel.getByLabel('規格 1 SKU').fill('E2E-50');
  await panel.getByLabel('規格 1 市場價').fill('1680');
  await panel.getByLabel('規格 1 專業價').fill('1280');
  await panel.getByLabel('規格 1 庫存').fill('20');
  await panel.getByLabel('低庫存警示值').fill('5');
  await panel.getByLabel('商品圖片').setInputFiles({
    name: 'e2e-product.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+AvzvAAAAAElFTkSuQmCC', 'base64'),
  });
  await expect(panel.getByText('首圖', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: '建立草稿' }).click();

  await expect.poll(() => savedRequest).not.toBeNull();
  expect(savedRequest?.p_product).toMatchObject({
    name: 'E2E New Product',
    name_zh: 'E2E 新商品',
    min_stock: 5,
    publication_status: 'draft',
  });
  expect(savedRequest?.p_variants?.[0]).toMatchObject({
    sku: 'E2E-50', size: '50ml', price: 1680, pro_price: 1280, stock: 20,
  });
  await expect.poll(() => savedImagesRequest).not.toBeNull();
  expect(savedImagesRequest?.p_images?.[0]).toMatchObject({
    original_name: 'e2e-product.png', mime_type: 'image/webp', is_primary: true,
  });
});

test('商品介紹長圖原檔上傳、等比捲動，移除後前台不顯示', async ({ page }) => {
  const assetKey = 'aabbccdd-1234-4567-8901-123456789abc';
  const product: Record<string, unknown> = {
    ...adminProductRows[1], slug: 'peptide-long-image-test', asset_key: assetKey,
  };
  const dimensions = { width: 900, height: 17758 };
  const gallerySaves: unknown[] = [];
  await mockAdminApis(page, {
    products: [product],
    productVariants: adminProductVariants.filter(variant => variant.product_id === product.id),
    onProductWithVariantsSave: ({ p_product }) => {
      if ('description_image' in p_product) product.description_image = p_product.description_image;
    },
    onProductImagesSave: ({ p_images }) => gallerySaves.push(p_images),
  });
  await page.goto('/admin');
  const path = process.env.ECLADO_TEST_LONG_IMAGE;
  const image = path ? await readFile(path) : Buffer.from(await page.evaluate(({ width, height }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#d1e5ef';
    context.fillRect(0, 0, width, height);
    return canvas.toDataURL('image/jpeg').split(',')[1];
  }, dimensions), 'base64');

  let uploadBody: Buffer | null = null;
  await page.route('**/storage/v1/object/product-description-images/products/**', async route => {
    if (route.request().method() === 'POST') {
      uploadBody = route.request().postDataBuffer();
      return route.fulfill({ json: { Key: new URL(route.request().url()).pathname } });
    }
    await route.fulfill({ contentType: 'image/jpeg', body: image });
  });

  async function editProduct() {
    await openAdminSection(page, /商品 & 庫存/);
    await page.getByRole('row').filter({ hasText: '胜肽修護精華液' }).getByRole('button', { name: '編輯' }).click();
    return page.getByRole('dialog', { name: '編輯商品' });
  }

  const panel = await editProduct();
  const input = panel.getByLabel('商品介紹圖片（選填）');
  await input.setInputFiles({ name: 'long-description.jpg', mimeType: 'image/jpeg', buffer: image });
  await panel.getByRole('button', { name: '預覽商品介紹' }).click();
  const previewDialog = page.getByRole('dialog', { name: '商品介紹預覽' });
  const preview = previewDialog.getByRole('img');
  await expect(preview).toHaveJSProperty('naturalHeight', dimensions.height);
  if (path) {
    await preview.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `/tmp/eclado-long-image-admin-${test.info().project.name}.png` });
  }
  await previewDialog.getByRole('button', { name: '關閉', exact: true }).click();
  await panel.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(panel).toBeHidden();
  expect(uploadBody?.includes(image)).toBe(true);
  expect(product.description_image).toMatchObject([{
    ...dimensions, original_name: 'long-description.jpg',
    storage_path: expect.stringMatching(new RegExp(`^products/${assetKey}/.*\\.jpg$`)),
  }]);
  expect(gallerySaves).toEqual([[]]);

  const productUrl = '/products/peptide-long-image-test';
  await page.goto(productUrl);
  const section = page.getByRole('region', { name: '商品介紹' });
  const longImage = section.getByRole('img');
  const backToTop = page.getByRole('button', { name: '回到頂端' });
  await expect(section).toBeAttached();
  await expect(section.getByRole('heading')).toHaveCount(0);
  await expect(backToTop).toBeHidden();
  await section.evaluate(element => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
  await expect(longImage).toHaveJSProperty('naturalHeight', dimensions.height);
  await longImage.evaluate((element: HTMLImageElement) => element.decode());
  const layout = await longImage.evaluate(element => {
    const { width, height } = element.getBoundingClientRect();
    const { scrollWidth, clientWidth } = document.documentElement;
    return { width, height, scrollWidth, clientWidth, viewportHeight: window.innerHeight };
  });
  expect(layout.width).toBeGreaterThan(250);
  expect(layout.height).toBeCloseTo(layout.width * dimensions.height / dimensions.width, 0);
  expect(layout.scrollWidth).toBeLessThanOrEqual(layout.clientWidth + 1);
  if (path) {
    await page.screenshot({ path: `/tmp/eclado-long-image-start-${test.info().project.name}.png` });
  }
  const imageEnd = await longImage.evaluate(element => {
    window.scrollBy({
      top: element.getBoundingClientRect().bottom - window.innerHeight + 100,
      behavior: 'instant',
    });
    return element.getBoundingClientRect().bottom;
  });
  expect(imageEnd).toBeGreaterThan(0);
  expect(imageEnd).toBeLessThan(layout.viewportHeight);
  await expect(backToTop).toBeVisible();
  if (path) await page.screenshot({ path: `/tmp/eclado-long-image-end-${test.info().project.name}.png` });
  if ((page.viewportSize()?.width || 0) <= 600) await page.emulateMedia({ reducedMotion: 'reduce' });
  await backToTop.click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(backToTop).toBeHidden();
  await expect(page.getByRole('navigation', { name: '麵包屑' }).getByRole('link', { name: '首頁' })).toBeFocused();

  await page.goto('/admin');
  const savedPanel = await editProduct();
  await expect(savedPanel.getByRole('list', { name: '商品介紹圖片順序' }).locator('img')).toHaveJSProperty('naturalHeight', dimensions.height);
  await savedPanel.getByRole('button', { name: '移除商品介紹圖片 1' }).click();
  await savedPanel.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(savedPanel).toBeHidden();
  expect(product.description_image).toBeNull();
  await page.goto(productUrl);
  await expect(page.getByRole('heading', { name: '胜肽修護精華液' })).toBeVisible();
  await expect(section).toHaveCount(0);
  await expect(backToTop).toBeHidden();
});

test('舊商品介紹長圖可補切圖，關閉預覽保留草稿，重試後前台等寬無縫', async ({ page }) => {
  const assetKey = 'aabbccdd-1234-4567-8901-123456789abc';
  const legacy = {
    storage_path: `products/${assetKey}/00000000-0000-0000-0000-000000000001.png`,
    original_name: '舊長圖.png', width: 700, height: 1300,
  };
  const product: Record<string, unknown> = {
    ...adminProductRows[1], slug: 'serum-description-slices', asset_key: assetKey, description_image: legacy,
  };
  await mockAdminApis(page, {
    products: [product],
    productVariants: adminProductVariants.filter(variant => variant.product_id === product.id),
    onProductWithVariantsSave: ({ p_product }) => {
      if ('description_image' in p_product) product.description_image = p_product.description_image;
    },
  });
  await page.goto('/admin');
  const files = await Promise.all([
    { name: '01.png', width: 420, height: 960, color: '#dddac1' },
    { name: '02.png', width: 700, height: 1300, color: '#c3d7cd' },
  ].map(async file => ({ ...file, buffer: Buffer.from(await page.evaluate(({ width, height, color }) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d')!;
    context.fillStyle = color;
    context.fillRect(0, 0, width, height);
    return canvas.toDataURL('image/png').split(',')[1];
  }, file), 'base64') })));
  const stored = new Map([[legacy.storage_path, files[1].buffer]]);
  const uploaded: string[] = [];
  const removed: string[] = [];
  let failUpload = true;
  await page.route('**/storage/v1/object/product-description-images', async route => {
    const { prefixes } = route.request().postDataJSON();
    for (const path of prefixes) {
      removed.push(path);
      stored.delete(path);
    }
    await route.fulfill({ json: [] });
  });
  await page.route('**/storage/v1/object/product-description-images/products/**', async route => {
    const path = new URL(route.request().url()).pathname.split('/product-description-images/')[1];
    if (route.request().method() === 'POST') {
      const file = files.find(entry => route.request().postDataBuffer()?.includes(entry.buffer));
      if (failUpload && file?.name === '01.png') return route.fulfill({ status: 500, json: { message: 'upload failed' } });
      uploaded.push(path);
      stored.set(path, file!.buffer);
      return route.fulfill({ json: { Key: path } });
    }
    return route.fulfill({ contentType: 'image/png', body: stored.get(path) });
  });

  await openAdminSection(page, /商品 & 庫存/);
  await page.getByRole('row').filter({ hasText: '胜肽修護精華液' }).getByRole('button', { name: '編輯' }).click();
  const panel = page.getByRole('dialog', { name: '編輯商品' });
  const rows = panel.getByRole('list', { name: '商品介紹圖片順序' }).getByRole('listitem');
  await expect(rows).toHaveText([/舊長圖/]);
  await panel.getByLabel('商品描述', { exact: true }).fill('尚未儲存的商品介紹');
  await panel.getByLabel('商品介紹圖片（選填）').setInputFiles(files.map(({ name, buffer }) => ({ name, buffer, mimeType: 'image/png' })));
  await expect(rows).toHaveText([/舊長圖/, /01.png/, /02.png/]);
  await panel.getByRole('button', { name: '商品介紹圖片 3 上移' }).click();
  await expect(rows).toHaveText([/舊長圖/, /02.png/, /01.png/]);
  await expect(rows.locator('img')).toHaveCount(3);
  for (const thumbnail of await rows.locator('img').all()) {
    await expect(thumbnail).toBeVisible();
    expect((await thumbnail.boundingBox())?.width).toBe(44);
  }

  const previewButton = panel.getByRole('button', { name: '預覽商品介紹' });
  await previewButton.scrollIntoViewIfNeeded();
  const editScroll = await panel.evaluate(element => element.scrollTop);
  await previewButton.click();
  const preview = page.getByRole('dialog', { name: '商品介紹預覽' });
  const previewBox = await preview.boundingBox();
  const viewport = page.viewportSize()!;
  expect(previewBox).toEqual({ x: 0, y: 0, ...viewport });
  const previewImages = preview.getByRole('img');
  await expect(previewImages.nth(0)).toHaveJSProperty('naturalWidth', 700);
  await expect(previewImages.nth(1)).toHaveJSProperty('naturalWidth', 700);
  await expect(previewImages.nth(2)).toHaveJSProperty('naturalWidth', 420);
  const firstPreviewBox = (await previewImages.nth(0).boundingBox())!;
  const secondPreviewBox = (await previewImages.nth(1).boundingBox())!;
  const thirdPreviewBox = (await previewImages.nth(2).boundingBox())!;
  expect(secondPreviewBox.width).toBe(firstPreviewBox.width);
  expect(secondPreviewBox.y).toBeCloseTo(firstPreviewBox.y + firstPreviewBox.height - 1, 1);
  expect(thirdPreviewBox.width).toBe(secondPreviewBox.width);
  expect(thirdPreviewBox.y).toBeCloseTo(secondPreviewBox.y + secondPreviewBox.height - 1, 1);
  await preview.evaluate(element => { element.scrollTop = element.scrollHeight; });
  const closePreview = preview.getByRole('button', { name: '關閉', exact: true });
  await expect(closePreview).toBeInViewport();
  await closePreview.click();
  await expect(preview).toBeHidden();
  await expect(previewButton).toBeFocused();
  await expect.poll(() => panel.evaluate(element => element.scrollTop)).toBeCloseTo(editScroll, 0);
  await expect(panel.getByLabel('商品描述', { exact: true })).toHaveValue('尚未儲存的商品介紹');
  await expect(rows).toHaveText([/舊長圖/, /02.png/, /01.png/]);
  expect(uploaded).toEqual([]);

  await panel.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(panel.getByRole('alert').filter({ hasText: '商品介紹圖片 3 上傳失敗' })).toBeVisible();
  expect(product.description_image).toEqual(legacy);
  expect(uploaded).toHaveLength(1);
  expect(removed).toEqual(uploaded);
  await expect(rows).toHaveText([/舊長圖/, /02.png/, /01.png/]);

  failUpload = false;
  await panel.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(panel).toBeHidden();
  expect(product.description_image).toMatchObject([
    legacy,
    { original_name: '02.png', width: 700, height: 1300 },
    { original_name: '01.png', width: 420, height: 960 },
  ]);

  await page.goto('/products/serum-description-slices');
  const section = page.getByRole('region', { name: '商品介紹' });
  await section.evaluate(element => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
  const first = section.getByRole('img', { name: /商品介紹 1$/ });
  await expect(first).toHaveJSProperty('naturalWidth', 700);
  await first.evaluate(element => window.scrollBy({ top: element.getBoundingClientRect().bottom - 100, behavior: 'instant' }));
  const second = section.getByRole('img', { name: /商品介紹 2$/ });
  await expect(second).toHaveJSProperty('naturalWidth', 700);
  await second.evaluate(element => window.scrollBy({ top: element.getBoundingClientRect().bottom - 100, behavior: 'instant' }));
  await expect(section.getByRole('img', { name: /商品介紹 3$/ })).toHaveJSProperty('naturalWidth', 420);
  const [firstBox, secondBox, thirdBox] = await section.getByRole('img').evaluateAll(images => images.map(image => {
    const { x, y, width, height } = image.getBoundingClientRect();
    return { x, y, width, height };
  }));
  expect(firstBox.width).toBeCloseTo(firstPreviewBox.width, 0);
  expect(secondBox.width).toBe(firstBox.width);
  expect(secondBox.x).toBe(firstBox.x);
  expect(secondBox.y).toBeCloseTo(firstBox.y + firstBox.height - 1, 1);
  expect(thirdBox.width).toBe(secondBox.width);
  expect(thirdBox.x).toBe(secondBox.x);
  expect(thirdBox.y).toBeCloseTo(secondBox.y + secondBox.height - 1, 1);
});

test('新增商品缺少必填欄位時在編輯面板內顯示警示', async ({ page }) => {
  await mockAdminApis(page, { productVariants: adminProductVariants });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  await page.getByRole('button', { name: '+ 新增商品' }).click();

  const panel = page.locator('.detail-panel');
  await panel.getByRole('button', { name: '建立草稿' }).click();

  const alert = panel.getByRole('alert').filter({ hasText: '無法儲存商品' });
  await expect(alert).toBeVisible();
  await expect(alert).toContainText('無法儲存商品');
  await expect(alert).toContainText('請輸入中文名稱與英文名稱');
});

test('新增商品可不放圖片並建立草稿', async ({ page }) => {
  let savedRequest: Record<string, any> | null = null;
  let savedImagesRequest: Record<string, any> | null = null;
  await mockAdminApis(page, {
    productVariants: adminProductVariants,
    onProductWithVariantsSave: request => { savedRequest = request; },
    onProductImagesSave: request => { savedImagesRequest = request; },
  });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  await page.getByRole('button', { name: '+ 新增商品' }).click();
  const panel = page.locator('.detail-panel');
  await panel.getByLabel('中文名稱').fill('無圖商品');
  await panel.getByLabel('英文名稱').fill('Missing Image Product');
  await panel.getByLabel('規格 1 名稱').fill('50ml');
  await panel.getByLabel('規格 1 SKU').fill('NO-IMAGE-50');

  await panel.getByRole('button', { name: '建立草稿' }).click();

  await expect.poll(() => savedRequest).not.toBeNull();
  await expect.poll(() => savedImagesRequest).not.toBeNull();
  expect(savedRequest?.p_product).toMatchObject({
    name: 'Missing Image Product',
    name_zh: '無圖商品',
    publication_status: 'draft',
  });
  expect(savedImagesRequest?.p_images).toEqual([]);
});

test('商品圖片上傳會阻止非圖片與超過 5 MB 的檔案', async ({ page }) => {
  await mockAdminApis(page, { productVariants: adminProductVariants });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  await page.getByRole('button', { name: '+ 新增商品' }).click();
  const panel = page.locator('.detail-panel');

  await panel.getByLabel('商品圖片').setInputFiles({
    name: 'not-an-image.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('not an image'),
  });
  await expect(page.getByText('不支援 not-an-image.txt，請使用 JPG、PNG 或 WebP')).toBeVisible();

  await panel.getByLabel('商品圖片').setInputFiles({
    name: 'too-large.png',
    mimeType: 'image/png',
    buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
  });
  await expect(page.getByText('too-large.png 超過 5 MB')).toBeVisible();
});

test('新增商品寫入失敗時顯示錯誤且不加入商品清單', async ({ page }) => {
  await mockAdminApis(page, {
    productVariants: adminProductVariants,
    productWriteError: '測試商品新增失敗',
  });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  await page.getByRole('button', { name: '+ 新增商品' }).click();
  const panel = page.locator('.detail-panel');
  await panel.getByLabel('中文名稱').fill('失敗商品');
  await panel.getByLabel('英文名稱').fill('Failed Product');
  await panel.getByLabel('規格 1 名稱').fill('50ml');
  await panel.getByLabel('規格 1 SKU').fill('FAILED-50');
  await panel.getByLabel('規格 1 市場價').fill('1000');
  await panel.getByLabel('規格 1 專業價').fill('800');
  await panel.getByLabel('商品圖片').setInputFiles({
    name: 'product.png',
    mimeType: 'image/png',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+AvzvAAAAAElFTkSuQmCC', 'base64'),
  });
  await panel.getByRole('button', { name: '建立草稿' }).click();

  await expect(page.getByText(/儲存商品失敗：測試商品新增失敗/)).toBeVisible();
  await expect(page.getByRole('table').getByText('失敗商品')).toHaveCount(0);
});

test('商品管理可下架、於已下架清單查看並重新上架商品', async ({ page }) => {
  const productUpdates: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    onProductUpdate: update => productUpdates.push(update),
  });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  const productRow = page.getByText('胜肽修護精華液').locator('xpath=ancestor::tr');
  page.once('dialog', dialog => dialog.accept());
  await productRow.getByRole('button', { name: '下架' }).click();

  await expect.poll(() => productUpdates.some(update => update.publication_status === 'archived')).toBe(true);
  await expect(page.getByText('胜肽修護精華液')).toHaveCount(0);
  await page.getByRole('button', { name: /已下架/ }).click();
  const archivedRow = page.getByText('胜肽修護精華液').locator('xpath=ancestor::tr');
  await expect(archivedRow.getByText('已下架')).toBeVisible();
  await archivedRow.getByRole('button', { name: '重新上架' }).click();
  await expect.poll(() => productUpdates.some(update => update.publication_status === 'active')).toBe(true);
  await page.getByRole('button', { name: /上架中/ }).click();
  await expect(page.getByRole('table').getByText('胜肽修護精華液')).toBeVisible();
});

test('商品管理可在草稿設定會員身分並保留到正式上架或活動限定', async ({ page }) => {
  let savedRequest: Record<string, any> | null = null;
  await mockAdminApis(page, {
    products: [
      ...adminProductRows,
      {
        ...adminProductRows[0],
        id: 99,
        name: 'Private Event Cleanser',
        name_zh: '活動限定潔顏品',
        publication_status: 'draft',
        active: false,
      },
    ],
    productVariants: [
      ...adminProductVariants,
      { ...adminProductVariants[0], id: 9901, product_id: 99, sku: 'EVENT-200' },
    ],
    onProductWithVariantsSave: request => { savedRequest = request; },
  });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  await page.getByRole('button', { name: /草稿 \(1\)/ }).click();
  const row = page.getByText('活動限定潔顏品').locator('xpath=ancestor::tr');
  await expect(row.getByText('草稿', { exact: true })).toBeVisible();
  await row.getByRole('button', { name: '編輯' }).click();
  const panel = page.locator('.detail-panel');
  await expect(panel.getByLabel('商品狀態')).toHaveValue('draft');
  const audience = panel.getByRole('group', { name: '商品適用會員身分' });
  await expect(audience.getByLabel('限指定身分查看及購買')).not.toBeChecked();
  await audience.getByLabel('限指定身分查看及購買').check();
  await panel.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(panel.getByText('請至少選擇一種可查看及購買的會員身分。')).toBeVisible();
  await audience.getByLabel('師資', { exact: true }).check();
  await expect(panel.getByText('請至少選擇一種可查看及購買的會員身分。')).toHaveCount(0);
  await panel.getByLabel('商品狀態').selectOption('active');
  await expect(audience.getByLabel('師資', { exact: true })).toBeChecked();
  await panel.getByLabel('商品狀態').selectOption('event_only');
  await expect(audience.getByLabel('師資', { exact: true })).toBeChecked();
  await panel.getByRole('button', { name: '儲存', exact: true }).click();
  await expect.poll(() => savedRequest).not.toBeNull();
  expect(savedRequest?.p_product).toMatchObject({ publication_status: 'event_only', member_allowed_roles: ['instructor'] });
});

test('商品管理可設定固定專業價而不套用身分倍率', async ({ page }) => {
  let savedRequest: Record<string, any> | null = null;
  await mockAdminApis(page, {
    products: [{
      ...adminProductRows[0],
      id: 88,
      name: 'Gold Patch',
      name_zh: '金箔片',
      is_pro_only: true,
      apply_tier_multiplier: false,
    }],
    productVariants: [
      { ...adminProductVariants[0], id: 8801, product_id: 88, sku: 'F-58C', pro_price: 4000 },
    ],
    onProductWithVariantsSave: request => { savedRequest = request; },
  });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  const row = page.getByText('金箔片').locator('xpath=ancestor::tr');
  await row.getByRole('button', { name: '編輯' }).click();
  const panel = page.locator('.detail-panel');
  await expect(panel.getByLabel('師資／經銷商套用身分倍率')).toHaveCount(0);
  await expect(panel.getByLabel('師資商品折數')).toHaveValue('10');
  await expect(panel.getByLabel('師資商品折數')).toBeDisabled();
  await panel.getByRole('button', { name: '儲存', exact: true }).click();
  await expect.poll(() => savedRequest).not.toBeNull();
  expect(savedRequest?.p_product).not.toHaveProperty('apply_tier_multiplier');
  expect(savedRequest?.p_product).not.toHaveProperty('instructor_price_multiplier');
});

test('商品下架與重新上架寫入失敗時維持原清單狀態', async ({ page }) => {
  await mockAdminApis(page, {
    productWriteError: '測試狀態更新失敗',
    products: [
      ...adminProductRows,
      { ...adminProductRows[0], id: 88, name: 'Archived Item', name_zh: '已下架測試商品', active: false },
    ],
  });

  await page.goto('/admin');
  await openAdminSection(page, /商品 & 庫存/);
  const activeRow = page.getByText('胜肽修護精華液').locator('xpath=ancestor::tr');
  page.once('dialog', dialog => dialog.accept());
  await activeRow.getByRole('button', { name: '下架' }).click();
  await expect(page.getByText(/下架商品失敗：測試狀態更新失敗/)).toBeVisible();
  await expect(page.getByRole('table').getByText('胜肽修護精華液')).toBeVisible();

  await page.getByRole('button', { name: /已下架/ }).click();
  const archivedRow = page.getByText('已下架測試商品').locator('xpath=ancestor::tr');
  await archivedRow.getByRole('button', { name: '重新上架' }).click();
  await expect(page.getByText(/重新上架失敗：測試狀態更新失敗/)).toBeVisible();
  await expect(page.getByRole('table').getByText('已下架測試商品')).toBeVisible();
});

test('活動管理可建立原子百分比折扣並指定全館一般商品', async ({ page }) => {
  const saves: Record<string, unknown>[] = [];
  await mockAdminApis(page, { onDiscountPromotionSave: payload => saves.push(payload) });
  await page.goto('/admin');
  await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name: '+ 新增優惠活動' }).click();
  await page.getByPlaceholder('例：秋季保養 9 折').fill('E2E 九折活動');
  await page.getByLabel('折扣百分比（% OFF）').fill('10');
  await page.getByRole('button', { name: '建立活動' }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ name:'E2E 九折活動', benefit_type:'percentage_discount', activation_type:'automatic', discount_rate:0.9, threshold_type:'amount', scope_type:'all_regular' });
});

test('活動可套用全館商品並包含活動限定商品', async ({ page }) => {
  const saves: Record<string, unknown>[] = [];
  await mockAdminApis(page, { onDiscountPromotionSave: payload => saves.push(payload) });
  await page.goto('/admin');
  await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'+ 新增優惠活動' }).click();
  await page.getByPlaceholder('例：秋季保養 9 折').fill('全館含活動限定九折');
  await page.getByText('全館商品（含活動限定）', { exact:true }).click();
  await page.getByRole('button', { name:'建立活動' }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ scope_type:'all_sellable', product_ids:[] });
});

test('活動管理預設不顯示已封存活動', async ({ page }) => {
  await mockAdminApis(page, {
    promotions: [
      activePromotion,
      {
        ...activePromotion,
        id: 'archived-promo',
        name: '已停用測試活動',
        active: false,
        archived_at: '2026-09-11T15:26:36.807Z',
      },
    ],
  });
  await page.goto('/admin');
  await openAdminSection(page, /活動管理/);
  await expect(page.getByText(activePromotion.name)).toBeVisible();
  await expect(page.getByText('已停用測試活動')).toHaveCount(0);
});

test('百分比與固定金額折抵可改用滿件門檻', async ({ page }) => {
  const saves: Record<string, unknown>[] = [];
  await mockAdminApis(page, { onDiscountPromotionSave: payload => saves.push(payload) });
  await page.goto('/admin');
  await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name: '+ 新增優惠活動' }).click();
  await page.getByPlaceholder('例：秋季保養 9 折').fill('任選三件折三百');
  await page.getByLabel('優惠類型').selectOption('fixed_discount');
  await page.getByLabel('折抵金額（NT$）').fill('300');
  await page.getByLabel('門檻類型').selectOption('quantity');
  await page.getByText('最低適用件數（選填）').locator('..').getByRole('spinbutton').fill('3');
  await page.getByRole('button', { name: '建立活動' }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ benefit_type:'fixed_discount', discount_amount:300, threshold_type:'quantity', threshold_value:3, threshold_basis:null });
});

test('活動限定商品可以被指定到優惠券專用活動', async ({ page }) => {
  const saves: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    products: [...adminProductRows, { ...adminProductRows[0], id:88, name_zh:'活動限定測試商品', publication_status:'event_only' }],
    onDiscountPromotionSave: payload => saves.push(payload),
  });
  await page.goto('/admin'); await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name: '+ 新增優惠活動' }).click();
  await page.getByPlaceholder('例：秋季保養 9 折').fill('限定商品折抵');
  await page.getByLabel('啟用方式').selectOption('coupon_only');
  await page.getByText('指定商品', { exact:true }).click();
  await page.getByText('活動限定測試商品').click();
  await page.getByRole('button', { name: '建立活動' }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ activation_type:'coupon_only', scope_type:'products', product_ids:[88] });
});

test('活動指定商品可全選及全取消', async ({ page }) => {
  await mockAdminApis(page);
  await page.goto('/admin');
  await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'+ 新增優惠活動' }).click();
  await page.getByText('指定商品', { exact:true }).click();

  const picker = page.getByRole('group', { name: '指定商品', exact: true });
  await picker.getByRole('button', { name:'全選', exact:true }).click();
  await expect(picker.getByText(`已選 ${adminProductRows.length} 個整品項 · 0 個規格`)).toBeVisible();
  await expect(picker.getByRole('checkbox', { checked: true })).toHaveCount(adminProductRows.length);

  await page.getByRole('searchbox', { name:'搜尋指定商品' }).fill('不存在的商品xyz');
  await expect(page.getByText('找不到符合的商品')).toBeVisible();
  await expect(picker.getByText(`已選 ${adminProductRows.length} 個整品項 · 0 個規格`)).toBeVisible();
  await page.getByRole('searchbox', { name:'搜尋指定商品' }).fill(adminProductRows[0].name_zh);
  await expect(page.getByText('找不到符合的商品')).toHaveCount(0);
  await page.getByRole('searchbox', { name:'搜尋指定商品' }).fill('');
  await expect(picker.getByRole('checkbox', { checked: true })).toHaveCount(adminProductRows.length);

  await picker.getByRole('button', { name:'全取消', exact:true }).click();
  await expect(picker.getByText('已選 0 個整品項 · 0 個規格')).toBeVisible();
  await expect(picker.getByRole('checkbox', { checked: true })).toHaveCount(0);
});

test('活動可混合勾選整個品項及個別規格', async ({ page }) => {
  const saves: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    productVariants:[...adminProductVariants, { ...adminProductVariants[1], id:202, size:'60ml', is_default:false }],
    onDiscountPromotionSave:payload => saves.push(payload),
  });
  await page.goto('/admin');
  await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'+ 新增優惠活動' }).click();
  await page.getByPlaceholder('例：秋季保養 9 折').fill('指定規格九折');
  await page.getByLabel('指定商品', { exact:true }).check();
  const picker = page.getByRole('group', { name:'指定商品', exact:true });
  await picker.getByRole('checkbox', { name:/深層清潔泡沫洗面乳/ }).check();
  await picker.locator('details').filter({ hasText:'60ml' }).locator('summary').click();
  await picker.getByLabel('60ml', { exact:true }).check();
  await expect(picker.getByText('已選 1 個整品項 · 1 個規格')).toBeVisible();
  await expect(picker.getByLabel('30ml', { exact:true })).not.toBeChecked();
  await page.getByRole('button', { name:'建立活動' }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ scope_type:'products_and_variants', product_ids:[1], variant_ids:['202'] });
});

test('優惠券方案可打包多個優惠券專用活動', async ({ page }) => {
  const couponSaves: Record<string, unknown>[] = [];
  const couponPromotions = [
    { ...activePromotion, id:'coupon-pct', name:'九折', benefit_type:'percentage_discount', activation_type:'coupon_only', discount_rate:0.9, archived_at:null },
    { ...activePromotion, id:'coupon-fixed', name:'再折百元', benefit_type:'fixed_discount', activation_type:'coupon_only', discount_rate:1, discount_amount:100, archived_at:null },
  ];
  await mockAdminApis(page, { promotions:couponPromotions, onCouponCampaignSave: payload => couponSaves.push(payload) });
  await page.goto('/admin'); await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'優惠券方案' }).click();
  await page.getByRole('button', { name:'+ 新增優惠券' }).click();
  await page.getByLabel('優惠券名稱 *').fill('新客複合券');
  await page.getByLabel('優惠碼 *').fill('welcome');
  await page.getByText(/九折 · 10% OFF/).click();
  await page.getByText(/再折百元 · 折抵 NT\$ 100/).click();
  const orderedActivities = page.getByLabel('已選優惠活動執行順序');
  await expect(orderedActivities.locator(':scope > div').nth(0)).toContainText('九折');
  await expect(orderedActivities.locator(':scope > div').nth(1)).toContainText('再折百元');
  await page.getByRole('button', { name:'將「再折百元」上移' }).click();
  await expect(orderedActivities.locator(':scope > div').nth(0)).toContainText('再折百元');
  await expect(orderedActivities.locator(':scope > div').nth(1)).toContainText('九折');
  await expect(page.getByLabel('內部人員')).not.toBeChecked();
  await page.getByLabel('內部人員').check();
  await page.getByRole('button', { name:'建立優惠券' }).click();
  await expect.poll(() => couponSaves.length).toBe(1);
  expect(couponSaves[0]).toMatchObject({ name:'新客複合券', code:'WELCOME', promotion_ids:['coupon-fixed','coupon-pct'], allow_guest:true });
  expect(couponSaves[0].audience_roles).toContain('staff');
});

test('編輯優惠券會依後端排序還原活動執行順序', async ({ page }) => {
  const couponPromotions = [
    { ...activePromotion, id:'coupon-pct', name:'九折', benefit_type:'percentage_discount', activation_type:'coupon_only', discount_rate:0.9, archived_at:null },
    { ...activePromotion, id:'coupon-fixed', name:'再折百元', benefit_type:'fixed_discount', activation_type:'coupon_only', discount_rate:1, discount_amount:100, archived_at:null },
  ];
  await mockAdminApis(page, {
    promotions:couponPromotions,
    couponCampaigns:[{ id:'coupon-1', name:'排序測試券', code:'ORDERED', active:true, audience_roles:['consumer'], allow_guest:true, stacking_policy:'coupon_only', archived_at:null }],
    couponPromotions:[
      { id:10, coupon_campaign_id:'coupon-1', promotion_id:'coupon-fixed', sort_order:0 },
      { id:11, coupon_campaign_id:'coupon-1', promotion_id:'coupon-pct', sort_order:1 },
    ],
  });
  await page.goto('/admin'); await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'優惠券方案' }).click();
  await page.getByRole('button', { name:'編輯優惠券' }).click();

  const orderedActivities = page.getByLabel('已選優惠活動執行順序');
  await expect(orderedActivities.locator(':scope > div').nth(0)).toContainText('再折百元');
  await expect(orderedActivities.locator(':scope > div').nth(1)).toContainText('九折');
});

test('優惠券可搜尋並指定個別會員使用', async ({ page }) => {
  const couponSaves: Record<string, unknown>[] = [];
  const couponPromotions = [
    { ...activePromotion, id:'coupon-pct', name:'九折', benefit_type:'percentage_discount', activation_type:'coupon_only', discount_rate:0.9, archived_at:null },
  ];
  await mockAdminApis(page, { promotions:couponPromotions, onCouponCampaignSave:payload => couponSaves.push(payload) });
  await page.goto('/admin'); await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'優惠券方案' }).click();
  await page.getByRole('button', { name:'+ 新增優惠券' }).click();
  await page.getByLabel('優惠券名稱 *').fill('指定會員券');
  await page.getByLabel('優惠碼 *').fill('member-only');
  await page.getByText(/九折 · 10% OFF/).click();
  await page.getByText('指定會員', { exact:true }).click();
  await page.getByLabel('搜尋指定會員').fill('測試');
  await page.getByRole('button', { name:'搜尋', exact:true }).click();
  const results = page.getByLabel('會員搜尋結果');
  await expect(results.getByText('測試會員', { exact:true })).toBeVisible();
  await results.getByText('測試會員', { exact:true }).click();
  await expect(page.getByText('已指定 1 位會員')).toBeVisible();
  await page.getByRole('button', { name:'建立優惠券' }).click();
  await expect.poll(() => couponSaves.length).toBe(1);
  expect(couponSaves[0]).toMatchObject({
    audience_mode:'members', member_ids:['user-consumer-1'], audience_roles:[], allow_guest:false,
  });
});

test('指定會員可用美容師聯絡人搜尋並顯示聯絡人名稱', async ({ page }) => {
  const couponPromotions = [
    { ...activePromotion, id:'coupon-pct', name:'九折', benefit_type:'percentage_discount', activation_type:'coupon_only', discount_rate:0.9, archived_at:null },
  ];
  await mockAdminApis(page, {
    promotions:couponPromotions,
    profiles:[{ id:'user-pro-ying', email:'ying@example.com', name:'Ying', phone:'0955555555', role:'pro', created_at:'2026-05-04T00:00:00.000Z' }],
    applications:[{ ...adminApplicationRows[0], id:'app-ying', user_id:'user-pro-ying', user_email:'ying@example.com', studio_name:'Kirei美肌集盒', contact_name:'盧垚垚', status:'approved' }],
  });
  await page.goto('/admin'); await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'優惠券方案' }).click();
  await page.getByRole('button', { name:'+ 新增優惠券' }).click();
  await page.getByText('指定會員', { exact:true }).click();
  await page.getByLabel('搜尋指定會員').fill('盧垚垚');
  await page.getByRole('button', { name:'搜尋', exact:true }).click();
  const results = page.getByLabel('會員搜尋結果');
  await expect(results).toContainText('Ying');
  await expect(results).toContainText('聯絡人 盧垚垚');
  await expect(results).toContainText('美容師');
  await results.getByText('Ying', { exact:true }).click();
  await expect(page.getByLabel('已指定會員')).toContainText('聯絡人 盧垚垚');
});

test('編輯指定會員優惠券會還原既有會員名單', async ({ page }) => {
  const couponPromotions = [
    { ...activePromotion, id:'coupon-pct', name:'九折', benefit_type:'percentage_discount', activation_type:'coupon_only', discount_rate:0.9, archived_at:null },
  ];
  await mockAdminApis(page, {
    promotions:couponPromotions,
    couponCampaigns:[{ id:'coupon-member-1', name:'會員專屬券', code:'MEMBER', active:true, audience_mode:'members', audience_roles:[], allow_guest:false, stacking_policy:'coupon_only', archived_at:null }],
    couponPromotions:[{ id:10, coupon_campaign_id:'coupon-member-1', promotion_id:'coupon-pct', sort_order:0 }],
    couponCampaignMembers:[{ coupon_campaign_id:'coupon-member-1', user_id:'user-line-1' }],
  });
  await page.goto('/admin'); await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'優惠券方案' }).click();
  await expect(page.getByText('指定會員 1 位')).toBeVisible();
  await page.getByRole('button', { name:'編輯優惠券' }).click();
  const selected = page.getByLabel('已指定會員');
  await expect(selected.getByText('LINE 會員', { exact:true })).toBeVisible();
  await expect(selected.getByText(/美容師 · line-member@example.com/)).toBeVisible();
});

test('重複優惠碼顯示可理解的中文提示', async ({ page }) => {
  const couponPromotions = [
    { ...activePromotion, id:'coupon-pct', name:'九折', benefit_type:'percentage_discount', activation_type:'coupon_only', discount_rate:0.9, archived_at:null },
  ];
  await mockAdminApis(page, {
    promotions:couponPromotions,
    promotionWriteError:'duplicate key value violates unique constraint "coupon_campaigns_code_unique_idx"',
  });
  await page.goto('/admin'); await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'優惠券方案' }).click();
  await page.getByRole('button', { name:'+ 新增優惠券' }).click();
  await page.getByLabel('優惠券名稱 *').fill('講座限定優惠券');
  await page.getByLabel('優惠碼 *').fill('eclado0913');
  await page.getByText(/九折 · 10% OFF/).click();
  await page.getByRole('button', { name:'建立優惠券' }).click();

  await expect(page.getByText('儲存失敗：優惠碼「ECLADO0913」已存在（可能已停用），請使用其他優惠碼。')).toBeVisible();
  await expect(page.getByText(/coupon_campaigns_code_unique_idx/)).toHaveCount(0);
});

test('活動管理可從一般商品贈品庫存與贈品專用商品選擇贈品', async ({ page }) => {
  const saves: Record<string, unknown>[] = [];
  const giftProduct = { ...adminProductRows[0], id:88, name:'Travel Gift', name_zh:'旅行組贈品', publication_status:'gift_only' };
  await mockAdminApis(page, {
    products:[...adminProductRows, giftProduct],
    productVariants:[
      { ...adminProductVariants[0], gift_enabled:true, gift_stock:8, gift_min_stock:2 },
      { id:8801, product_id:88, sku:'GIFT-TRAVEL', size:'1組', price:0, pro_price:0, stock:0, active:true, is_default:true, gift_enabled:true, gift_stock:20, gift_min_stock:3 },
    ],
    onDiscountPromotionSave:payload => saves.push(payload),
  });
  await page.goto('/admin'); await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'+ 新增優惠活動' }).click();
  await page.getByPlaceholder('例：秋季保養 9 折').fill('任選三件贈旅行組');
  await page.getByLabel('優惠類型').selectOption('quantity_gift');
  await expect(page.getByLabel('贈品庫存').getByText(/商品贈品庫存.*深層清潔泡沫洗面乳/)).toHaveCount(1);
  await expect(page.getByLabel('贈品庫存').getByText(/贈品專用商品.*旅行組贈品/)).toHaveCount(1);
  await page.getByLabel('贈品庫存').selectOption('101');
  await page.getByText('滿幾件贈送 *').locator('..').getByRole('spinbutton').fill('3');
  await page.getByRole('button', { name:'建立活動' }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ benefit_type:'quantity_gift', threshold_value:3, gift_variant_id:101, gift_quantity:1, repeat_mode:'once' });
});

test('活動排程：排程中活動顯示「排程中」badge，已結束顯示「已結束」', async ({ page }) => {
  await mockAdminApis(page, {
    promotions: [
      { ...activePromotion, id: 'future-promo', name: '未來活動', start_at: '2099-01-01T00:00:00.000Z', end_at: null },
      { ...activePromotion, id: 'past-promo', name: '過期活動', start_at: null, end_at: '2020-01-01T00:00:00.000Z' },
    ],
  });

  await page.goto('/admin');
  await openAdminSection(page, /活動管理/);

  const futureCard = page.getByRole('group', { name: '未來活動', exact: true });
  await expect(futureCard.getByText('排程中', { exact: true })).toBeVisible();

  const pastCard = page.getByRole('group', { name: '過期活動', exact: true });
  await expect(pastCard.getByText('已結束', { exact: true })).toBeVisible();
});

test('後台核准美容師申請會同步 application status 與 profiles.role', async ({ page }) => {
  const roleChanges: Array<{ memberId: string; role: string }> = [];
  const applicationUpdates: Record<string, unknown>[] = [];
  const applicationNotices: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    onMemberRoleChange: (memberId, role) => roleChanges.push({ memberId, role }),
    onApplicationUpdate: update => applicationUpdates.push(update),
    onApplicationNotice: request => applicationNotices.push(request),
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await page.getByRole('button', { name: /待審核申請/ }).click();
  await page.getByText('審核中會員').click();
  const memberDialog = page.getByRole('dialog', { name:'會員詳情' });
  await expect(memberDialog.getByText('審核中工作室')).toBeVisible();
  await expect(memberDialog.getByText('審核中美容有限公司')).toBeVisible();
  await expect(memberDialog.getByText('12345678')).toBeVisible();
  await page.getByRole('button', { name: '核准' }).click();

  await expect.poll(() => applicationUpdates.some(update => update.status === 'approved')).toBe(true);
  await expect.poll(() => roleChanges.some(change => change.role === 'pro')).toBe(true);
  await expect.poll(() => applicationNotices.length).toBe(1);
  expect(applicationNotices[0]).toEqual({ applicationId: 'app-pending-1' });
});

test('後台拒絕美容師申請會同步 rejected 與 consumer', async ({ page }) => {
  const roleChanges: Array<{ memberId: string; role: string }> = [];
  const applicationUpdates: Record<string, unknown>[] = [];
  const applicationNotices: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    onMemberRoleChange: (memberId, role) => roleChanges.push({ memberId, role }),
    onApplicationUpdate: update => applicationUpdates.push(update),
    onApplicationNotice: request => applicationNotices.push(request),
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await page.getByRole('button', { name: /待審核申請/ }).click();
  await page.getByText('審核中會員').click();
  await page.getByRole('button', { name: '拒絕' }).click();

  await expect.poll(() => applicationUpdates.some(update => update.status === 'rejected')).toBe(true);
  await expect.poll(() => roleChanges.some(change => change.role === 'consumer')).toBe(true);
  await expect.poll(() => applicationNotices.length).toBe(1);
});

test('會員管理操作欄的會員類型下拉選單寬度一致', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockAdminApis(page);

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);

  const selects = page.locator('.member-type-select');
  await expect(selects).toHaveCount(adminProfileRows.length);
  const widths = await selects.evaluateAll(elements => elements.map(element => element.getBoundingClientRect().width));

  expect(new Set(widths.map(width => Math.round(width))).size).toBe(1);
  expect(Math.round(widths[0])).toBe(82);
});

test('一般桌面寬度不需水平捲動即可看到會員詳細按鈕', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await mockAdminApis(page);

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);

  const container = page.locator('.table-scroll');
  const detailsButton = page.getByRole('button', { name: `查看${adminProfileRows[0].name}詳情` });
  await expect(detailsButton).toBeVisible();
  const [scroll, containerBox, buttonBox] = await Promise.all([
    container.evaluate(element => ({ clientWidth: element.clientWidth, scrollWidth: element.scrollWidth })),
    container.boundingBox(),
    detailsButton.boundingBox(),
  ]);

  expect(scroll.scrollWidth).toBeLessThanOrEqual(scroll.clientWidth + 1);
  expect(containerBox).not.toBeNull();
  expect(buttonBox).not.toBeNull();
  expect(buttonBox!.x + buttonBox!.width).toBeLessThanOrEqual(containerBox!.x + containerBox!.width);
});

test('會員列表提供查看詳情按鈕並開啟既有會員詳情面板', async ({ page }) => {
  await mockAdminApis(page);

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);

  const firstMember = adminProfileRows[0];
  const detailsButton = page.getByRole('button', { name: `查看${firstMember.name}詳情` });
  await expect(detailsButton).toBeVisible();
  await expect(detailsButton).toHaveText('詳細');
  await detailsButton.hover();
  await expect(detailsButton).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await expect(detailsButton).toHaveCSS('color', 'rgb(26, 26, 24)');
  await detailsButton.click();

  const panel = page.getByRole('dialog', { name: '會員詳情' });
  await expect(panel).toBeVisible();
  await expect(panel.getByText(firstMember.name, { exact: true })).toBeVisible();
  await expect(panel.getByText('目前美容院資料', { exact: true })).toHaveCount(0);
  await expect(panel.getByText('預設發票資料', { exact: true })).toHaveCount(0);
});

test('會員詳細只顯示目前美容師申請的私人證照圖片與歷史筆數', async ({ page }) => {
  const member = adminProfileRows[0];
  await mockAdminApis(page, {
    profiles:[member],
    applications:[
      {
        id:'application-current-certificate', user_id:member.id, user_email:member.email,
        studio_name:'目前工作室', contact_name:member.name, phone:member.phone,
        address:'台北市目前路1號', social_media:'@current', certificate:'目前證書',
        status:'pending', source:'standalone', created_at:'2026-09-20T00:00:00.000Z',
        professional_application_certificates:[{
          id:'certificate-current', application_id:'application-current-certificate',
          storage_path:`${member.id}/application-current-certificate/certificate.jpg`,
          original_name:'美容證照.jpg', mime_type:'image/jpeg', file_size:1024, sort_order:0,
        }],
      },
      {
        id:'application-history-certificate', user_id:member.id, user_email:member.email,
        studio_name:'歷史工作室', contact_name:member.name, phone:member.phone,
        address:'台北市歷史路1號', social_media:'@history', certificate:'不應展開的歷史證書',
        status:'rejected', source:'standalone', created_at:'2026-08-20T00:00:00.000Z',
        professional_application_certificates:[],
      },
    ],
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await page.getByRole('button', { name:`查看${member.name}詳情` }).click();
  const panel = page.getByRole('dialog', { name:'會員詳情' });
  const certificateImage = panel.getByRole('img', { name:'證照圖片 1' });
  await expect(certificateImage).toBeVisible();
  await expect(certificateImage).toHaveCSS('object-fit', 'contain');
  const certificateBox = await certificateImage.boundingBox();
  expect(certificateBox).not.toBeNull();
  expect(certificateBox!.width).toBeLessThanOrEqual(160);
  await expect(panel.getByText('美容證照.jpg')).toBeVisible();
  await expect(panel.getByText('另有 1 筆歷史申請')).toBeVisible();
  await expect(panel.getByText('不應展開的歷史證書')).toHaveCount(0);
});

test('訂單詳細可將單張訪客訂單歸戶至會員', async ({ page }) => {
  const assignments: Array<{ orderId: string; memberId: string }> = [];
  const guestOrder = {
    ...adminOrderRows[0],
    id: 'E2E-GUEST-ORDER-ASSIGN',
    user_id: null,
    member: '訪客測試',
    email: adminProfileRows[0].email,
    phone: adminProfileRows[0].phone,
  };
  await mockAdminApis(page, {
    orders: [guestOrder],
    onOrderMemberAssign: (orderId, memberId) => assignments.push({ orderId, memberId }),
  });
  page.on('dialog', dialog => dialog.accept());

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText(guestOrder.id).click();
  await page.getByRole('button', { name: '歸戶至會員' }).click();

  const assignment = page.getByRole('dialog', { name: '歸戶至會員' });
  await expect(assignment).toBeVisible();
  await assignment.getByRole('button', { name: new RegExp(adminProfileRows[0].name) }).click();
  await assignment.getByRole('button', { name: '確認歸戶' }).click();

  await expect.poll(() => assignments).toEqual([{
    orderId: guestOrder.id,
    memberId: adminProfileRows[0].id,
  }]);
  await expect(page.getByText(`已將訂單歸戶至 ${adminProfileRows[0].name}。`)).toBeVisible();
  await expect(page.getByRole('button', { name: '歸戶至會員' })).toHaveCount(0);
});

test('會員詳細可一次匯入一張訪客訂單並更新歷史訂單', async ({ page }) => {
  const assignments: Array<{ orderId: string; memberId: string }> = [];
  const guestOrder = {
    ...adminOrderRows[1],
    id: 'E2E-GUEST-MEMBER-IMPORT',
    user_id: null,
    member: '待歸戶訪客',
    email: adminProfileRows[0].email,
    phone: adminProfileRows[0].phone,
  };
  await mockAdminApis(page, {
    orders: [guestOrder],
    onOrderMemberAssign: (orderId, memberId) => assignments.push({ orderId, memberId }),
  });
  page.on('dialog', dialog => dialog.accept());

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await page.getByRole('button', { name: `查看${adminProfileRows[0].name}詳情` }).click();
  await page.getByRole('button', { name: '匯入訪客訂單' }).click();

  const assignment = page.getByRole('dialog', { name: '匯入訪客訂單' });
  await assignment.getByRole('button', { name: new RegExp(guestOrder.id) }).click();
  await assignment.getByRole('button', { name: '確認歸戶' }).click();

  await expect.poll(() => assignments).toEqual([{
    orderId: guestOrder.id,
    memberId: adminProfileRows[0].id,
  }]);
  const memberDetails = page.getByRole('dialog', { name: '會員詳情' });
  await expect(memberDetails.getByText(`已匯入訂單 ${guestOrder.id}。`)).toBeVisible();
  await expect(memberDetails.getByText(guestOrder.id, { exact: true })).toBeVisible();
  await expect(memberDetails.getByText('歷史訂單（1）')).toBeVisible();
});

test('會員詳情可由訪客訂單按鈕右側補登歷史訂單', async ({ page }) => {
  const requests: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    orders: [],
    productVariants: adminProductVariants,
    onHistoricalOrderCreate: payload => requests.push(payload),
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await page.getByRole('button', { name: `查看${adminProfileRows[0].name}詳情` }).click();

  const details = page.getByRole('dialog', { name: '會員詳情' });
  const importButton = details.getByRole('button', { name: '匯入訪客訂單' });
  const historyButton = details.getByRole('button', { name: '補登歷史訂單' });
  await expect(importButton).toBeVisible();
  await expect(historyButton).toBeVisible();
  const importBox = await importButton.boundingBox();
  const historyBox = await historyButton.boundingBox();
  expect(importBox && historyBox && Math.abs(importBox.y - historyBox.y) < 3).toBeTruthy();
  expect(importBox && historyBox && historyBox.x > importBox.x).toBeTruthy();

  await historyButton.click();
  const modal = page.getByRole('dialog', { name: '補登歷史訂單' });
  const searchBox = await modal.getByLabel('搜尋歷史商品 1', { exact: true }).boundingBox();
  const productGridBox = await modal.locator('.historical-order-product-grid').first().boundingBox();
  expect(searchBox && productGridBox && searchBox.y + searchBox.height <= productGridBox.y).toBeTruthy();
  expect(searchBox && productGridBox && Math.abs(searchBox.width - productGridBox.width) < 2).toBeTruthy();
  await modal.getByLabel('歷史交易日期').fill('2025-11-20');
  const productName = await modal.getByLabel('歷史商品 1', { exact: true }).locator('option[value="1"]').innerText();
  await modal.getByLabel('搜尋歷史商品 1', { exact: true }).fill('不存在的商品zzzz');
  await expect(modal.getByText('找不到符合的商品，請換個關鍵字。')).toBeVisible();
  await modal.getByLabel('搜尋歷史商品 1', { exact: true }).fill(productName);
  await modal.getByLabel('歷史商品 1', { exact: true }).selectOption('1');
  await expect(modal.getByLabel('搜尋歷史商品 1', { exact: true })).toHaveValue('');
  await modal.getByLabel('歷史規格 1').selectOption('101');
  await modal.getByLabel('歷史數量 1').fill('2');
  await modal.getByLabel('歷史單價 1').fill('900');
  await modal.getByLabel('歷史訂單內部備註').fill('官網上線前 LINE 訂購紀錄補登');
  await expect(modal.getByText('總額 NT$ 1,800')).toBeVisible();
  await modal.getByRole('button', { name: '確認補登' }).click();

  await expect.poll(() => requests.length).toBe(1);
  expect(requests[0]).toMatchObject({
    p_member_id: adminProfileRows[0].id,
    p_transaction_date: '2025-11-20',
    p_items: [{ variant_id: 101, qty: 2, unit_price: 900 }],
    p_admin_note: '官網上線前 LINE 訂購紀錄補登',
  });
  await expect(details.getByText(/已補登歷史訂單 ECL-HISTORICAL-1/)).toBeVisible();
  await expect(details.getByText('歷史補登 · 已完成')).toBeVisible();
});

test('後台可單向取消歷史補登並保留不可刪除提示', async ({ page }) => {
  const cancelled: string[] = [];
  const historicalOrder = {
    id: 'ECL-HISTORICAL-CANCEL-1',
    member: adminProfileRows[0].name,
    type: adminProfileRows[0].role,
    items: [{ name: '深層清潔泡沫洗面乳', size: '200ml', qty: 1, price: 900 }],
    total: 900,
    subtotal: 900,
    discount: 0,
    status: 'delivered',
    date: '2025-11-20',
    transaction_date: '2025-11-20',
    order_source: 'historical_manual',
    user_id: adminProfileRows[0].id,
    address: '',
    phone: adminProfileRows[0].phone,
    email: adminProfileRows[0].email,
    created_at: '2026-09-29T00:00:00.000Z',
  };
  await mockAdminApis(page, {
    orders: [historicalOrder],
    onHistoricalOrderCancel: orderId => cancelled.push(orderId),
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByText(historicalOrder.id, { exact: true }).click();
  const details = page.getByRole('dialog', { name: '訂單詳情' });
  await expect(details.getByText('已完成', { exact: true })).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await details.getByRole('button', { name: '取消訂單' }).click();

  await expect.poll(() => cancelled).toEqual([historicalOrder.id]);
  await expect(details.getByText('已取消', { exact: true })).toBeVisible();
  await expect(details.getByText(/原始商品、金額與交易日期仍保留/)).toBeVisible();
  await expect(details.getByRole('button', { name: '永久刪除' })).toHaveCount(0);
});

test('手機會員小卡的查看詳情按鈕與會員類型選單並列且可開啟詳情', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 932 });
  await mockAdminApis(page);

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await expect(page.locator('.app-sidebar')).not.toHaveClass(/\bopen\b/);

  const firstMember = adminProfileRows[0];
  const row = page.locator('.admin-members-table tbody tr').first();
  const actions = row.locator('.member-row-actions');
  const select = actions.locator('.member-type-select');
  const detailsButton = actions.getByRole('button', { name: `查看${firstMember.name}詳情` });
  const [selectBox, buttonBox] = await Promise.all([select.boundingBox(), detailsButton.boundingBox()]);

  expect(selectBox).not.toBeNull();
  expect(buttonBox).not.toBeNull();
  const selectCenterY = selectBox!.y + selectBox!.height / 2;
  const buttonCenterY = buttonBox!.y + buttonBox!.height / 2;
  expect(Math.abs(selectCenterY - buttonCenterY)).toBeLessThan(1);
  await detailsButton.click();
  await expect(page.getByRole('dialog', { name: '會員詳情' })).toBeVisible();
});

test('會員管理長 Email 不會壓縮類型與申請狀態欄', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  const longEmail = 'very-long-member-email-address-for-layout-check@example-long-domain.com';
  await mockAdminApis(page, {
    profiles: [{
      ...adminProfileRows[0],
      id: 'long-email-member',
      email: longEmail,
      role: 'consumer',
    }],
    applications: [{
      ...adminApplicationRows[0],
      id: 'long-email-application',
      user_id: 'long-email-member',
      status: 'pending',
    }],
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);

  const row = page.locator('.admin-members-table tbody tr').first();
  const emailCell = row.locator('td').nth(1);
  const typeCell = row.locator('td').nth(3);
  const applicationCell = row.locator('td').nth(4);

  await expect(emailCell).toHaveAttribute('title', longEmail);
  const layout = await Promise.all([emailCell, typeCell, applicationCell].map(cell => cell.evaluate(element => {
    const style = getComputedStyle(element);
    return {
      width: element.getBoundingClientRect().width,
      whiteSpace: style.whiteSpace,
      overflow: style.overflow,
      textOverflow: style.textOverflow,
    };
  })));

  expect(layout[0]).toMatchObject({ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' });
  expect(layout[1].whiteSpace).toBe('nowrap');
  expect(layout[1].width).toBeGreaterThanOrEqual(83);
  expect(layout[2].whiteSpace).toBe('nowrap');
  expect(layout[2].width).toBeGreaterThanOrEqual(73);
});

test('手機會員管理標題與篩選列上下排列，篩選項目維持三欄等寬', async ({ page }) => {
  await page.setViewportSize({ width: 430, height: 932 });
  await mockAdminApis(page);

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);

  const header = page.locator('.members-page-header');
  const heading = page.locator('.members-page-heading');
  const tabs = page.locator('.members-filter-tabs');
  const tabButtons = tabs.locator('.members-filter-tab');
  const [headingBox, tabsBox] = await Promise.all([heading.boundingBox(), tabs.boundingBox()]);

  expect(headingBox).not.toBeNull();
  expect(tabsBox).not.toBeNull();
  expect(tabsBox!.y).toBeGreaterThanOrEqual(headingBox!.y + headingBox!.height);
  const responsiveLayout = await Promise.all([header, tabs].map(element => element.evaluate(node => {
    const style = getComputedStyle(node);
    return { display: style.display, columns: style.gridTemplateColumns.split(' ') };
  })));
  expect(responsiveLayout[0]).toMatchObject({ display: 'grid' });
  expect(responsiveLayout[0].columns).toHaveLength(1);
  expect(responsiveLayout[1]).toMatchObject({ display: 'grid' });
  expect(responsiveLayout[1].columns).toHaveLength(3);

  const firstRowWidths = await tabButtons.evaluateAll(buttons => buttons.slice(0, 3).map(button => button.getBoundingClientRect().width));
  expect(Math.max(...firstRowWidths) - Math.min(...firstRowWidths)).toBeLessThan(1);
});

test('會員列表跨批次計算有效訂單數並保留歷史訂單明細', async ({ page }) => {
  const member = adminProfileRows[0];
  const exclusions = [
    { status:'delivered', order_source:'historical_manual' },
    { status:'cancelled' },
    { status:'returned' },
    { status:'unpaid' },
    { status:'awaiting_confirm' },
    { user_id:null, email:member.email },
  ];
  const orders = Array.from({ length:251 }, (_, index) => ({
    ...adminOrderRows[0],
    id:`MEMBER-ORDER-${String(index + 1).padStart(3, '0')}`,
    user_id:member.id,
    status:'paid',
    ...exclusions[index],
  }));
  await mockAdminApis(page, { orders:orders.slice(0, 250) });
  const cursors: Array<string | null> = [];
  await page.route('**/rest/v1/orders?**', route => {
    const { searchParams } = new URL(route.request().url());
    if (route.request().method() !== 'GET' || searchParams.get('select') !== 'id,user_id,status,order_source') {
      return route.fallback();
    }
    const cursor = searchParams.get('id');
    cursors.push(cursor);
    return route.fulfill({
      json:orders.filter(order => !cursor || order.id > cursor.slice(3)).slice(0, Number(searchParams.get('limit'))),
    });
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  const detailsButton = page.getByRole('button', { name:`查看${member.name}詳情` });
  const row = page.getByRole('row').filter({ has:detailsButton });
  await expect(row.locator('[data-label="有效訂單數"]')).toHaveText('245');
  expect(cursors).toEqual([null, 'gt.MEMBER-ORDER-250']);
  await detailsButton.click();
  const details = page.getByRole('dialog', { name:'會員詳情' });
  await expect(details.getByText('249 筆', { exact:true })).toBeVisible();
  await expect(details.getByLabel('查看訂單 MEMBER-ORDER-001')).toBeAttached();
});

test('會員管理顯示 LINE 圖標並依身分與搜尋結果統計會員', async ({ page }, testInfo) => {
  const profiles = [
    { id:'count-consumer', role:'consumer', line_user_id:'  ' },
    { id:'count-pro-line', name:'王美玲專業肌膚管理美容工作室', role:'pro', line_user_id:'U-PRO' },
    { id:'count-pro-email', name:'林美華', role:'pro', line_user_id:null },
    { id:'count-instructor', role:'instructor', line_user_id:'U-INSTRUCTOR' },
    { id:'count-distributor', role:'distributor', email:'' },
    { id:'count-staff', role:'staff' },
    { id:'count-pending', role:'pending' },
  ].map(row => ({ ...adminProfileRows[0], email:`${row.id}@example.test`, ...row }));
  await mockAdminApis(page, {
    profiles,
    orders: [{ ...adminOrderRows[0], user_id:'count-pro-line', status:'paid' }],
    applications: [
      { ...adminApplicationRows[0], id:'count-linked-application', user_id:'count-pending' },
      { ...adminApplicationRows[0], id:'count-standalone-application', user_id:null, source:'standalone' },
    ],
  });
  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);

  const summary = page.locator('.members-search-result');
  async function expectCounts(line: number, email: number, label: string) {
    await expect(summary.getByText(`LINE 會員 ${line} 位`, { exact:true })).toBeVisible();
    await expect(summary.getByText(`Email 會員 ${email} 位`, { exact:true })).toBeVisible();
    await expect(summary.getByText(`共 ${line + email} 位${label}`, { exact:true })).toBeVisible();
  }

  await expectCounts(2, 5, '會員');
  const memberList = page.locator('.admin-members-table');
  await expect(memberList.getByRole('img', { name:'LINE 會員', exact:true })).toHaveCount(2);
  const standalone = summary.getByText('另有 1 筆尚未建立會員帳號的申請', { exact:true });
  await expect(standalone).toBeVisible();
  await page.getByRole('button', { name:/待審核申請/ }).click();
  await expectCounts(0, 1, '待審核會員');
  await expect(standalone).toBeVisible();

  for (const [tab, line, email, label] of [
    ['一般', 0, 1, '一般會員'],
    ['師資', 1, 0, '師資'],
    ['經銷商', 0, 1, '經銷商'],
    ['內部人員', 0, 1, '內部人員'],
    ['美容師', 1, 1, '美容師'],
  ] as const) {
    await page.getByRole('button', { name:tab, exact:true }).click();
    await expectCounts(line, email, label);
    await expect(standalone).toHaveCount(0);
  }
  await page.locator('.members-search-controls').screenshot({ path:testInfo.outputPath('member-counts.png'), scale:'css' });

  const search = page.getByRole('searchbox', { name:'搜尋會員' });
  await search.fill('count-pro-line@');
  await expectCounts(1, 0, '美容師');
  const nameCell = memberList.locator('[data-label="姓名"]');
  const icon = nameCell.getByRole('img', { name:'LINE 會員', exact:true });
  await expect(icon).toBeVisible();
  await expect.poll(() => icon.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await search.clear();
  await memberList.screenshot({ path:testInfo.outputPath('member-list.png'), scale:'css' });
  await search.fill('count-pro-email@');
  await expectCounts(0, 1, '美容師');
  await expect(nameCell.getByRole('img', { name:'LINE 會員', exact:true })).toHaveCount(0);
  await search.fill('count-consumer@');
  await expectCounts(0, 0, '美容師');
});

test('會員管理可依會員與美容師申請資料搜尋，並與類型篩選共用', async ({ page }) => {
  await mockAdminApis(page, {
    profiles: [
      { ...adminProfileRows[0], id: 'member-consumer-search', name: '王小美', email: 'amy@example.com', phone: '0912-345-678' },
      { ...adminProfileRows[1], id: 'member-pro-search', name: '林美容師', email: 'pro.special@example.com', phone: '0988-765-432', line_user_id: 'U-PRO-SEARCH' },
      { ...adminProfileRows[1], id: 'member-pro-same-name', name: '同名美容師', email: 'same@example.com', phone: '', line_user_id: 'U-PRO-SAME' },
    ],
    applications: [
      {
        ...adminApplicationRows[0],
        id: 'application-pro-search',
        user_id: 'member-pro-search',
        user_email: 'pro.special@example.com',
        contact_name: '陳美玲',
        phone: '0977-112-233',
        studio_name: '晴光美學工作室',
        status: 'approved',
      },
      {
        ...adminApplicationRows[0],
        id: 'application-pro-same-name',
        user_id: 'member-pro-same-name',
        user_email: 'same@example.com',
        contact_name: '同名美容師',
        phone: '0966-111-222',
        studio_name: '同名美學館',
        status: 'approved',
      },
    ],
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);

  const search = page.getByRole('searchbox', { name: '搜尋會員' });
  await expect(search).toBeVisible();

  await search.fill('amy@');
  await expect(page.getByText('王小美', { exact: true })).toBeVisible();
  await expect(page.getByText('陳美玲', { exact: true })).toHaveCount(0);
  await expect(page.getByText('共 1 位會員', { exact:true })).toBeVisible();

  await search.fill('0988765');
  await expect(page.getByText('陳美玲', { exact: true })).toBeVisible();
  await expect(page.getByText('王小美', { exact: true })).toHaveCount(0);

  await search.fill('member-consumer');
  await expect(page.getByText('王小美', { exact: true })).toBeVisible();

  for (const applicationQuery of ['陳美玲', '0977112', '晴光美學']) {
    await search.fill(applicationQuery);
    await expect(page.getByText('陳美玲', { exact: true })).toBeVisible();
    await expect(page.getByText('王小美', { exact: true })).toHaveCount(0);
  }

  await search.fill('陳美玲');
  const professionalRow = page.getByText('陳美玲', { exact: true }).locator('xpath=ancestor::tr');
  await expect(professionalRow).toContainText('晴光美學工作室');
  await expect(professionalRow).toContainText('LINE 名稱：林美容師');
  await expect(professionalRow).toContainText('0977-112-233');
  await expect(professionalRow).toContainText('美容院聯絡');

  await search.fill('同名美容師');
  const sameNameRow = page.getByText('同名美容師', { exact: true }).locator('xpath=ancestor::tr');
  await expect(sameNameRow).toContainText('同名美學館');
  await expect(sameNameRow).not.toContainText('LINE 名稱：同名美容師');

  await search.fill('member-consumer');
  await page.getByRole('button', { name: '美容師', exact: true }).click();
  await expect(page.getByText('找不到符合「member-consumer」的會員')).toBeVisible();
  await page.getByRole('button', { name: '清除會員搜尋' }).click();
  await expect(page.getByText('陳美玲', { exact: true })).toBeVisible();
  await expect(page.getByText('王小美', { exact: true })).toHaveCount(0);
});

test('會員管理待審核數量使用與訂單待確認相同的 badge 樣式', async ({ page }) => {
  await mockAdminApis(page);

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);

  const pendingButton = page.getByRole('button', { name: /待審核申請/ });
  const pendingBadge = pendingButton.locator('.admin-filter-count-badge');
  await expect(pendingBadge).toHaveText('1');
  await expect(pendingButton).not.toContainText('(1)');
  const pendingStyle = await pendingBadge.evaluate(element => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, color: style.color, height: style.height, radius: style.borderRadius };
  });

  await openAdminSection(page, /訂單管理/);
  const paymentBadge = page.getByRole('button', { name: /等待匯款/ }).locator('.admin-filter-count-badge');
  await expect(paymentBadge).toBeVisible();
  const paymentStyle = await paymentBadge.evaluate(element => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, color: style.color, height: style.height, radius: style.borderRadius };
  });
  expect(pendingStyle).toEqual(paymentStyle);
});

test('會員管理可手動切換會員類型並同步 profile role', async ({ page }) => {
  const roleChanges: Array<{ memberId: string; role: string }> = [];
  await mockAdminApis(page, {
    profiles: [{
      ...adminProfileRows[0],
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    }],
    applications: [],
    onMemberRoleChange: (memberId, role) => roleChanges.push({ memberId, role }),
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await page.getByText('測試會員').click();
  await page.getByRole('button', { name: '內部人員' }).last().click();

  await expect.poll(() => roleChanges.some(change => change.role === 'staff')).toBe(true);
  await expect(page.getByText('內部人員', { exact: true }).first()).toBeVisible();
});

test('會員管理只在會員詳細顯示師資目前季度採購額與資格歷程', async ({ page }) => {
  const memberId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  await mockAdminApis(page, {
    profiles: [{
      ...adminProfileRows[0], id: memberId, name: '季度師資', role: 'instructor',
    }],
    applications: [],
    professionalSales: [{
      member_id: memberId,
      memberships: [{ id: 'membership-admin-1', role: 'instructor', started_on: '2026-09-07', ended_on: null }],
      quarters: [{
        membership_id: 'membership-admin-1', role: 'instructor', quarter_number: 1,
        quarter_start: '2026-07-01', calendar_year: 2026, calendar_quarter: 3,
        period_start: '2026-09-07', period_end_exclusive: '2026-10-01',
        is_current: true, is_partial: true, sales_amount: 51200, order_count: 5,
      }],
    }],
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  const row = page.getByText('季度師資').locator('xpath=ancestor::tr');
  await expect(page.getByRole('columnheader', { name: '本季採購額' })).toHaveCount(0);
  await expect(row.getByText('NT$ 51,200')).toHaveCount(0);
  await row.getByRole('button', { name: '查看季度師資詳情' }).click();
  const panel = page.getByRole('dialog', { name: '會員詳情' });
  await expect(panel.getByText('專業資格季度')).toBeVisible();
  await expect(panel.getByText('2026 Q3（部分季度）').first()).toBeVisible();
  await expect(panel.getByText('2026/09/07－2026/09/30').first()).toBeVisible();
  await expect(panel.getByText(/師資 2026\/09\/07 起/)).toBeVisible();
});

test('會員內部備註可在會員詳情編輯並顯示於該會員的訂單', async ({ page }) => {
  const noteSaves: Record<string, unknown>[] = [];
  await mockAdminApis(page, { orders: adminOrderRows, profiles: adminProfileRows, onMemberNoteSave: payload => noteSaves.push(payload) });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  const memberRow = page.getByRole('row').filter({ hasText: 'E2E-ORDER-001' });
  await expect(memberRow.getByLabel('此會員有內部備註')).toHaveCount(0);
  await memberRow.click();
  const orderPanel = page.getByRole('dialog', { name: '訂單詳情' });
  await orderPanel.getByRole('button', { name: '測試會員' }).click();

  const memberPanel = page.getByRole('dialog', { name: '會員詳情' });
  const noteSection = memberPanel.getByRole('region', { name: '會員內部備註' });
  await expect(noteSection.getByText('尚無備註')).toBeVisible();
  await noteSection.getByRole('button', { name: '新增備註' }).click();
  await noteSection.getByLabel('會員內部備註內容').fill('  偏好週二出貨\n皮膚管理院在二樓  ');
  await noteSection.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(noteSection.getByText(/偏好週二出貨/)).toBeVisible();
  await expect(noteSection.getByText(/最後更新：admin@example.com/)).toBeVisible();
  expect(noteSaves).toEqual([{ p_user_id: 'user-consumer-1', p_note: '偏好週二出貨\n皮膚管理院在二樓' }]);

  await memberPanel.getByRole('button', { name: '← 回到訂單 E2E-ORDER-001' }).click();
  await expect(orderPanel.getByLabel('會員內部備註（僅後台可見）')).toContainText('偏好週二出貨');
  await page.goBack();
  await expect(page.getByRole('row').filter({ hasText: 'E2E-ORDER-001' }).getByLabel('此會員有內部備註')).toBeVisible();
});

test('訂單列表以兩種顏色標籤區分會員內部備註與顧客訂單備註', async ({ page }) => {
  const noteOrder = { ...adminOrderRows[0], id: 'E2E-NOTE-ORDER-001', note: '請放管理室' };
  await mockAdminApis(page, {
    orders: [...adminOrderRows, noteOrder],
    profiles: adminProfileRows,
    memberNotes: [{ user_id: 'user-consumer-1', note: '偏好週二出貨', updated_by_email: 'admin@example.com', updated_at: '2026-09-22T02:00:00.000Z' }],
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  const plainRow = page.getByRole('row').filter({ hasText: 'E2E-ORDER-001' });
  await expect(plainRow.getByLabel('此會員有內部備註')).toHaveAttribute('title', '會員內部備註（僅後台可見）：偏好週二出貨');
  await expect(plainRow.getByLabel('此訂單有顧客備註')).toHaveCount(0);

  const noteRow = page.getByRole('row').filter({ hasText: 'E2E-NOTE-ORDER-001' });
  await expect(noteRow.getByLabel('此會員有內部備註')).toBeVisible();
  await expect(noteRow.getByLabel('此訂單有顧客備註')).toHaveAttribute('title', '顧客訂單備註：請放管理室');
  await noteRow.click();
  const orderPanel = page.getByRole('dialog', { name: '訂單詳情' });
  await expect(orderPanel.getByLabel('會員內部備註（僅後台可見）')).toContainText('偏好週二出貨');
  await expect(orderPanel.getByLabel('顧客訂單備註')).toContainText('請放管理室');
});

test('只有訂單權限的帳號看得到會員內部備註但不能跳到會員詳情', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: adminUser(),
    backofficeAccess: { role: 'order_staff', permissions: ['orders.read', 'orders.write'] },
    orders: adminOrderRows,
    profiles: adminProfileRows,
    memberNotes: [{ user_id: 'user-consumer-1', note: '只收週二出貨', updated_by_email: 'admin@example.com', updated_at: '2026-09-22T02:00:00.000Z' }],
  });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  const memberRow = page.getByRole('row').filter({ hasText: 'E2E-ORDER-001' });
  await expect(memberRow.getByLabel('此會員有內部備註')).toBeVisible();
  await memberRow.click();
  const orderPanel = page.getByRole('dialog', { name: '訂單詳情' });
  await expect(orderPanel.getByLabel('會員內部備註（僅後台可見）')).toContainText('只收週二出貨');
  await expect(orderPanel.getByRole('button', { name: '測試會員' })).toHaveCount(0);
});

test('訂單與會員詳情可雙向跳轉並顯示返回列', async ({ page }) => {
  const guestOrder = {
    ...adminOrderRows[0], id: 'E2E-GUEST-ORDER-002', member: '訪客', user_id: null,
  };
  await mockAdminApis(page, { orders: [...adminOrderRows, guestOrder], profiles: adminProfileRows });

  await page.goto('/admin');
  await openAdminSection(page, /訂單管理/);
  await page.getByRole('row').filter({ hasText: 'E2E-GUEST-ORDER-002' }).click();
  const orderPanel = page.getByRole('dialog', { name: '訂單詳情' });
  await expect(orderPanel.getByRole('button', { name: '訪客' })).toHaveCount(0);
  await page.goBack();
  await expect(orderPanel).toHaveCount(0);

  await page.getByRole('row').filter({ hasText: 'E2E-ORDER-001' }).click();
  await orderPanel.getByRole('button', { name: '測試會員' }).click();

  const memberPanel = page.getByRole('dialog', { name: '會員詳情' });
  await expect(memberPanel.getByText('測試會員').first()).toBeVisible();
  const backToOrder = memberPanel.getByRole('button', { name: '← 回到訂單 E2E-ORDER-001' });
  await expect(backToOrder).toBeVisible();

  await memberPanel.getByRole('button', { name: '查看訂單 E2E-ORDER-001' }).click();
  await expect(orderPanel.getByText('E2E-ORDER-001').first()).toBeVisible();
  await expect(orderPanel.getByRole('button', { name: '← 回到會員 測試會員' })).toBeVisible();

  await orderPanel.getByRole('button', { name: '← 回到會員 測試會員' }).click();
  await expect(memberPanel.getByText('測試會員').first()).toBeVisible();
  await expect(memberPanel.getByRole('button', { name: /← 回到訂單/ })).toHaveCount(0);
});

test('會員管理可回溯資格起始日並補登線下季度採購', async ({ page }) => {
  const memberId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const startChanges: Record<string, unknown>[] = [];
  const adjustments: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    profiles: [{ ...adminProfileRows[0], id: memberId, name: '老經銷商', role: 'distributor' }],
    applications: [],
    professionalSales: [{
      member_id: memberId,
      memberships: [{ id: 'membership-dist-1', role: 'distributor', started_on: '2025-03-01', ended_on: null }],
      quarters: [
        { membership_id: 'membership-dist-1', role: 'distributor', quarter_number: 2, quarter_start: '2025-04-01', calendar_year: 2025, calendar_quarter: 2, period_start: '2025-04-01', period_end_exclusive: '2025-07-01', is_current: true, is_partial: false, sales_amount: 3000, online_sales_amount: 3000, offline_sales_amount: 0, order_count: 1 },
        { membership_id: 'membership-dist-1', role: 'distributor', quarter_number: 1, quarter_start: '2025-01-01', calendar_year: 2025, calendar_quarter: 1, period_start: '2025-03-01', period_end_exclusive: '2025-04-01', is_current: false, is_partial: true, sales_amount: 0, online_sales_amount: 0, offline_sales_amount: 0, order_count: 0 },
      ],
    }],
    onMembershipStartChange: payload => startChanges.push(payload),
    onSalesAdjustmentSave: payload => adjustments.push(payload),
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await page.getByText('老經銷商').locator('xpath=ancestor::tr').getByRole('button', { name: '查看老經銷商詳情' }).click();
  const panel = page.getByRole('dialog', { name: '會員詳情' });

  await panel.getByRole('button', { name: '修改起始日' }).click();
  await panel.getByLabel('資格起始日').fill('2024-12-01');
  await panel.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(panel.getByText('資格起始日已更新，季度已重新計算。')).toBeVisible();
  expect(startChanges).toEqual([{ p_membership_id: 'membership-dist-1', p_started_on: '2024-12-01' }]);

  await panel.getByRole('button', { name: '2025 Q1補登線下採購' }).click();
  await panel.getByLabel('線下採購金額').fill('120000');
  await panel.getByLabel('補登備註').fill('官網上線前線下採購');
  await panel.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(panel.getByText('線下採購已補登。')).toBeVisible();
  expect(adjustments).toEqual([{ p_membership_id: 'membership-dist-1', p_quarter_start: '2025-01-01', p_amount: 120000, p_note: '官網上線前線下採購' }]);
  const table = panel.getByRole('table', { name: '資格季度採購' });
  await expect(table.getByText('NT$ 120,000')).toHaveCount(2);
  await expect(table.getByText('補登備註：官網上線前線下採購')).toBeVisible();
});

test('會員管理可刪除會員並同步資料庫', async ({ page }) => {
  const deletedMemberIds: string[] = [];
  await mockAdminApis(page, {
    onMemberDelete: memberId => deletedMemberIds.push(memberId),
  });
  page.on('dialog', dialog => dialog.accept());

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await page.locator('.admin-members-table td[data-label="姓名"]').filter({ hasText: /^測試會員$/ }).click();
  const historyHeading = page.getByText(/^歷史訂單（/);
  const deleteButton = page.getByRole('button', { name: '刪除會員' });
  await expect(historyHeading).toBeVisible();
  await expect(deleteButton).toBeVisible();
  const [historyBox, deleteBox] = await Promise.all([historyHeading.boundingBox(), deleteButton.boundingBox()]);
  expect(historyBox?.y).toBeLessThan(deleteBox?.y ?? 0);
  await deleteButton.click();

  await expect.poll(() => deletedMemberIds).toContain('user-consumer-1');
  await expect(page.getByRole('cell', { name: '測試會員' })).toHaveCount(0);
});

test('會員管理不提供刪除目前登入管理員的操作', async ({ page }) => {
  await mockAdminApis(page, {
    profiles: [
      ...adminProfileRows,
      { id: 'admin-user-1', email: 'baby90522@gmail.com', name: '目前管理員', phone: '', role: 'consumer', created_at: '2026-05-01T00:00:00.000Z' },
    ],
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await page.getByText('目前管理員').locator('xpath=ancestor::tr').getByRole('button', { name: '查看目前管理員詳情' }).click();
  await expect(page.getByRole('dialog', { name: '會員詳情' }).getByRole('button', { name: '刪除會員' })).toHaveCount(0);
});

test('購物金管理顯示餘額與不可刪除明細，人工發放需原因及二次確認', async ({ page }) => {
  const adjustments: Record<string, unknown>[] = [];
  await mockAdminApis(page, {
    shoppingCreditByMember: {
      'user-consumer-1': {
        available_balance: 1000,
        reserved_balance: 200,
        lots: [{ id: 1, remaining: 1000, expires_on: '2027-04-30' }],
        entries: [
          {
            id: 'credit-existing-1',
            event_type: 'reserve',
            amount: 200,
            available_delta: -200,
            reserved_delta: 200,
            available_balance_after: 1000,
            reserved_balance_after: 200,
            reason_code: 'order_checkout',
            order_id: 'E2E-ORDER-001',
            created_at: '2026-09-23T02:00:00.000Z',
          },
          ...Array.from({ length: 11 }, (_, index) => ({
            id: `credit-history-${index + 1}`,
            event_type: 'grant',
            amount: 10,
            available_delta: 10,
            reserved_delta: 0,
            available_balance_after: 1000,
            reserved_balance_after: 200,
            reason_code: 'campaign_grant',
            created_at: `2026-09-${String(22 - index).padStart(2, '0')}T02:00:00.000Z`,
          })),
        ],
      },
    },
    onShoppingCreditAdjust: payload => adjustments.push(payload),
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await page.locator('.admin-members-table td[data-label="姓名"]').filter({ hasText: /^測試會員$/ }).click();

  const details = page.getByRole('dialog', { name: '會員詳情' });
  const section = details.getByRole('region', { name: '購物金管理' });
  await expect(section).toContainText('NT$ 1,000');
  await expect(section).toContainText('NT$ 200');
  await expect(section.getByRole('list', { name: '可用購物金效期' })).toContainText('2027/4/30 到期');
  await expect(section.locator('.member-credit-entry')).toHaveCount(0);
  await section.getByRole('button', { name: /異動明細/ }).click();
  await expect(section.locator('.member-credit-entry')).toHaveCount(10);
  await expect(section).toContainText('訂單保留');
  await expect(section).toContainText('E2E-ORDER-001');
  await section.getByRole('button', { name: /載入更多/ }).click();
  await expect(section.locator('.member-credit-entry')).toHaveCount(12);

  await section.getByRole('button', { name: '發放', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '發放購物金' });
  await dialog.getByLabel('金額').fill('500');
  await dialog.getByLabel('使用期限（選填）').fill('2031-04-30');
  await dialog.getByLabel('原因').selectOption('other');
  await dialog.getByRole('button', { name: '下一步確認' }).click();
  await expect(dialog.getByRole('alert')).toContainText('必須填寫內部說明');
  await dialog.getByLabel('內部說明（必填）').fill('開幕活動補發');
  await dialog.getByRole('button', { name: '下一步確認' }).click();
  await expect(dialog).toContainText('調整後餘額');
  await expect(dialog).toContainText('NT$ 1,500');
  await expect(dialog).toContainText('2031/4/30 當天');
  await dialog.getByRole('button', { name: '確認發放' }).click();

  await expect(dialog).toHaveCount(0);
  await expect(section).toContainText('NT$ 1,500');
  await expect(section).toContainText('開幕活動補發');
  expect(adjustments).toHaveLength(1);
  expect(adjustments[0]).toMatchObject({
    p_user_id: 'user-consumer-1',
    p_direction: 'grant',
    p_amount: 500,
    p_reason_code: 'other',
    p_internal_note: '開幕活動補發',
    p_expires_on: '2031-04-30',
  });
  expect(String(adjustments[0].p_request_id)).toMatch(/^[0-9a-f-]{20,}$/i);

  await section.getByRole('button', { name: '扣除', exact: true }).click();
  const debitDialog = page.getByRole('dialog', { name: '扣除購物金' });
  await debitDialog.getByLabel('金額').fill('2000');
  await debitDialog.getByRole('button', { name: '下一步確認' }).click();
  await expect(debitDialog.getByRole('alert')).toContainText('不可超過目前可用購物金');
  expect(adjustments).toHaveLength(1);
});

test('只有會員寫入權限才顯示刪除會員操作', async ({ page }) => {
  await mockAdminApis(page, {
    backofficeAccess: { role: 'admin', permissions: ['members.read'] },
  });

  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await page.locator('.admin-members-table td[data-label="姓名"]').filter({ hasText: /^測試會員$/ }).click();
  const details = page.getByRole('dialog', { name: '會員詳情' });
  await expect(details.getByRole('button', { name: '刪除會員' })).toHaveCount(0);
  await expect(details.getByRole('region', { name: '購物金管理' })).toHaveCount(0);
});

test('營業分析與 AI 補貨只使用真實訂單統計，不套用預設銷量', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-09-24T12:00:00+08:00') });
  await page.addInitScript(() => {
    (window as any).claude = {
      complete: async (prompt: string) => {
        (window as any).__lastClaudePrompt = prompt;
        return JSON.stringify([
          { name: 'NK細胞活化安瓶', qty: 8, urgency: '緊急', reason: '依實際銷量與庫存評估。' },
        ]);
      },
    };
  });
  await mockAdminApis(page, {
    orders: [
      ...adminOrderRows,
      {
        ...adminOrderRows[1],
        id: 'E2E-ORDER-AFTER-LAUNCH',
        date: '2026-09-20',
        created_at: '2026-09-20T02:00:00.000Z',
        items: [{ product_id: 7, name: 'NK細胞活化安瓶', qty: 7, price: 6600 }],
        total: 46200,
      },
    ],
  });

  await page.goto('/admin');
  await openAdminSection(page, /營業分析/);
  await expect(page.getByRole('heading', { name: '營業分析' })).toBeVisible();
  await expect(page.getByText('營業額趨勢', { exact: true })).toBeVisible();
  await expect(page.getByText('NT$ 46,200').first()).toBeVisible();

  await openAdminSection(page, /AI 補貨建議/);
  await expect(page.getByRole('heading', { name: 'AI 補貨建議' })).toBeVisible();
  await expect(page.getByTestId('ai-product-2')).toContainText('0.0');
  await expect(page.getByTestId('ai-product-2')).toContainText('09/18 起尚無銷售紀錄');
  await expect(page.getByTestId('ai-product-7')).toContainText('30.0');
  await expect(page.getByTestId('ai-product-7')).toContainText('件/月均（09/18起）');
  await page.getByRole('button', { name: /開始 AI 分析/ }).first().click();
  await expect(page.getByText('AI 分析結果')).toBeVisible();
  const prompt = await page.evaluate(() => (window as any).__lastClaudePrompt || '');
  expect(prompt).toContain('網站於 2026-09-18 上線');
  expect(prompt).toContain('依 7 個實際營運日換算 30 天月均');
  expect(prompt).toContain('胜肽修護精華液（30ml）：庫存 2 件，上線後月均銷量 0.0 件/月，趨勢尚無銷售紀錄');
  expect(prompt).toContain('NK細胞活化安瓶（3.5ml×10）：庫存 0 件，上線後月均銷量 30.0 件/月');
});

test('操作紀錄可依資料類型篩選並查看不可竄改的前後差異', async ({ page }) => {
  await mockAdminApis(page, {
    auditLogs: [
      {
        id: 3,
        created_at: '2026-08-13T09:00:00.000Z',
        actor_user_id: null,
        actor_email: null,
        actor_role: 'service_role',
        actor_type: 'api',
        action: 'orders.payment_paid',
        entity_type: 'orders',
        entity_id: 'E2E-ORDER-002',
        before_data: { id: 'E2E-ORDER-002', status: 'awaiting_confirm' },
        after_data: { id: 'E2E-ORDER-002', status: 'paid' },
        metadata: { source: 'sinopac-notify' },
        request_id: '33333333-3333-4333-8333-333333333333',
      },
      {
        id: 2,
        created_at: '2026-08-13T08:30:00.000Z',
        actor_user_id: 'admin-user-1',
        actor_email: 'baby90522@gmail.com',
        actor_role: 'admin',
        actor_type: 'admin',
        action: 'orders.UPDATE',
        entity_type: 'orders',
        entity_id: 'E2E-ORDER-001',
        before_data: { id: 'E2E-ORDER-001', status: 'awaiting_confirm' },
        after_data: { id: 'E2E-ORDER-001', status: 'paid' },
        metadata: { source: 'database_trigger' },
        request_id: '11111111-1111-4111-8111-111111111111',
      },
      {
        id: 1,
        created_at: '2026-08-13T08:00:00.000Z',
        actor_user_id: 'admin-user-1',
        actor_email: 'baby90522@gmail.com',
        actor_role: 'admin',
        actor_type: 'admin',
        action: 'products.UPDATE',
        entity_type: 'products',
        entity_id: '2',
        before_data: { id: 2, name_zh: '舊名稱' },
        after_data: { id: 2, name_zh: '胜肽修護精華液' },
        metadata: { source: 'database_trigger' },
        request_id: '22222222-2222-4222-8222-222222222222',
      },
    ],
  });

  await page.goto('/admin');
  await openAdminSection(page, /操作紀錄/);
  await expect(page.getByRole('heading', { name: '操作紀錄' })).toBeVisible();
  await expect(page.getByText('付款完成')).toBeVisible();
  await expect(page.getByRole('cell', { name: /付款 API/ })).toBeVisible();
  await expect(page.getByText('訂單修改')).toBeVisible();
  await expect(page.getByText('商品修改')).toBeVisible();

  await page.getByLabel('資料類型').selectOption('orders');
  await expect(page.getByText('付款完成')).toBeVisible();
  await expect(page.getByText('訂單修改')).toBeVisible();
  await expect(page.getByText('商品修改')).toHaveCount(0);

  await page.getByText('訂單修改').click();
  const drawer = page.getByRole('dialog', { name: '操作紀錄詳情' });
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('awaiting_confirm')).toBeVisible();
  await expect(drawer.getByText('paid')).toBeVisible();
  await expect(drawer.getByText('11111111-1111-4111-8111-111111111111')).toBeVisible();
});


test('自動活動可多選會員身分與訪客，優惠券專用活動沿用方案對象', async ({ page }) => {
  const saves: Record<string, unknown>[] = [];
  await mockAdminApis(page, { onDiscountPromotionSave: payload => saves.push(payload) });
  await page.goto('/admin'); await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'+ 新增優惠活動' }).click();
  await page.getByPlaceholder('例：秋季保養 9 折').fill('專業會員活動');
  const audience = page.getByTestId('promotion-audience');
  for (const label of ['一般會員','師資','經銷商','內部人員','允許訪客']) await audience.getByLabel(label, { exact:true }).uncheck();
  await page.getByRole('button', { name:'建立活動' }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ audience_roles:['pro'], allow_guest:false });
  await page.getByRole('button', { name:'+ 新增優惠活動' }).click();
  await page.getByPlaceholder('例：秋季保養 9 折').fill('優惠券活動');
  await page.getByLabel('啟用方式').selectOption('coupon_only');
  await expect(page.getByTestId('promotion-audience')).toHaveCount(0);
  await page.getByRole('button', { name:'建立活動' }).click();
  await expect.poll(() => saves.length).toBe(2);
  expect(saves[1]).not.toHaveProperty('audience_roles');
});

test('自動活動拒絕空白對象並允許僅訪客', async ({ page }) => {
  const saves: Record<string, unknown>[] = [];
  await mockAdminApis(page, { onDiscountPromotionSave: payload => saves.push(payload) });
  await page.goto('/admin'); await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'+ 新增優惠活動' }).click();
  await page.getByPlaceholder('例：秋季保養 9 折').fill('訪客活動');
  const audience = page.getByTestId('promotion-audience');
  for (const checkbox of await audience.getByRole('checkbox').all()) await checkbox.uncheck();
  await page.getByRole('button', { name:'建立活動' }).click();
  await expect(page.getByText('請至少選擇一種會員身分或允許訪客')).toBeVisible();
  expect(saves).toHaveLength(0);
  await audience.getByLabel('允許訪客').check();
  await page.getByRole('button', { name:'建立活動' }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ audience_roles:[], allow_guest:true });
});

test('買 X 送 Y 共用適用對象與範圍，支援重複且不需贈品庫存或上限', async ({ page }) => {
  const saves: Record<string, unknown>[] = [];
  await mockAdminApis(page, { onDiscountPromotionSave:payload => saves.push(payload) });
  await page.goto('/admin'); await openAdminSection(page, /活動管理/);
  await page.getByRole('button', { name:'+ 新增優惠活動' }).click();
  await page.getByPlaceholder('例：秋季保養 9 折').fill('混搭買三送一');
  await page.getByLabel('優惠類型').selectOption('buy_x_get_y');
  await expect(page.getByLabel('買入件數 X')).toHaveValue('3');
  await expect(page.getByLabel('免費件數 Y')).toHaveValue('1');
  await expect(page.getByLabel('贈品庫存')).toHaveCount(0);
  await expect(page.getByText('門檻類型', { exact:true })).toHaveCount(0);
  await page.getByLabel('達標方式').selectOption('repeat');
  await expect(page.getByTestId('buy-x-get-y-explanation')).toContainText('選滿 4 件');
  await expect(page.getByTestId('buy-x-get-y-explanation')).toContainText('不另設每筆上限');
  await page.getByLabel('允許訪客', { exact:true }).uncheck();
  await page.getByLabel('指定商品', { exact:true }).check();
  await page.getByRole('button', { name:'全選', exact:true }).click();
  await page.getByRole('button', { name:'建立活動' }).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({benefit_type:'buy_x_get_y',buy_quantity:3,gift_quantity:1,
    threshold_type:'quantity',threshold_value:4,gift_variant_id:null,repeat_mode:'repeat',
    scope_type:'products',allow_guest:false,threshold_basis:null});
  expect(saves[0].product_ids).not.toHaveLength(0);
  expect(saves[0]).not.toHaveProperty('max_gift_quantity');
});

test('買 X 送 Y 編輯會還原件數與單次贈送，並可連結優惠券', async ({ page }) => {
  const saves: Record<string, unknown>[] = [];
  const bogo = {...activePromotion,id:'bogo-edit',name:'買二送二',benefit_type:'buy_x_get_y',activation_type:'coupon_only',
    buy_quantity:2,gift_quantity:2,threshold_type:'quantity',threshold_value:4,repeat_mode:'once',gift_variant_id:null,archived_at:null};
  await mockAdminApis(page, {promotions:[bogo],onDiscountPromotionSave:payload => saves.push(payload)});
  await page.goto('/admin'); await openAdminSection(page, /活動管理/);
  await expect(page.getByText('買 2 送 2 · 最低價免費 · 每筆只贈一次')).toBeVisible();
  await page.getByRole('button', {name:'編輯活動',exact:true}).click();
  await expect(page.getByLabel('買入件數 X')).toHaveValue('2');
  await expect(page.getByLabel('免費件數 Y')).toHaveValue('2');
  await expect(page.getByLabel('達標方式')).toHaveValue('once');
  await page.getByLabel('全館一般商品', {exact:true}).check();
  await page.getByRole('button', {name:'儲存變更'}).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({buy_quantity:2,gift_quantity:2,repeat_mode:'once',threshold_value:4});
  await page.getByRole('button', {name:'優惠券方案',exact:true}).click();
  await page.getByRole('button', {name:'+ 新增優惠券'}).click();
  await expect(page.getByText(/買二送二 · 買 2 送 2/)).toBeVisible();
});

test('活動標籤可選色並即時預覽及儲存', async ({ page }, testInfo) => {
  const saves: Record<string, unknown>[] = [];
  await mockAdminApis(page, { onDiscountPromotionSave:payload => saves.push(payload) });
  await page.goto('/admin');
  await openAdminSection(page, /活動管理/);
  await page.getByRole('button', {name:'+ 新增優惠活動'}).click();
  await page.getByPlaceholder('例：秋季保養 9 折').fill('春季活動');
  await page.getByLabel('活動標籤', {exact:true}).fill('限時 9 折');
  await page.getByLabel('活動標籤顏色', {exact:true}).fill('#267a50');
  const preview = page.getByLabel('活動標籤預覽').getByTestId('promotion-label');
  await expect(preview).toHaveText('限時 9 折');
  await expect(preview).toHaveCSS('background-color','rgb(38, 122, 80)');
  await page.getByLabel('顧客說明', {exact:true}).fill('完整活動說明\n保留換行');
  await page.screenshot({path:testInfo.outputPath('promotion-editor.png'),fullPage:true});
  await page.getByRole('button', {name:'建立活動'}).click();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({name:'春季活動',label_text:'限時 9 折',label_color:'#267a50',description:'完整活動說明\n保留換行'});
});

test('全站公告沿用活動管理樣式，可預覽、儲存並重新載入', async ({ page }, testInfo) => {
  const saves: Record<string,unknown>[]=[];
  await mockAdminApis(page,{siteAnnouncement:{content:'',enabled:false},onSiteAnnouncementSave:payload=>saves.push(payload)});
  await page.goto('/admin'); await openAdminSection(page,/活動管理/);
  await page.getByRole('button',{name:'全站公告',exact:true}).click();
  const toggle=page.getByRole('switch',{name:'顯示跑馬燈'});
  await expect(toggle).not.toBeChecked();
  await page.getByRole('button',{name:'儲存設定'}).click();
  await expect.poll(()=>saves.length).toBe(1);
  await toggle.click();
  await page.getByRole('button',{name:'儲存設定'}).click();
  await expect(page.getByRole('alert')).toContainText('請輸入公告文字');
  expect(saves).toHaveLength(1);
  await page.getByLabel('公告文字',{exact:true}).fill('任選2件即免運');
  await expect(page.getByText('7/200',{exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'公告跑馬燈預覽'})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('announcement-settings.png'),fullPage:true});
  await page.getByRole('button',{name:'儲存設定'}).click();
  await expect(page.getByRole('status')).toHaveText('公告設定已儲存');
  expect(saves[1]).toEqual({p_content:'任選2件即免運',p_enabled:true,p_start_at:null,p_end_at:null});
  await page.getByRole('button',{name:'優惠活動',exact:true}).click();
  await page.getByRole('button',{name:'全站公告',exact:true}).click();
  await expect(page.getByLabel('公告文字',{exact:true})).toHaveValue('任選2件即免運');
  await expect(toggle).toBeChecked();
});

test('全站公告儲存失敗保留編輯內容', async ({page})=>{
  await mockAdminApis(page,{siteAnnouncement:{content:'原公告',enabled:true},siteAnnouncementSaveError:true});
  await page.goto('/admin');await openAdminSection(page,/活動管理/);
  await page.getByRole('button',{name:'全站公告',exact:true}).click();
  await page.getByLabel('公告文字',{exact:true}).fill('修改的公告');
  await page.getByRole('button',{name:'儲存設定'}).click();
  await expect(page.getByRole('alert')).toContainText('儲存失敗');
  await expect(page.getByLabel('公告文字',{exact:true})).toHaveValue('修改的公告');
  await expect(page.getByText('公告設定已儲存',{exact:true})).toHaveCount(0);
});

test('公告排程使用台北凌晨時間，拒絕倒置區間並保留重新載入的排程',async({page},testInfo)=>{
  const saves:Record<string,unknown>[]=[];
  await mockAdminApis(page,{siteAnnouncement:{content:'雙11預告',enabled:true},onSiteAnnouncementSave:p=>saves.push(p)});
  await page.goto('/admin');await openAdminSection(page,/活動管理/);
  await page.getByRole('button',{name:'全站公告',exact:true}).click();
  await page.getByLabel('公告開始時間',{exact:true}).fill('2026-11-11T00:00');
  await page.getByLabel('公告結束時間',{exact:true}).fill('2026-11-10T23:59');
  await page.getByRole('button',{name:'儲存設定'}).click();
  await expect(page.getByRole('alert')).toContainText('結束時間必須晚於開始時間');
  expect(saves).toHaveLength(0);
  await page.getByLabel('公告結束時間',{exact:true}).fill('2026-11-12T00:00');
  await expect(page.getByTestId('announcement-schedule-summary')).toContainText('開始：2026-11-11 00:00');
  await expect(page.getByRole('region',{name:'公告跑馬燈預覽'})).toBeVisible();
  await page.getByRole('button',{name:'儲存設定'}).click();
  await expect(page.getByRole('status')).toHaveText('公告設定已儲存');
  expect(saves[0]).toEqual({p_content:'雙11預告',p_enabled:true,p_start_at:'2026-11-10T16:00:00.000Z',p_end_at:'2026-11-11T16:00:00.000Z'});
  await page.getByRole('button',{name:'優惠活動',exact:true}).click();
  await page.getByRole('button',{name:'全站公告',exact:true}).click();
  await expect(page.getByLabel('公告開始時間',{exact:true})).toHaveValue('2026-11-11T00:00');
  await expect(page.getByLabel('公告結束時間',{exact:true})).toHaveValue('2026-11-12T00:00');
  await page.screenshot({path:testInfo.outputPath('announcement-schedule.png'),fullPage:true});
});

test('營業分析自訂日期、跨月趨勢及商品規格排行共用期間且不載入原始訂單', async ({ page }, testInfo) => {
  await page.clock.install({ time:new Date('2026-10-29T12:00:00+08:00') });
  await mockAdminApis(page);
  const queries: any[] = [];
  await page.route('**/rest/v1/rpc/get_admin_analytics', route => {
    const query = route.request().postDataJSON(); queries.push(query);
    return route.fulfill({ json:{ startDate:query.p_start_date,endDate:query.p_end_date,
      memberRevenue: query.p_end_date === '2026-11-02' ? [{role:'pro',revenue:4000,orders:1},{role:'staff',revenue:2000,orders:1},{role:'consumer',revenue:3000,orders:1},{role:'guest',revenue:0,orders:1}] : [],
      daily:[{ date:'2026-10-30',revenue:0,orders:1,proRevenue:0,byRole:{guest:0} },{ date:'2026-10-31',revenue:6000,orders:2,proRevenue:4000,byRole:{pro:4000,staff:2000} },{ date:'2026-11-01',revenue:3000,orders:1,proRevenue:0,byRole:{consumer:3000} }].filter(row=>row.date>=query.p_start_date&&row.date<=query.p_end_date),
      productSales:[
        { date:'2026-10-31',productKey:'1',variantKey:'11',name:'已下架安瓶',size:'30ml',quantity:2,gifts:0 },
        { date:'2026-11-01',productKey:'1',variantKey:'12',name:'已下架安瓶',size:'100ml',quantity:3,gifts:0 },
        { date:'2026-11-01',productKey:'2',variantKey:'21',name:'活動贈品',size:'10ml',quantity:0,gifts:8 },
      ].filter(row=>row.date>=query.p_start_date&&row.date<=query.p_end_date),
    } });
  });
  await page.goto('/admin');
  const fullReads: string[] = [];
  page.on('request',r=> { if (/\/rest\/v1\/(orders|profiles)$/.test(new URL(r.url()).pathname)) fullReads.push(r.url()); });
  await page.getByText('本月營業額',{exact:true}).click();
  await expect(page.getByLabel('開始日期')).toHaveValue('2026-10-01');
  await expect(page.getByText('此期間沒有符合條件的銷售訂單。')).toBeVisible();
  expect(queries[0]).toEqual({ p_start_date:'2026-10-01',p_end_date:'2026-10-29' });
  await page.getByLabel('開始日期').fill('2026-10-30');
  await page.getByLabel('結束日期').fill('2026-11-02');
  await page.getByRole('button',{ name:'查詢',exact:true }).click();
  await expect(page.getByText('NT$ 9,000',{ exact:true })).toBeVisible();
  await expect(page.getByText('另贈送 8 件，不計入銷售排行')).toBeVisible();
  const memberChart = page.getByRole('region',{ name:'會員身分營收分布',exact:true });
  const mobileChart = (page.viewportSize()?.width || 0) <= 900;
  await expect(memberChart.getByRole('button',{name:mobileChart ? '圓餅圖' : '柱狀圖',exact:true})).toHaveAttribute('aria-pressed','true');
  await memberChart.getByRole('button',{name:'圓餅圖',exact:true}).click();
  await expect(memberChart.getByRole('img',{name:'會員身分營收圓餅圖，總營業額 NT$ 9,000',exact:true})).toBeVisible();
  expect(await memberChart.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
  await memberChart.getByRole('button',{name:'柱狀圖',exact:true}).click();
  await expect(memberChart.getByRole('button',{name:'柱狀圖',exact:true})).toHaveAttribute('aria-pressed','true');
  await memberChart.getByRole('button',{name:mobileChart ? '圓餅圖' : '柱狀圖',exact:true}).click();

  await expect(memberChart.getByLabel('美容師：NT$ 4,000，1 筆訂單',{exact:true})).toBeVisible();
  await expect(memberChart.getByLabel('一般會員：NT$ 3,000，1 筆訂單',{exact:true})).toBeVisible();
  const details = page.getByRole('table',{ name:'營業額明細' });
  await expect(details.getByRole('cell',{ name:'2026-10-30',exact:true })).toBeVisible();
  await expect(details.getByRole('cell',{ name:'2026-11-02',exact:true })).toHaveCount(0);
  await expect(page.getByText('已隱藏 1 個無訂單日期')).toBeVisible();
  await expect(page.locator('.analytics-bar-column')).toHaveCount(4);
  await expect(page.locator('.analytics-stacked-bar [data-member-role=pro]')).toHaveAttribute('title','美容師：NT$ 4,000');
  await expect(page.locator('.analytics-stacked-bar [data-member-role=staff]')).toHaveAttribute('title','內部人員：NT$ 2,000');
  await page.getByLabel('顯示無訂單日期',{ exact:true }).check();
  await expect(details.getByRole('cell',{ name:'2026-11-02',exact:true })).toBeVisible();
  await page.getByLabel('顯示無訂單日期',{ exact:true }).uncheck();
  await expect(details.getByRole('cell',{ name:'2026-11-02',exact:true })).toHaveCount(0);

  const ranking = page.locator('section').filter({ has:page.getByRole('heading',{ name:'商品銷售排行' }) });
  await expect(ranking.getByRole('row').nth(1)).toContainText('已下架安瓶');
  await expect(ranking.getByRole('row').nth(1)).toContainText('100.0%');
  await page.getByLabel('商品統計方式').selectOption('variant');
  await expect(ranking.getByRole('row').nth(1)).toContainText('100ml');
  await page.getByLabel('檢視方式').selectOption('month');
  await expect(page.getByRole('cell',{ name:'2026-10-30 ～ 2026-10-31',exact:true })).toBeVisible();
  await page.getByLabel('排行範圍').selectOption('2026-10');
  await expect(ranking.getByRole('row').nth(1)).toContainText('30ml');
  await expect(ranking.getByRole('row')).toHaveCount(2);
  await expect(page.getByText('NT$ 9,000',{ exact:true })).toBeVisible();
  expect(queries.at(-1)).toEqual({ p_start_date:'2026-10-30',p_end_date:'2026-11-02' });
  expect(fullReads).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path:testInfo.outputPath('analytics-period.png'),fullPage:true });
  await page.getByLabel('開始日期').fill('2026-12-01');
  const count = queries.length;
  await page.getByRole('button',{ name:'查詢',exact:true }).click();
  await expect(page.getByRole('alert')).toContainText('開始日期不可晚於結束日期');
  expect(queries).toHaveLength(count);
  await expect(page.getByText('NT$ 9,000',{ exact:true })).toBeVisible();
  await page.getByLabel('開始日期').fill('2025-11-02');
  await page.getByRole('button',{ name:'查詢',exact:true }).click();
  await expect(page.getByRole('alert')).toContainText('查詢期間最多一年');
  expect(queries).toHaveLength(count);
});

test('營業分析查詢失敗可重試，不將錯誤顯示為零元', async ({ page }) => {
  await mockAdminApis(page);
  let fail = true;
  await page.route('**/rest/v1/rpc/get_admin_analytics',route=> {
    if (fail) return route.fulfill({ status:500,json:{ message:'分析服務暫時無法使用' } });
    return route.fallback();
  });
  await page.goto('/admin'); await openAdminSection(page,/營業分析/);
  await expect(page.getByRole('alert')).toContainText('分析服務暫時無法使用');
  await expect(page.getByText('期間營業額',{ exact:true })).toHaveCount(0);
  fail = false;
  await page.getByRole('button',{ name:'重新載入',exact:true }).click();
  await expect(page.getByText('期間營業額',{ exact:true })).toBeVisible();
});

for (const kind of ['promotions', 'coupon_campaigns'] as const) {
  test(`${kind} 停用保留列表、封存與手動還原分離`, async ({ page }) => {
    const updates: Record<string, unknown>[] = [];
    const rows = [
      { ...activePromotion, id:'current', name:'目前方案', start_at:'2099-11-11T00:00:00Z', benefit_type:'fixed_discount', activation_type:'automatic', discount_amount:100, archived_at:null, code:'CURRENT' },
      { ...activePromotion, id:'old-archived', name:'原先已封存', active:false, archived_at:'2026-09-11T15:26:36.807Z', code:'OLD' },
    ];
    await mockAdminApis(page);
    await page.route(`**/rest/v1/${kind}**`, async route => {
      if (route.request().method() === 'PATCH') {
        const patch = route.request().postDataJSON();
        const id = new URL(route.request().url()).searchParams.get('id')?.replace('eq.','');
        const row = rows.find(row => row.id === id)!;
        Object.assign(row, patch); updates.push({ id, ...patch });
        return route.fulfill({json:[{ id }]});
      }
      return route.fulfill({json:rows});
    });
    page.on('dialog', dialog => dialog.accept());
    await page.goto('/admin'); await openAdminSection(page, /活動管理/);
    if (kind === 'coupon_campaigns') await page.getByRole('button', {name:'優惠券方案',exact:true}).click();
    await expect(page.getByRole('heading',{name:'目前方案'})).toBeVisible();
    await expect(page.getByRole('heading',{name:'原先已封存'})).toHaveCount(0);
    expect(updates).toHaveLength(0);
    await page.getByRole('switch',{checked:true}).click();
    await expect(page.getByRole('switch',{checked:false})).toBeVisible();
    await expect(page.getByRole('heading',{name:'目前方案'})).toBeVisible();
    expect(updates[0]).toEqual({ id:'current', active:false });
    await expect(page.getByText('已停用',{exact:true}).first()).toBeVisible();
    await expect(page.getByText(/原排程：.*開始（台灣時間）/)).toBeVisible();
    await expect(page.getByText('到達開始時間仍不生效，需手動啟用。',{exact:true})).toBeVisible();
    await page.getByRole('switch',{checked:false}).click();
    await expect(page.getByRole('switch',{checked:true})).toBeVisible();
    await page.getByRole('button',{name:'封存',exact:true}).click();
    await expect(page.getByRole('heading',{name:'目前方案'})).toHaveCount(0);
    await page.getByRole('button',{name:kind === 'promotions' ? '封存活動' : '封存優惠券',exact:true}).click();
    await expect(page.getByRole('heading',{name:'原先已封存'})).toBeVisible();
    const currentCard = page.getByRole('heading',{name:'目前方案'}).locator('xpath=../../..');
    await currentCard.getByRole('button',{name:'還原',exact:true}).click();
    await expect(page.getByRole('heading',{name:'目前方案'})).toHaveCount(0);
    await expect(page.getByRole('heading',{name:'原先已封存'})).toBeVisible();
    expect(rows[1].archived_at).toBe('2026-09-11T15:26:36.807Z');
    expect(updates.at(-1)).toEqual({ id:'current', active:false, archived_at:null });
    await page.getByRole('button',{name:kind === 'promotions' ? '活動列表' : '優惠券列表',exact:true}).click();
    await expect(page.getByRole('switch',{checked:false})).toBeVisible();
  });
}

test('活動狀態更新失敗或已被其他人變更時保留原畫面並提示', async ({ page }) => {
  await mockAdminApis(page,{promotions:[{...activePromotion,benefit_type:'fixed_discount',discount_amount:100}]});
  let stale = false;
  await page.route('**/rest/v1/promotions**', route => {
    if(route.request().method() !== 'PATCH') return route.fallback();
    return stale ? route.fulfill({json:[]}) : route.fulfill({status:403,json:{message:'Permission denied'}});
  });
  page.on('dialog', dialog => dialog.accept());
  await page.goto('/admin'); await openAdminSection(page,/活動管理/);
  await page.getByRole('switch',{checked:true}).click();
  await expect(page.getByRole('alert')).toContainText('Permission denied');
  await expect(page.getByRole('switch',{checked:true})).toBeEnabled();
  stale=true;
  await page.getByRole('switch',{checked:true}).click();
  await expect(page.getByRole('alert')).toContainText('狀態已變更或沒有操作權限');
});

test('複製買贈活動帶入商品與設定，取消不寫入、儲存使用新 ID 且預設停用', async ({ page }) => {
  const saves: Record<string,unknown>[]=[];
  const source={...activePromotion,id:'copy-source',name:'美容師買三送一',benefit_type:'buy_x_get_y',activation_type:'automatic',
    buy_quantity:3,gift_quantity:1,repeat_mode:'repeat',threshold_type:'quantity',threshold_value:4,
    audience_roles:['pro'],allow_guest:false,label_text:'限時買贈',label_color:'#123456',start_at:'2030-11-01T00:00:00Z',end_at:'2030-11-12T00:00:00Z'};
  const scopes=['qualification','benefit'].map(scope_role=>({promotion_id:source.id,scope_role,mode:'include',target_type:'product',product_id:2}));
  await mockAdminApis(page,{promotions:[source],promotionScopes:scopes,onDiscountPromotionSave:p=>saves.push(p)});
  await page.goto('/admin'); await openAdminSection(page,/活動管理/);
  await page.getByRole('button',{name:'複製',exact:true}).click();
  await expect(page.getByRole('heading',{name:'複製優惠活動'})).toBeVisible();
  await expect(page.getByPlaceholder('例：秋季保養 9 折')).toHaveValue('美容師買三送一（副本）');
  await expect(page.getByLabel('啟用活動',{exact:true})).not.toBeChecked();
  await expect(page.getByLabel('買入件數 X')).toHaveValue('3');
  await expect(page.getByLabel('達標方式')).toHaveValue('repeat');
  await expect(page.getByLabel('美容師',{exact:true})).toBeChecked();
  await expect(page.getByLabel('允許訪客',{exact:true})).not.toBeChecked();
  await page.getByRole('button',{name:'返回活動列表'}).click();
  expect(saves).toHaveLength(0);
  await page.getByRole('button',{name:'複製',exact:true}).click();
  await page.getByRole('button',{name:'建立活動',exact:true}).click();
  await expect.poll(()=>saves.length).toBe(1);
  expect(saves[0]).toMatchObject({id:null,name:'美容師買三送一（副本）',active:false,product_ids:[2],audience_roles:['pro'],allow_guest:false,
    buy_quantity:3,gift_quantity:1,repeat_mode:'repeat',label_text:'限時買贈',label_color:'#123456',start_at:'2030-11-01T00:00:00.000Z',end_at:'2030-11-12T00:00:00.000Z'});
  expect(source.active).toBe(true);
});

test('複製活動遇到無法表示的排除範圍時阻擋，不默默擴大範圍', async ({ page }) => {
  const source={...activePromotion,benefit_type:'fixed_discount',discount_amount:100};
  await mockAdminApis(page,{promotions:[source],promotionScopes:[{promotion_id:source.id,scope_role:'benefit',mode:'exclude',target_type:'product',product_id:2}]});
  const dialogs:string[]=[];page.on('dialog',async d=>{dialogs.push(d.message());await d.accept();});
  await page.goto('/admin'); await openAdminSection(page,/活動管理/);
  await page.getByRole('button',{name:'複製',exact:true}).click();
  await expect.poll(()=>dialogs.length).toBe(1);
  expect(dialogs[0]).toContain('無法直接複製');
  await expect(page.getByRole('button',{name:'複製',exact:true})).toBeVisible();
});

for (const benefit of ['percentage_discount','fixed_discount','amount_gift','quantity_gift']) {
  test(`複製 ${benefit} 保留優惠與範圍設定並建立停用副本`, async ({ page }) => {
    const saves:Record<string,unknown>[]=[];
    const source={...activePromotion,id:'copy-other',name:'可重用活動',benefit_type:benefit,activation_type:'automatic',
      discount_rate:0.875,discount_amount:250,threshold_type:benefit==='quantity_gift'?'quantity':'amount',threshold_value:benefit==='quantity_gift'?3:1000,
      threshold_basis:'after_bundle_discount',gift_variant_id:101,gift_quantity:2,repeat_mode:'repeat',priority:7};
    await mockAdminApis(page,{promotions:[source],promotionScopes:['qualification','benefit'].map(scope_role=>({promotion_id:source.id,scope_role,mode:'include',target_type:'all_sellable'})),
      productVariants:adminProductVariants.map(v=>({...v,gift_enabled:true,gift_stock:10})),onDiscountPromotionSave:p=>saves.push(p)});
    await page.goto('/admin'); await openAdminSection(page,/活動管理/);
    await page.getByRole('button',{name:'複製',exact:true}).click();
    if(benefit==='percentage_discount') await expect(page.getByLabel('折扣百分比（% OFF）')).toHaveValue('12.5');
    await page.getByRole('button',{name:'建立活動',exact:true}).click();
    await expect.poll(()=>saves.length).toBe(1);
    expect(saves[0]).toMatchObject({id:null,active:false,priority:7,benefit_type:benefit,scope_type:'all_sellable',product_ids:[],threshold_value:source.threshold_value});
    if(benefit==='percentage_discount') expect(saves[0].discount_rate).toBe(0.875);
    if(benefit==='fixed_discount') expect(saves[0].discount_amount).toBe(250);
    if(benefit.endsWith('_gift')) expect(saves[0]).toMatchObject({gift_variant_id:101,gift_quantity:2,repeat_mode:'repeat'});
  });
}

for (const benefit of ['amount_gift','quantity_gift']) {
  test(`${benefit} 可新增多項贈品、各自設定數量並移除`, async ({ page }) => {
    const saves:Record<string,unknown>[]=[];
    await mockAdminApis(page,{
      productVariants:adminProductVariants.map(v=>({...v,gift_enabled:true,gift_stock:10})),
      onDiscountPromotionSave:p=>saves.push(p),
    });
    await page.goto('/admin'); await openAdminSection(page,/活動管理/);
    await page.getByRole('button',{name:'+ 新增優惠活動'}).click();
    await page.getByPlaceholder('例：秋季保養 9 折').fill('多項贈品活動');
    await page.getByLabel('優惠類型').selectOption(benefit);
    await page.getByText(benefit==='amount_gift'?'滿額門檻（NT$）*':'滿幾件贈送 *',{exact:true}).locator('..').getByRole('spinbutton').fill(benefit==='amount_gift'?'3000':'3');
    await page.getByLabel('贈品庫存',{exact:true}).selectOption('101');
    await page.getByLabel('贈品 1 每次贈送數量').fill('2');
    await page.getByRole('button',{name:'+ 新增贈品'}).click();
    await expect(page.getByLabel('贈品 2 庫存').locator('option[value="101"]')).toBeDisabled();
    await page.getByLabel('贈品 2 庫存').selectOption('201');
    await page.getByLabel('贈品 2 每次贈送數量').fill('3');
    await page.getByRole('button',{name:'+ 新增贈品'}).click();
    await page.getByLabel('移除贈品 3').click();
    await page.getByLabel('達標方式').selectOption('repeat');
    await expect(page.getByText(/庫存不足時剩多少送多少/)).toBeVisible();
    await page.getByRole('button',{name:'建立活動',exact:true}).click();
    await expect.poll(()=>saves.length).toBe(1);
    expect(saves[0]).toMatchObject({benefit_type:benefit,gift_rewards:[{variant_id:101,quantity:2},{variant_id:201,quantity:3}],repeat_mode:'repeat'});
  });
  test(`${benefit} 編輯與複製保留多項贈品及順序`, async ({ page }) => {
    const saves:Record<string,unknown>[]=[];
    const source={...activePromotion,id:'multi-gift',name:'多贈品原活動',benefit_type:benefit,activation_type:'automatic',
      threshold_type:benefit==='amount_gift'?'amount':'quantity',threshold_value:3000,gift_variant_id:101,gift_quantity:2,repeat_mode:'once',
      gift_rewards:[{variant_id:201,quantity:3,sort_order:1},{variant_id:101,quantity:2,sort_order:0}]};
    await mockAdminApis(page,{promotions:[source],productVariants:adminProductVariants.map(v=>({...v,gift_enabled:true,gift_stock:10})),
      promotionScopes:['benefit','qualification'].map(scope_role=>({promotion_id:source.id,scope_role,mode:'include',target_type:'all_regular'})),
      onDiscountPromotionSave:p=>saves.push(p)});
    await page.goto('/admin'); await openAdminSection(page,/活動管理/);
    await page.getByRole('button',{name:'編輯活動',exact:true}).click();
    await expect(page.getByLabel('贈品庫存',{exact:true})).toHaveValue('101');
    await expect(page.getByLabel('贈品 2 庫存')).toHaveValue('201');
    await page.getByRole('button',{name:'儲存變更',exact:true}).click();
    await expect.poll(()=>saves.length).toBe(1);
    await page.getByRole('button',{name:'複製',exact:true}).click();
    await expect(page.getByLabel('贈品 2 每次贈送數量')).toHaveValue('3');
    await page.getByRole('button',{name:'建立活動',exact:true}).click();
    await expect.poll(()=>saves.length).toBe(2);
    expect(saves[1]).toMatchObject({id:null,active:false,gift_rewards:[{variant_id:101,quantity:2},{variant_id:201,quantity:3}]});
  });
}

test('會員後台的續約採購依實際日期，2026 Q3 補登仍在歷史', async ({ page }) => {
  const memberId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  await mockAdminApis(page, {
    profiles: [{ ...adminProfileRows[0], id:memberId, name:'日期採計師資', role:'instructor' }],
    applications: [],
    professionalSales: [{
      member_id:memberId,
      memberships:[{ id:'active-record',role:'instructor',started_on:'2026-10-03',ended_on:null }],
      quarters:[{
        membership_id:'original-record',role:'distributor',quarter_start:'2026-07-01',quarter_number:1,
        calendar_year:2026,calendar_quarter:3,period_start:'2026-09-19',period_end_exclusive:'2026-09-22',
        sales_amount:100000,online_sales_amount:0,offline_sales_amount:100000,order_count:0,
      },{
        membership_id:'active-record',role:'instructor',quarter_start:'2026-10-01',quarter_number:1,
        calendar_year:2026,calendar_quarter:4,period_start:'2026-10-03',period_end_exclusive:'2027-01-01',
        sales_amount:1200,online_sales_amount:1200,offline_sales_amount:0,order_count:1,
      }],
      renewal_purchase:{ period_start:'2026-10-01',period_end_exclusive:'2027-10-01',role:'instructor',segments:[{
        segment_number:1,segment_start:'2026-10-01',period_start:'2026-10-03',period_end_exclusive:'2026-12-31',
        online_sales_amount:1200,offline_sales_amount:0,sales_amount:1200,order_count:1,effective_days:89,
      }] },
    }],
  });
  await page.goto('/admin');
  await openAdminSection(page, /會員管理/);
  await page.getByRole('button', { name:'查看日期採計師資詳情' }).click();
  const panel = page.getByRole('dialog', { name:'會員詳情' });
  const purchase = panel.getByRole('region', { name:'續約採購統計' });
  await expect(purchase.getByText(/2026\/10\/03－2026\/12\/30/)).toBeVisible();
  await expect(purchase.getByText('NT$ 1,200',{exact:true})).toBeVisible();
  await expect(purchase.getByText('89 個有效資格日 · 1 筆有效訂單',{exact:true})).toBeVisible();
  await expect(purchase.getByText(/100,000/)).toHaveCount(0);
  const historyToggle = panel.getByText('歷史採購與線下補登', {exact:true});
  await historyToggle.click();
  const history = historyToggle.locator('..');
  await expect(history.getByText('線下補登 NT$ 100,000',{exact:true})).toBeVisible();
  await expect(history.getByText(/2026 Q4|1,200/)).toHaveCount(0);
  await panel.getByText('管理線下補登',{exact:true}).click();
  const ledger = panel.getByRole('table',{name:'自然季線下補登'});
  await expect(ledger.getByRole('button',{name:'2026 Q3補登線下採購'})).toBeVisible();
  await expect(ledger.getByRole('button',{name:'2026 Q4補登線下採購'})).toBeVisible();
  await expect(ledger.getByText(/1,200/)).toHaveCount(0);
});
