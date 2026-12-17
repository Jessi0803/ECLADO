import { expect, test, type Page } from '@playwright/test';
import { mockEcladoApis } from './support/eclado-mocks';

const memberId = '11111111-1111-4111-8111-111111111111';
const courseId = '22222222-2222-4222-8222-222222222222';
const orderNo = 'ECL-BINDING-FIXTURE';

async function mockMember(page: Page, orders: Record<string, unknown>[] = []) {
  await page.route('https://**/*', route => route.abort());
  const profile = { id: memberId, name: '試用會員', email: 'binding@example.test', role: 'pro', line_user_id: null as string | null };
  await mockEcladoApis(page, {
    authUser: {
      id: memberId, email: profile.email, user_metadata: { name: profile.name },
      app_metadata: { provider: 'email' }, aud: 'authenticated', role: 'authenticated', created_at: '2026-05-01',
    },
    profiles: [profile],
    orders,
  });
  return profile;
}

test('會員中心的 LINE 欄位沿用姓名欄位樣式並回到原帳號完成綁定', async ({ page, baseURL }, testInfo) => {
  const profile = await mockMember(page);
  const authorize = 'https://access.line.me/oauth2/v2.1/authorize?state=binding-fixture';
  await page.route(authorize, route => route.fulfill({
    status:302, headers:{ Location:new URL('/account?lineBinding=pending', baseURL).href },
  }));
  const actions: string[] = [];
  await page.route('**/api/line-bind', route => {
    const body = route.request().postDataJSON();
    expect(route.request().headers().authorization).toBe('Bearer mock-access-token');
    actions.push(body.action);
    if (body.action === 'start') {
      expect(body.returnPath).toBe('/account');
      return route.fulfill({ json:{ authorizeUrl:authorize } });
    }
    profile.line_user_id = 'U1212';
    return route.fulfill({ json:{ bound:true } });
  });

  await page.goto('/account');
  const line = page.getByRole('group', { name:'LINE', exact:true });
  const bind = line.getByRole('button', { name:'綁定 LINE' });
  const edit = page.getByRole('button', { name:'編輯', exact:true });
  await expect(line.getByText('未綁定', { exact:true })).toBeVisible();
  await expect(bind).toBeVisible();
  const presentation = (element: Element) => {
    const style = getComputedStyle(element);
    return [style.fontFamily, style.fontSize, style.color, style.textDecorationLine];
  };
  expect(await bind.evaluate(presentation)).toEqual(await edit.evaluate(presentation));
  const bindRect = await bind.boundingBox();
  const editRect = await edit.boundingBox();
  expect(Math.abs(bindRect!.x + bindRect!.width - editRect!.x - editRect!.width)).toBeLessThan(1);
  await page.screenshot({ path:testInfo.outputPath('member-line-unbound.png') });

  await bind.click();
  await expect(line.getByText('已綁定', { exact:true })).toBeVisible();
  await expect(bind).toHaveCount(0);
  await expect(page.getByRole('region', { name:'LINE 綁定', exact:true })).toHaveCount(0);
  await expect(page.getByText(profile.email, { exact:true })).toBeVisible();
  await expect(page).toHaveURL(/\/account$/);
  await page.reload();
  await expect(line.getByText('已綁定', { exact:true })).toBeVisible();
  expect(actions).toEqual(['start', 'finish']);
});

test('LINE 綁定小卡位於會員分頁上方，沒有訂單也能綁定或重試', async ({ page }, testInfo) => {
  const profile = await mockMember(page);
  profile.role = 'distributor';
  const authorize = 'https://access.line.me/oauth2/v2.1/authorize?state=no-return-fixture';
  const tabs = page.getByRole('tablist', { name:'會員專區內容' });
  const orders = page.getByRole('tabpanel', { name:'我的訂單' });
  const card = page.getByRole('region', { name:'LINE 綁定', exact:true });
  const bind = card.getByRole('button', { name:'綁定 LINE' });
  let starts = 0;
  await page.route(authorize, route => route.fulfill({ status:204 }));
  await page.route('**/api/line-bind', async route => {
    expect(route.request().postDataJSON()).toMatchObject({ action:'start', returnPath:'/account' });
    starts++;
    await expect(card.getByRole('button', { name:'處理中…' })).toBeDisabled();
    return route.fulfill({ json:{ authorizeUrl:authorize } });
  });

  await page.goto('/account');
  await expect(orders.getByText('目前沒有訂單紀錄。')).toBeVisible();
  await expect(card.getByText('用 LINE 接收最新品牌消息、出貨與課程資訊')).toBeVisible();
  await expect(bind).toHaveCSS('background-color', 'rgb(6, 199, 85)');
  await expect(bind).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(orders.getByRole('region', { name:'LINE 綁定', exact:true })).toHaveCount(0);
  const tabsBounds = await tabs.boundingBox();
  const cardBounds = await card.boundingBox();
  expect(cardBounds!.y + cardBounds!.height).toBeLessThan(tabsBounds!.y);
  await tabs.getByRole('tab', { name:'專業資格' }).click();
  await expect(page.getByRole('tabpanel', { name:'專業資格' })).toBeVisible();
  await expect(card).toBeVisible();
  await tabs.getByRole('tab', { name:'我的訂單' }).click();
  await tabs.locator('..').screenshot({
    path:testInfo.outputPath('account-orders-line.png'), scale:'css',
  });

  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  for (const attempt of [1, 2]) {
    const handoff = page.waitForRequest(authorize);
    await bind.click();
    await handoff;
    await expect(bind).toBeEnabled();
    expect(starts).toBe(attempt);
  }
  await expect(page.getByText('未綁定', { exact:true })).toBeVisible();
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
});

test('LINE 回到未登入的瀏覽器時提示使用原本的 Email 在此瀏覽器登入', async ({ page }) => {
  await mockEcladoApis(page);
  await page.goto('/account?lineBinding=expired');
  await expect(page.getByText('這次 LINE 綁定未完成。請在此瀏覽器用原本的 Email 會員帳號登入，再到會員中心重新綁定。')).toBeVisible();
  await expect(page.getByRole('button', { name:'綁定 LINE' })).toHaveCount(0);
  await page.getByRole('button', { name:'以 Email 登入' }).click();
  await expect(page.locator('input[type="email"]')).toBeVisible();
});

test('LINE 回到另一個已綁定帳號時仍顯示這次綁定未完成並提示核對 Email', async ({ page }) => {
  const profile = await mockMember(page);
  profile.line_user_id = 'U-already-bound-on-this-account';
  await page.goto('/account?lineBinding=expired');
  const line = page.getByRole('group', { name:'LINE', exact:true });
  await expect(line.getByText('已綁定', { exact:true })).toBeVisible();
  const notice = line.getByRole('alert');
  await expect(notice).toContainText('這次 LINE 綁定未完成');
  await expect(notice).toContainText('請從 Safari 的會員中心重新綁定');
  await expect(notice).toContainText('若登入了其他帳號，請先登出並用原本的 Email 登入');
});

test('LINE 綁定的帳號驗證失效時，指引重新登入並可查看會員 Email', async ({ page }, testInfo) => {
  const profile = await mockMember(page);
  await page.route('**/api/line-bind', route => {
    expect(route.request().postDataJSON()).toMatchObject({ action:'finish' });
    return route.fulfill({ status:403, json:{ error:'session' } });
  });

  await page.goto('/account?lineBinding=pending');
  const card = page.getByRole('region', { name:'LINE 綁定', exact:true });
  const notice = card.getByRole('alert');
  await expect(notice).toContainText('這次 LINE 綁定未完成，請重新登入');
  await expect(notice).toContainText('登出後用要綁定的 Email 帳號登入，再回會員中心點「綁定 LINE」');
  await card.screenshot({ path:testInfo.outputPath('line-binding-sign-in-again.png'), scale:'css' });
  await notice.getByRole('link', { name:'查看會員資料' }).click();
  await expect(page).toHaveURL(/\/account#member-profile$/);
  await expect(page.locator('#member-profile').getByText(profile.email, { exact:true })).toBeInViewport();
});

test('付款完成只向這筆訂單的會員提供綁定入口，回程可讀取已付款訂單', async ({ page }, testInfo) => {
  const orders = [
    { id:orderNo, user_id:memberId, status:'paid', payment_amount:1500, total:1500, fulfillment_method:'delivery' },
    { id:'ECL-OTHER', user_id:'other-user', status:'paid', payment_amount:1200 },
  ];
  await mockMember(page, orders);
  // This lookup uses two filters together, like the member's real receipt query.
  await page.route('**/rest/v1/orders**', async route => {
    const query = new URL(route.request().url()).searchParams;
    if (!query.get('select')?.startsWith('id,status,total,payment_amount')) return route.fallback();
    return route.fulfill({ json:orders.filter(order =>
      query.get('id') === `eq.${order.id}` && query.get('user_id') === `eq.${order.user_id}`) });
  });
  await page.route('**/api/sinopac/query-payment', route => route.fulfill({ json:{ ok:true, paymentState:'paid', order:{ payment_amount:1500 } } }));
  await page.route('**/api/line-bind', route => {
    expect(route.request().postDataJSON()).toMatchObject({ action:'finish' });
    return route.fulfill({ json:{ bound:true } });
  });
  await page.goto('/payment-result?orderNo=ECL-OTHER#resultToken=other-order-fixture');
  await expect(page.getByRole('heading', { name:'付款成功' })).toBeVisible();
  await expect(page.getByRole('button', { name:'綁定 LINE' })).toHaveCount(0);
  await page.goto(`/payment-result?orderNo=${orderNo}#resultToken=order-fixture`);
  await expect(page.getByRole('heading', { name:'付款成功' })).toBeVisible();
  await expect(page.getByRole('button', { name:'綁定 LINE' })).toHaveCSS('background-color', 'rgb(6, 199, 85)');
  await expect(page.getByRole('button', { name:'綁定 LINE' })).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(page.getByText('用 LINE 接收出貨通知')).toHaveCSS('font-weight', '600');
  await page.screenshot({ path:testInfo.outputPath('payment-line-offer.png') });

  await page.goto(`/payment-result?orderNo=${orderNo}&lineBinding=pending`);
  await expect(page.getByRole('heading', { name:'付款成功' })).toBeVisible();
  await expect(page.getByText('LINE 已綁定。')).toBeVisible();
  await expect(page.getByText('NT$ 1,500')).toBeVisible();
});

test('課程待付款不顯示 LINE 入口，報名成立後可綁定', async ({ page }, testInfo) => {
  await mockMember(page);
  let paid = false;
  const course = {
    id:courseId, name:'LINE 示範課程', price_twd:1500, starts_at:'2090-06-01T03:00:00Z', ends_at:'2090-06-01T04:00:00Z',
  };
  await page.route('**/rest/v1/rpc/get_published_courses', route => route.fulfill({ json:[course] }));
  await page.route('**/rest/v1/rpc/get_my_course_orders', route => route.fulfill({ json:{ orders:[
    { id:'course-order', course_name:course.name, status:paid ? 'paid' : 'pending',
      total_twd:1500, payment_due_at:'2090-06-01T02:30:00Z',
      registrations:[{ id:'registration', name:'試用會員', kind:'pro_self', status:paid ? 'active' : 'pending' }] },
  ] } }));
  await page.goto(`/courses/${courseId}/register`);
  await expect(page.getByRole('heading', { name:'我的課程報名' })).toBeVisible();
  await expect(page.getByRole('button', { name:'綁定 LINE' })).toHaveCount(0);
  paid = true;
  await page.reload();
  await expect(page.getByRole('button', { name:'綁定 LINE' })).toHaveCSS('background-color', 'rgb(6, 199, 85)');
  await expect(page.getByRole('button', { name:'綁定 LINE' })).toHaveCSS('color', 'rgb(255, 255, 255)');
  await expect(page.getByText('用 LINE 接收課程提醒')).toHaveCSS('font-weight', '600');
  await page.screenshot({ path:testInfo.outputPath('course-line-offer.png') });

  await page.route('**/rest/v1/rpc/get_course_invitation', route => route.fulfill({
    json:{ ...course, course_id:courseId, inviter_name:'課程老師' },
  }));
  await page.goto('/course-invitation?invite=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa');
  await expect(page.getByText('您已報名此課程')).toBeVisible();
  await expect(page.getByRole('button', { name:'綁定 LINE' })).toBeVisible();
});

test('LINE 已屬於另一位會員時顯示獨立提示並提供客服入口', async ({ page }, testInfo) => {
  const order = { id:orderNo, user_id:memberId, status:'paid', payment_amount:1500, total:1500, fulfillment_method:'delivery' };
  await mockMember(page, [order]);
  await page.route('**/api/line-bind', route => {
    expect(route.request().postDataJSON()).toMatchObject({ action:'finish' });
    return route.fulfill({ status:409, json:{ error:'line_in_use' } });
  });
  const conflict = page.locator('.line-binding-conflict');
  const alert = conflict.getByRole('alert');
  await page.goto(`/payment-result?orderNo=${orderNo}&lineBinding=pending`);
  await expect(page.getByRole('heading', { name:'付款成功' })).toBeVisible();
  await expect(alert).toContainText('這個 LINE 已綁定其他會員帳號');
  await expect(alert).toContainText('請使用原先綁定的會員帳號');
  await expect(conflict.getByRole('link', { name:'聯繫客服' })).toHaveAttribute('href', '/contact');
  await expect(page.getByRole('button', { name:'綁定 LINE' })).toHaveCount(0);
  await expect(page.getByRole('button', { name:'查看我的訂單' })).toBeVisible();
  await page.screenshot({ path:testInfo.outputPath('payment-line-conflict.png') });

  await page.goto('/account?lineBinding=pending');
  const accountLine = page.getByRole('group', { name:'LINE', exact:true });
  await expect(accountLine.getByText('未綁定', { exact:true })).toBeVisible();
  await expect(accountLine.getByRole('alert')).toContainText('這個 LINE 已綁定其他會員帳號');
  await page.screenshot({ path:testInfo.outputPath('account-line-conflict.png') });
});
