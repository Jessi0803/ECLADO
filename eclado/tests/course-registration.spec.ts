import { expect, test, type Page } from '@playwright/test';
import { mockEcladoApis } from './support/eclado-mocks';

const courseId = 'c0ea0000-0000-4000-8000-000000000001';
const orderId = 'c0ea0000-0000-4000-8000-000000000002';
const course = {
  id: courseId, name: '專業護膚課程', description: '護膚實作', price_twd: 1200,
  starts_at: '2035-11-11T02:00:00Z', ends_at: '2035-11-11T04:00:00Z', shopping_credit_expires_on: '2036-04-30',
};

async function mockMember(page: Page, role: string, fromCourse = false, viaDetail = false) {
  const user = {
    id: 'course-test-member', email: 'courses@example.test', user_metadata: { name: '會員甲' },
    app_metadata: { provider: 'email' }, aud: 'authenticated', role: 'authenticated',
    created_at: '2026-05-01T00:00:00.000Z',
  };
  await page.route('https://**/*', route => route.abort());
  await mockEcladoApis(page, {
    signInUser: user,
    profiles: [{ id: user.id, name: '會員甲', role }],
    adminAccess: role === 'staff',
    backofficeAccess: { role: 'admin', permissions: ['orders.read', 'courses.manage', 'notifications.send'] },
  });
  await page.route('**/rest/v1/rpc/get_published_courses', route => route.fulfill({ json: [course] }));
  if (viaDetail) await page.route('**/rest/v1/rpc/get_my_course_orders', route => route.fulfill({ json: { orders: [] } }));
  await page.goto(fromCourse ? `/courses/${courseId}${viaDetail ? '' : '/register'}` : role === 'staff' ? '/admin' : '/login');
  if (viaDetail) await page.getByRole('link', { name: '立即報名', exact: true }).click();
  if (fromCourse) {
    await expect(page).toHaveURL(`/login?next=${encodeURIComponent(`/courses/${courseId}/register`)}`);
    await expect(page.getByText('再回到本頁報名或查詢付款。')).toHaveCount(0);
  }
  await page.locator('input[type="email"]').fill(user.email);
  await page.locator('input[type="password"]').fill('local-test-password');
  await page.getByRole('button', { name: role === 'staff' ? '進入後台' : '登入', exact: true }).last().click();
  if (role !== 'staff') await expect(page).not.toHaveURL(/\/login/);
}

test('訪客從立即報名直接登入，帳密登入後返回同一堂課程', async ({ page }) => {
  await mockMember(page, 'pro', true, true);
  await expect(page).toHaveURL(`/courses/${courseId}/register`);
  await expect(page.getByText('美容師本人付費報名', { exact: true })).toBeVisible();
  await expect(page).toHaveTitle('專業護膚課程｜課程報名 | ECLADO');
  await expect(page.locator('meta[property="og:url"]')).toHaveAttribute('content', `https://ecladotaiwan.com/courses/${courseId}/register`);
  await expect(page.getByText(/課程購物金可用至 2036\/4\/30 當天/)).toBeVisible();
});

test('課程代稱網址、識別碼轉向與登入返回仍以正確識別碼報名', async ({ page }) => {
  await mockMember(page, 'pro');
  const slug='2035-gold-care';
  await page.route('**/rest/v1/rpc/resolve_course_slug', route => {
    expect(route.request().postDataJSON()).toEqual({p_slug:slug});
    return route.fulfill({json:courseId});
  });
  await page.route('**/rest/v1/rpc/get_published_courses', route => route.fulfill({json:[{...course,slug}]}));
  await page.route('**/rest/v1/rpc/get_my_course_orders', route => {
    const key=route.request().postDataJSON().p_course_id;
    if(key)expect(key).toBe(courseId);
    return route.fulfill({json:{orders:[],courses:[]}});
  });
  await page.goto('/courses');
  await expect(page).toHaveTitle('專業教育 | ECLADO');
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', 'https://ecladotaiwan.com/assets/images/faculty/education-hero.webp');
  await expect(page.getByRole('link',{name:/專業護膚課程/})).toHaveAttribute('href','/courses/'+slug);
  await page.getByRole('link',{name:/專業護膚課程/}).click();
  await expect(page).toHaveURL('/courses/'+slug);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href','https://ecladotaiwan.com/courses/'+slug);
  await page.goto('/courses/'+courseId);
  await expect(page).toHaveURL('/courses/'+slug);
  await page.getByRole('link',{name:'立即報名',exact:true}).click();
  await expect(page).toHaveURL('/courses/'+courseId+'/register');
  await expect(page.getByText('美容師本人付費報名',{exact:true})).toBeVisible();
  await page.goto('/courses/'+slug+'/register');
  await expect(page.getByText('美容師本人付費報名',{exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
});

for (const scenario of ['consumer', 'pending', 'consumer-pending', 'status-error'] as const) {
  test(`課程報名資格提示與申請入口 ${scenario}`, async ({ page }) => {
    const role = ['consumer-pending', 'status-error'].includes(scenario) ? 'consumer' : scenario;
    await mockMember(page, role);
    await page.route('**/rest/v1/rpc/get_my_course_orders', route => route.fulfill({ json: { orders: [] } }));
    let failed = scenario === 'status-error';
    await page.route('**/rest/v1/professional_applications**', route => route.fulfill(
      failed ? { status: 403, json: { message: 'Unable to check application status' } }
        : { json: scenario === 'consumer-pending' ? { status: 'pending' } : null },
    ));
    await page.goto(`/courses/${courseId}/register`);
    const notice = page.getByRole('region', { name: '報名資格說明' });
    await expect(notice.getByText('本課程開放美容師、師資及經銷商會員報名。')).toBeVisible();
    const apply = notice.getByRole('link', { name: '申請美容師資格 →' });
    if (scenario === 'consumer') {
      await expect(apply).toHaveAttribute('href', '/professional-apply');
      await apply.click();
      await expect(page).toHaveURL('/professional-apply');
      await expect(page.getByRole('heading', { name: '申請成為專業會員' })).toBeVisible();
    } else if (scenario.includes('pending')) {
      await expect(notice).toContainText('您的美容師資格申請正在審核中');
      await expect(apply).toHaveCount(0);
      await expect(notice.getByRole('link', { name: '查看申請狀態 →' })).toHaveAttribute('href', '/account');
    } else {
      await expect(notice.getByRole('alert')).toContainText('暫時無法確認申請狀態');
      await expect(apply).toHaveCount(0);
      failed = false;
      await notice.getByRole('button', { name: '重新確認' }).click();
      await expect(apply).toBeVisible();
    }
  });
}

test('經銷商本人免費及手填多人代報付款，表單只提供手填姓名', async ({ page }) => {
  await mockMember(page, 'distributor');
  let studentRequests = 0;
  await page.route('**/rest/v1/rpc/get_my_course_students', route => {
    studentRequests += 1;
    return route.fulfill({ json: [{ binding_id: 'student-binding', student_name: '綁定學生' }] });
  });
  await page.route('**/rest/v1/rpc/get_my_course_orders', route => route.fulfill({ json: { orders: [] } }));
  await page.route('**/rest/v1/rpc/create_course_registration', route => {
    expect(route.request().postDataJSON()).toMatchObject({
      p_self: true, p_course_id: courseId, p_expected_price: 1200,
      p_participants: [{ full_name: '王小美' }, { full_name: '陳同學' }],
    });
    return route.fulfill({ json: {
      id: orderId, course_id: courseId, course_name: course.name, payer_role: 'distributor',
      status: 'pending', total_twd: 2400, payment_due_at: '2035-11-11T01:30:00Z',
      registrations: [
        { id: 'self', name: '會員甲', kind: 'instructor_self', status: 'active' },
        { id: 'guest1', name: '王小美', kind: 'delegated', status: 'pending' },
        { id: 'guest2', name: '陳同學', kind: 'delegated', status: 'pending' },
      ],
    } });
  });
  await page.route('**/api/courses/payment/start', route => {
    expect(route.request().postDataJSON()).toEqual({ orderId, paymentMethod: 'atm' });
    return route.fulfill({ json: {
      paymentMethod: 'atm', atmAccount: '12345678901234', atmDueAt: '2035-11-11T01:30:00Z',
    } });
  });
  await page.goto(`/courses/${courseId}/register`);
  await page.getByLabel('我本人也要報名（免費）').check();
  const form = page.locator('form');
  await expect(form.getByRole('button', { name: '確認報名' })).toBeEnabled();
  for (const [index, name] of ['王小美', '陳同學'].entries()) {
    await form.getByRole('button', { name: '新增參加者' }).click();
    await form.getByRole('group', { name: `參加者 ${index + 1}` }).getByLabel('上課姓名').fill(name);
  }
  await expect(form.getByText('從我的學生名單選擇')).toHaveCount(0);
  await expect(form.getByText('使用師資權益，免費報名')).toHaveCount(0);
  await expect(form.getByText(/預計回饋 NT\$ 2,400 購物金/)).toBeVisible();
  await expect(form.locator('strong')).toHaveText('NT$ 2,400');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(form.getByLabel('上課姓名').last()).toHaveValue('陳同學');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await form.getByRole('button', { name: /虛擬帳號匯款/ }).click();
  await form.getByRole('button', { name: '取得虛擬帳號', exact: true }).click();
  const order = page.getByRole('article', { name: '接續付款' });
  await expect(order.getByText(/您的免費名額已成立/)).toBeVisible();
  await expect(order.getByText('會員甲 · 已報名（經銷商本人免費報名）')).toBeVisible();
  await expect(order.getByText('12345678901234')).toBeVisible();
  expect(studentRequests).toBe(0);
});

for (const scenario of ['instructor', 'pro'] as const) {
  test(`${scenario} 課程報名、付款返回及狀態查詢`, async ({ page }) => {
    await mockMember(page, scenario, true);
    await expect(page).toHaveURL(`/courses/${courseId}/register`);
    const instructor = scenario === 'instructor';
    const due = '2035-11-11T01:50:00Z';
    const amount = instructor ? 2400 : 1200;
    const order = { id: orderId, course_id: courseId, course_name: course.name, total_twd: amount,
      status: 'pending', payment_due_at: due, registrations: [
        { id: 'self', name: '會員甲', kind: instructor ? 'instructor_self' : 'pro_self', status: instructor ? 'active' : 'pending' },
        ...(instructor ? [
          { id: 'student', name: '學生乙', kind: 'delegated', status: 'pending' },
          { id: 'guest', name: '王小美', kind: 'delegated', status: 'pending' },
        ] : []),
      ],
    };
    let created = false;
    let paid = false;
    let paymentStarts = 0;
    await page.route('**/rest/v1/rpc/get_my_course_students', route => route.fulfill({
      json: [{ binding_id: 'known-binding', student_name: '學生乙' }],
    }));
    await page.route('**/rest/v1/rpc/get_my_course_orders', route => route.fulfill({
      json: { orders: created ? [order] : [], zoom_url: paid ? 'https://zoom.us/j/123' : null },
    }));
    await page.route('**/rest/v1/rpc/create_course_registration', route => {
      const args = route.request().postDataJSON();
      expect(args).toMatchObject({ p_course_id: courseId, p_self: true, p_expected_price: 1200,
        p_participants: instructor ? [{ binding_id: 'known-binding' }, { full_name: '王小美' }] : [],
      });
      expect(args.p_request_id).toMatch(/^[0-9a-f-]{36}$/);
      created = true;
      return route.fulfill({ json: order });
    });
    await page.route('**/api/courses/payment/start', route => {
      expect(route.request().postDataJSON()).toEqual({ orderId, paymentMethod: instructor ? 'apple' : 'card' });
      expect(route.request().headers().authorization).toMatch(/^Bearer /);
      expect(created).toBe(true);
      paymentStarts += 1;
      if (instructor && paymentStarts === 1) {
        return route.fulfill({ status: 503, json: { error: '暫時無法啟動付款' } });
      }
      return route.fulfill({ json: { paymentLink: 'https://course-bank.example.test/pay' } });
    });
    await page.route('https://course-bank.example.test/pay', route => route.fulfill({ body: '本機模擬銀行付款頁' }));
    await page.route('**/api/courses/payment/status', route => {
      expect(route.request().postDataJSON()).toEqual({ orderId });
      paid = true;
      order.status = 'paid';
      order.registrations.forEach(reg => { reg.status = 'active'; });
      return route.fulfill({ json: { order } });
    });

    await page.reload();
    if (instructor) {
      await page.getByLabel('我本人也要報名（免費）').check();
      await expect(page.getByText(/預計回饋 NT\$ 0 購物金/)).toBeVisible();
      await page.getByRole('button', { name: '新增參加者' }).click();
      const first = page.getByRole('group', { name: '參加者 1' });
      await first.getByRole('radio', { name: '從我的學生名單選擇', exact: true }).check();
      await first.getByLabel('學生姓名', { exact: true }).selectOption('known-binding');
      await page.getByRole('button', { name: '新增參加者' }).click();
      const second = page.getByRole('group', { name: '參加者 2' });
      await second.getByLabel('上課姓名', { exact: true }).fill('王小美');
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));
      await expect(second.getByLabel('上課姓名', { exact: true })).toHaveValue('王小美');
    }
    await expect(page.locator('form strong')).toHaveText(instructor ? 'NT$ 2,400' : 'NT$ 1,200');
    if (instructor) await expect(page.getByText(/預計回饋 NT\$ 2,400 購物金/)).toBeVisible();
    const paymentMethods = page.locator('form').getByRole('group', { name: '付款方式' });
    await expect(paymentMethods.locator('.payment-method-name')).toHaveText(['虛擬帳號匯款', '信用卡', 'Apple Pay', 'Google Pay']);
    if (instructor) await paymentMethods.getByRole('button', { name: /Apple Pay/ }).click();
    await page.getByRole('button', { name: '前往付款', exact: true }).click();
    if (instructor) {
      const paymentArea = page.getByRole('article', { name: '接續付款' });
      await expect(paymentArea).toBeFocused();
      await expect(paymentArea.getByText('會員甲 · 已報名')).toBeVisible();
      await expect(paymentArea.getByText('王小美 · 已報名')).toBeVisible();
      await expect(paymentArea.getByRole('status')).toContainText('暫時無法啟動付款');
      await expect(paymentArea.getByRole('button', { name: /^Apple Pay/ })).toHaveAttribute('aria-pressed', 'true');
      await paymentArea.getByRole('button', { name: '繼續Apple Pay付款' }).click();
    }
    await expect(page).toHaveURL('https://course-bank.example.test/pay');
    await page.goBack();
    await expect(page.getByText(instructor ? '王小美 · 已報名' : '會員甲 · 已報名')).toBeVisible();
    await page.getByRole('button', { name: '查詢付款狀態' }).click();
    await expect(page.getByRole('link', { name: '開啟 Zoom 會議' })).toBeVisible();
    await page.evaluate(() => {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: { writeText: async (value: string) => sessionStorage.setItem('copiedMeetingLink', value) },
      });
    });
    await page.getByRole('button', { name: '複製會議連結' }).click();
    await expect(page.getByText('會議連結已複製。')).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem('copiedMeetingLink'))).toBe('https://zoom.us/j/123');

    if (instructor) await expect(page.getByText('王小美 · 已報名')).toBeVisible();
    await page.route('**/rest/v1/rpc/get_my_course_orders', route => route.fulfill({
      json: { orders: [order], zoom_url: 'https://zoom.us/j/123', ends_at: '2020-01-01T00:00:00Z' },
    }));
    await page.reload();
    await expect(page.getByRole('region', { name: '我的課程報名' })).toBeVisible();
    await expect(page.getByRole('link', { name: '開啟 Zoom 會議' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '複製會議連結' })).toHaveCount(0);
  });
}

test('後台取消一人、保留同單其他報名並可記錄人工處理', async ({ page }) => {
  await mockMember(page, 'staff');
  const registrations = ['王小美', '學生乙'].map((name, i) => ({
    id: String(i), name, kind: 'delegated', status: 'active', payer_name: '師資甲',
    order_id: orderId, order_total_twd: 2400, payment_status: 'paid',
  }));
  const cases: { id: string; order_id: string; registration_id: string; kind: string; reason: string;
    resolved_at?: string; resolution?: string }[] = [];
  await page.route('**/rest/v1/rpc/get_admin_courses', route => route.fulfill({ json: [{
    ...course, published: true, version: 1,
    registration_count: registrations.filter(item => item.status === 'active').length, pending_payment_count: 0,
  }] }));
  await page.route('**/rest/v1/rpc/get_admin_course_roster', route => route.fulfill({ json: { registrations, cases } }));
  await page.route('**/rest/v1/rpc/get_admin_course_income', route => route.fulfill({ json: { paid_orders: 1, paid_twd: 2400, review_twd: 0, refund_twd: 0, net_twd: 2400 } }));
  await page.route('**/rest/v1/rpc/cancel_course_registration', route => {
    expect(route.request().postDataJSON()).toEqual({ p_registration_id: '0', p_reason: '參加者臨時無法出席' });
    registrations[0].status = 'cancelled';
    cases.push({ id: 'refund-case', order_id: orderId, registration_id: '0', kind: 'cancelled_paid_registration', reason: '參加者臨時無法出席' });
    return route.fulfill({ json: null });
  });
  await page.route('**/rest/v1/rpc/resolve_course_manual_case', route => {
    expect(route.request().postDataJSON()).toEqual({ p_case_id: 'refund-case', p_resolution: '已人工聯繫並記錄' });
    Object.assign(cases[0], { resolved_at: '2035-11-10', resolution: '已人工聯繫並記錄' });
    return route.fulfill({ json: null });
  });

  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name: '開啟選單' }).click();
  await page.locator('.app-sidebar button:not(.sidebar-star)').filter({ hasText: /^課程管理$/ }).click();
  await page.getByRole('button', { name: '查看 專業護膚課程 報名名單' }).click();
  await expect(page.getByText('已報名 2 人')).toBeVisible();
  const cancel = page.getByRole('row', { name: /王小美/ }).getByRole('button', { name: '取消報名', exact: true });
  await cancel.click();
  const dialog = page.getByRole('dialog', { name: '取消報名' });
  await expect(dialog.getByText('王小美', { exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: '保留報名' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('已報名 2 人')).toBeVisible();
  await cancel.click();
  await dialog.getByLabel('取消原因').fill('參加者臨時無法出席');
  await dialog.getByRole('button', { name: '確認取消報名' }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.getByText('已報名 1 人')).toBeVisible();
  await expect(page.getByRole('row', { name: /學生乙/ })).toContainText('已報名');
  await expect(page.getByRole('row', { name: /王小美/ })).toContainText('已付款');
  await page.getByRole('button', { name: '記錄處理結果' }).click();
  await page.getByLabel('處理結果').fill('已人工聯繫並記錄');
  await page.getByRole('button', { name: '儲存處理紀錄' }).click();
  await expect(page.getByText('已結案 · 已人工聯繫並記錄')).toBeVisible();
  await page.getByRole('button', { name: /返回課程列表/ }).click();
  await expect(page.getByRole('button', { name: '查看 專業護膚課程 報名人數 1 人' })).toBeVisible();
});

test('課程後台可選取有效報名發送通知、查看結果及收入摘要', async ({ page }) => {
  await mockMember(page, 'staff');
  const registrations = ['王小美', '學生乙', '取消的人'].map((name, index) => ({
    id: String(index), name, kind: 'delegated', status: index === 2 ? 'cancelled' : 'active', payer_name: '師資甲',
    order_id: orderId, order_total_twd: 3600, payment_status: 'paid',
  }));
  registrations.push({
    id: '3', name: '尚未付款學員', kind: 'pro_self', status: 'pending', payer_name: '尚未付款學員',
    order_id: 'c0ea0000-0000-4000-8000-000000000003', order_total_twd: 1200, payment_status: 'pending',
  });
  let state = '';
  await page.route('**/rest/v1/rpc/get_admin_courses', route => route.fulfill({ json: [{
    ...course, published: true, version: 1, registration_count: 3, pending_payment_count: 1,
  }] }));
  await page.route('**/rest/v1/rpc/get_admin_course_roster', route => route.fulfill({ json: { registrations, cases: [] } }));
  await page.route('**/rest/v1/rpc/queue_manual_course_notification', route => {
    expect(route.request().postDataJSON()).toMatchObject({
      p_course_id: courseId, p_registration_ids: ['0', '1'], p_message: '請提早登入', p_full_message: true,
    });
    state = 'pending';
    return route.fulfill({ json: 1 });
  });
  await page.route('**/rest/v1/rpc/get_admin_course_notifications', route => route.fulfill({
    json: state ? [{ id: 'notice1', kind: 'manual', status: state, payer_name: '師資甲', channel: 'line',
      created_at: course.starts_at }] : [],
  }));
  await page.route('**/rest/v1/rpc/get_admin_course_income', route => route.fulfill({
    json: { paid_orders: 1, paid_twd: 3600, review_twd: 1200, refund_twd: 1000, net_twd: 3800 },
  }));

  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name: '開啟選單' }).click();
  await page.locator('.app-sidebar button:not(.sidebar-star)').filter({ hasText: /^課程管理$/ }).click();
  const courseList = page.locator('.admin-course-table');
  const enrolled = courseList.getByRole('button', { name: '查看 專業護膚課程 報名人數 3 人' });
  const unpaid = courseList.getByRole('button', { name: '查看 專業護膚課程 待付款人數 1 人' });
  await expect(enrolled).toHaveText('3 人 ›');
  await expect(unpaid).toHaveText('1 人 ›');
  await expect(courseList.locator('thead')).toContainText('報名人數');
  await expect(courseList.locator('thead')).toContainText('待付款人數');
  await expect(courseList.locator('thead')).not.toContainText(/待人工處理|通知異常/);
  const registeredCell = await courseList.locator('td[data-label="報名人數"]').boundingBox();
  const unpaidCell = await courseList.locator('td[data-label="待付款人數"]').boundingBox();
  expect(registeredCell?.y).toBe(unpaidCell?.y);
  expect(registeredCell!.x).toBeLessThan(unpaidCell!.x);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await unpaid.click();
  const paymentFilter = page.getByLabel('付款狀態篩選');
  await expect(paymentFilter).toHaveValue('unpaid');
  await expect(page.getByRole('row', { name: /尚未付款學員/ })).toBeVisible();
  await expect(page.getByRole('row', { name: /王小美/ })).toHaveCount(0);
  await page.getByRole('button', { name: /返回課程列表/ }).click();
  await enrolled.click();
  await expect(paymentFilter).toHaveValue('all');
  await expect(page.getByRole('heading', { name: '人工處理案件' })).toBeVisible();
  await page.getByRole('tab', { name: '通知與發送紀錄' }).click();
  const exceptionFilter = page.getByRole('checkbox', { name: '只顯示通知異常' });
  await expect(exceptionFilter).not.toBeChecked();
  const filteredRequest = page.waitForRequest('**/rest/v1/rpc/get_admin_course_notifications');
  await exceptionFilter.check();
  expect((await filteredRequest).postDataJSON()).toMatchObject({ p_only_exceptions: true });
  await expect(exceptionFilter).toBeChecked();
  await exceptionFilter.uncheck();
  await expect(exceptionFilter).not.toBeChecked();
  await page.getByRole('tab', { name: '報名摘要' }).click();
  const rosterTab = page.getByRole('tab', { name: '報名摘要' });
  await expect(rosterTab).toHaveAttribute('aria-selected', 'true');
  const summary = page.getByRole('tabpanel', { name: '報名摘要' });
  await expect(summary.getByText('NT$ 3,800', { exact: true })).toBeVisible();
  await expect(summary.getByRole('row', { name: /王小美/ })).toBeVisible();
  await page.getByRole('tab', { name: '通知與發送紀錄' }).click();
  await expect(page.getByRole('tabpanel', { name: '報名摘要' })).not.toBeVisible();
  await expect(page.getByRole('checkbox', { name: /取消的人/ })).toHaveCount(0);
  const recipient = page.getByRole('checkbox', { name: /王小美.*寄給 師資甲/ });
  await expect(recipient).toBeVisible();
  await expect(recipient.locator('..')).toHaveCSS('font-size', await exceptionFilter.locator('..').evaluate(label => getComputedStyle(label).fontSize));
  await page.getByRole('button', { name: '全選有效報名', exact: true }).click();
  await expect(page.getByLabel('通知標題（選填）')).toHaveValue('ECLADO｜課程通知｜專業護膚課程');
  await expect(page.getByLabel('通知內容（選填）')).toHaveValue(/上課時間.*（台北時間）/);
  await expect(page.getByLabel('通知內容（選填）')).not.toHaveValue(/Zoom/);
  await page.getByLabel('通知內容（選填）').fill('請提早登入');
  await page.getByRole('tab', { name: '通知與發送紀錄' }).press('ArrowLeft');
  await expect(page.getByText('NT$ 3,800', { exact: true })).toBeVisible();
  await expect(page.getByRole('tabpanel', { name: '通知與發送紀錄' })).not.toBeVisible();
  await page.getByRole('tab', { name: '通知與發送紀錄' }).click();
  await expect(page.getByLabel('通知內容（選填）')).toHaveValue('請提早登入');
  await page.getByRole('button', { name: '預覽通知' }).click();
  await expect(page.getByRole('heading', { name: '發送預覽' })).toBeFocused();
  await expect(page.locator('.admin-course-notice-preview')).not.toContainText('上課時間');
  await expect(page.locator('.admin-course-notice-preview')).toContainText('請提早登入');
  await page.getByRole('button', { name: '確認排入通知' }).click();
  await expect(page.getByText('已排入 1 位收件人的通知。')).toBeVisible();
  await expect(page.getByText('待發送', { exact: true })).toBeVisible();
  state = 'sent';
  await page.getByRole('button', { name: '重新整理發送紀錄' }).click();
  await expect(page.getByText('服務商已接受', { exact: true })).toBeVisible();
  await rosterTab.click();
  await expect(page.getByText('NT$ 3,800', { exact: true })).toBeVisible();
});

test('課程結束後保留勾選和通知草稿，自訂標題經預覽確認才排入', async ({ page }, testInfo) => {
  await mockMember(page, 'staff');
  const now = Date.now();
  const endsAt = now + 5 * 60 * 1000;
  await page.route('**/rest/v1/rpc/get_admin_courses', route => route.fulfill({ json: [{
    ...course, published: true, version: 1,
    starts_at: new Date(now - 45 * 60 * 1000).toISOString(), ends_at: new Date(endsAt).toISOString(),
    zoom_url: 'https://zoom.us/j/123',
  }] }));
  const registrations = [
    ['到課學員', 'active', 'paid'], ['未到課學員', 'active', 'paid'], ['簡易註冊待付款學員', 'pending', 'pending'],
    ['已逾期學員', 'pending', 'expired'], ['全額折抵學員', 'active', 'free'], ['收款待確認學員', 'pending', 'review'],
  ].map(([name, status, payment_status], index) => ({ id: String(index), name, status, payment_status,
    kind: index === 2 || index === 4 ? 'invited_self' : 'pro_self', full_discount: index === 4,
    payer_name: name, order_id: `${orderId}-${index}`, order_total_twd: 1200,
  }));
  await page.route('**/rest/v1/rpc/get_admin_course_roster', route => route.fulfill({ json: { registrations, cases: [] } }));
  let notice;
  await page.route('**/rest/v1/rpc/get_admin_course_notifications', route => route.fulfill({ json: notice ? [notice] : [] }));
  const title = '金箔學員專屬｜半微米課免費報名';
  const message = '謝謝你參加金箔課程！\n報名連結：https://ecladotaiwan.com/courses/half-micron/register\n優惠碼：TESTFREE';
  let queued = 0;
  const uploaded = new Set<string>();
  let uploadAttempts = 0;
  await page.route('**/storage/v1/object/course-notice-images/**', route => {
    const path = new URL(route.request().url()).pathname.split('/course-notice-images/')[1];
    uploadAttempts++;
    expect(path).toMatch(new RegExp(`^course-test-member/${courseId}/[a-f0-9-]+\\.jpg$`));
    expect(route.request().headers()['x-upsert']).toBe('false');
    expect(route.request().postDataBuffer()?.includes(Buffer.from('image/jpeg'))).toBe(true);
    if (uploadAttempts === 2) return route.fulfill({ status: 503, json: { message: 'Temporary failure' } });
    if (uploaded.has(path)) return route.fulfill({ status: 409, json: { statusCode: '409', message: 'Object already exists' } });
    uploaded.add(path);
    return route.fulfill({ json: { Key: `course-notice-images/${path}` } });
  });
  await page.route('**/rest/v1/rpc/queue_manual_course_notification_with_images', route => {
    expect(route.request().postDataJSON()).toMatchObject({ p_course_id: courseId, p_registration_ids: ['0', '2'],
      p_title: title, p_message: message, p_include_unpaid: true, p_image_paths: [...uploaded] });
    expect(uploaded.size).toBe(4);
    queued++;
    notice = { id: 'after-class-notice', title, kind: 'manual', after_class: true, status: 'pending',
      payer_name: '到課學員', created_at: new Date().toISOString() };
    return route.fulfill({ json: 1 });
  });
  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name: '開啟選單' }).click();
  await page.locator('.app-sidebar button:not(.sidebar-star)').filter({ hasText: /^課程管理$/ }).click();
  await page.getByRole('button', { name: '查看 專業護膚課程 報名名單' }).click();
  await page.getByRole('tab', { name: '通知與發送紀錄' }).click();
  const attended = page.getByRole('checkbox', { name: /^到課學員.*已付款/ });
  const unpaid = page.getByRole('checkbox', { name: /^簡易註冊待付款學員.*邀請報名.*待付款/ });
  const expired = page.getByRole('checkbox', { name: /^已逾期學員.*付款已逾期/ });
  const free = page.getByRole('checkbox', { name: /^全額折抵學員.*全額折抵/ });
  await page.getByRole('button', { name: '全選有效報名', exact: true }).click();
  await expect(attended).toBeChecked();
  await expect(free).toBeChecked();
  await expect(unpaid).not.toBeChecked();
  await expect(page.getByRole('button', { name: '取消全選有效報名', exact: true })).toBeVisible();
  await page.getByRole('checkbox', { name: /^未到課學員/ }).uncheck();
  await free.uncheck();
  await expect(page.getByRole('checkbox', { name: /收款待確認學員/ })).toHaveCount(0);
  const noticeForm = page.locator('form').filter({ has: page.getByRole('heading', { name: '手動通知', exact: true }) });
  await expect(page.getByLabel('通知圖片（選填）')).toHaveCount(0);
  await noticeForm.screenshot({ path: testInfo.outputPath('course-notification-payment-groups.png') });
  const originalTitle = 'ECLADO｜課程通知｜專業護膚課程';
  await expect(page.getByLabel('通知標題（選填）')).toHaveValue(originalTitle);
  const originalMessage = await page.getByLabel('通知內容（選填）').inputValue();
  expect(originalMessage).toMatch(/上課時間.*（台北時間）\n\nZoom 會議：https:\/\/zoom\.us\/j\/123/);
  await page.getByRole('button', { name: '預覽通知' }).click();
  await expect(page.locator('.admin-course-notice-preview')).toHaveText(`${originalTitle}\n\n${originalMessage}`);
  await page.getByRole('button', { name: '返回編輯' }).click();
  await page.getByRole('button', { name: '全選未付款報名', exact: true }).click();
  await expect(unpaid).toBeChecked();
  await expect(expired).toBeChecked();
  await expect(attended).toBeChecked();
  await expect(page.getByLabel('通知內容（選填）')).not.toHaveValue(/Zoom/);
  await page.getByRole('button', { name: '取消全選未付款報名', exact: true }).click();
  await expect(expired).not.toBeChecked();
  await expect(attended).toBeChecked();
  await unpaid.check();
  await page.getByLabel('通知標題（選填）').fill(title);
  const messageWithZoom = `${message}\n\nZoom 會議：https://zoom.us/j/123`;
  await page.getByLabel('通知內容（選填）').fill(messageWithZoom);
  await page.getByRole('button', { name: '預覽通知' }).click();
  await expect(page.locator('.admin-course-notice-preview')).not.toContainText('https://zoom.us/j/123');
  expect(queued).toBe(0);

  await page.clock.setFixedTime(new Date(endsAt + 1000));
  await expect(page.getByRole('heading', { name: '手動課後通知' })).toBeVisible();
  await expect(page.getByRole('heading', { name: '發送預覽' })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: /^到課學員/ })).toBeChecked();
  await expect(page.getByLabel('通知內容（必填）')).toHaveValue(messageWithZoom);
  await expect(page.getByLabel('通知標題（選填）')).toHaveValue(title);
  const picture = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 160;
    const context = canvas.getContext('2d')!;
    context.fillStyle = '#a27551';
    context.fillRect(0, 0, 320, 160);
    context.fillStyle = '#fff';
    context.font = '26px sans-serif';
    context.fillText('ECLADO', 30, 90);
    return canvas.toDataURL('image/png').split(',')[1];
  });
  const files = Array.from({ length: 5 }, (_, index) => ({
    name: `課堂照片-${index + 1}.png`, mimeType: 'image/png', buffer: Buffer.from(picture, 'base64'),
  }));
  const picker = page.getByLabel('通知圖片（選填）');
  const fileChooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: '選擇圖片' }).click();
  await (await fileChooser).setFiles(files);
  await expect(page.getByRole('alert')).toHaveText('每則通知最多 4 張圖片');
  await picker.setInputFiles(files.slice(0, 4));
  await expect(page.getByRole('img', { name: /^通知圖片/ })).toHaveCount(4);
  await expect(picker).toBeDisabled();
  await expect(page.getByRole('button', { name: '選擇圖片' })).toBeDisabled();
  await page.getByRole('button', { name: '移除圖片 2' }).click();
  await expect(page.getByRole('img', { name: /^通知圖片/ })).toHaveCount(3);
  await picker.setInputFiles(files.slice(-1));
  await expect(page.getByRole('img', { name: /^通知圖片/ })).toHaveCount(4);
  const form = page.locator('form').filter({ has: page.getByRole('heading', { name: '手動課後通知' }) });
  await form.screenshot({ path: testInfo.outputPath('after-class-image-editor.png') });
  await page.getByRole('button', { name: '預覽通知' }).click();
  await expect(page.locator('.admin-course-notice-preview')).toHaveText(`${title}\n\n${message}`);
  await expect(page.getByRole('img', { name: /^通知圖片/ })).toHaveCount(4);
  expect(queued).toBe(0);
  expect(uploadAttempts).toBe(0);
  await form.screenshot({ path: testInfo.outputPath('after-class-preview.png') });
  await page.getByRole('button', { name: '返回編輯' }).click();
  await page.getByLabel('通知內容（必填）').fill('Zoom 會議：https://zoom.us/j/123');
  await expect(page.getByRole('button', { name: '預覽通知' })).toBeDisabled();
  await page.getByLabel('通知內容（必填）').fill(message);
  await page.getByRole('button', { name: '預覽通知' }).click();
  await page.getByRole('button', { name: '確認排入通知' }).click();
  await expect(page.getByRole('alert')).toHaveText('圖片上傳失敗，請再試一次');
  expect(queued).toBe(0);
  await expect(page.getByRole('img', { name: /^通知圖片/ })).toHaveCount(4);
  await page.getByRole('button', { name: '確認排入通知' }).click();
  await expect(page.getByRole('row', { name: /到課學員.*課後通知/ })).toContainText(title);
  expect(queued).toBe(1);
  expect(uploadAttempts).toBe(6);
  await expect(page.getByRole('img', { name: /^通知圖片/ })).toHaveCount(0);
  await expect(page.getByLabel('通知標題（選填）')).toHaveValue('ECLADO｜課後通知｜專業護膚課程');
  await expect(page.getByLabel('通知內容（必填）')).toHaveValue(originalMessage);
  const afterClassForm = page.locator('form').filter({ has: page.getByRole('heading', { name: '手動課後通知' }) });
  await afterClassForm.screenshot({ path: testInfo.outputPath('after-class-notice-defaults.png') });
});

test('會員中心可直接從我的課程開啟 Zoom 並查看報名', async ({ page }) => {
  await mockMember(page, 'instructor');
  await page.route('**/rest/v1/rpc/get_my_course_orders', route => {
    expect(route.request().postDataJSON()).toEqual({ p_course_id: null });
    return route.fulfill({ json: { courses: [{
      ...course, zoom_url: 'https://zoom.us/j/123',
      orders: [{ id: orderId, status: 'paid', total_twd: 1200, registrations: [
        { id: 'self', name: '會員甲', kind: 'instructor_self', status: 'active' },
        { id: 'guest', name: '王小美', kind: 'delegated', status: 'active' },
      ] }],
    }] } });
  });
  await page.goto('/account');
  await page.getByRole('tab', { name: '我的課程' }).click();
  const panel = page.getByRole('tabpanel', { name: '我的課程' });
  await expect(panel.getByText('王小美', { exact: false })).toBeVisible();
  await expect(panel.getByRole('link', { name: '開啟 Zoom 會議' })).toHaveAttribute('href', 'https://zoom.us/j/123');
  await expect(panel.getByRole('link', { name: '查看報名與付款詳情' })).toHaveAttribute('href', `/courses/${courseId}/register`);
  await page.getByRole('tab', { name: '我的訂單' }).click();
  await expect(page.getByRole('heading', { name: '我的訂單' })).toBeVisible();
});

test('會員中心沒有課程報名紀錄時隱藏我的課程', async ({ page }) => {
  await mockMember(page, 'instructor');
  await page.route('**/rest/v1/rpc/get_my_course_orders', route => route.fulfill({ json: { courses: [] } }));
  const history = page.waitForResponse('**/rest/v1/rpc/get_my_course_orders');
  await page.goto('/account?tab=courses');
  await history;
  await expect(page.getByRole('tab', { name: '我的訂單' })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('tab', { name: '我的課程' })).toHaveCount(0);
});

test('會員中心只有待付款及已取消紀錄時仍顯示我的課程', async ({ page }) => {
  await mockMember(page, 'instructor');
  await page.route('**/rest/v1/rpc/get_my_course_orders', route => route.fulfill({ json: { courses: [{
    ...course, zoom_url: null,
    orders: [
      { id: 'pending-order', status: 'pending', total_twd: 1200, registrations: [
        { id: 'pending', name: '待付款參加者', kind: 'delegated', status: 'pending' },
      ] },
      { id: 'cancelled-order', status: 'paid', total_twd: 1200, registrations: [
        { id: 'cancelled', name: '取消的參加者', kind: 'delegated', status: 'cancelled' },
      ] },
    ],
  }] } }));
  await page.goto('/account?tab=courses');
  const panel = page.getByRole('tabpanel', { name: '我的課程' });
  await expect(panel.getByRole('listitem').filter({ hasText: /待付款參加者.*已報名/ })).toBeVisible();
  await expect(panel.getByRole('listitem').filter({ hasText: /取消的參加者.*已取消/ })).toBeVisible();
  await expect(panel.getByRole('link', { name: '開啟 Zoom 會議' })).toHaveCount(0);
});

for (const status of ['none', 'pending', 'cancelled'] as const) {
  test(`專業課程列表依報名紀錄顯示會員入口 (${status})`, async ({ page }) => {
    await mockMember(page, 'instructor');
    const courses = status === 'none' ? [] : [{
      ...course,
      orders: [{
        id: orderId, status: status === 'pending' ? 'pending' : 'paid', total_twd: 1200,
        registrations: [{ id: 'attendee', name: '王小美', kind: 'delegated', status }],
      }],
    }];
    await page.route('**/rest/v1/rpc/get_my_course_orders', route => route.fulfill({ json: { courses } }));
    const history = page.waitForResponse('**/rest/v1/rpc/get_my_course_orders');
    await page.goto('/courses');
    await history;
    await expect(page.getByRole('heading', { name: course.name })).toBeVisible();
    const shortcut = page.getByRole('link', { name: '查看我的課程' });
    if (status === 'none') {
      await expect(shortcut).toHaveCount(0);
    } else {
      await shortcut.click();
      await expect(page.getByRole('tabpanel', { name: '我的課程' }).getByText(/王小美/)).toBeVisible();
    }
  });
}

for (const method of ['free', 'atm'] as const) {
  test(`課程一步報名 ${method}`, async ({ page }) => {
    const free = method === 'free';
    await mockMember(page, free ? 'instructor' : 'pro', true);
    const price = free ? course.price_twd : 40000;
    await page.route('**/rest/v1/rpc/get_published_courses', route => route.fulfill({ json: [{ ...course, price_twd: price }] }));
    const due = '2035-11-11T01:50:00Z';
    const order = {
      id: orderId, course_name: course.name, payment_due_at: due,
      status: free ? 'free' : 'pending', total_twd: free ? 0 : price,
      registrations: [{
        id: 'self', name: '會員甲', kind: free ? 'instructor_self' : 'pro_self',
        status: free ? 'active' : 'pending',
      }],
    };
    let created = false;
    let starts = 0;
    await page.route('**/rest/v1/rpc/get_my_course_orders', route => route.fulfill({
      json: { orders: created ? [order] : [] },
    }));
    await page.route('**/rest/v1/rpc/create_course_registration', route => {
      created = true;
      return route.fulfill({ json: order });
    });
    await page.route('**/api/courses/payment/start', route => {
      starts += 1;
      expect(route.request().postDataJSON()).toEqual({ orderId, paymentMethod: 'atm' });
      return route.fulfill({ json: { paymentMethod: 'atm', atmAccount: '12345678901234', atmDueAt: due } });
    });
    await page.reload();
    if (free) {
      await page.getByLabel('我本人也要報名（免費）').check();
      await expect(page.getByRole('group', { name: '付款方式' })).toHaveCount(0);
      await page.getByRole('button', { name: '確認報名' }).click();
      await expect(page.getByText('會員甲 · 已報名')).toBeVisible();
    } else {
      await page.getByRole('group', { name: '付款方式' }).getByRole('button', { name: /虛擬帳號匯款/ }).click();
      await page.getByRole('button', { name: '取得虛擬帳號' }).click();
      await expect(page.getByLabel('匯款資訊')).toContainText('12345678901234');
      await expect(page.getByLabel('匯款資訊')).toContainText('40,000');
      await expect(page.getByText('會員甲 · 已報名')).toBeVisible();
    }
    expect(starts).toBe(free ? 0 : 1);
  });
}

test('LINE 課程登入回來後會回到原報名頁', async ({ page }) => {
  const id = 'course-line-member';
  const slug = 'line-gold-care';
  await page.route('https://**/*', route => route.abort());
  await mockEcladoApis(page, {
    authUser: {
      id, email: 'course-line@example.test', user_metadata: { name: 'LINE 會員' },
      app_metadata: { provider: 'email' }, aud: 'authenticated', role: 'authenticated',
      created_at: '2026-05-01T00:00:00.000Z',
    },
    profiles: [{ id, name: 'LINE 會員', role: 'pro' }],
  });
  await page.route('**/rest/v1/rpc/get_published_courses', route => route.fulfill({ json: [{...course,slug}] }));
  await page.route('**/rest/v1/rpc/resolve_course_slug', route => route.fulfill({json:courseId}));
  await page.route('**/rest/v1/rpc/get_my_course_orders', route => route.fulfill({ json: { orders: [] } }));
  await page.addInitScript(path => {
    if (window.location.pathname !== '/line-callback') return;
    sessionStorage.setItem('eclado_line_login_pending', '1');
    sessionStorage.setItem('eclado_course_line_return', path);
  }, `/courses/${slug}/register`);
  await page.goto('/line-callback#access_token=mock-access-token&refresh_token=mock-refresh-token&expires_in=3600&token_type=bearer&type=magiclink');
  await expect(page).toHaveURL(`/courses/${slug}/register`);
  await expect(page.getByRole('button', { name: '前往付款', exact: true })).toBeVisible();
});

test('可報名課程顯示在地區師資總覽上方，歷年課程顯示在下方', async ({ page }) => {
  await mockMember(page, 'instructor');
  const past = { ...course, id: orderId, name: '過往課程', starts_at: '2020-01-01T00:00:00Z', ends_at: '2020-01-01T02:00:00Z' };
  await page.route('**/rest/v1/rpc/get_published_courses', route => route.fulfill({ json: [past, course] }));
  await page.goto('/courses');
  await expect(page.getByRole('heading', { level: 2 }).filter({ hasText: /^(專業課程|可報名課程|地區師資總覽|歷年課程)$/ }))
    .toHaveText(['專業課程', '可報名課程', '地區師資總覽', '歷年課程']);
  await expect(page.getByRole('region', { name: '可報名課程' }).getByRole('link', { name: /專業護膚課程/ })).toBeVisible();
  await expect(page.getByRole('region', { name: '歷年課程' }).getByRole('link', { name: /過往課程/ })).toBeVisible();
  const jumps = page.getByRole('navigation', { name: '教育專欄導覽' });
  for (const [link, hash, title] of [
    ['認識師資', '#faculty', '地區師資總覽'],
    ['查看課程', '#education-courses', '專業課程'],
  ]) {
    await test.step(link, async () => {
      await jumps.getByRole('link', { name: link, exact: true }).click();
      await expect(page).toHaveURL(`/courses${hash}`);

      const target = page.locator(hash);
      await expect.poll(() => target.evaluate(element => {
        const { scrollMarginTop } = getComputedStyle(element);
        return Math.abs(element.getBoundingClientRect().top - parseFloat(scrollMarginTop));
      })).toBeLessThanOrEqual(1);

      const heading = target.getByRole('heading', { name: title, exact: true });
      await expect(heading).toBeInViewport({ ratio: 1 });
      const navBottom = await page.locator('.site-nav').evaluate(nav => nav.getBoundingClientRect().bottom);
      expect(await heading.evaluate(element => element.getBoundingClientRect().top)).toBeGreaterThanOrEqual(navBottom);
    });
  }
});

test('已結束課程只向有該堂報名紀錄的會員顯示紀錄入口', async ({ page }) => {
  await mockMember(page, 'instructor');
  const endedCourse = { ...course, starts_at: '2020-01-01T00:00:00Z', ends_at: '2020-01-01T02:00:00Z' };
  const orders = [{
    id: orderId, course_name: course.name, status: 'paid', total_twd: 1200,
    registrations: [{ id: 'historical-seat', name: '歷史參加者', kind: 'delegated', status: 'cancelled' }],
  }];
  let bookedCourseId = orderId;
  await page.route('**/rest/v1/rpc/get_published_courses', route => route.fulfill({ json: [endedCourse] }));
  await page.route('**/rest/v1/rpc/get_my_course_orders', route => route.fulfill({
    json: route.request().postDataJSON().p_course_id
      ? { orders, ends_at: endedCourse.ends_at, zoom_url: null }
      : { courses: [{ ...endedCourse, id: bookedCourseId, orders }] },
  }));

  const history = page.waitForResponse('**/rest/v1/rpc/get_my_course_orders');
  await page.goto(`/courses/${courseId}`);
  await history;
  await expect(page.getByText('課程已結束', { exact: true })).toBeVisible();
  const recordLink = page.getByRole('link', { name: '查看報名紀錄' });
  await expect(recordLink).toHaveCount(0);

  bookedCourseId = courseId;
  await page.reload();
  await recordLink.click();
  await expect(page.getByText('課程已結束', { exact: true })).toBeVisible();
  await expect(page.getByText('歷史參加者 · 已取消')).toBeVisible();
  await expect(page.locator('.course-registration-form')).toHaveCount(0);
});

for (const allFree of [false, true]) {
  test(`師資權益：${allFree ? '全免費直接報名' : '混合報名僅收付費名額'}及切換學生清除選項`, async ({ page }) => {
    await mockMember(page, 'instructor');
    let saved=false, paymentCalls=0;
    const result={id:orderId,course_id:courseId,course_name:course.name,status:allFree?'free':'pending',total_twd:allFree?0:1200,
      registrations:[{id:'free-seat',name:'學生乙',kind:'delegated',status:'active',benefit_free:true}]};
    await page.route('**/rest/v1/rpc/get_my_course_students',route=>route.fulfill({json:[
      {binding_id:'own-one',student_name:'學生乙'},{binding_id:'own-two',student_name:'學生丙'},
    ]}));
    await page.route('**/rest/v1/rpc/get_my_course_orders',route=>route.fulfill({json:{orders:saved?[result]:[]}}));
    await page.route('**/rest/v1/rpc/create_course_registration',route=>{
      expect(route.request().postDataJSON()).toMatchObject({p_self:false,p_expected_price:1200,p_participants:[
        {binding_id:'own-one',benefit_free:true},...(!allFree?[{full_name:'王同學'}]:[]),
      ]});saved=true;return route.fulfill({json:result});
    });
    await page.route('**/api/courses/payment/start',route=>{paymentCalls++;return route.fulfill({status:503,json:{error:'TEST payment unavailable'}});});
    await page.goto(`/courses/${courseId}/register`);
    await page.getByRole('button',{name:'新增參加者'}).click();
    const first=page.getByRole('group',{name:'參加者 1'}), free=first.getByRole('checkbox',{name:'使用師資權益，免費報名'});
    await expect(free).toHaveCount(0);
    await first.getByRole('radio', { name: '從我的學生名單選擇', exact: true }).check();await expect(free).toHaveCount(0);
    await first.getByLabel('學生姓名',{exact:true}).selectOption('own-one');await free.check();
    await expect(page.locator('form strong')).toHaveText('NT$ 0');
    await first.getByLabel('學生姓名',{exact:true}).selectOption('own-two');await expect(free).not.toBeChecked();
    await expect(page.locator('form strong')).toHaveText('NT$ 1,200');await free.check();
    await first.getByRole('radio', { name: '自行填寫姓名', exact: true }).check();await expect(free).toHaveCount(0);
    await expect(page.locator('form strong')).toHaveText('NT$ 1,200');
    await first.getByRole('radio', { name: '從我的學生名單選擇', exact: true }).check();
    await first.getByLabel('學生姓名',{exact:true}).selectOption('own-one');await free.check();
    if(!allFree){await page.getByRole('button',{name:'新增參加者'}).click();
      const second=page.getByRole('group',{name:'參加者 2'});
      await second.getByLabel('上課姓名',{exact:true}).fill('王同學');
      await expect(second.getByRole('checkbox')).toHaveCount(0);}
    await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await expect(free).toBeChecked();
    await expect(page.locator('form strong')).toHaveText(allFree?'NT$ 0':'NT$ 1,200');
    await expect(page.getByText(allFree?/預計回饋 NT\$ 0 購物金/:/預計回饋 NT\$ 1,200 購物金/)).toBeVisible();
    await page.getByRole('button',{name:allFree?'確認報名':'前往付款',exact:true}).click();
    await expect(page.getByText('學生乙 · 已報名（師資權益免費報名）')).toBeVisible();
    if (allFree) expect(paymentCalls).toBe(0);
    else await expect.poll(() => paymentCalls).toBe(1);
  });
}

for (const state of ['pending','active','expired'] as const) {
  test(`學生報名頁直接顯示師資代報 ${state}，會員中心仍不顯示代報訂單`, async ({page}) => {
    await mockMember(page,'pro');
    await page.route('**/rest/v1/rpc/get_my_course_orders',route=>route.fulfill({json:route.request().postDataJSON().p_course_id ? {
      orders:[],delegated_registration:{status:state==='active'?'active':'pending',payment_status:state==='active'?'free':state,benefit_free:state==='active',payment_due_at:'2035-11-11T01:30:00Z'},
    }:{courses:[]}}));
    await page.goto(`/courses/${courseId}/register`);
    const notice=page.getByRole('region',{name:'師資代報狀態'});
    await expect(notice.getByText('師資已為您報名',{exact:true})).toBeVisible();
    await expect(notice.getByText('報名狀態：已報名',{exact:true})).toBeVisible();
    await expect(notice).not.toContainText(/免費|付費|付款|購物金/);
    await expect(page.locator('.course-registration-form')).toHaveCount(0);
    await expect(page.getByRole('button',{name:'前往付款',exact:true})).toHaveCount(0);
    await expect(page.getByRole('region',{name:'我的課程報名'})).toHaveCount(0);
    const history = page.waitForResponse('**/rest/v1/rpc/get_my_course_orders');
    await page.goto('/account');
    await history;
    await expect(page.getByRole('heading',{name:'我的訂單',exact:true})).toBeVisible();
    await expect(page.getByRole('tab',{name:'我的課程',exact:true})).toHaveCount(0);
  });
}

test('師資選單標示已報名、取消後可選，背景更新保留輸入並阻擋新重複名額',async({page})=>{
  await mockMember(page,'instructor');
  let booked=false;
  await page.route('**/rest/v1/rpc/get_my_course_orders',route=>route.fulfill({json:{orders:[]}}));
  await page.route('**/rest/v1/rpc/get_my_course_students',route=>route.fulfill({json:[
    {binding_id:'active',student_name:'已付學生',registration_status:'active'},
    {binding_id:'pending',student_name:'未付學生',registration_status:'pending'},
    {binding_id:'fresh',student_name:'可報學生',registration_status:booked?'pending':null},
  ]}));
  await page.goto(`/courses/${courseId}/register`);
  await page.getByRole('button',{name:'新增參加者'}).click();
  const first=page.getByRole('group',{name:'參加者 1'});
  await first.getByRole('radio', { name: '從我的學生名單選擇', exact: true }).check();
  await expect(first.getByRole('option',{name:'已付學生（已報名）',exact:true})).toHaveAttribute('disabled','');
  await expect(first.getByRole('option',{name:'未付學生（已報名／待付款）',exact:true})).toHaveAttribute('disabled','');
  await first.getByLabel('學生姓名',{exact:true}).selectOption('fresh');
  await first.getByRole('checkbox',{name:'使用師資權益，免費報名'}).check();
  await page.getByRole('button',{name:'新增參加者'}).click();
  const second=page.getByRole('group',{name:'參加者 2'});
  await second.getByLabel('上課姓名',{exact:true}).fill('保留輸入');
  booked=true;
  const response=page.waitForResponse('**/rest/v1/rpc/get_my_course_students');
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await response;
  await expect(second.getByLabel('上課姓名',{exact:true})).toHaveValue('保留輸入');
  await expect(first.getByRole('checkbox',{name:'使用師資權益，免費報名'})).toBeChecked();
  await expect(first.getByRole('status')).toContainText('此學生已報名');
  await expect(page.getByRole('button',{name:'前往付款',exact:true})).toBeDisabled();
  booked=false;
  const unbook=page.waitForResponse('**/rest/v1/rpc/get_my_course_students');
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));await unbook;
  await expect(first.getByRole('option',{name:'可報學生',exact:true})).not.toHaveAttribute('disabled','');
  await expect(page.getByRole('button',{name:'前往付款',exact:true})).toBeEnabled();
});
