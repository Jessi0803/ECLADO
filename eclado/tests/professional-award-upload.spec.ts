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

test('專業資格以採計日期呈現跨年獎狀及核准人數', async ({ page }, testInfo) => {
  await page.clock.setFixedTime(new Date('2027-04-01T01:00:00Z'));
  await page.route('https://**/*', route => route.abort());
  await mockEcladoApis(page, {
    authUser: {
      id: memberId, email:'award@example.test', user_metadata:{ name:'測試師資' },
      app_metadata:{ provider:'email' }, aud:'authenticated', role:'authenticated', created_at:'2026-05-01',
    },
    profiles: [{ id:memberId, name:'測試師資', email:'award@example.test', role:'instructor' }],
  });
  const dates = ['2027-01-21', '2027-02-17', '2027-03-27'];
  await page.route('**/rest/v1/rpc/get_my_professional_renewal', route => route.fulfill({
    json: {
      current_year:2027,
      period:{ period_start:'2026-10-01', period_end_exclusive:'2027-10-01', application_open_on:'2027-07-01' },
      current_assessment:{
        student_provisional_count:3, student_approved_count:0,
        quarters:[
          {quarter_start:'2026-10-01',period_start:'2026-10-05',period_end_exclusive:'2027-01-01',sales_amount:5208,threshold_amount:28696},
          {quarter_start:'2027-01-01',period_start:'2027-01-01',period_end_exclusive:'2027-04-01',sales_amount:67890,threshold_amount:30000},
        ],
      },
      current_evidence:dates.map((date,index) => ({
        id:`award-${index}`, student_name:`測試學員 ${index + 1}`, completed_on:date, status:'pending',
      })),
    },
  }));
  await page.goto('/account');
  await page.getByRole('tab', { name:'專業資格', exact:true }).click();
  const panel = page.getByRole('region', { name:'專業資格續約' });
  await expect(panel.getByText('採計期間　2026/10/01－2027/09/30')).toBeVisible();
  await expect(panel.getByText('0 位已核准', {exact:true})).toBeVisible();
  await expect(panel.getByText('待審核', {exact:true})).toHaveCount(3);
  for (const date of dates) await expect(panel.getByText(date.replaceAll('-', '/'), {exact:true})).toBeVisible();
  await panel.getByText('各段採購進度', {exact:true}).click();
  await expect(panel.getByText('2026/10/05－2026/12/31', {exact:true})).toBeVisible();
  await expect(panel.getByText('2027/01/01－2027/03/31', {exact:true})).toBeVisible();
  expect(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  await panel.screenshot({path:testInfo.outputPath('member-renewal-period.png')});
});

test('會員採購與續約進度共用日期段，歷史補登保留原季度', async ({ page }, testInfo) => {
  await page.route('https://**/*', route=>route.abort());
  const segment = {
    segment_number:4, segment_start:'2026-09-27',quarter_start:'2026-09-27',
    period_start:'2026-09-27',period_end_exclusive:'2026-12-29',
    sales_amount:5200,online_sales_amount:5200,offline_sales_amount:0,threshold_amount:30000,
    order_count:2,effective_days:93,
  };
  const period = {period_start:'2025-12-27',period_end_exclusive:'2026-12-29',manual_review:true};
  await mockEcladoApis(page, {
    authUser: {
      id:memberId,email:'dates@example.test',user_metadata:{ name:'日期測試師資' },
      app_metadata:{provider:'email'},aud:'authenticated',role:'authenticated',created_at:'2026-05-01',
    },
    profiles:[{id:memberId,name:'日期測試師資',role:'instructor'}],
    professionalSales:[{ member_id:memberId,memberships:[],quarters:[{
      membership_id:'historic',quarter_number:1,quarter_start:'2025-10-01',calendar_year:2025,calendar_quarter:4,
      period_start:'2025-12-15',period_end_exclusive:'2025-12-27',sales_amount:100000,offline_sales_amount:100000,
    }],renewal_purchase:{ ...period,role:'instructor',segments:[segment] } }],
  });
  await page.route('**/rest/v1/rpc/get_my_professional_renewal', route=>route.fulfill({
    json:{ current_year:2026,period,current_assessment:{annual_sales_amount:5200,annual_threshold:120000,quarters:[segment]},current_evidence:[] },
  }));
  await page.goto('/account');
  await page.getByRole('tab', { name:'專業資格', exact:true }).click();
  const purchase = page.getByRole('region',{name:'續約採購統計'});
  await expect(purchase.getByText(/2026\/09\/27－2026\/12\/28/)).toBeVisible();
  await expect(purchase.getByText('NT$ 5,200',{exact:true})).toBeVisible();
  await purchase.getByText('歷史採購與線下補登',{exact:true}).click();
  await expect(purchase.getByText(/2025 Q4/)).toBeVisible();
  await expect(purchase.getByText(/線下補登 NT\$ 100,000/)).toBeVisible();

  const renewal = page.getByRole('region',{name:'專業資格續約'});
  await renewal.getByText('各段採購進度',{exact:true}).click();
  await expect(renewal.getByText('2026/09/27－2026/12/28',{exact:true})).toBeVisible();
  await expect(renewal.getByText('門檻 NT$ 30,000',{exact:true})).toBeVisible();
  expect(await purchase.evaluate(element=>element.scrollWidth<=element.clientWidth+1)).toBe(true);
  await purchase.screenshot({path:testInfo.outputPath('purchase-date-segment.png')});
});
