import { expect, test, type Locator, type Page } from '@playwright/test';
import { mockEcladoApis } from './support/eclado-mocks';

const memberId = '11111111-1111-4111-8111-111111111111';
const orderNo = 'ECL-20261215-163649-A1B2C3D4';
const email = 'checkoutresponsivewidthtest0123456789@example.test';
const street = 'CustomerBuildingOfficeEntranceAndFloorReference0123456789';
const address = `台北市大安區${street}`;
const paymentUrl = 'https://sandbox.sinopac.test/mobile-pay';

async function expectPageFits(page: Page) {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const { viewportWidth, scrollWidth } = await page.evaluate(() => ({
    viewportWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  expect(scrollWidth).toBeLessThanOrEqual(viewportWidth);
}

async function expectTextFits(value: Locator, mobile: boolean) {
  await expect(value).toBeVisible();
  const { lineCount, fitsCell } = await value.evaluate(element => {
    const cell = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    const lines = [...range.getClientRects()];
    return {
      lineCount: lines.length,
      fitsCell: lines.every(line => line.left >= cell.left - 1 && line.right <= cell.right + 1),
    };
  });
  expect(fitsCell).toBe(true);
  if (mobile) expect(lineCount).toBeGreaterThan(1);
}

for (const width of [320, 390, 1280]) {
  test(`長 Email 與地址在 ${width} px 的 Apple Pay 結帳流程內完整顯示`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.context().route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname)
      ? route.continue() : route.abort('blockedbyclient'));
    await mockEcladoApis(page, {
      authUser: {
        id: memberId, email, user_metadata: { name: '測試會員' },
        app_metadata: { provider: 'email' }, aud: 'authenticated', role: 'authenticated', created_at: '2026-05-01',
      },
      profiles: [{ id: memberId, email, name: '測試會員', role: 'consumer' }],
      memberCartItems: [{ id: 2, variantId: '', qty: 1 }],
      promotions: [],
    });
    const paymentDueAt = new Date(Date.now() + 3 * 86_400_000).toISOString();
    let returnedFromBank = false;
    await page.route('**/rest/v1/rpc/create_order_with_pricing', route => route.fulfill({ json: {
      order_id: orderNo, payment_token: 'test-order-payment-token', payment_due_at: paymentDueAt,
      subtotal: 3980, discount: 0, shipping: 120, total: 4100, payment_amount: 4100,
      items: [{ product_id: 2, name: '胜肽修護精華液', qty: 1, unit_price: 3980, line_total: 3980 }],
    } }));
    await page.route('**/api/sinopac/create-payment', route => {
      expect(route.request().postDataJSON()).toMatchObject({ orderNo, payType: 'M', choosePay: 'A' });
      return route.fulfill({ json: {
        ok: true, recoveryStored: true, linkExpiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        response: { Status: 'S', TSNo: 'DA4823000000000', MobileParam: { MobilePayURL: paymentUrl } },
      } });
    });
    await page.route('**/api/sinopac/query-payment', route => route.fulfill({ json: {
      ok: true, paymentState: returnedFromBank ? 'paid' : 'pending',
      order: { id: orderNo, payment_amount: 4100, payment_due_at: paymentDueAt },
    } }));
    await page.route(paymentUrl, route => {
      returnedFromBank = true;
      const result = new URL(`/payment-result?orderNo=${orderNo}`, page.url());
      return route.fulfill({
        contentType: 'text/html',
        body: `<script>location.replace(${JSON.stringify(result.href)})</script>`,
      });
    });

    await test.step('收件資訊', async () => {
      await page.goto('/cart');
      await page.getByRole('button', { name: '前往結帳', exact: true }).click();
      await page.locator('#checkout-name').fill('測試收件人');
      await page.locator('#checkout-phone').fill('0912345678');
      await page.locator('#checkout-email').fill(email);
      await page.getByPlaceholder('縣市').fill('台北市');
      await page.getByPlaceholder('區域').fill('大安區');
      await page.getByPlaceholder('路/街/巷/弄/號/樓').fill(street);
      await expectPageFits(page);
    });

    await test.step('確認付款', async () => {
      await page.getByRole('button', { name: '繼續確認付款', exact: true }).click();
      const paymentOptions = page.getByRole('group', { name: '付款方式' });
      await expect(paymentOptions).toBeVisible();
      await expectPageFits(page);
      const details = page.getByTestId('checkout-fields');
      await expectTextFits(details.getByText(email, { exact: true }), width < 900);
      await expectTextFits(details.getByText(address, { exact: true }), width < 900);
      await paymentOptions.getByRole('button', { name: /Apple Pay/ }).click();
      await page.getByRole('button', { name: '確認訂單', exact: true }).click();
    });

    await test.step('Apple Pay 待付款', async () => {
      await expect(page.getByRole('heading', { name: '請完成付款', exact: true })).toBeVisible();
      await expect(page.getByText('Apple Pay', { exact: true })).toBeVisible();
      await expect(page.getByText(orderNo, { exact: true })).toHaveCount(2);
      await expect(page.getByRole('button', { name: '複製付款連結', exact: true })).toBeVisible();
      await expectPageFits(page);
      await expectTextFits(page.getByText(address, { exact: true }), width < 900);
    });

    await test.step('重新整理並返回付款結果', async () => {
      await page.reload();
      await expect(page.getByRole('heading', { name: '請完成付款', exact: true })).toBeVisible();
      await expectPageFits(page);
      await page.getByRole('button', { name: '前往付款頁', exact: true }).click();
      await expect(page.getByRole('heading', { name: '付款成功', exact: true })).toBeVisible();
      await expect(page.getByText(orderNo, { exact: true })).toBeVisible();
      await expectPageFits(page);
    });
  });
}
