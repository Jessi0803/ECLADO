import { expect, test } from '@playwright/test';
import { adminOrderRows, mockEcladoApis } from './support/eclado-mocks';

test.skip(process.env.VITE_CVS_PICKUP_ENABLED !== 'true', '僅在隔離超商取貨測試執行');

const origin = process.env.BASE_URL || `http://127.0.0.1:${process.env.PLAYWRIGHT_PORT || 4173}`;
const token = 'a'.repeat(64);
const expiresAt = new Date(Date.now() + 48 * 3600000).toISOString();
const store = { carrier: '7eleven', code: '012345', name: '測試門市', address: '台北市測試路 1 號' };
const member = {
  id: '11111111-1111-4111-8111-111111111111', email: 'checkout@example.test',
  user_metadata: { name: '測試會員' }, app_metadata: { provider: 'email' },
  aud: 'authenticated', role: 'authenticated', created_at: '2026-05-01',
};

for (const guest of [false, true]) {
  test(`${guest ? '訪客' : '會員'}選店保留收件資訊，從結帳建立超商訂單`, async ({ page }) => {
    await page.context().route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
      ? route.continue() : route.abort('blockedbyclient'));
    await mockEcladoApis(page, {
      ...(guest ? {} : { authUser: member, memberCartItems: [{ id: 2, variantId: '', qty: 1 }] }),
      profiles: [{ id: member.id, email: member.email, name: '測試會員', role: 'consumer' }],
    });
    if (guest) {
      await page.addInitScript(() => {
        localStorage.setItem('eclado_cart_v1', JSON.stringify([{ id: 2, qty: 1 }]));
      });
    }
    let selected = false;
    const callback = `${origin}/api/cvs-pickup/callback/${'c'.repeat(64)}`;
    await page.route('**/api/cvs-pickup/start', route => {
      expect(Boolean(route.request().headers().authorization)).toBe(!guest);
      const url = new URL('/mock-presco-map.html', origin);
      url.searchParams.set('servicetype', '1');
      url.searchParams.set('url', callback);
      return route.fulfill({ json: { token, map: url.href } });
    });
    await page.route('**/api/cvs-pickup/result', route =>
      route.fulfill({ json: { store: selected ? store : null, expiresAt } }));
    await page.context().route('**/mock-presco-map.html*', route => {
      const url = new URL(route.request().url());
      expect(url.searchParams.get('url')).toBe(callback);
      selected = true;
      return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<meta charset="utf-8"><h1>門市已選擇</h1>' });
    });
    const quote = { subtotal: 3980, discount: 0, shipping: 60, total: 4040, payment_amount: 4040,
      fulfillment_method: 'cvs_pickup',
      items: [{ product_id: 2, name: '胜肽修護精華液', qty: 1, unit_price: 3980, line_total: 3980 }] };
    await page.route('**/rest/v1/rpc/quote_order_pricing', route => route.fulfill({ json: quote }));
    let created = false;
    await page.route('**/rest/v1/rpc/create_cvs_checkout_order', route => {
      const payload = route.request().postDataJSON();
      expect(payload.p_cvs_token).toBe(token);
      expect(payload.p_expected_user_id).toBe(guest ? null : member.id);
      expect(payload.p_payload).toMatchObject({ fulfillment_method: 'cvs_pickup', phone: '0912345678', expected_quote: { shipping: 60 } });
      created = true;
      return route.fulfill({ json: { ...quote, cvs_store: store, order_id: 'ECL-CVS-TEST', payment_token: token, payment_due_at: expiresAt } });
    });
    await page.route('**/api/sinopac/create-payment', route => route.fulfill({ json: {
      ok: true, recoveryStored: true, response: { Status: 'S', TSNo: 'TEST-CVS',
        ATMParam: { AtmPayNo: '12345678901234', WebAtmURL: 'https://bank.example.test/atm' } },
    } }));
    await page.route('**/api/sinopac/query-payment', route => route.fulfill({ json: { ok: true, paymentState: 'pending' } }));
    await page.goto('/cart');
    await page.getByRole('button', { name: '前往結帳', exact: true }).click();
    if (guest) await page.getByRole('button', { name: '訪客結帳', exact: true }).click();
    await page.getByRole('button', { name: /7-ELEVEN 超商取貨/ }).click();
    await page.locator('#checkout-name').fill('測試收件人');
    await page.locator('#checkout-phone').fill('0912345678');
    await page.locator('#checkout-email').fill('checkout@example.test');
    const popupPromise = page.context().waitForEvent('page');
    await page.getByRole('button', { name: '選擇取貨門市', exact: true }).click();
    const popup = await popupPromise;
    await expect(popup.getByRole('heading', { name: '門市已選擇' })).toBeVisible();
    const storeCard = page.getByRole('region', { name: '7-ELEVEN 取貨門市' }).locator('.cvs-store-picker--selected');
    await expect(storeCard.getByRole('status')).toContainText(store.name);
    await expect(storeCard.getByRole('status')).toContainText(store.code);
    await expect(storeCard.getByRole('status')).toContainText(store.address);
    const reopenMap = page.context().waitForEvent('page');
    await storeCard.getByRole('button', { name: '重選門市', exact: true }).click();
    const reopened = await reopenMap;
    await expect(reopened.getByRole('heading', { name: '門市已選擇' })).toBeVisible();
    await expect(storeCard.getByText(store.address, { exact: true })).toBeVisible();
    await expect(page.locator('#checkout-name')).toHaveValue('測試收件人');
    await page.getByRole('button', { name: '繼續確認付款' }).click();
    await expect(page.getByTestId('checkout-fields')).toContainText(store.address);
    await page.getByRole('button', { name: '確認訂單', exact: true }).click();
    await expect.poll(() => created).toBe(true);
  });
}

test('專屬連結可選永豐付款方式並在補款成功後隱藏付款操作', async ({ page }) => {
  await mockEcladoApis(page);
  let state = 'open';
  let attempt: object | null = null;
  const response = () => ({ number: 'SF-12345678', state, amount: 120, expiresAt, attempt, methods: ['atm', 'card'] });
  await page.route('**/api/shipping-payment/status', route => route.fulfill({ json: response() }));
  await page.route('**/api/shipping-payment/start', route => {
    expect(route.request().postDataJSON()).toEqual({ token, method: 'atm' });
    attempt = { state: 'waiting', method: 'atm', expiresAt, instructions: { bank: '807', account: '12345678901234' } };
    return route.fulfill({ json: response() });
  });
  await page.goto(`/shipping-payment#token=${token}`);
  await expect(page.getByRole('heading', { name: '超商取貨補運費' })).toBeVisible();
  const methods = page.getByRole('group', { name: '付款方式' });
  await expect(methods.getByRole('button')).toHaveCount(2);
  await expect(methods.getByRole('button', { name: /信用卡/ })).toBeVisible();
  await expect(methods.getByRole('button', { name: /Apple Pay|Google Pay/ })).toHaveCount(0);
  await methods.getByRole('button', { name: /轉帳/ }).click();
  await page.getByRole('button', { name: '取得付款資訊' }).click();
  await expect(page.getByText('虛擬帳號　12345678901234')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  state = 'paid';
  attempt = null;
  await page.getByRole('button', { name: '重新查詢補款狀態' }).click();
  await expect(page.getByText('補款已完成', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '取得付款資訊' })).toHaveCount(0);
});

test('同分頁切換補款連結會清除前一筆，晚回應與上一頁、下一頁各用正確單號', async ({ page }) => {
  await mockEcladoApis(page);
  const otherToken = 'b'.repeat(64);
  const atm = { number: 'SF-OLD-ATM', state: 'open', amount: 120, expiresAt, attempt: {
    state: 'waiting', method: 'atm', expiresAt, instructions: { bank: '807', account: '12345678901234' },
  } };
  const card = { number: 'SF-NEW-CARD', state: 'open', amount: 60, expiresAt, attempt: null };
  let pauseOld = false;
  let pauseNew = true;
  let returnFromBank = false;
  let resolveOld!: () => void;
  let resolveNew!: () => void;
  const oldResponse = new Promise<void>(resolve => { resolveOld = resolve; });
  const newResponse = new Promise<void>(resolve => { resolveNew = resolve; });
  await page.route('**/api/shipping-payment/status', async route => {
    const requestedToken = route.request().postDataJSON().token;
    if (requestedToken === token) {
      if (pauseOld) await oldResponse;
      return route.fulfill({ json: atm });
    }
    expect(requestedToken).toBe(otherToken);
    if (pauseNew) await newResponse;
    return route.fulfill({ json: returnFromBank ? { ...card, state: 'paid' } : card });
  });
  const shippingUrl = '/shipping-payment#token=';
  await page.goto(shippingUrl + token);
  const oldAccount = page.getByText('虛擬帳號　12345678901234');
  await expect(oldAccount).toBeVisible();
  pauseOld = true;
  const oldRequest = page.waitForRequest(request => request.url().endsWith('/shipping-payment/status'));
  await page.getByRole('button', { name: '重新查詢補款狀態' }).click();
  await oldRequest;

  await page.goto(shippingUrl + otherToken);
  await expect(page.getByText('正在查詢補款資料…')).toBeVisible();
  await expect(oldAccount).toHaveCount(0);
  await expect(page.getByRole('button', { name: '取得付款資訊' })).toHaveCount(0);
  pauseNew = false;
  resolveNew();
  await expect(page.getByText('補款編號　SF-NEW-CARD')).toBeVisible();
  resolveOld();
  pauseOld = false;
  await expect(page.getByText('補款金額　NT$ 60')).toBeVisible();
  await expect(oldAccount).toHaveCount(0);

  await page.goBack();
  await expect(oldAccount).toBeVisible();
  await page.goForward();
  await expect(page.getByText('補款編號　SF-NEW-CARD')).toBeVisible();
  await expect(oldAccount).toHaveCount(0);
  returnFromBank = true;
  await page.evaluate(value => sessionStorage.setItem('eclado:shipping-payment-return', value), otherToken);
  await page.goto('/shipping-payment?result=paid');
  await expect(page.getByText('補款編號　SF-NEW-CARD')).toBeVisible();
  await expect(page.getByText('補款已完成', { exact: true })).toBeVisible();
});

for (const [method, label] of [['card', '信用卡'], ['apple', 'Apple Pay'], ['google', 'Google Pay']]) {
  test(`補款 ${label} 能選擇並導轉到付款頁`, async ({ page }) => {
    await mockEcladoApis(page);
    const details = { number: 'SF-CARD5678', state: 'open', amount: 60, expiresAt, methods: ['atm', 'card', 'apple', 'google'] };
    const bankUrl = 'https://sandbox.sinopac.test/shipping-' + method;
    await page.route('**/api/shipping-payment/status', route => route.fulfill({ json: { ...details, attempt: null } }));
    await page.route('**/api/shipping-payment/start', route => {
      expect(route.request().postDataJSON()).toEqual({ token, method });
      return route.fulfill({ json: { ...details, attempt: { state: 'waiting', method, expiresAt, instructions: { url: bankUrl } } } });
    });
    await page.route(bankUrl, route => route.fulfill({ contentType: 'text/html', body: '<h1>沙盒付款</h1>' }));
    await page.goto(`/shipping-payment#token=${token}`);
    const deadline = page.getByText(/付款期限/);
    const options = page.getByRole('group', { name: '付款方式' });
    await expect(options.getByRole('button')).toHaveCount(4);
    const deadlineRect = (await deadline.boundingBox())!;
    const optionsRect = (await options.boundingBox())!;
    expect(optionsRect.y - deadlineRect.y - deadlineRect.height).toBeGreaterThanOrEqual(18);
    await options.getByRole('button', { name: new RegExp(label) }).click();
    await page.getByRole('button', { name: '取得付款資訊' }).click();
    await page.getByRole('button', { name: '前往付款', exact: true }).click();
    await expect(page).toHaveURL(bankUrl);
  });
}

test('後台保存每箱單號、建立補款連結並按補款結果解除出貨限制', async ({ page }) => {
  const order = { ...adminOrderRows[1], fulfillment_method: 'cvs_pickup' };
  const patches: Record<string, unknown>[] = [];
  await mockEcladoApis(page, {
    authUser: { ...member, id: 'admin-user-1', email: 'baby90522@gmail.com' }, orders: [order],
    backofficeAccess: { role: 'admin', permissions: ['orders.read', 'orders.write'] },
    onOrderUpdate: patch => patches.push(patch),
  });
  let boxes: string[] = [];
  let adjustment: object | null = null;
  let paid = false;
  let alert = true;
  let attempts: object[] = [];
  const exception = { state: 'late', amount: 120, transaction: 'TEST-OLD-RECEIPT' };
  await page.route('**/rest/v1/rpc/cvs_reconcile_health', route => route.fulfill({ json: {
    failures: alert ? 3 : 0, alertOpenedAt: alert ? new Date().toISOString() : null,
    lastFinishedAt: new Date().toISOString(), stalled: false,
  } }));
  await page.route('**/rest/v1/rpc/cvs_manage_shipment', route => {
    const body = route.request().postDataJSON();
    if (body.p_action === 'save') boxes = body.p_boxes;
    if (body.p_action === 'issue') adjustment = { state: 'open', amount: 120, expiresAt };
    if (paid) adjustment = { state: 'paid', amount: 120, expiresAt };
    return route.fulfill({ json: { store, firstBoxShipping: 0, balance: paid ? 0 : Math.max(0, boxes.length - 1) * 60,
      boxes, adjustment, attempts, exceptions: attempts.length ? [exception] : [] } });
  });
  await page.goto('/admin');
  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name: '開啟選單' }).click();
  await page.locator('.app-sidebar button:not(.sidebar-star)').filter({ hasText: '訂單管理' }).first().click();
  await page.getByText(order.id, { exact: true }).click();
  const panel = page.getByRole('region', { name: '7-ELEVEN 出貨與補運費' });
  await expect(panel.getByRole('alert')).toContainText('補款查單連續失敗');
  await panel.getByLabel('出貨箱數').fill('3');
  for (const box of [1, 2, 3]) await panel.getByLabel(`第 ${box} 箱物流單號`).fill(`TRACK-${box}`);
  await panel.getByRole('button', { name: '儲存箱數與單號' }).click();
  await expect(panel.getByText('尚需補款　NT$ 120')).toBeVisible();
  await expect(panel.getByRole('button', { name: '確認出貨' })).toBeDisabled();
  await panel.getByRole('button', { name: '建立 48 小時補款連結' }).click();
  await expect(panel.getByLabel('補款連結', { exact: true })).toHaveValue(/\/shipping-payment#token=[0-9a-f]{64}$/);
  attempts = [{ provider_order_no: 'CSF-OLD', state: 'waiting' }];
  await panel.getByRole('button', { name: '重新查詢補款狀態' }).click();
  await expect(panel.getByRole('button', { name: '建立 48 小時補款連結' })).toBeDisabled();
  await expect(panel.getByText(/晚到款.*TEST-OLD-RECEIPT/)).toBeVisible();
  paid = true;
  alert = false;
  attempts = [{ provider_order_no: 'CSF-NEW', state: 'paid' }];
  await panel.getByRole('button', { name: '重新查詢補款狀態' }).click();
  await expect(panel.getByRole('button', { name: '確認出貨' })).toBeEnabled();
  await expect(panel.getByText('補款查單連續失敗', { exact: false })).toHaveCount(0);
  await panel.getByRole('button', { name: '確認出貨' }).click();
  await expect.poll(() => patches.at(-1)).toMatchObject({ status: 'shipped', shipped_at: expect.any(String) });
  expect(patches.at(-1)).not.toHaveProperty('shipping_carrier');
});

test('調整出貨箱數先確認補款差額，取消時保留舊連結', async ({ page }) => {
  test.skip(process.env.VITE_ECPAY_CVS_TEST_ENABLED !== 'true', '僅驗證綠界測試出貨面板');
  const ecpayStore = { ...store, provider: 'ecpay' };
  const order = { ...adminOrderRows[1], status: 'paid', fulfillment_method: 'cvs_pickup', cvs_store: ecpayStore };
  await mockEcladoApis(page, {
    authUser: { ...member, id: 'admin-user-1', email: 'admin@example.test' }, orders: [order],
    backofficeAccess: { role: 'admin', permissions: ['orders.read', 'orders.write'] },
  });
  let boxes = [null, null];
  let saves = 0;
  let adjustment: { id: string; state: string; amount: number; expiresAt: string } | null = null;
  let awaitingBank = false;
  await page.route('**/api/cvs-pickup/ecpay-shipment', route => route.fulfill({ json: { shipments: [] } }));
  await page.route('**/rest/v1/rpc/cvs_reconcile_health', route => route.fulfill({ json: null }));
  await page.route('**/rest/v1/rpc/cvs_manage_shipment', route => {
    const body = route.request().postDataJSON();
    if (body.p_action === 'issue') adjustment = { id: 'test-adjustment', state: 'open', amount: 60, expiresAt };
    if (body.p_action === 'save') {
      saves += 1;
      boxes = body.p_boxes;
      if (adjustment) adjustment.state = 'revoked';
    }
    const attempts = awaitingBank ? [{ provider_order_no: 'TEST-OLD', state: 'unknown' }] : [];
    return route.fulfill({ json: { store: ecpayStore, firstBoxShipping: 60, balance: (boxes.length - 1) * 60,
      boxes, adjustment, attempts, exceptions: [] } });
  });
  await page.goto('/admin');
  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name: '開啟選單' }).click();
  await page.locator('.app-sidebar button:not(.sidebar-star)').filter({ hasText: '訂單管理' }).first().click();
  await page.getByText(order.id, { exact: true }).click();
  const panel = page.getByRole('region', { name: '7-ELEVEN 出貨與補運費' });
  const issue = panel.getByRole('button', { name: '建立 48 小時補款連結' });
  const save = panel.getByRole('button', { name: '儲存箱數', exact: true });
  const count = panel.getByLabel('出貨箱數');
  const link = panel.getByLabel('補款連結', { exact: true });
  await issue.click();
  await expect(link).toBeVisible();

  await count.fill('1');
  const cancelDialog = page.waitForEvent('dialog');
  const firstClick = save.click();
  const firstPrompt = await cancelDialog;
  const firstMessage = firstPrompt.message();
  await firstPrompt.dismiss();
  await firstClick;
  expect(firstMessage).toContain('原補款連結將失效');
  expect(firstMessage).toContain('調整後預計尚需補款 NT$ 0');
  expect(firstMessage).not.toContain('銀行確認');
  expect(saves).toBe(0);
  await expect(link).toBeVisible();
  await expect(count).toHaveValue('1');
  await expect(panel.getByText('已儲存 2 箱')).toBeVisible();

  // The bank attempt can appear after the order details were opened.
  awaitingBank = true;
  await count.fill('3');
  const acceptDialog = page.waitForEvent('dialog');
  const secondClick = save.click();
  const secondPrompt = await acceptDialog;
  const secondMessage = secondPrompt.message();
  await secondPrompt.accept();
  await secondClick;
  expect(secondMessage).toContain('出貨箱數將由 2 箱改為 3 箱');
  expect(secondMessage).toContain('原補款連結將失效');
  expect(secondMessage).toContain('調整後預計尚需補款 NT$ 120');
  expect(secondMessage).toContain('確認前暫時無法建立新補款連結');
  await expect(panel.getByText('已儲存出貨資料。')).toBeVisible();
  expect(saves).toBe(1);
  await expect(link).toHaveCount(0);
  await expect(issue).toBeDisabled();
});

test('手機可從 TEST 橫幅上方開選單，批次出貨只讓宅配填順豐單號', async ({ page }) => {
  const preparing = { ...adminOrderRows[1], status: 'preparing' };
  const orders = [
    { ...preparing, id: 'CVS-BULK-SEVEN', fulfillment_method: 'cvs_pickup', shipping_carrier: '7-ELEVEN' },
    { ...preparing, id: 'CVS-BULK-FAMILY', fulfillment_method: 'cvs_pickup', shipping_carrier: '全家' },
    { ...preparing, id: 'CVS-BULK-DELIVERY', fulfillment_method: 'delivery', tracking: '' },
  ];
  const patches = new Map<string, Record<string, unknown>>();
  await mockEcladoApis(page, {
    authUser: { ...member, id: 'admin-user-1', email: 'admin@example.test' }, orders,
    backofficeAccess: { role: 'admin', permissions: ['orders.read', 'orders.write'] },
    onOrderUpdate: (patch, url) => {
      if (patch.status === 'shipped') patches.set(new URL(url).searchParams.get('id') || '', patch);
    },
  });
  await page.goto('/admin');
  if ((page.viewportSize()?.width || 0) <= 900) {
    const menu = page.getByRole('button', { name: '開啟選單' });
    const banner = page.getByText(/TEST 環境｜資料不會進入正式系統/);
    await expect(banner).toBeVisible();
    await expect(menu).toBeVisible();
    const [menuBox, bannerBox] = await Promise.all([menu.boundingBox(), banner.boundingBox()]);
    expect(bannerBox!.y).toBeGreaterThanOrEqual(menuBox!.y + menuBox!.height);
    await menu.click();
  }
  await page.locator('.app-sidebar button:not(.sidebar-star)').filter({ hasText: '訂單管理' }).first().click();
  await page.getByRole('button', { name: '批次編輯', exact: true }).click();
  await page.getByRole('checkbox', { name: '選取訂單 CVS-BULK-SEVEN' }).check();
  await page.getByRole('checkbox', { name: '選取訂單 CVS-BULK-FAMILY' }).check();
  const target = page.getByRole('combobox', { name: '批次目標狀態' });
  const update = page.getByRole('button', { name: '批次更新', exact: true });
  const dialog = page.getByRole('dialog', { name: '確認批次更新訂單狀態' });
  await target.selectOption('shipped');
  await update.click();
  await expect(dialog).toContainText('超商取貨訂單沿用各箱已儲存的物流單號');
  await expect(dialog).not.toContainText('順豐托運單號');
  await expect(dialog.getByRole('textbox')).toHaveCount(0);
  await dialog.getByRole('button', { name: '返回' }).click();

  await page.getByRole('checkbox', { name: '選取訂單 CVS-BULK-DELIVERY' }).check();
  await update.click();
  await expect(dialog).toContainText('有待補運費或缺少單號');
  await expect(dialog.getByRole('textbox')).toHaveCount(1);
  await dialog.getByRole('textbox', { name: 'CVS-BULK-DELIVERY', exact: true }).fill('TEST-SF-001');
  await dialog.getByRole('button', { name: '確認更新' }).click();
  await expect(page.getByText(/成功 3 筆/)).toBeVisible();
  for (const id of ['CVS-BULK-SEVEN', 'CVS-BULK-FAMILY']) {
    expect(patches.get('eq.' + id)).toMatchObject({ status: 'shipped' });
    expect(patches.get('eq.' + id)).not.toHaveProperty('tracking');
    expect(patches.get('eq.' + id)).not.toHaveProperty('shipping_carrier');
  }
  expect(patches.get('eq.CVS-BULK-DELIVERY')).toMatchObject({ status: 'shipped', tracking: 'TEST-SF-001', shipping_carrier: 'sf_express' });
});
