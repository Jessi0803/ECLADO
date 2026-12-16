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

async function keepMemberPaymentSession(page: Page, orderNo: string) {
  await page.addInitScript(({ orderNo, memberId }) => {
    sessionStorage.setItem('eclado_pending_payment', JSON.stringify({
      version: 2, orderNo, checkoutOwner: memberId, accessType: 'member',
    }));
  }, { orderNo, memberId });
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

test('已查到銀行收款時先顯示訂單更新中，入帳後才顯示付款成功', async ({ page }, testInfo) => {
  await setUpCheckout(page);
  let confirmed = false;
  await page.route('**/api/sinopac/query-payment', route => route.fulfill({ json:{ ok:true,
    paymentState:confirmed ? 'paid' : 'settling', order:{ payment_amount:4100 }, response:{},
  } }));
  await page.goto('/payment-result?orderNo=ECL-SETTLING&resultToken=fixture');
  await expect(page.getByRole('heading', { name:'銀行已確認付款，訂單更新中' })).toBeVisible();
  await expect(page.getByRole('button', { name:'重新付款', exact:true })).toHaveCount(0);
  await page.screenshot({ path:`/tmp/eclado-storefront-settling-${testInfo.project.name}.png` });
  confirmed = true;
  await expect(page.getByRole('heading', { name:'付款成功' })).toBeVisible();
});

test('付款結果未知時，自述已扣款只啟動查證', async ({ page }, testInfo) => {
  await setUpCheckout(page);
  await keepMemberPaymentSession(page, 'ECL-UNKNOWN');
  let creates = 0;
  let reported = '';
  let active = true;
  await page.route('**/api/sinopac/retry-payment', route => {
    creates++;
    return route.abort();
  });
  await page.route('**/api/sinopac/query-payment', route => route.fulfill({ json:{ ok:true,
    paymentState:'payment_unverified', order:{ payment_amount:4100 }, response:{},
  } }));
  await page.route('**/api/orders/payment-review', route => {
    expect(route.request().headers().authorization).toMatch(/^Bearer /);
    expect(route.request().postDataJSON()).not.toHaveProperty('resultAccessToken');
    reported = route.request().postDataJSON().report || reported;
    return route.fulfill({ json:{ ok:true,review:{ state:'missing',reported,active,reviewDue:true } } });
  });
  await page.goto('/payment-result?orderNo=ECL-UNKNOWN&resultToken=fixture');
  for (const name of ['尚未付款／未扣款','已付款／已扣款','不確定是否扣款']) {
    await expect(page.getByRole('button', { name, exact:true })).toBeVisible();
  }
  await page.getByRole('button', { name:'已付款／已扣款', exact:true }).click();
  await expect(page.getByRole('heading', { name:'暫無可核對的付款資料' })).toBeVisible();
  await page.getByRole('button', { name:'付款核對與進度', exact:true }).click();
  await page.getByRole('button', { name:'交由我們核對', exact:true }).click();
  const review = page.locator('.storefront-payment-review');
  await expect(review.getByRole('status')).toHaveText('已收到你的付款回報，我們會繼續核對。請保留原訂單編號。若確認收款，或原付款單已終止且這筆訂單可以續付，我們會通知你。');
  if (process.env.STOREFRONT_REVIEW_SCREENSHOTS) {
    await review.screenshot({ path:testInfo.outputPath('payment-review-received.png'),scale:'css' });
  }
  active = false;
  await page.getByRole('button', { name:'查看最新進度', exact:true }).click();
  await expect(review.getByRole('status')).toHaveText('自動核對已結束，付款結果仍未確認。若帳務已顯示扣款，請提供原訂單編號給客服協助核對。');
  await expect(page.getByRole('button', { name:'重新付款', exact:true })).toHaveCount(0);
  expect(creates).toBe(0);
});

test('重試時才查到銀行已收款會立即隱藏重新付款', async ({ page }) => {
  await setUpCheckout(page);
  await keepMemberPaymentSession(page, 'ECL-PAID-DURING-RETRY');
  await page.route('**/api/sinopac/query-payment', route => route.fulfill({ json:{ ok:true,
    paymentState:'link_expired', order:{ payment_amount:4100 }, response:{},
  } }));
  await page.route('**/api/sinopac/retry-payment', route => route.fulfill({ status:409, json:{ ok:false,
    code:'PAYMENT_RECEIPT_CONFIRMED', paymentState:'settling', error:'銀行已確認付款，訂單更新中。',
  } }));
  await page.goto('/payment-result?orderNo=ECL-PAID-DURING-RETRY&resultToken=fixture');
  await page.getByRole('button', { name:'繼續付款', exact:true }).click();
  await expect(page.getByRole('heading', { name:'銀行已確認付款，訂單更新中' })).toBeVisible();
  await expect(page.getByRole('button', { name:'繼續付款', exact:true })).toHaveCount(0);
});

for (const method of methods) {
  test(`${method.label} 付款核對保留原單並須同意才可例外續付`, async ({ page }, testInfo) => {
    await setUpCheckout(page);
    const orderNo = 'ECL-REVIEW-' + method.key;
    await keepMemberPaymentSession(page, orderNo);
    const paymentLink = 'https://bank.example.test/review-' + method.key;
    let reviewReported = '';
    let issued = false;
    const retries: Array<{orderNo:string,attemptNo:number,exceptionConsent:boolean}> = [];
    await page.route('**/api/sinopac/query-payment', route => route.fulfill({ json:{ ok:true,
      paymentState:issued ? 'pending' : 'payment_unverified', order:{ id:orderNo,total:4100,payment_amount:4100 },
      instruction:issued ? { attempt_no:2,payment_method:method.key,atm_account:'80712345678922',payment_url:paymentLink } : undefined,
    } }));
    await page.route('**/api/orders/payment-review', route => {
      const data = route.request().postDataJSON();
      expect(data.orderNo).toBe(orderNo);
      reviewReported = data.report || reviewReported;
      return route.fulfill({ json:{ ok:true,review:{ state:'missing',reported:reviewReported,reviewDue:true,
        canException:reviewReported === 'unpaid',attemptNo:1,method:method.key } } });
    });
    await page.route('**/api/sinopac/retry-payment', route => {
      retries.push(route.request().postDataJSON());
      issued = true;
      return route.fulfill({ json:{ ok:true,paymentLink,resultAccessToken:'fixture-retry',attemptNo:2,
        order:{ id:orderNo,payment_amount:4100 },response:method.key === 'atm' ? { ATMParam:{ AtmPayNo:'80712345678922' } } : {} } });
    });
    await page.route(paymentLink, route => route.fulfill({ contentType:'text/html; charset=utf-8',body:'<h1>隔離付款頁</h1>' }));
    await page.goto(`/payment-result?orderNo=${orderNo}&resultToken=fixture`);
    await page.getByRole('button', { name:'尚未付款／未扣款',exact:true }).click();
    await page.getByRole('button', { name:'付款核對與進度',exact:true }).click();
    await page.getByRole('button', { name:'交由我們核對',exact:true }).click();
    const retry=page.getByRole('button',{ name:'繼續這筆訂單的付款',exact:true });
    await expect(retry).toBeDisabled();
    expect(retries).toHaveLength(0);
    await page.getByRole('checkbox',{ name:/我確認尚未扣款/ }).check();
    if (method.key === 'apple') await page.locator('main section').first().screenshot({ path:`/tmp/eclado-exception-review-${testInfo.project.name}.png`,scale:'css' });
    await retry.click();
    if (method.key === 'atm') await expect(page.getByText('80712345678922',{exact:true})).toBeVisible();
    else await expect(page.getByRole('heading',{name:'隔離付款頁'})).toBeVisible();
    expect(retries).toEqual([expect.objectContaining({ orderNo,attemptNo:1,exceptionConsent:true })]);
  });
}

test('原商品單已結案時，承接結帳使用同一個建單授權並帶回原銀行單', async ({ page }) => {
  const { orders } = await setUpCheckout(page);
  await keepMemberPaymentSession(page, 'ECL-CLOSED');
  const bankPage = 'https://bank.example.test/replacement';
  const paymentInputs: Array<any> = [];
  const checkoutKey = '22222222-2222-4222-8222-222222222222';
  let report = '';
  await page.route('**/api/sinopac/query-payment', route => route.fulfill({ json:{ ok:true,
    paymentState:'cancelled',order:{ payment_amount:4100 },response:{},
  } }));
  await page.route('**/api/orders/payment-review', route => {
    const data=route.request().postDataJSON();
    report=data.report || report;
    return route.fulfill({ json:{ ok:true,review:{ reported:report,state:'missing',reviewDue:true,canReplaceOrder:report==='unpaid' },
      ...(data.replacementConsent ? { replacement:{ originalOrderNo:'ECL-CLOSED',provider:'ECL-CLOSED',token:'replacement-proof',
        owner:memberId,method:'card',checkoutKey,checkoutSecret:'a'.repeat(64),
        items:[{ id:2,name:'測試商品',price:3980,qty:1 }] } } : {}) } });
  });
  await page.route('**/api/sinopac/create-payment', route => {
    paymentInputs.push(route.request().postDataJSON());
    return route.fulfill({ json:{ ok:true,attemptNo:1,recoveryStored:true,response:{ Status:'S',CardParam:{ CardPayURL:bankPage } } } });
  });
  await page.route(bankPage, route => route.fulfill({ contentType:'text/html; charset=utf-8',body:'<h1>承接付款頁</h1>' }));
  await page.goto('/payment-result?orderNo=ECL-CLOSED&resultToken=fixture');
  await page.getByRole('button',{ name:'付款核對與進度',exact:true }).click();
  await page.getByRole('button',{ name:'尚未付款／未扣款',exact:true }).click();
  await page.getByRole('checkbox',{ name:/我確認尚未扣款/ }).check();
  await page.getByRole('button',{ name:'確認商品並重新結帳',exact:true }).click();
  await expect(page.getByText(/承接原訂單 ECL-CLOSED/)).toBeVisible();
  await confirmCheckoutDetails(page);
  await page.getByRole('button',{ name:'確認訂單',exact:true }).click();
  await expect(page.getByRole('heading',{ name:'承接付款頁' })).toBeVisible();
  expect(orders).toEqual([expect.objectContaining({ p_request_key:checkoutKey })]);
  expect(paymentInputs).toEqual([expect.objectContaining({ payType:'C', replacement:{ originalOrderNo:'ECL-CLOSED',provider:'ECL-CLOSED',token:'replacement-proof' } })]);
});
