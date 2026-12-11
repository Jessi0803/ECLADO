import { expect, test } from '@playwright/test';
import { mockEcladoApis, type MockAuthUser } from './support/eclado-mocks';

const FAKE_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function fakeAuthUser(role: 'pending' | 'consumer', email: string) {
  return {
    id: FAKE_USER_ID,
    email,
    user_metadata: { role },
    app_metadata: { provider: 'email' },
    aud: 'authenticated',
    role: 'authenticated',
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    confirmation_sent_at: '2026-01-01T00:00:00.000Z',
  };
}

function loggedInUser(email: string): MockAuthUser {
  return {
    id: FAKE_USER_ID,
    email,
    user_metadata: { name: '測試會員' },
    app_metadata: { provider: 'email' },
    aud: 'authenticated',
    role: 'authenticated',
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

function loggedInProfile(role: 'pending' | 'pro') {
  return {
    id: FAKE_USER_ID,
    email: `${role}@example.com`,
    name: role === 'pro' ? '已是美容師' : '審核中會員',
    phone: '0912345678',
    role,
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

function consumerProfile() {
  return {
    id: FAKE_USER_ID,
    email: 'consumer@example.com',
    name: '一般會員',
    phone: '0912345678',
    role: 'consumer',
    created_at: '2026-01-01T00:00:00.000Z',
  };
}

function signupRole(body: Record<string, unknown> | null) {
  const record = body as { data?: { role?: string }; options?: { data?: { role?: string } } } | null;
  return record?.data?.role || record?.options?.data?.role;
}

// ─── 美容師欄位顯示 / 隱藏 ───────────────────────────────────────────────────

test.describe('美容師欄位顯示', () => {
  test.beforeEach(async ({ page }) => {
    await mockEcladoApis(page);
  });

  test('未登入點擊美容師申請會導到登入頁並顯示提醒', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: '申請美容師會員' }).click();

    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByText('請先登入／註冊後再申請美容師會員。')).toBeVisible();
  });

  test('一般會員註冊表單不顯示美容師申請欄位', async ({ page }) => {
    await page.goto('/login');
    await page.getByRole('button', { name: '註冊' }).click();

    await expect(page.getByText('皮膚管理院 / 工作室名稱')).not.toBeVisible();
    await expect(page.getByText('IG 或 Facebook 帳號')).not.toBeVisible();
    await expect(page.getByText('美容相關證書')).not.toBeVisible();
  });

  test('登入一般會員後，美容師申請頁顯示申請欄位', async ({ page }) => {
    await mockEcladoApis(page, {
      authUser: loggedInUser('consumer@example.com'),
      profiles: [consumerProfile()],
    });

    await page.goto('/professional-apply');

    await expect(page.getByText('皮膚管理院 / 工作室名稱')).toBeVisible();
    await expect(page.getByText(/IG 或 Facebook/)).toBeVisible();
    await expect(page.getByText('美容相關證書')).toBeVisible();
  });
});

// ─── 一般會員不觸發申請 ────────────────────────────────────────────────────

test('一般會員註冊：signUp metadata 攜帶 role=consumer，不觸發 professional_applications POST', async ({ page }) => {
  let capturedSignupBody: Record<string, unknown> | null = null;
  let appInsertCalled = false;

  await mockEcladoApis(page);

  await page.route('**/*', async route => {
    if (!route.request().url().includes('/auth/v1/signup')) return route.fallback();
    capturedSignupBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(fakeAuthUser('consumer', 'consumer@example.com')),
    });
  });

  await page.route('**/rest/v1/professional_applications**', async route => {
    if (route.request().method() === 'POST') appInsertCalled = true;
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) });
  });

  await page.goto('/login');
  await page.getByRole('button', { name: '註冊' }).click();

  const inputs = page.locator('form input');
  await inputs.nth(0).fill('一般測試會員');
  await inputs.nth(1).fill('0987654321');
  await inputs.nth(2).fill('consumer@example.com');
  await inputs.nth(3).fill('testpass123');
  await inputs.nth(4).fill('testpass123');
  await page.getByRole('button', { name: '建立帳號' }).click();

  await expect(page.getByText(/會員已建立完成|驗證信已發送/)).toBeVisible();

  expect(signupRole(capturedSignupBody) || JSON.stringify(capturedSignupBody)).toContain('consumer');
  expect(appInsertCalled).toBe(false);
});

// ─── /professional-apply SPA 申請頁 ────────────────────────────────────────

test('美容師申請頁：送出後安全 RPC 帶正確資料並進入審核中', async ({ page }) => {
  let capturedApplicationBody: Record<string, unknown> | null = null;
  let capturedAdminNotice: Record<string, unknown> | null = null;

  await mockEcladoApis(page, {
    authUser: loggedInUser('consumer@example.com'),
    profiles: [consumerProfile()],
    onApplicationInsert: application => { capturedApplicationBody = application; },
    onApplicationAdminNotice: request => { capturedAdminNotice = request; },
  });

  await page.goto('/professional-apply');
  const closeProfessionalBanner = page.getByRole('button', { name: '×' });
  if (await closeProfessionalBanner.isVisible()) await closeProfessionalBanner.click();

  const inputs = page.locator('form input[type="text"]');
  await inputs.nth(0).fill('獨立申請工作室');          // 工作室名稱
  await inputs.nth(1).fill('申請聯絡人');              // 聯絡人姓名
  await page.locator('form input[type="tel"]').fill('0933333333');
  await inputs.nth(2).fill('台中市西區申請路2號');      // 地址
  await inputs.nth(3).fill('@apply_studio');           // IG
  await page.getByLabel(/公司抬頭/).fill('獨立申請有限公司');
  await page.getByLabel(/統一編號/).fill('12345678');
  await page.locator('form textarea').fill('美容師乙級證書');
  await page.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());

  await expect(page.getByRole('heading', { name: '申請審核中' })).toBeVisible();

  expect(capturedApplicationBody).not.toBeNull();
  const app = capturedApplicationBody as Record<string, unknown>;
  expect(app.studio_name).toBe('獨立申請工作室');
  expect(app.invoice_company_name).toBe('獨立申請有限公司');
  expect(app.invoice_tax_id).toBe('12345678');
  expect(app.status).toBe('pending');
  expect(app.source).toBe('standalone');
  expect(capturedAdminNotice).toEqual({ applicationId:app.id });
});

test('美容師申請發票資料可留白，填寫時需同時提供公司抬頭與八位統編', async ({ page }) => {
  let insertCount = 0;
  await mockEcladoApis(page, {
    authUser: loggedInUser('consumer@example.com'),
    profiles: [consumerProfile()],
    onApplicationInsert: () => { insertCount += 1; },
  });

  await page.goto('/professional-apply');
  const inputs = page.locator('form input[type="text"]');
  await inputs.nth(0).fill('統編驗證工作室');
  await inputs.nth(1).fill('統編驗證人');
  await page.locator('form input[type="tel"]').fill('0933333333');
  await inputs.nth(2).fill('台北市測試路1號');
  await inputs.nth(3).fill('@invoice_validation');
  await page.getByLabel(/公司抬頭/).fill('只有抬頭有限公司');
  await page.locator('form textarea').fill('美容丙級技術士證照');
  await page.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());

  await expect(page.getByText('公司抬頭與統一編號請一併填寫，統一編號需為 8 位數字。')).toBeVisible();
  expect(insertCount).toBe(0);
});

test('背景更新會員資料時保留美容師申請的選檔欄位', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: loggedInUser('consumer@example.com'),
    profiles: [consumerProfile()],
  });
  await page.goto('/professional-apply');
  const fileInput = page.locator('input[type="file"]');
  await expect(fileInput).toBeVisible();
  await fileInput.evaluate(input => input.setAttribute('data-picker-instance', 'original'));

  let releaseProfile!: () => void;
  const profileGate = new Promise<void>(resolve => { releaseProfile = resolve; });
  await page.route('**/rest/v1/profiles**', async route => {
    await profileGate;
    await route.fallback();
  });
  try {
    const refresh = page.waitForRequest('**/rest/v1/profiles**');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await refresh;
    await expect(fileInput).toHaveAttribute('data-picker-instance', 'original');
  } finally {
    releaseProfile();
  }
});

for (const method of ['Email', 'LINE']) {
  test(`登入狀態遺失後以 ${method} 登入可恢復美容師表單及照片`, async ({ page }) => {
    let application: Record<string, unknown> | null = null;
    const uploads: string[] = [];
    await mockEcladoApis(page, {
      signInUser: loggedInUser('consumer@example.com'),
      profiles: [consumerProfile()],
      onApplicationInsert: body => { application = body; },
      onProfessionalCertificateUpload: path => uploads.push(path),
    });
    async function signIn() {
      await page.locator('input[type="email"]').fill('consumer@example.com');
      await page.locator('input[type="password"]').fill('mock-password');
      await page.locator('form').getByRole('button', { name: '登入', exact: true }).click();
    }

    await page.goto('/login');
    await signIn();
    await expect(page.locator('nav').getByRole('button', { name: '會員專區' })).toBeVisible();
    await page.goto('/professional-apply');
    const fields = page.locator('form input[type="text"]');
    await fields.nth(0).fill('重新登入申請工作室');
    await fields.nth(1).fill('重新登入聯絡人');
    await page.locator('form input[type="tel"]').fill('0933333333');
    await fields.nth(2).fill('台北市測試路 1 號');
    await fields.nth(3).fill('@resume_application');
    await page.locator('form textarea').fill('重新登入證書');
    await page.locator('input[type="file"]').setInputFiles({
      name: 'resume-certificate.png', mimeType: 'image/png',
      buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+AvzvAAAAAElFTkSuQmCC', 'base64'),
    });
    await expect(page.getByRole('img', { name: '待上傳證照圖片 1' })).toBeVisible();

    await page.evaluate(trigger => {
      for (const key of Object.keys(localStorage).filter(key => /^sb-.*-auth-token$/.test(key))) {
        localStorage.removeItem(key);
      }
      if (trigger === 'LINE') window.dispatchEvent(new Event('focus'));
    }, method);
    if (method === 'Email') await page.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
    await expect(page).toHaveURL(/\/login$/);
    const notice = page.getByRole('status').filter({ hasText: '登入狀態已失效，請重新登入。已保留您填寫的資料和照片。' });
    await expect(notice).toBeVisible();
    expect(await notice.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(application).toBeNull();
    expect(uploads).toHaveLength(0);

    if (method === 'LINE') {
      await page.evaluate(() => sessionStorage.setItem('eclado_line_login_pending', '1'));
      await page.goto('/line-callback#access_token=mock-access-token&refresh_token=mock-refresh-token&expires_in=3600&token_type=bearer&type=magiclink');
    } else {
      await signIn();
    }
    await expect(page).toHaveURL(/\/professional-apply$/);
    await expect(fields.nth(0)).toHaveValue('重新登入申請工作室');
    await expect(page.locator('form textarea')).toHaveValue('重新登入證書');
    await expect(page.getByRole('img', { name: '待上傳證照圖片 1' })).toBeVisible();
    await expect(page.getByText('resume-certificate.png')).toBeVisible();
    let userChecks = 0;
    await page.route('**/auth/v1/user', async route => {
      userChecks += 1;
      if (userChecks === 1) return route.fulfill({ status: 503, json: { message: 'Temporarily unavailable' } });
      await route.fallback();
    });
    await page.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
    await expect(page.getByRole('heading', { name: '申請審核中' })).toBeVisible();
    expect(userChecks).toBe(2);
    expect(application).toMatchObject({ studio_name: '重新登入申請工作室', certificate: '重新登入證書' });
    expect(uploads).toHaveLength(1);
  });
}

test('登入檢查網路失敗會重試並保留申請表單及同一個選檔欄位', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: loggedInUser('consumer@example.com'),
    profiles: [consumerProfile()],
  });
  await page.goto('/professional-apply');
  const field = page.locator('form input[type="text"]').first();
  await field.fill('網路中斷前編輯的工作室');
  const fileInput = page.locator('input[type="file"]');
  await fileInput.evaluate(input => input.setAttribute('data-picker-instance', 'original'));

  await page.evaluate(() => {
    const auth = (window as any).supabase.auth;
    const readSession = auth.getSession.bind(auth);
    (window as any).__sessionCheckAttempts = 0;
    (window as any).__sessionOutage = true;
    auth.getSession = () => {
      if ((window as any).__sessionOutage) {
        (window as any).__sessionCheckAttempts += 1;
        return Promise.reject(new TypeError('Failed to fetch'));
      }
      return readSession();
    };
    window.dispatchEvent(new Event('focus'));
  });
  await expect.poll(() => page.evaluate(() => (window as any).__sessionCheckAttempts)).toBeGreaterThanOrEqual(2);
  await expect(page).toHaveURL(/\/professional-apply$/);
  await expect(field).toHaveValue('網路中斷前編輯的工作室');
  await expect(fileInput).toHaveAttribute('data-picker-instance', 'original');

  const profile = page.waitForResponse('**/rest/v1/profiles**');
  await page.evaluate(() => {
    (window as any).__sessionOutage = false;
    window.dispatchEvent(new Event('online'));
  });
  expect((await profile).ok()).toBe(true);
  await expect(page.locator('nav').getByRole('button', { name: '會員專區' })).toBeVisible();
  await expect(fileInput).toHaveAttribute('data-picker-instance', 'original');
});

test('重新登入其他帳號不會載入上一個會員的美容師申請草稿', async ({ page }) => {
  const otherUser = { ...loggedInUser('other@example.com'), id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' };
  await mockEcladoApis(page, {
    authUser: loggedInUser('consumer@example.com'),
    signInUser: otherUser,
    profiles: [consumerProfile(), { ...consumerProfile(), id: otherUser.id, name: '另一位會員' }],
  });
  await page.goto('/professional-apply');
  const studio = page.locator('form input[type="text"]').first();
  await studio.fill('上一個會員的工作室');
  await page.evaluate(() => {
    for (const key of Object.keys(localStorage).filter(key => /^sb-.*-auth-token$/.test(key))) {
      localStorage.removeItem(key);
    }
    window.dispatchEvent(new Event('focus'));
  });
  await expect(page).toHaveURL(/\/login$/);
  await page.locator('input[type="email"]').fill(otherUser.email);
  await page.locator('input[type="password"]').fill('mock-password');
  await page.locator('form').getByRole('button', { name: '登入', exact: true }).click();
  await expect(page).toHaveURL(/\/professional-apply$/);
  await expect(studio).toHaveValue('');
  await expect(page.locator('form input[type="text"]').nth(1)).toHaveValue('另一位會員');
});

for (const fallback of [false, true]) {
test(`美容師申請可選填上傳最多三張私人證照圖片${fallback ? '（JPEG 備援）' : ''}`, async ({ page }) => {
  if (fallback) await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) {
      if (type === 'image/webp') return callback(null);
      return original.call(this, callback, type, quality);
    };
  });
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+AvzvAAAAAElFTkSuQmCC', 'base64');
  const uploadedPaths: string[] = [];
  let capturedApplication: Record<string, unknown> | null = null;
  await mockEcladoApis(page, {
    authUser: loggedInUser('consumer@example.com'),
    profiles: [consumerProfile()],
    onProfessionalCertificateUpload: path => uploadedPaths.push(path),
    onApplicationInsert: application => { capturedApplication = application; },
  });

  await page.goto('/professional-apply');
  const inputs = page.locator('form input[type="text"]');
  await inputs.nth(0).fill('證照測試工作室');
  await inputs.nth(1).fill('證照測試人');
  await page.locator('form input[type="tel"]').fill('0933333333');
  await inputs.nth(2).fill('台北市測試路1號');
  await inputs.nth(3).fill('@certificate_test');
  await page.locator('form textarea').fill('美容丙級技術士證照');
  const fileInput = page.locator('input[type="file"]');
  await fileInput.setInputFiles({ name:'certificate-front.png', mimeType:'image/png', buffer:tinyPng });
  await expect(page.getByRole('img', { name:'待上傳證照圖片 1' })).toBeVisible();
  await fileInput.setInputFiles({ name:'certificate-back.png', mimeType:'image/png', buffer:tinyPng });
  await expect(page.getByText('certificate-front.png')).toBeVisible();
  await expect(page.getByText('certificate-back.png')).toBeVisible();
  await expect(page.getByRole('img', { name:'待上傳證照圖片 2' })).toBeVisible();

  await page.locator('form').evaluate((form: HTMLFormElement) => form.requestSubmit());
  await expect(page.getByRole('heading', { name:'申請審核中' })).toBeVisible();

  expect(uploadedPaths).toHaveLength(2);
  const application = capturedApplication as Record<string, unknown>;
  const certificates = application.professional_application_certificates as Record<string, unknown>[];
  expect(certificates).toHaveLength(2);
  expect(uploadedPaths.every(path => path.startsWith(`${FAKE_USER_ID}/${application.id}/`))).toBe(true);
  expect(uploadedPaths.every(path => path.endsWith(fallback ? '.jpg' : '.webp'))).toBe(true);
  expect(certificates.every(certificate => certificate.mime_type === (fallback ? 'image/jpeg' : 'image/webp'))).toBe(true);
});
}

test('審核中會員不能再次送出美容師申請', async ({ page }) => {
  let appInsertCalled = false;
  await mockEcladoApis(page, {
    authUser: loggedInUser('pending@example.com'),
    profiles: [loggedInProfile('pending')],
    onApplicationInsert: () => { appInsertCalled = true; },
  });

  await page.goto('/professional-apply');
  await expect(page.getByRole('heading', { name: '申請審核中', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '送出申請' })).toHaveCount(0);
  await page.getByRole('button', { name: '前往會員專區', exact: true }).click();

  await expect(page.getByRole('heading', { name: '會員專區' })).toBeVisible();
  await expect(page.getByText('審核中', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '送出申請' })).toHaveCount(0);
  expect(appInsertCalled).toBe(false);
});

test('已是美容師會員不能再次送出美容師申請', async ({ page }) => {
  let appInsertCalled = false;
  await mockEcladoApis(page, {
    authUser: loggedInUser('pro@example.com'),
    profiles: [loggedInProfile('pro')],
    onApplicationInsert: () => { appInsertCalled = true; },
  });

  await page.goto('/professional-apply');
  await expect(page.getByRole('heading', { name: '您已是專業會員', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '送出申請' })).toHaveCount(0);
  await page.getByRole('button', { name: '前往會員專區', exact: true }).click();

  await expect(page.getByRole('heading', { name: '會員專區' })).toBeVisible();
  await expect(page.getByText('會員類型')).toBeVisible();
  await expect(page.getByText('美容師', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '送出申請' })).toHaveCount(0);
  expect(appInsertCalled).toBe(false);
});

test('DB 已有 pending 申請的 consumer 會員不能再次送出（DB 層防重複）', async ({ page }) => {
  let appInsertCalled = false;

  await mockEcladoApis(page, {
    authUser: loggedInUser('consumer@example.com'),
    profiles: [consumerProfile()],
    applications: [{
      id: 'existing-app-id',
      user_id: FAKE_USER_ID,
      status: 'pending',
      created_at: '2026-07-01T00:00:00.000Z',
    }],
    onApplicationInsert: () => { appInsertCalled = true; },
  });

  await page.goto('/professional-apply');
  await expect(page.getByRole('heading', { name: '申請審核中', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '送出申請' })).toHaveCount(0);
  await page.getByRole('button', { name: '前往會員專區', exact: true }).click();

  await expect(page.getByRole('heading', { name: '會員專區' })).toBeVisible();
  await expect(page.getByText('美容師申請審核中')).toBeVisible();
  await expect(page.getByRole('button', { name: '送出申請' })).toHaveCount(0);
  expect(appInsertCalled).toBe(false);
});

test('會員可以在會員資料編輯自己的姓名', async ({ page }) => {
  const profileUpdates: Record<string, unknown>[] = [];
  await mockEcladoApis(page, {
    authUser: loggedInUser('pro@example.com'),
    profiles: [loggedInProfile('pro')],
    onProfileUpdate: body => profileUpdates.push(body),
  });

  await page.goto('/account');
  const memberInfo = page.getByRole('complementary').filter({ hasText: '會員資料' });
  await expect(memberInfo.getByText('已是美容師', { exact: true })).toBeVisible();

  await memberInfo.getByRole('button', { name: '編輯', exact: true }).click();
  const input = page.getByLabel('編輯姓名');
  await input.fill('   ');
  await page.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('請輸入姓名');
  expect(profileUpdates).toHaveLength(0);

  await input.fill('  王小美  ');
  await page.getByRole('button', { name: '儲存', exact: true }).click();
  await expect(page.getByLabel('編輯姓名')).toHaveCount(0);
  await expect(memberInfo.getByText('王小美', { exact: true })).toBeVisible();
  await expect(memberInfo.getByText('已是美容師', { exact: true })).toHaveCount(0);
  expect(profileUpdates).toEqual([{ name: '王小美' }]);
});

test('專業會員只能查看美容院資料並可編輯預設發票資料', async ({ page }) => {
  const profileUpdates: Record<string, unknown>[] = [];
  await mockEcladoApis(page, {
    authUser: loggedInUser('pro@example.com'),
    profiles: [{
      ...loggedInProfile('pro'),
      studio_name: '舊美容院',
      studio_contact_name: '舊聯絡人',
      studio_phone: '0911000000',
      studio_address: '舊地址',
      default_invoice_company_name: '舊公司',
      default_invoice_tax_id: '12345678',
    }],
    onProfileUpdate: body => profileUpdates.push(body),
  });

  await page.goto('/account');
  const memberInfo = page.getByRole('complementary').filter({ hasText: '會員資料' });
  await expect(memberInfo.getByText('舊美容院', { exact: true })).toBeVisible();
  await expect(memberInfo.getByLabel('美容院名稱')).toHaveCount(0);
  await expect(memberInfo.getByLabel('聯絡人')).toHaveCount(0);
  await memberInfo.getByRole('button', { name: '編輯發票預設資料' }).click();
  await memberInfo.getByLabel('公司抬頭').fill('小美美容有限公司');
  await memberInfo.getByLabel('統一編號').fill('1234');
  await memberInfo.getByRole('button', { name: '儲存', exact:true }).click();
  await expect(memberInfo.getByRole('alert')).toHaveText('統一編號請輸入 8 位數字');
  expect(profileUpdates).toHaveLength(0);

  await memberInfo.getByLabel('統一編號').fill('87654321');
  await memberInfo.getByRole('button', { name: '儲存', exact:true }).click();
  await expect(memberInfo.getByText('小美美容有限公司', { exact:true })).toBeVisible();
  expect(profileUpdates).toEqual([{
    default_invoice_company_name: '小美美容有限公司',
    default_invoice_tax_id: '87654321',
  }]);
});

test('一般會員不顯示美容院與發票預設資料', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: loggedInUser('consumer@example.com'),
    profiles: [{
      ...consumerProfile(),
      studio_name: '不應顯示的美容院',
      studio_contact_name: '不應顯示的聯絡人',
    }],
  });

  await page.goto('/account');
  const memberInfo = page.getByRole('complementary').filter({ hasText: '會員資料' });
  await expect(memberInfo.getByText('美容院資料', { exact:true })).toHaveCount(0);
  await expect(memberInfo.getByText('不應顯示的美容院', { exact:true })).toHaveCount(0);
  await expect(memberInfo.getByText('發票預設資料', { exact:true })).toHaveCount(0);
  await expect(memberInfo.getByRole('button', { name:'編輯發票預設資料' })).toHaveCount(0);
});
