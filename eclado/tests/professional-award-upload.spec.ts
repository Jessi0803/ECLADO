import { expect, test } from '@playwright/test';
import { mockEcladoApis } from './support/eclado-mocks';

const memberId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

for (const fallback of [false, true]) {
  test(`無編號獎狀可用未來結業日期上傳（${fallback ? 'JPEG 備援' : '瀏覽器支援的格式'}）`, async ({ page }, testInfo) => {
    if (fallback) await page.addInitScript(() => {
      const original = HTMLCanvasElement.prototype.toBlob;
      HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) {
        if (type === 'image/webp') return original.call(this, callback, 'image/png');
        return original.call(this, callback, type, quality);
      };
    });
    await page.route('https://**/*', route => route.abort());
    await mockEcladoApis(page, {
      authUser: {
        id: memberId, email:'award@example.test', user_metadata:{ name:'測試師資' },
        app_metadata:{ provider:'email' }, aud:'authenticated', role:'authenticated', created_at:'2026-05-01',
      },
      profiles: [{ id:memberId, name:'測試師資', email:'award@example.test', role:'instructor' }],
    });
    let uploadPath = '';
    let payload: Record<string, unknown> = {};
    let evidence: Record<string, unknown>[] = [];
    await page.route('**/rest/v1/rpc/get_my_professional_renewal', route => route.fulfill({
      json: { current_year:2026, current_evidence:evidence },
    }));
    await page.route('**/storage/v1/object/professional-renewal-evidence/**', async route => {
      uploadPath = new URL(route.request().url()).pathname;
      await route.fulfill({ json:{ Key:uploadPath } });
    });
    await page.route('**/rest/v1/rpc/save_professional_award_evidence', async route => {
      payload = route.request().postDataJSON();
      evidence = [{
        id:'saved-award', student_name:payload.p_student_name, completed_on:payload.p_completed_on,
        assessment_year:2027, status:'pending', award_number:null,
      }];
      await route.fulfill({ json:evidence[0] });
    });
    await page.goto('/account');
    await page.getByRole('tab', { name:'專業資格', exact:true }).click();
    const panel = page.getByRole('region', { name:'專業資格續約' });
    const submit = panel.getByRole('button', { name:'新增資料' });
    await expect(submit).toBeVisible();
    await expect(panel.getByText('結業日期', { exact:true })).toBeVisible();
    const completionDate = panel.getByLabel('結業日期');
    await expect(completionDate).toHaveValue('');
    if (!fallback) await panel.locator('form').screenshot({ path:testInfo.outputPath('award-form-empty.png') });
    await expect(panel.getByText('獎狀編號')).toHaveCount(0);
    await expect(panel.getByLabel('獎狀編號')).toHaveCount(0);
    await submit.click();
    await expect(panel.getByRole('alert')).toHaveText('請填寫學員姓名。');
    await panel.getByLabel('學員姓名').fill('測試學員');
    await submit.click();
    await expect(panel.getByRole('alert')).toHaveText('請填寫結業日期。');
    expect(uploadPath).toBe('');
    await completionDate.fill('2027-01-21');
    const dateBounds = (await completionDate.boundingBox())!;
    const submitBounds = (await submit.boundingBox())!;
    expect(dateBounds.x).toBeCloseTo(submitBounds.x, 0);
    expect(dateBounds.x + dateBounds.width).toBeCloseTo(submitBounds.x + submitBounds.width, 0);
    await panel.getByRole('checkbox').check();
    const { bytes, supportsWebP } = await page.evaluate(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 100;
      canvas.height = 100;
      const blob = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!), 'image/png'));
      const webp = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/webp'));
      return { bytes:Array.from(new Uint8Array(await blob.arrayBuffer())), supportsWebP:webp?.type === 'image/webp' };
    });
    await panel.getByLabel('獎狀圖片').setInputFiles({ name:'award.png', mimeType:'image/png', buffer:Buffer.from(bytes) });
    if (!fallback) await panel.locator('form').screenshot({ path:testInfo.outputPath('award-form.png') });
    await submit.click();
    await expect(panel.getByText('測試學員 · 2027 年', { exact:true })).toBeVisible();
    expect(payload.p_evidence_id).toBeNull();
    expect(payload.p_completed_on).toBe('2027-01-21');
    expect(payload).not.toHaveProperty('p_award_number');
    expect(payload.p_mime_type).toBe(supportsWebP ? 'image/webp' : 'image/jpeg');
    expect(payload.p_original_name).toBe('award.png');
    expect(payload.p_storage_path).toMatch(new RegExp(`^${memberId}/[0-9a-f-]{36}/award\\.${supportsWebP ? 'webp' : 'jpg'}$`));
    expect(uploadPath).toContain(String(payload.p_storage_path));
  });
}
