import { expect, test, type Page } from '@playwright/test';
import { mockEcladoApis } from './support/eclado-mocks';

const memberId = '11111111-1111-4111-8111-111111111111';
const paymentDueAt = '2099-01-01T00:00:00.000Z';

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


const methods = [
  { label: '信用卡', key: 'card', payType: 'C' },
  { label: 'Apple Pay', key: 'apple', payType: 'M', choosePay: 'A' },
  { label: 'Google Pay', key: 'google', payType: 'M', choosePay: 'G' },
  { label: '虛擬帳號匯款', key: 'atm', payType: 'A' },
];

for (const method of methods) {
  test(`${method.label} 建單中斷可在原訂單重試，連點只送出一次`, async ({ page }, testInfo) => {
    const { orders } = await setUpCheckout(page);
    const creations: Array<{orderNo:string, payType:string, choosePay?:string}> = [];
    const retries: Array<{orderNo:string, attemptNo:number}> = [];
    const queries: string[] = [];
    const paymentLink = 'https://bank.example.test/payment';
    const needsCheck = method.key === 'apple';
    await page.route('**/api/sinopac/create-payment', route => {
      creations.push(route.request().postDataJSON());
      return route.fulfill({ status: 400, json: {
        ok: false, code: needsCheck ? 'PAYMENT_CONFIRMING' : 'PAYMENT_RETRY_AVAILABLE', attemptNo: 1,
        error: '尚未取得付款資訊，原訂單已保留。',
      } });
    });
    await page.route('**/api/sinopac/query-payment', route => {
      const { orderNo } = route.request().postDataJSON();
      queries.push(orderNo);
      return route.fulfill({ json: { ok:true, response:{}, paymentState:'retry_available',
        instruction:{ order_id:orderNo, attempt_no:1, payment_method:method.key } } });
    });
    await page.route('**/api/sinopac/retry-payment', async route => {
      retries.push(route.request().postDataJSON());
      return route.fulfill({ json: {
        ok:true, attemptNo:2, paymentLink, resultAccessToken:'isolated-result',
        response:method.key === 'atm' ? { Status:'S', ATMParam:{ AtmPayNo:'80712345678922' } } : { Status:'S' },
      } });
    });
    await page.route(paymentLink, route => route.fulfill({
      contentType:'text/html; charset=utf-8', body:'<h1>隔離付款頁</h1>',
    }));

    await page.goto('/cart');
    await enterCartCheckout(page);
    await confirmCheckoutDetails(page);
    await page.getByRole('button', { name: new RegExp(method.label) }).click();
    await page.getByRole('button', { name: '確認訂單', exact: true }).click();
    const button = page.getByRole('button', { name:method.key === 'atm' ? '重新取得虛擬帳號' : `重新取得 ${method.label} 付款連結`, exact:true });
    await expect(button).toBeVisible();
    const orderNo = creations[0].orderNo;
    await expect(page.getByText(orderNo, { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name:'確認訂單', exact:true })).toHaveCount(0);
    await expect(page.getByRole('heading', { name:'付款狀態待確認', exact:true })).toHaveCount(0);
    expect(queries).toEqual(needsCheck ? [orderNo] : []);
    if (needsCheck) {
      await page.evaluate(() => window.scrollTo({ top:0, behavior:'instant' }));
      await page.screenshot({ path:`/tmp/eclado-apple-pay-recovery-${testInfo.project.name}.png`, fullPage:true });
      await page.route('**/rest/v1/rpc/recover_checkout_order', route => route.fulfill({ json:{
        order_id:orderNo, payment_token:'isolated-original-token', payment_method:'apple',
        subtotal:3980, shipping:120, total:4100, payment_amount:4100, discount:0,
        items:[{ id:2, product_id:2, qty:1 }], payment_due_at:paymentDueAt,
        recovered_order_state:'unpaid', gateway_created:false,
      } }));
      await page.reload();
      await expect(button).toBeVisible();
      expect(queries).toEqual([orderNo,orderNo]);
    }

    await button.evaluate((element: HTMLButtonElement) => {
      element.click();
      element.click();
    });
    if (method.key === 'atm') {
      await expect(page.getByText('80712345678922', { exact:true })).toBeVisible();
      await expect(page).toHaveURL(/\/checkout$/);
    } else {
      await expect(page.getByRole('heading', { name:'隔離付款頁' })).toBeVisible();
    }
    expect(orders).toHaveLength(1);
    expect(creations).toHaveLength(1);
    expect(creations[0]).toMatchObject({ payType:method.payType, ...(method.choosePay ? { choosePay:method.choosePay } : {}) });
    expect(retries).toEqual([expect.objectContaining({ orderNo, attemptNo:1 })]);
  });
}

test('Apple Pay 初次建單成功即前往付款頁', async ({ page }) => {
  const { orders } = await setUpCheckout(page);
  const paymentLink = 'https://bank.example.test/first-payment';
  await page.route('**/api/sinopac/create-payment', route => route.fulfill({ json:{
    ok:true, attemptNo:1, recoveryStored:true,
    response:{ Status:'S', MobileParam:{ MobilePayURL:paymentLink } },
  } }));
  await page.route(paymentLink, route => route.fulfill({
    contentType:'text/html; charset=utf-8', body:'<h1>首次付款頁</h1>',
  }));
  await page.goto('/cart');
  await enterCartCheckout(page);
  await confirmCheckoutDetails(page);
  await page.getByRole('button', { name:/Apple Pay/ }).click();
  await page.getByRole('button', { name:'確認訂單', exact:true }).click();
  await expect(page.getByRole('heading', { name:'首次付款頁' })).toBeVisible();
  expect(orders).toHaveLength(1);
});
