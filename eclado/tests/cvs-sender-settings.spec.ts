import { expect, test } from '@playwright/test';
import { mockEcladoApis } from './support/eclado-mocks';

test.skip(process.env.VITE_ECPAY_CVS_TEST_ENABLED !== 'true', '僅驗證綠界 TEST 後台');

test('系統設定可儲存兩家共用的寄件資料，重新整理後保留', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: { id: 'admin-user-1', email: 'admin@example.test', user_metadata: { name: '測試管理員' },
      app_metadata: { provider: 'email' }, aud: 'authenticated', role: 'authenticated', created_at: '2026-05-01' },
    backofficeAccess: { role: 'admin', permissions: ['orders.read', 'orders.write', 'member_pricing.manage'] },
  });
  let settings = { name: '昭澄', phone: '0900000000', version: 1 };
  await page.route('**/rest/v1/rpc/cvs_sender_settings_test', route => {
    const requested = route.request().postDataJSON() || {};
    if (requested.p_version) {
      expect(requested.p_version).toBe(settings.version);
      settings = { name: requested.p_name, phone: requested.p_phone, version: settings.version + 1 };
    }
    return route.fulfill({ json: settings });
  });

  const openSettings = async () => {
    if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name: '開啟選單' }).click();
    await page.getByRole('button', { name: '系統設定', exact: true }).click();
  };
  await page.goto('/admin');
  await openSettings();
  const form = page.getByRole('form', { name: '超商物流設定' });
  const phone = form.getByLabel('預設寄件人手機');
  await expect(form.getByLabel('預設寄件人姓名')).toHaveValue('昭澄');
  await phone.fill('0800000001');
  await form.getByRole('button', { name: '儲存超商物流設定' }).click();
  expect(settings.version).toBe(1);
  await phone.fill('0900000001');
  await form.getByRole('button', { name: '儲存超商物流設定' }).click();
  await expect(form.getByRole('status')).toHaveText('超商物流設定已儲存。');
  await page.reload();
  await openSettings();
  await expect(phone).toHaveValue('0900000001');
  await form.screenshot({ animations: 'disabled', path: test.info().outputPath('cvs-sender-settings.png') });
});
