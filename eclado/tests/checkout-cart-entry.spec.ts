import { expect, test, type Page } from '@playwright/test';
import { mockEcladoApis } from './support/eclado-mocks';

const memberId = '11111111-1111-4111-8111-111111111111';
const paymentDueAt = '2099-01-01T00:00:00.000Z';
const previousOrderNo = 'ECL-PREVIOUS-ATM';

async function setUpCheckout(page: Page) {
  await page.context().route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname)
    ? route.continue() : route.abort('blockedbyclient'));
  const orders: any[] = [], payments: any[] = [];
  await mockEcladoApis(page, {
    authUser: {
      id: memberId, email: 'checkout@example.test', user_metadata: { name: '測試會員' },
      app_metadata: { provider: 'email' }, aud: 'authenticated', role: 'authenticated', created_at: '2026-05-01',
    },
    profiles: [{ id: memberId, email: 'checkout@example.test', name: '測試會員', role: 'consumer' }],
    memberCartItems: [{ id: 2, variantId: '', qty: 1 }],
    promotions: [],
    onOrderPricingRequest: order => orders.push(order),
    onPaymentRequest: payment => payments.push(payment),
  });
  return { orders, payments };
}

async function seedPreviousPayment(page: Page) {
  await page.evaluate(({ previousOrderNo, paymentDueAt }) => {
    sessionStorage.setItem('eclado_pending_payment', JSON.stringify({
      version: 2, orderNo: previousOrderNo, accessType: 'token', paymentToken: 'previous-token',
      method: 'atm', amount: 15845, paymentDueAt,
      response: { Status: 'S', ATMParam: { AtmPayNo: '8071234567890999' } },
      summary: { subtotal: 15845, total: 15845, paymentTotal: 15845, items: [] },
    }));
  }, { previousOrderNo, paymentDueAt });
}

async function enterCartCheckout(page: Page) {
  await page.getByRole('button', { name: '前往結帳', exact: true }).click();
  await expect(page).toHaveURL(/\/checkout$/);
}

async function confirmCheckoutDetails(page: Page) {
  await page.locator('#checkout-name').fill('測試收件人');
  await page.locator('#checkout-phone').fill('0912345678');
  await page.locator('#checkout-email').fill('checkout@example.test');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('隔離測試路1號');
  await page.getByRole('button', { name: '繼續確認付款', exact: true }).click();
}

test('上一筆 ATM 待付款仍可從購物車結新單，連點與重整沿用這次的訂單', async ({ page }) => {
  const { orders, payments } = await setUpCheckout(page);
  const queries: string[] = [];
  await page.route('**/api/sinopac/query-payment', route => {
    const { orderNo } = route.request().postDataJSON();
    queries.push(orderNo);
    return route.fulfill({ json: { ok: true, paymentState: 'pending', response: { Status: 'S' },
      order: { id: orderNo, payment_due_at: paymentDueAt } } });
  });
  await page.goto('/cart');
  await seedPreviousPayment(page);
  await enterCartCheckout(page);

  for (const action of ['entry', 'reload']) {
    if (action === 'reload') await page.reload();
    await expect(page.getByText('胜肽修護精華液', { exact: true })).toBeVisible();
    await expect(page.getByText(/4,100/).first()).toBeVisible();
    await expect(page.getByText(/15,845/)).toHaveCount(0);
    await expect(page.locator('#checkout-name')).toBeVisible();
  }
  expect(queries).toHaveLength(0);
  expect(orders).toHaveLength(0);
  await confirmCheckoutDetails(page);
  await page.getByRole('button', { name: '確認訂單', exact: true }).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(page.getByRole('heading', { name: '請完成付款', exact: true })).toBeVisible();
  expect(orders).toHaveLength(1);
  expect(payments).toHaveLength(1);
  expect(orders[0]).toMatchObject({ p_request_key: expect.any(String), p_items: [{ product_id: 2, qty: 1 }] });
  expect(payments[0]).toMatchObject({ payType: 'A', amount: 4100 });
  expect(payments[0].orderNo).not.toBe(previousOrderNo);
  await page.reload();
  await expect(page.getByRole('heading', { name: '請完成付款', exact: true })).toBeVisible();
  expect(queries).toEqual([payments[0].orderNo]);
  expect(orders).toHaveLength(1);
  expect(payments).toHaveLength(1);
});

test('同時有舊付款畫面與結果不明的建單時，先查原請求，查詢失敗仍保留識別碼', async ({ page }) => {
  const { orders, payments } = await setUpCheckout(page);
  const requestKey = '22222222-2222-4222-8222-222222222222';
  const requests: string[] = [];
  await page.route('**/rest/v1/rpc/recover_checkout_order', route => {
    requests.push(route.request().postDataJSON().p_request_key);
    return requests.length === 1 ? route.fulfill({ status: 503, json: { message: 'Unavailable' } })
      : route.fulfill({ json: null });
  });
  await page.route('**/api/sinopac/query-payment', () => { throw new Error('舊付款畫面不應觸發查詢'); });
  await page.goto('/cart');
  await seedPreviousPayment(page);
  await page.evaluate(({ memberId, requestKey }) => {
    sessionStorage.setItem(`eclado_order_request_v1:${memberId}`, JSON.stringify({
      owner: memberId, key: requestKey, secret: 'a'.repeat(64),
    }));
  }, { memberId, requestKey });
  await enterCartCheckout(page);
  await expect(page.getByRole('button', { name: '繼續確認付款', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '重新確認訂單狀態', exact: true }).click();
  expect(requests).toEqual([requestKey, requestKey]);
  expect(orders).toHaveLength(0);
  await confirmCheckoutDetails(page);
  await page.getByRole('button', { name: '確認訂單', exact: true }).click();
  await expect(page.getByRole('heading', { name: '請完成付款', exact: true })).toBeVisible();
  expect(orders).toHaveLength(1);
  expect(orders[0].p_request_key).toBe(requestKey);
  expect(payments).toHaveLength(1);
});

test('付款單建立後回應中斷，從購物車查回原單及原虛擬帳號', async ({ page }) => {
  const { orders } = await setUpCheckout(page);
  const gatewayRequests: string[] = [], queries: string[] = [];
  const atmAccount = '8071234567890222';
  let accountAvailable = false;
  await page.route('**/api/sinopac/create-payment', route => {
    gatewayRequests.push(route.request().postDataJSON().orderNo);
    return route.abort('failed');
  });
  await page.route('**/rest/v1/rpc/recover_checkout_order', route => {
    expect(route.request().postDataJSON().p_request_key).toBe(orders[0].p_request_key);
    return route.fulfill({ json: {
      order_id: gatewayRequests[0], payment_token: 'recovered-token', payment_method: 'atm',
      total: 4100, payment_amount: 4100, subtotal: 3980, shipping: 120, discount: 0,
      items: [{ product_id: 2, id: 2, nameZh: '胜肽修護精華液', qty: 1, unit_price: 3980, line_total: 3980 }],
      payment_due_at: paymentDueAt, recovered_order_state: 'awaiting_confirm', gateway_created: true,
    } });
  });
  await page.route('**/api/sinopac/query-payment', route => {
    const { orderNo } = route.request().postDataJSON();
    queries.push(orderNo);
    return route.fulfill({ json: { ok: true, paymentState: accountAvailable ? 'pending' : 'initiated',
      response: { Status: 'S' }, order: { id: orderNo, payment_due_at: paymentDueAt },
      instruction: { order_id: orderNo, attempt_no: 1, atm_account: accountAvailable ? atmAccount : null },
    } });
  });
  await page.goto('/cart');
  await enterCartCheckout(page);
  await confirmCheckoutDetails(page);
  await page.getByRole('button', { name: '確認訂單', exact: true }).click();
  await expect.poll(() => gatewayRequests.length).toBe(1);
  await page.goto('/cart');
  await enterCartCheckout(page);
  await expect(page.getByText('正在確認付款資訊，訂單已為你保留，請稍後再查詢。', { exact: true })).toBeVisible();
  accountAvailable = true;
  await page.getByRole('button', { name: '查看訂單狀態', exact: true }).click();
  await expect(page.getByText(atmAccount, { exact: true })).toBeVisible();
  await expect(page.getByText('2099/01/01 08:00 前', { exact: true })).toBeVisible();
  await expect(page.getByText(/4,100/).first()).toBeVisible();
  expect(orders).toHaveLength(1);
  expect(gatewayRequests).toHaveLength(1);
  expect(queries.length).toBeGreaterThanOrEqual(2);
  expect(new Set(queries)).toEqual(new Set(gatewayRequests));
  expect(await page.evaluate(id => sessionStorage.getItem(`eclado_order_request_v1:${id}`), memberId)).toBeNull();
  await page.goto('/cart');
  await expect(page.getByText('胜肽修護精華液', { exact: true })).toHaveCount(0);
});

test('原 ATM 帳號已查回時，不會被較早的自動查單結果覆蓋', async ({ page }) => {
  const { orders, payments } = await setUpCheckout(page);
  const orderNo = 'ECL-ATM-QUERY-ORDER';
  const atmAccount = '8071234567890222';
  let allowOldResponse!: () => void;
  let oldRequestStarted!: () => void;
  const oldResponse = new Promise<void>(resolve => { allowOldResponse = resolve; });
  const oldRequest = new Promise<void>(resolve => { oldRequestStarted = resolve; });
  let automaticQueries = 0;
  await page.route('**/api/sinopac/query-payment', async route => {
    const request = route.request().postDataJSON();
    expect(request.orderNo).toBe(orderNo);
    if (request.resume && ++automaticQueries === 2) {
      oldRequestStarted();
      await oldResponse;
    }
    const account = request.resume ? null : atmAccount;
    return route.fulfill({ json: { ok: true, paymentState: account ? 'pending' : 'initiated',
      order: { id: orderNo, payment_due_at: paymentDueAt },
      instruction: { order_id: orderNo, attempt_no: 1, atm_account: account },
    } });
  });
  await page.goto('/');
  await page.evaluate(({ orderNo, memberId, paymentDueAt }) => {
    sessionStorage.setItem('eclado_pending_payment', JSON.stringify({
      version: 2, orderNo, checkoutOwner: memberId, accessType: 'token', paymentToken: 'original-test-token',
      checkoutIncomplete: true, attemptNo: 1, method: 'atm', amount: 4100, paymentDueAt,
      summary: { subtotal: 3980, shipping: 120, total: 4100, paymentTotal: 4100, items: [] },
    }));
  }, { orderNo, memberId, paymentDueAt });
  await page.goto('/checkout');
  await oldRequest;
  await page.getByRole('button', { name: '查看訂單狀態', exact: true }).click();
  await expect(page.getByText(atmAccount, { exact: true })).toBeVisible();
  const finished = page.waitForResponse(response => response.url().endsWith('/api/sinopac/query-payment')
    && response.request().postDataJSON().resume === true);
  allowOldResponse();
  await (await finished).finished();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByText(atmAccount, { exact: true })).toBeVisible();
  expect(orders).toHaveLength(0);
  expect(payments).toHaveLength(0);
});
