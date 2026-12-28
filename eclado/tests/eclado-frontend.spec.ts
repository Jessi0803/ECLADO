import { expect, test, type Route } from '@playwright/test';
import sharp from 'sharp';
import {
  activePromotion,
  adminApplicationRows,
  adminOrderRows,
  adminProductRows,
  adminProfileRows,
  mockEcladoApis,
  mockProducts,
  type MockAuthUser,
} from './support/eclado-mocks';

test.beforeEach(async ({ page }) => {
  // These checkout cases use a returning member who has dismissed the invite.
  // First-visit invitations are covered by checkout-first-member-banner.spec.ts.
  await page.addInitScript(() => localStorage.setItem('eclado_pro_banner_user-e2e-member', '1'));
  await mockEcladoApis(page);
});

const TEST_USER_ID = 'user-e2e-member';

function authUser(email: string): MockAuthUser {
  return {
    id: TEST_USER_ID,
    email,
    user_metadata: { name: 'E2E 會員' },
    app_metadata: { provider: 'email' },
    aud: 'authenticated',
    role: 'authenticated',
    created_at: '2026-05-01T00:00:00.000Z',
  };
}

function profile(role: string, email = 'member@example.com') {
  return {
    id: TEST_USER_ID,
    email,
    name: 'E2E 會員',
    phone: '0912345678',
    role,
    created_at: '2026-05-01T00:00:00.000Z',
  };
}

async function openCart(page: import('@playwright/test').Page) {
  await page.locator('nav').getByRole('button', { name: /^購物車/ }).click();
  const drawer = page.getByRole('dialog', { name: '購物車' });
  await expect(drawer).toBeVisible();
  return drawer;
}

test('活動限定商品只出現在未列出的活動路徑並標示 noindex', async ({ page }) => {
  const eventProduct = {
    ...mockProducts[0],
    id: 99,
    slug: 'private-event-cleanser',
    name: 'Private Event Cleanser',
    name_zh: '活動限定潔顏品',
    publication_status: 'event_only',
    active: false,
  };
  await mockEcladoApis(page, {
    products: [...mockProducts, eventProduct],
    promotions: [{
      ...activePromotion,
      benefit_type: 'percentage_discount',
      storefront_scope_type: 'products',
      product_ids: [eventProduct.id],
    }],
  });

  await page.goto('/shop');
  await expect(page.getByText('活動限定潔顏品')).toHaveCount(0);

  await page.goto('/products/private-event-cleanser');
  await expect(page.getByRole('heading', { name: '找不到此商品' })).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);

  await page.goto('/events/limited');
  await expect(page.getByRole('heading', { name: '活動限定商品' })).toBeVisible();
  await expect(page).toHaveTitle('活動限定商品｜ECLADO');
  await expect(page.locator('meta[property="og:description"]')).toHaveAttribute('content', /探索 ECLADO 活動限定保養選品/);
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute('content', 'https://ecladotaiwan.com/assets/images/shop-hero-cleansing-wide.png');
  const eventProductLink = page.getByRole('link', { name: '查看活動限定潔顏品', exact: true });
  await expect(eventProductLink).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);

  await eventProductLink.click();
  await expect(page).toHaveURL(/\/events\/limited\/private-event-cleanser$/);
  await expect(page.getByRole('heading', { name: '活動限定潔顏品' })).toBeVisible();
  await expect(page.getByText('E2E 測試活動')).toBeVisible();

  await page.getByRole('button', { name: /加入購物車/ }).click();
  const cartDrawer = await openCart(page);
  await expect(cartDrawer.getByText('E2E 測試活動')).toBeVisible();
  await expect(cartDrawer.getByText('−NT$ 128')).toBeVisible();
});

test('師資活動商品會在登入後顯示，資格變更後移出購物車', async ({ page }) => {
  const teacher = profile('instructor');
  const eventProduct = {
    ...mockProducts[0],
    id: 99,
    slug: 'instructor-event-set',
    name: 'Instructor Event Set',
    name_zh: '師資限定組',
    publication_status: 'event_only',
    event_allowed_roles: ['instructor'],
    active: false,
  };
  await mockEcladoApis(page, {
    signInUser: authUser(teacher.email),
    profiles: [teacher],
    products: [...mockProducts, eventProduct],
  });

  await page.goto('/events/limited');
  await expect(page.getByRole('status').filter({ hasText: '目前沒有可查看的活動商品' })).toBeVisible();
  await expect(page.getByText('師資限定組')).toHaveCount(0);
  const eventPath = '/events/limited/instructor-event-set';
  await page.goto(eventPath);
  await expect(page.getByRole('heading', { name: '找不到此商品' })).toBeVisible();
  await page.getByRole('link', { name: '登入查看' }).click();
  await page.locator('form input[type="email"]').fill(teacher.email);
  await page.locator('form input[type="password"]').fill('test-password');
  await page.getByRole('button', { name: '登入', exact: true }).last().click();
  await expect(page).toHaveURL(new RegExp(`${eventPath}$`));
  await expect(page.getByRole('heading', { name: '師資限定組' })).toBeVisible();

  await page.getByRole('button', { name: /加入購物車/ }).click();
  const drawer = await openCart(page);
  await expect(drawer.getByText('師資限定組')).toBeVisible();
  teacher.role = 'pro';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(drawer.getByText('師資限定組')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '找不到此商品' })).toBeVisible();
});

test('師資限定商城可搜尋，限定商品集中在專區且換身分後隱藏', async ({ page }) => {
  const teacher = profile('instructor');
  const restrictedProduct = {
    ...mockProducts[0],
    id: 99, slug: 'member-only-set', name: 'Member Only Set', name_zh: '師資保養套組',
    category: '安瓶精華', publication_status: 'active', member_allowed_roles: ['instructor'],
  };
  await mockEcladoApis(page, {
    signInUser: authUser(teacher.email),
    profiles: [teacher],
    products: [...mockProducts, restrictedProduct],
  });
  const privateLink = page.getByRole('link', { name: '查看師資保養套組', exact: true });
  const sectionLink = page.getByRole('link', { name: '師資限定', exact: true });
  const search = page.getByRole('searchbox', { name: '搜尋商品' });

  await page.goto('/shop/member');
  await expect(sectionLink).toHaveCount(0);
  await expect(privateLink).toHaveCount(0);
  await page.getByRole('link', { name: '登入查看' }).click();
  await page.locator('form input[type="email"]').fill(teacher.email);
  await page.locator('form input[type="password"]').fill('test-password');
  await page.getByRole('button', { name: '登入', exact: true }).last().click();
  await expect(page).toHaveURL(/\/shop\/member$/);
  await expect(privateLink).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await search.fill('抱枕');
  await expect(privateLink).toHaveCount(0);
  await expect(page.getByText('專區內找不到符合的商品，請調整搜尋關鍵字。')).toBeVisible();
  await search.fill('Member Only');
  await expect(privateLink).toBeVisible();

  await page.getByRole('link', { name: '依功效分類', exact: true }).click();
  await expect(privateLink).toHaveCount(0);
  await page.getByRole('link', { name: '安瓶精華', exact: true }).click();
  await expect(privateLink).toHaveCount(0);
  await sectionLink.click();
  await privateLink.click();
  const heading = page.getByRole('heading', { name: '師資保養套組', exact: true });
  await expect(heading).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await page.reload();
  await expect(heading).toBeVisible();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  const drawer = await openCart(page);
  await expect(drawer.getByText('師資保養套組')).toBeVisible();
  teacher.role = 'pro';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(heading).toHaveCount(0);
  await expect(drawer.getByText('師資保養套組')).toHaveCount(0);
  await page.goto('/shop/member');
  await expect(page.getByText('目前沒有可查看的會員限定商品。', { exact: true })).toBeVisible();
  await expect(sectionLink).toHaveCount(0);
});

async function proceedToCheckout(page: import('@playwright/test').Page) {
  const drawer = page.getByRole('dialog', { name: '購物車' });
  const scope = await drawer.isVisible().catch(() => false) ? drawer : page;
  await scope.getByRole('button', { name: /前往結帳/ }).click();
  const guestCheckout = page.getByRole('button', { name: /訪客結帳/ });
  if (await guestCheckout.isVisible({ timeout: 1000 }).catch(() => false)) {
    await guestCheckout.click();
  }
}

async function createCheckoutPayment(
  page: import('@playwright/test').Page,
  methodName: RegExp,
) {
  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  const checkoutInputs = page.locator('form input');
  await checkoutInputs.nth(0).fill('付款恢復測試');
  await checkoutInputs.nth(1).fill('0912345678');
  await checkoutInputs.nth(2).fill('restore@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('恢復路 1 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();
  await page.getByRole('button', { name: methodName }).click();
  await page.getByRole('button', { name: /^確認訂單$/ }).click();
  await expect(page.getByRole('heading', { name: '請完成付款' })).toBeVisible();
}

async function openAdminCatalog(page: import('@playwright/test').Page) {
  await page.goto('/admin');
  const openMenu = page.getByRole('button', { name: '開啟選單' });
  if ((page.viewportSize()?.width || 0) <= 900) {
    await expect(openMenu).toBeVisible();
    await openMenu.click();
    await expect(page.locator('.app-sidebar')).toHaveClass(/\bopen\b/);
  }
  await page.locator('.app-sidebar button:not(.sidebar-star)').filter({ hasText: /商品 & 庫存/ }).first().click();
}

async function triggerProductsRealtime(page: import('@playwright/test').Page) {
  await page.evaluate(() => {
    const client = (window as any).supabase;
    const channel = client.getChannels().find((candidate: any) => candidate.topic === 'realtime:products-realtime');
    const callback = channel?.bindings?.postgres_changes?.[0]?.callback;
    if (!callback) throw new Error('products realtime callback not found');
    return callback({});
  });
}

test('主要路徑可開啟且不白屏', async ({ page }) => {
  test.slow();
  for (const path of ['/', '/shop', '/products/peptide-repair-serum', '/journal', '/journal/double-cleansing-guide', '/cart', '/checkout', '/login', '/order-lookup', '/professional-apply', '/about', '/info', '/privacy', '/contact', '/admin']) {
    await page.goto(path, { waitUntil: 'domcontentloaded' });
    const body = page.locator('body');
    await expect(body).toBeVisible();
    await expect(body).not.toBeEmpty();
  }
});

test('LINE 內建瀏覽器只對固定導覽列啟用合成層穩定處理', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window.navigator, 'userAgent', {
      configurable: true,
      get: () => 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Line/15.12.0',
    });
  });
  await page.goto('/?browser-debug=1');

  await expect(page.locator('html')).toHaveClass(/is-line-browser/);
  await expect(page.locator('nav.site-nav')).toHaveCSS('will-change', 'transform');
  await expect(page.locator('nav.site-nav')).not.toHaveCSS('transform', 'none');
  await expect(page.getByTestId('browser-debug-panel')).toContainText('LINE UA：true');
  await expect(page.getByTestId('browser-debug-panel')).toContainText('LINE class：true');
  const initialHeroHeight = await page.evaluate(() => (
    document.documentElement.style.getPropertyValue('--line-home-hero-height')
  ));
  expect(initialHeroHeight).toMatch(/^\d+px$/);
  await expect(page.getByTestId('browser-debug-panel')).toContainText(`LINE 固定 Hero：${initialHeroHeight}`);

  await page.setViewportSize({ width:390, height:700 });
  const resizedHeroHeight = await page.evaluate(() => (
    document.documentElement.style.getPropertyValue('--line-home-hero-height')
  ));
  expect(resizedHeroHeight).toBe(initialHeroHeight);
  await expect(page.locator('.home-hero')).toHaveCSS('height', initialHeroHeight);
});

test('首頁依指定順序呈現熱門產品、品牌理念、三大系列與保養專欄', async ({ page }) => {
  await page.goto('/');

  await expect(page.getByTestId('browser-debug-panel')).toHaveCount(0);

  const headings = await page.locator('h2').allTextContents();
  const popularIndex = headings.findIndex(text => text === '熱門產品');
  const aboutIndex = headings.findIndex(text => text.includes('源自韓國醫美診所'));
  const memoryIndex = headings.findIndex(text => text.includes('記憶系列'));
  const essentialIndex = headings.findIndex(text => text.includes('精粹系列'));
  const acIndex = headings.findIndex(text => text.includes('AC 系列'));
  const journalIndex = headings.findIndex(text => text.includes('保養專欄'));

  expect(popularIndex).toBeGreaterThanOrEqual(0);
  expect(aboutIndex).toBeGreaterThan(popularIndex);
  expect(memoryIndex).toBeGreaterThan(aboutIndex);
  expect(essentialIndex).toBeGreaterThan(memoryIndex);
  expect(acIndex).toBeGreaterThan(essentialIndex);
  expect(journalIndex).toBeGreaterThan(acIndex);
  await expect(page.getByRole('heading', { name: '精選商品' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '四大系列' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '呼吸系列' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '瀏覽全部專欄 →' })).toBeVisible();
  await expect(page.getByText(/min read/i)).toHaveCount(0);
  await expect(page.getByRole('button', { name: '上一組記憶系列商品' })).toHaveCount(0);

  await page.getByRole('button', { name: '瀏覽記憶系列商品' }).click();
  await expect(page).toHaveURL(/\/shop\/series\/cell$/);
});

test('不存在的活動網址顯示首頁時，輪播和品牌照片可從網站根目錄載入', async ({ page }) => {
  await page.goto('/event/limit');

  const images = page.locator('.home-hero img, img[src$="/about-eclado-clinic.jpg"]');
  await expect(images).toHaveCount(4);
  expect(await images.evaluateAll(elements => elements.map(image => new URL((image as HTMLImageElement).src).pathname))).toEqual([
    '/assets/images/hero-cover.jpg',
    '/assets/images/hero-cover-2.png',
    '/assets/images/hero-cover-3.jpg',
    '/assets/images/about-eclado-clinic.jpg',
  ]);
  await expect.poll(() => images.evaluateAll(elements => elements.every(image => (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
});

test('首頁第一張與第三張輪播的探索系列按鈕皆前往商城', async ({ page }) => {
  for (const slide of [1, 3]) {
    await page.goto('/');
    await page.getByRole('button', { name: `查看首頁輪播第 ${slide} 張`, exact: true }).click();
    const hero = page.locator('.home-hero');
    await expect(hero.getByRole('heading', { level: 1 })).toContainText(slide === 1 ? 'No.1 Pro Brand.' : 'Beyond Limits.');
    await hero.getByRole('button', { name: '探索系列', exact: true }).click();
    await expect(page).toHaveURL('/shop');
    await expect(page.getByRole('heading', { level: 1, name: '全部產品', exact: true })).toBeVisible();
  }
});

test('首頁專欄可進入完整文章、列表及上一篇下一篇且不顯示閱讀時間', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: /卸妝後還要洗臉嗎/ }).first().click();

  await expect(page).toHaveURL(/\/journal\/double-cleansing-guide$/);
  await expect(page.getByRole('heading', { level:1, name:'卸妝後還要洗臉嗎？3 種情境判斷要不要二次清潔' })).toBeVisible();
  await expect(page).toHaveTitle(/卸妝後還要洗臉嗎.*ECLADO 保養專欄/);
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /用了卸妝油或卸妝膏/);
  await expect(page.getByText('3 種情境快速判斷')).toBeVisible();
  await expect(page.getByText('卸妝油、卸妝膏的重點在乳化與沖洗')).toBeVisible();
  await expect(page.getByText(/min read|分鐘閱讀/i)).toHaveCount(0);

  await page.getByRole('link', { name:/下一篇/ }).click();
  await expect(page).toHaveURL(/\/journal\/ampoule-mask-routine$/);
  await expect(page.getByRole('heading', { level:1, name:/安瓶怎麼用？安瓶、精華與面膜/ })).toBeVisible();

  await page.getByRole('link', { name:'保養專欄', exact:true }).click();
  await expect(page).toHaveURL(/\/journal$/);
  await expect(page.getByRole('heading', { level:1, name:'保養專欄' })).toBeVisible();
  await expect(page.locator('.journal-list-grid > a')).toHaveCount(8);
  await expect(page.getByText(/min read|分鐘閱讀/i)).toHaveCount(0);
});

test('首頁頁尾訪客訂單查詢可進入查詢頁並返回首頁', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: '訪客訂單查詢' }).click();
  await expect(page).toHaveURL(/\/order-lookup$/);
  await expect(page.getByRole('heading', { name: '訪客訂單查詢' })).toBeVisible();
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page).toHaveURL(/\/$/);
});

test('從登入頁進入訪客訂單查詢時返回登入頁', async ({ page }) => {
  await page.goto('/login');
  await page.getByRole('button', { name: '訪客訂單查詢' }).click();
  await expect(page).toHaveURL(/\/order-lookup$/);
  await page.getByRole('button', { name: '返回' }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('商品 API 尚未完成時不顯示內建 fallback 商品', async ({ page }) => {
  await mockEcladoApis(page, {
    productResponseDelayMs: 900,
    products: [{
      id: 101,
      name: 'Published Product',
      name_zh: '資料庫上架商品',
      category: '其他',
      size: '30ml',
      stock: 5,
      price: 1000,
      pro_price: 800,
      is_pro_only: false,
      active: true,
    }],
    promotions: [],
  });

  await page.goto('/shop');
  await expect(page.getByRole('status').filter({ hasText: '商品載入中…' })).toBeVisible();
  await expect(page.getByText('深層清潔泡沫洗面乳')).toHaveCount(0);
  await expect(page.getByText('金流測試商品')).toHaveCount(0);
  await expect(page.getByText('資料庫上架商品 · 30ml')).toBeVisible();
});

test('聯絡我們與隱私權由前台 SPA 路由呈現', async ({ page }) => {
  await page.goto('/contact');
  await expect(page).toHaveURL(/\/contact$/);
  await expect(page.getByRole('heading', { name: '聯絡我們' })).toBeVisible();
  await expect(page.getByRole('link', { name: /LINE 官方帳號/ })).toHaveAttribute('href', 'https://lin.ee/5RLUjni');

  await page.goto('/privacy');
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(page.getByRole('heading', { name: '隱私權政策' })).toBeVisible();
  await expect(page.getByText('LINE 官方帳號（@ecladotaiwan）')).toBeVisible();
  await expect(page.getByText('LINE 官方帳號：@ecladotaiwan')).toBeVisible();
  await expect(page.getByText('電子郵件：ecladotaiwan@gmail.com')).toBeVisible();
});

test('購物說明的退款問答連到官方 LINE 客服', async ({ page }) => {
  await page.goto('/info');
  await page.getByRole('button', { name: '常見問題' }).click();
  await expect(page.getByText('商品可以退款嗎？')).toBeVisible();
  await expect(page.getByRole('link', { name: '官方 LINE 聯繫客服' })).toHaveAttribute('href', 'https://lin.ee/5RLUjni');
});

test('LINE 登入結帳回來後會回到結帳頁', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('line-checkout@example.com'),
    profiles: [profile('consumer', 'line-checkout@example.com')],
  });
  await page.addInitScript(() => {
    window.sessionStorage.setItem('eclado_checkout_login_redirect', 'checkout');
    window.sessionStorage.setItem('eclado_line_login_pending', '1');
  });

  await page.goto('/line-callback#access_token=mock-access-token&refresh_token=mock-refresh-token&expires_in=3600&token_type=bearer&type=magiclink');

  await expect(page).toHaveURL(/\/checkout$/);
  await expect(page.getByRole('heading', { name: '結帳' })).toBeVisible();
});

test('LINE magic link 即使遺失 pending sessionStorage 仍會回到首頁', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('line-home@example.com'),
    profiles: [profile('consumer', 'line-home@example.com')],
  });

  await page.goto('/login#access_token=mock-access-token&refresh_token=mock-refresh-token&expires_in=3600&token_type=bearer&type=magiclink');

  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('button', { name: '會員專區' })).toContainText('E2E 會員');
});

test('商城瀏覽、商品詳情、一般會員價格與院線商品限制', async ({ page }) => {
  await page.goto('/shop');
  await expect(page.getByText('胜肽修護精華液').first()).toBeVisible();
  await expect(page.getByText('NT$ 3,980').first()).toBeVisible();

  await page.getByText('NK細胞活化安瓶').first().click();
  await expect(page).toHaveURL(/\/products\/nk-cell-activator$/);
  await expect(page.getByText('院線專業商品')).toBeVisible();
  await expect(page.getByText('院線專業集中護理')).toBeVisible();
  const lineLink = page.getByRole('link', { name: '私訊 LINE 官方詢問' });
  await expect(lineLink).toBeVisible();
  await expect(lineLink).toHaveAttribute('href', 'https://lin.ee/5RLUjni');
  await expect(page.getByRole('button', { name: /加入購物車/ })).toHaveCount(0);
});

test('商品具有可分享唯一路徑，重新整理與返回列表皆正常', async ({ page }) => {
  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page).toHaveURL(/\/products\/peptide-fixed-url$/);
  await expect(page.getByRole('heading', { name: '胜肽修護精華液' })).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(/\/products\/peptide-fixed-url$/);
  await expect(page.getByRole('heading', { name: '胜肽修護精華液' })).toBeVisible();

  await page.goto('/products/peptide-repair-serum');
  await expect(page).toHaveURL(/\/products\/peptide-fixed-url$/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://ecladotaiwan.com/products/peptide-fixed-url');

  await page.getByRole('button', { name: '返回商品列表' }).click();
  await expect(page).toHaveURL(/\/shop$/);

  await page.goto('/products/not-a-real-product');
  await expect(page.getByRole('heading', { name: '找不到此商品' })).toBeVisible();
});

test('商品新分類正確，院線商品不重複出現在一般分類', async ({ page }) => {
  await page.goto('/shop');

  await page.getByRole('link', { name: '安瓶精華', exact: true }).click();
  await expect(page.getByText('胜肽修護精華液').first()).toBeVisible();
  await expect(page.getByText('急救修護安瓶組').first()).toBeVisible();
  await expect(page.getByText('NK細胞活化安瓶').first()).toHaveCount(0);

  await page.getByRole('link', { name: '院線課程儀器', exact: true }).click();
  await expect(page.getByText('NK細胞活化安瓶').first()).toBeVisible();
  await expect(page.getByText('急救修護安瓶組').first()).toHaveCount(0);

  await page.getByRole('link', { name: '其他', exact: true }).click();
  await expect(page.getByText('此分類暫無商品，歡迎瀏覽其他分類。')).toBeVisible();
});

for (const role of ['consumer', 'distributor']) {
  test(`試用包獨立列出並保留 ${role} 的價格與購買資格`, async ({ page, isMobile }) => {
    const trialPack = {
      ...mockProducts[6],
      id: 145,
      slug: 'test-trial-pack',
      category: '院線課程儀器（含試用包）',
      series: '試用包',
      name_zh: '記憶修護霜（試用包）',
      size: '2g × 50 包',
      price: 1200,
      pro_price: 850,
      stock: 12,
    };
    const migratedTrialPack = {
      ...trialPack,
      id: 146,
      slug: 'test-migrated-trial-pack',
      category: '試用包',
      name_zh: '溫和增效潔面乳（試用包）',
    };
    await mockEcladoApis(page, {
      authUser: authUser('trial-pack@example.com'),
      profiles: [profile(role, 'trial-pack@example.com')],
      products: [...mockProducts, trialPack, migratedTrialPack],
      promotions: [],
    });
    await page.goto('/shop/category/trial');
    const tabs = page.locator('.filter-tabs');
    expect((await tabs.getByRole('link').allTextContents()).slice(-3)).toEqual(['其他', '試用包', '院線課程儀器']);
    const rows = page.locator('.product-text-row');
    await expect(rows).toHaveCount(2);
    await expect(rows.locator('img')).toHaveCount(0);
    const row = rows.filter({ hasText: trialPack.name_zh });
    const productLink = row.getByRole('link', { name: trialPack.name_zh });
    await expect(productLink).toBeVisible();
    await expect(row.getByText(trialPack.size)).toBeVisible();

    const info = await row.locator('.product-text-row-info').boundingBox();
    const action = await row.locator('.product-text-row-action').boundingBox();
    expect(info).not.toBeNull();
    expect(action).not.toBeNull();
    if (isMobile) expect(action!.y).toBeGreaterThanOrEqual(info!.y + info!.height);
    else expect(action!.x).toBeGreaterThanOrEqual(info!.x + info!.width);
    expect(action!.x + action!.width).toBeLessThanOrEqual(page.viewportSize()!.width);

    if (role === 'distributor') {
      await expect(row.getByText('NT$ 553', { exact: true })).toBeVisible();
      await expect(row.getByText('經銷價・專業價6.5折')).toBeVisible();
      await row.getByRole('button', { name: '加入購物車' }).click();
      const drawer = await openCart(page);
      await expect(drawer.getByText(trialPack.name_zh)).toBeVisible();
      await drawer.getByRole('button', { name: '關閉購物車' }).click();
    } else {
      await expect(row.getByText('院線商品', { exact: true })).toBeVisible();
      await expect(row.getByText(/NT\$/)).toHaveCount(0);
      await expect(row.getByRole('button', { name: '加入購物車' })).toHaveCount(0);
    }

    await productLink.click();
    await expect(page).toHaveURL(/\/products\/test-trial-pack$/);
    await expect(page.getByRole('heading', { name: trialPack.name_zh })).toBeVisible();
    await expect(page.getByRole('img', { name: trialPack.name_zh })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: '麵包屑' }).getByRole('link', { name: '試用包' })).toHaveAttribute('href', '/shop/category/trial');
    await page.goto('/shop/category/professional');
    await expect(page.locator('.g4lg').getByRole('link', { name: '查看NK細胞活化安瓶', exact: true })).toBeVisible();
    await expect(page.getByText(trialPack.name_zh)).toHaveCount(0);
    await expect(page.getByText(migratedTrialPack.name_zh)).toHaveCount(0);
  });
}

test('購物車的試用包與載入失敗的商品保留對齊的暫無圖片欄位', async ({ page }) => {
  const regular = mockProducts[0];
  const broken = { ...mockProducts[1], image_url: 'https://example.com/cart-broken-image.png' };
  const trial = {
    ...mockProducts[6], id: 145, slug: 'cart-trial-pack', category: '試用包', series: '試用包',
    name_zh: '記憶修護霜（試用包）', size: '2g × 50 包', pro_price: 850,
    image_url: 'https://example.com/cart-trial-old-image.png',
  };
  await mockEcladoApis(page, {
    authUser: authUser('cart-preview@example.com'),
    profiles: [profile('distributor', 'cart-preview@example.com')],
    products: [regular, broken, trial],
    memberCartItems: [regular, broken, trial].map(({ id }) => ({ id, variantId: '', qty: 1 })),
    promotions: [],
  });
  const thumbnail = await sharp({ create: { width: 48, height: 48, channels: 3, background: '#46668a' } }).png().toBuffer();
  await page.route(regular.image_url, route => route.fulfill({ contentType: 'image/png', body: thumbnail }));
  await page.route(broken.image_url, route => route.fulfill({ status: 404 }));
  const trialRequests: string[] = [];
  page.on('request', request => {
    if (request.url() === trial.image_url) trialRequests.push(request.url());
  });

  await page.goto('/cart');
  const rows = page.getByTestId('cart-item');
  const regularRow = rows.filter({ hasText: regular.name_zh });
  await expect(regularRow.getByRole('img', { name: regular.name_zh })).toHaveJSProperty('naturalWidth', 48);
  await expect(rows.filter({ hasText: broken.name_zh }).getByRole('img', { name: '暫無圖片' })).toBeVisible();
  const trialRow = rows.filter({ hasText: trial.name_zh });
  await expect(trialRow.getByTestId('cart-item-specification')).toHaveText(trial.size);
  await expect(trialRow.getByRole('img', { name: '暫無圖片' })).toHaveText('暫無圖片');
  await expect(trialRow.locator('img')).toHaveCount(0);
  await expect(trialRow.getByRole('button', { name: '+', exact: true })).toBeVisible();
  const regularName = await regularRow.getByTestId('cart-item-name').boundingBox();
  const trialName = await trialRow.getByTestId('cart-item-name').boundingBox();
  expect(trialName?.x).toBeCloseTo(regularName!.x);
  expect(trialRequests).toHaveLength(0);

  await page.goto('/shop/category/trial');
  await expect(page.getByRole('heading', { name: '試用包', exact: true })).toBeVisible();
  const drawer = await openCart(page);
  const drawerTrialRow = drawer.getByTestId('cart-item').filter({ hasText: trial.name_zh });
  await expect(drawerTrialRow.getByTestId('cart-item-specification')).toHaveText(trial.size);
  await expect(drawerTrialRow.getByRole('img', { name: '暫無圖片' })).toBeVisible();
  expect(trialRequests).toHaveLength(0);
});

test('手機分類橫向選單會自動捲入目前選取項目', async ({ page, isMobile }) => {
  test.skip(!isMobile, '僅驗證手機版橫向分類列');

  await page.goto(`/shop?category=${encodeURIComponent('院線課程儀器（含試用包）')}`);

  const tabs = page.locator('.filter-tabs');
  const selectedCategory = page.getByRole('link', {
    name: '院線課程儀器',
    exact: true,
  });

  await expect(selectedCategory).toHaveAttribute('aria-current', 'page');
  await expect.poll(async () => {
    const [tabsBox, selectedBox] = await Promise.all([
      tabs.boundingBox(),
      selectedCategory.boundingBox(),
    ]);
    if (!tabsBox || !selectedBox) return false;
    return selectedBox.x >= tabsBox.x - 1
      && selectedBox.x + selectedBox.width <= tabsBox.x + tabsBox.width + 1;
  }).toBe(true);
});

test('導覽列所有產品下拉分類會帶入商城分類並保留可分享網址', async ({ page, isMobile }) => {
  await page.goto('/');

  if (isMobile) {
    await page.locator('.nav-hamburger').getByRole('button').last().click();
    await page.getByRole('link', { name: '所有產品', exact: true }).click();
  } else {
    await page.getByRole('link', { name: '所有產品', exact: true }).hover();
  }

  await page.locator(isMobile ? '.mobile-drawer' : '.nav-desktop').getByRole('link', { name: '安瓶精華', exact: true }).click();
  await expect(page).toHaveURL(/\/shop\/category\/ampoule-serum$/);
  await expect(page.getByRole('link', { name: '安瓶精華', exact: true }).last()).toHaveCSS('font-weight', '500');
  await expect(page.getByText('胜肽修護精華液').first()).toBeVisible();
  await expect(page.getByText('NK細胞活化安瓶').first()).toHaveCount(0);

  await page.reload();
  await expect(page.getByText('胜肽修護精華液').first()).toBeVisible();
  await expect(page.getByText('NK細胞活化安瓶').first()).toHaveCount(0);
});

test('商城可在功效分類與系列分類間切換並保留系列網址', async ({ page }) => {
  await page.goto('/shop?view=series&series=Cell');

  await expect(page.locator('.filter-tabs').getByRole('link', { name: '呼吸', exact: true }))
    .toHaveAttribute('href', '/shop/series/respiration');

  await expect(page.getByRole('link', { name: '依系列分類', exact: true }).last()).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('link', { name: '記憶', exact: true }).last()).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText('胜肽修護精華液').first()).toBeVisible();
  await expect(page.getByText('深層清潔泡沫洗面乳').first()).toHaveCount(0);

  await page.reload();
  await expect(page.getByText('胜肽修護精華液').first()).toBeVisible();

  await page.getByRole('link', { name: '依功效分類', exact: true }).last().click();
  await expect(page).toHaveURL('/shop');
  await expect(page.getByText('深層清潔泡沫洗面乳').first()).toBeVisible();
});

test('後台以規格表格與交易式 RPC 儲存商品', async ({ page }) => {
  let savedRequest: Record<string, any> | null = null;
  const admin = authUser('ecladotaiwan@gmail.com');
  await mockEcladoApis(page, {
    authUser: admin,
    products: adminProductRows,
    productVariants: [
      {
        id: 201,
        product_id: 2,
        sku: 'SERUM-30',
        size: '30ml',
        price: 3980,
        pro_price: 2980,
        stock: 2,
        is_default: true,
        sort_order: 0,
        active: true,
      },
    ],
    orders: adminOrderRows,
    profiles: adminProfileRows,
    applications: adminApplicationRows,
    onProductWithVariantsSave: request => { savedRequest = request; },
  });

  await openAdminCatalog(page);
  await expect(page.getByText('批次圖片縮放', { exact: true })).toHaveCount(0);
  const productRow = page.getByRole('row').filter({ hasText: '胜肽修護精華液' });
  await productRow.getByRole('button', { name: '編輯' }).click();

  await expect(page.getByText('商品規格', { exact: true })).toBeVisible();
  await expect(page.getByText('商品列表圖片縮放', { exact: true })).toBeVisible();
  await expect(page.locator('#productSize')).toHaveCount(0);
  await expect(page.locator('#productPrice')).toHaveCount(0);
  await expect(page.locator('#productStock')).toHaveCount(0);
  await expect(page.locator('#productImage')).toHaveCount(0);
  await expect(page.locator('#productImageUrls')).toHaveCount(0);

  await page.getByRole('button', { name: '+ 新增規格' }).click();
  await page.getByLabel('規格 2 名稱').fill('100ml');
  await page.getByLabel('規格 2 SKU').fill('SERUM-100');
  await page.getByLabel('規格 2 市場價').fill('8800');
  await page.getByLabel('規格 2 專業價').fill('6600');
  await page.getByLabel('規格 2 庫存').fill('5');
  await page.getByLabel('規格 2 進貨 USD 單價').fill('12.34');
  await page.getByRole('button', { name: '儲存', exact: true }).click();

  await expect.poll(() => savedRequest).not.toBeNull();
  expect(savedRequest?.p_product?.id).toBe(2);
  expect(savedRequest?.p_product?.publication_status).toBe('active');
  expect(savedRequest?.p_product).not.toHaveProperty('image_url');
  expect(savedRequest?.p_product).not.toHaveProperty('image_urls');
  expect(savedRequest?.p_variants).toHaveLength(2);
  expect(savedRequest?.p_variants?.[1]).toMatchObject({
    sku: 'SERUM-100',
    size: '100ml',
    price: 8800,
    pro_price: 6600,
    stock: 5,
    is_default: false,
    sort_order: 1,
    active: true,
    procurement_unit_cost_usd: 12.34,
  });
  expect(savedRequest?.p_variants?.[0]?.procurement_unit_cost_usd).toBeNull();
});

test('後台新商品預設為草稿並提供五種發布狀態', async ({ page }) => {
  const admin = authUser('ecladotaiwan@gmail.com');
  await mockEcladoApis(page, {
    authUser: admin,
    products: adminProductRows,
    orders: adminOrderRows,
    profiles: adminProfileRows,
    applications: adminApplicationRows,
  });

  await openAdminCatalog(page);
  await expect(page.getByRole('button', { name: /^上架中/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^草稿/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^已下架/ })).toBeVisible();

  await page.getByRole('button', { name: '+ 新增商品' }).click();
  const status = page.locator('#productPublicationStatus');
  await expect(status).toHaveValue('draft');
  await expect(status.locator('option')).toHaveText([
    '草稿（前台不可見）',
    '正式上架',
    '活動限定（僅活動網址可見）',
    '贈品專用（僅由優惠活動加入訂單）',
    '已下架',
  ]);
  await expect(page.getByRole('button', { name: '建立草稿' })).toBeVisible();
});

for (const jpegFallback of [false, true]) {
test(`後台可上傳多圖、指定首圖並以 RPC 儲存圖片順序（${jpegFallback ? 'JPG 備援' : 'WebP'}）`, async ({ page }) => {
  if (jpegFallback) await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function(callback, type, quality) {
      if (type === 'image/webp') return callback(null);
      return original.call(this, callback, type, quality);
    };
  });
  let savedImagesRequest: Record<string, any> | null = null;
  let uploadedPath = '';
  const assetKey = '11111111-2222-4333-8444-555555555555';
  const admin = authUser('ecladotaiwan@gmail.com');
  await mockEcladoApis(page, {
    authUser: admin,
    products: adminProductRows.map(product => product.id === 2 ? { ...product, asset_key: assetKey } : product),
    productVariants: [
      { id: 201, product_id: 2, sku: 'SERUM-30', size: '30ml', price: 3980, pro_price: 2980, stock: 2, is_default: true, sort_order: 0, active: true },
    ],
    productImages: [
      { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', product_id: 2, storage_path: `products/${assetKey}/hero.webp`, alt_text: '原首圖', sort_order: 0, is_primary: true, active: true },
      { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', product_id: 2, storage_path: `products/${assetKey}/detail.webp`, alt_text: '原附圖', sort_order: 1, is_primary: false, active: true },
      { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', product_id: 2, storage_path: `products/${assetKey}/removed.webp`, alt_text: '已移除舊圖片', sort_order: 2, is_primary: false, active: false },
    ],
    orders: adminOrderRows,
    profiles: adminProfileRows,
    applications: adminApplicationRows,
    onProductImagesSave: request => { savedImagesRequest = request; },
    onProductImageUpload: path => { uploadedPath = path; },
  });

  await page.route('**/storage/v1/object/product-images/**', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    uploadedPath = route.request().url().split('/product-images/')[1];
    expect(route.request().postDataBuffer()?.toString('latin1')).toContain(`Content-Type: ${jpegFallback ? 'image/jpeg' : 'image/webp'}`);
    return route.fulfill({ json: { Key: `product-images/${uploadedPath}` } });
  });
  await openAdminCatalog(page);
  const productRow = page.getByRole('row').filter({ hasText: '胜肽修護精華液' });
  await productRow.getByRole('button', { name: '編輯' }).click();

  await expect(page.getByText('首圖', { exact: true })).toBeVisible();
  await expect(page.getByAltText('已移除舊圖片')).toHaveCount(0);
  await page.locator('#productImageFiles').setInputFiles({
    name: 'new-detail.webp',
    mimeType: 'image/webp',
    buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+AvzvAAAAAElFTkSuQmCC', 'base64'),
  });
  await expect(page.getByText('待上傳', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '設為首圖' }).nth(2).click();
  await page.getByRole('button', { name: '儲存', exact: true }).click();

  await expect.poll(() => uploadedPath).toContain(`products/${assetKey}/`);
  await expect.poll(() => savedImagesRequest).not.toBeNull();
  expect(uploadedPath).toMatch(jpegFallback ? /\.jpg$/ : /\.webp$/);
  expect(savedImagesRequest?.p_product_id).toBe(2);
  expect(savedImagesRequest?.p_images).toHaveLength(3);
  expect(savedImagesRequest?.p_images.filter((image: any) => image.is_primary)).toHaveLength(1);
  expect(savedImagesRequest?.p_images[2]).toMatchObject({
    original_name: 'new-detail.webp',
    mime_type: jpegFallback ? 'image/jpeg' : 'image/webp',
    is_primary: true,
    active: true,
  });
});

}

for (const scenario of [
  { role: 'pro', noticeLabel: '美容師', label: '專業價', priceLabel: 'NT$ 2,980', proOnlyButton: true },
  { role: 'instructor', noticeLabel: '師資', label: '師資價・專業價7折', priceLabel: 'NT$ 2,086', proOnlyButton: true },
  { role: 'distributor', noticeLabel: '經銷商', label: '經銷價・專業價6.5折', priceLabel: 'NT$ 1,937', proOnlyButton: true },
]) {
  test(`會員角色價格：${scenario.role} 看到對應價格並可購買院線商品`, async ({ page }) => {
    await mockEcladoApis(page, {
      authUser: authUser(`${scenario.role}@example.com`),
      profiles: [profile(scenario.role, `${scenario.role}@example.com`)],
    });

    await page.goto('/shop');
    await expect(page.getByText(scenario.label).first()).toBeVisible();
    await expect(page.getByText(scenario.priceLabel).first()).toBeVisible();

    await page.getByText('NK細胞活化安瓶').first().click();
    await expect(page.getByText('院線專業集中護理')).toBeVisible();
    await expect(page.getByRole('button', { name: /加入購物車/ })).toBeVisible();

    await page.goto('/info');
    await expect(page.getByRole('button', { name: '會員購物須知', exact: true })).toBeVisible();
    await page.getByRole('button', { name: '會員購物須知', exact: true }).click();
    await expect(page.getByRole('heading', { name: `${scenario.noticeLabel}－購物規範` })).toBeVisible();
    await expect(page.getByText('單筆訂單折扣後商品小計滿 NT$10,000 享免運優惠。')).toBeVisible();
    await page.getByRole('button', { name: '運送方式', exact: true }).click();
    await expect(page.getByText(/單筆訂單折扣後商品小計滿 NT\$10,000 免運/)).toBeVisible();
  });
}

for (const role of ['staff', 'consumer']) {
  test(`會員身分尚未載入時保留院線購物車，確認 ${role} 身分後才校驗購買資格`, async ({ page }) => {
    await mockEcladoApis(page, {
      authUser: authUser(`${role}-slow@example.com`),
      profiles: [profile(role, `${role}-slow@example.com`)],
      promotions: [],
    });
    let releaseProfile!: () => void;
    const profileGate = new Promise<void>(resolve => { releaseProfile = resolve; });
    await page.route('**/rest/v1/profiles**', async route => {
      await profileGate;
      await route.fallback();
    });
    await page.addInitScript(() => {
      if (!sessionStorage.getItem('seeded-slow-profile-cart')) {
        localStorage.setItem('eclado_cart_v1', JSON.stringify([{ id: 7, qty: 2 }]));
        sessionStorage.setItem('seeded-slow-profile-cart', '1');
      }
    });
    try {
      await page.goto('/shop');
      await expect(page.getByText('胜肽修護精華液 · 30ml', { exact: true })).toBeVisible();
      await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('eclado_cart_v1') || '[]').map((item: any) => item.id))).toEqual([7]);
    } finally {
      releaseProfile();
    }
    await expect(page.locator('nav').getByRole('button', { name: '會員專區' })).toBeVisible();
    await page.goto('/cart');
    if (role === 'staff') {
      await expect(page.getByText('NK細胞活化安瓶', { exact: true })).toBeVisible();
      await expect(page.getByTestId('cart-shipping-progress')).toContainText('內部人員固定免運');
      await expect(page.getByRole('button', { name: '前往結帳', exact: true })).toBeEnabled();
    } else {
      await expect(page.getByText('購物車還沒有商品')).toBeVisible();
      await expect(page.getByRole('button', { name: '前往結帳', exact: true })).toHaveCount(0);
    }
  });
}

test('內部人員以專業價五折購買院線商品，低於五千仍可免運下單', async ({ page }) => {
  const paymentAmounts: number[] = [];
  await mockEcladoApis(page, {
    authUser: authUser('staff@example.com'),
    profiles: [profile('staff', 'staff@example.com')],
    promotions: [],
    onPaymentRequest: payment => paymentAmounts.push(Number(payment.amount)),
  });

  await page.goto('/shop');
  await expect(page.getByText('內部價・專業價5折').first()).toBeVisible();

  await page.getByText('NK細胞活化安瓶').first().click();
  await expect(page.getByText('NT$ 3,300', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /加入購物車/ })).toBeVisible();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('eclado_member_cart_v1:user-e2e-member:cache') || '{"items":[]}').items.length)).toBeGreaterThan(0);
  await page.goto('/cart');
  await expect(page.getByText('免運', { exact: true })).toBeVisible();
  await expect(page.getByTestId('cart-shipping-progress')).toContainText('內部人員固定免運');
  await proceedToCheckout(page);

  await page.locator('#checkout-name').fill('測試收件人');
  await page.locator('#checkout-phone').fill('0912345678');
  await page.locator('#checkout-email').fill('staff@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('測試路 1 號');
  await page.getByRole('button', { name: '繼續確認付款', exact: true }).click();
  await expect(page.getByText(/目前待出貨.*追加後/)).toHaveCount(0);
  await page.getByRole('button', { name: '確認訂單', exact: true }).click();
  await expect(page.getByRole('heading', { name: '請完成付款' })).toBeVisible();
  expect(paymentAmounts).toEqual([3300]);

  await page.goto('/info');
  await page.getByRole('button', { name: '會員購物須知', exact: true }).click();
  await expect(page.getByRole('heading', { name: '內部人員－購物規範' })).toBeVisible();
  await expect(page.getByText('運費說明', { exact: true })).toBeVisible();
  await expect(page.getByText(/內部人員固定免運/)).toBeVisible();
  await expect(page.getByText('最低訂購金額', { exact: true })).toHaveCount(0);
});

for (const role of ['instructor', 'distributor', 'staff']) {
  test(`固定專業價商品不套用 ${role} 身分倍率`, async ({ page }) => {
    const goldPatch = {
      id: 88,
      slug: 'gold-patch',
      name: 'Gold Patch',
      name_zh: '金箔片',
      category: '院線課程儀器（含試用包）',
      size: '50片／盒',
      stock: 10,
      is_pro_only: true,
      price: 5200,
      pro_price: 4000,
      apply_tier_multiplier: false,
      active: true,
    };
    await mockEcladoApis(page, {
      authUser: authUser(`${role}-fixed@example.com`),
      profiles: [profile(role, `${role}-fixed@example.com`)],
      products: [...mockProducts, goldPatch],
    });

    await page.goto('/shop');
    await page.getByRole('link', { name: '依功效分類' }).click();
    await page.getByRole('link', { name: '院線課程儀器', exact: true }).click();
    const card = page.getByText('金箔片 · 50片／盒').locator('xpath=ancestor::div[2]');
    await expect(card.getByText('NT$ 4,000')).toBeVisible();
    await expect(card.getByText('固定專業價')).toBeVisible();
  });
}

test('一般會員不顯示會員購物須知', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('consumer@example.com'),
    profiles: [profile('consumer', 'consumer@example.com')],
  });

  await page.goto('/info');
  await expect(page.getByRole('button', { name: '會員購物須知', exact: true })).toHaveCount(0);
});

test('專業會員購物車即時提示最低訂購與免運門檻', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('pro@example.com'),
    profiles: [profile('pro', 'pro@example.com')],
    promotions: [],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  const cartDrawer = await openCart(page);

  const professionalStatus = cartDrawer.getByTestId('cart-shipping-progress');
  const summaryHeader = cartDrawer.getByTestId('cart-summary-header');
  await expect(professionalStatus).toHaveText('尚差 NT$2,020 可達最低訂購門檻。');
  await expect(summaryHeader.getByRole('heading', { name: '訂單摘要' })).toBeVisible();
  await expect(summaryHeader.getByTestId('cart-shipping-progress')).toBeVisible();
  await expect(summaryHeader).toHaveCSS('display', 'flex');
  await expect(professionalStatus).toHaveCSS('border-left-width', '1px');
  await expect(professionalStatus).toHaveCSS('border-left-style', 'solid');
  await expect(cartDrawer.getByRole('button', { name: '前往結帳' })).toBeDisabled();

  const increaseQuantity = cartDrawer.getByRole('button', { name: '+' });
  await increaseQuantity.click();
  await expect(professionalStatus).toHaveText('再消費 NT$4,040 即享免運');
  await expect(professionalStatus).toHaveCSS('border-left-width', '4px');
  await expect(cartDrawer.getByText('NT$ 120', { exact: true })).toBeVisible();

  await increaseQuantity.click();
  await expect(professionalStatus).toHaveText('再消費 NT$1,060 即享免運');
  await increaseQuantity.click();
  await expect(professionalStatus).toHaveText('✓ 已享免運優惠。');
  await expect(cartDrawer.getByText('免運', { exact: true })).toBeVisible();
  await expect(cartDrawer.getByRole('button', { name: '前往結帳' })).toBeEnabled();
});

test('專業會員有已付款可追加批次時低於五千仍可結帳且不重複收運費', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('pro-additional@example.com'),
    profiles: [profile('pro', 'pro-additional@example.com')],
    promotions: [],
    myAppendableShippingGroup: {
      id: '11111111-2222-4333-8444-555555555555',
      status: 'open',
      original_order_id: 'ECL-PAID-ORIGINAL',
      original_shipping_amount: 120,
      effective_total: 8000,
      valid_order_count: 1,
      pending_order_count: 0,
      free_shipping: false,
      shipping_refunded: false,
    },
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  const cartDrawer = await openCart(page);
  await expect(cartDrawer.getByRole('button', { name: '前往結帳' })).toBeEnabled();
  await expect(cartDrawer.getByText(/本次追加後將達 NT\$10,000 免運門檻/)).toBeVisible();
  await expect(cartDrawer.getByText('免運', { exact: true })).toBeVisible();
  await cartDrawer.getByRole('button', { name: '前往結帳' }).click();

  await page.getByLabel('收件人姓名（請填寫證件上的姓名）').fill('追加測試');
  await page.getByLabel('手機號碼').fill('0912345678');
  await page.getByLabel('電子信箱').fill('pro-additional@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('追加路 1 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();

  const combinedSummary = page.getByTestId('combined-shipping-summary');
  await expect(combinedSummary).toContainText('目前待出貨 NT$ 8,000');
  await expect(combinedSummary).toContainText('本次追加 NT$ 2,980');
  await expect(combinedSummary).toContainText('追加後 NT$ 10,980');
});

test('DB 的 is_pro_only=true 會讓原本公開商品變院線限定', async ({ page }) => {
  // 模擬 DB 回傳 is_pro_only: true，前端應依權威商品資料限制非專業會員。
  await mockEcladoApis(page, {
    products: mockProducts.map(p => p.id === 2 ? { ...p, is_pro_only: true } : p),
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByText('院線專業商品')).toBeVisible();
  const descriptionTop = await page.getByText('商品描述', { exact: true }).evaluate(element => element.getBoundingClientRect().top);
  const featureTop = await page.getByText('商品特色', { exact: true }).evaluate(element => element.getBoundingClientRect().top);
  expect(descriptionTop).toBeLessThan(featureTop);
  await expect(page.getByText('多重胜肽複合修護')).toBeVisible();
  await expect(page.getByRole('button', { name: /加入購物車/ })).toHaveCount(0);
});

test('商品介紹首張提前載入，後續圖片在距畫面 1,000 px 內開始下載', async ({ page }) => {
  const product = {
    ...mockProducts[1],
    description_image: ['first.png', 'second.png'].map(file => ({
      storage_path: `products/intro/${file}`,
      width: 1080,
      height: 1350,
    })),
  };
  await mockEcladoApis(page, { products: [product], promotions: [] });
  const png = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: '#46668a' } }).png().toBuffer();
  const fulfillImage = (route: Route) => route.fulfill({ contentType: 'image/png', body: png });
  await page.route(product.image_url, fulfillImage);

  const requests: string[] = [];
  let releaseFirstImage!: () => void;
  const firstImage = new Promise<void>(resolve => { releaseFirstImage = resolve; });
  await page.route('**/storage/v1/object/product-description-images/**', async route => {
    const file = new URL(route.request().url()).pathname.split('/').pop() || '';
    requests.push(file);
    if (file === 'first.png') await firstImage;
    else await new Promise(resolve => setTimeout(resolve, 200));
    await fulfillImage(route);
  });

  try {
    await page.goto(`/products/${product.slug}`);
    await expect.poll(() => requests).toEqual(['first.png']);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect(page.getByRole('heading', { name: product.name_zh })).toBeVisible();
    await expect(page.getByText(product.description, { exact: true })).toBeVisible();
    await expect(page.getByText('NT$ 3,980', { exact: true })).toBeVisible();
    await expect(page.getByRole('img', { name: product.name_zh, exact: true }).first()).toHaveJSProperty('naturalWidth', 1080);
    await expect(page.getByRole('region', { name: '商品介紹' }).getByRole('img')).toHaveCount(0);
  } finally {
    releaseFirstImage();
  }

  const details = page.getByRole('region', { name: '商品介紹' });
  const second = details.locator('.product-description-images > :nth-child(2)');
  const scrollToDistance = (distance: number) => second.evaluate(async (element, target) => {
    window.scrollBy({ top: element.getBoundingClientRect().top - window.innerHeight - target, behavior: 'instant' });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return Math.round(element.getBoundingClientRect().top - window.innerHeight);
  }, distance);

  await expect(details.getByRole('img').first()).toHaveJSProperty('naturalWidth', 1080);
  expect(await scrollToDistance(1020)).toBeGreaterThan(1000);
  expect(requests).toEqual(['first.png']);
  const distance = await scrollToDistance(950);
  expect(distance).toBeGreaterThan(500);
  expect(distance).toBeLessThan(1000);
  await expect.poll(() => requests).toEqual(['first.png', 'second.png']);

  const loadedOnEntry = await second.evaluate(element => {
    const container = element.parentElement!;
    const startY = window.scrollY;
    const startTime = performance.now();
    return new Promise<boolean>(resolve => {
      function scrollFrame(now: number) {
        const progress = Math.min(1, (now - startTime) / 450);
        window.scrollTo({ top: startY + 1000 * progress, behavior: 'instant' });
        const slice = container.children[1];
        if (slice.getBoundingClientRect().top < window.innerHeight || progress === 1) {
          resolve(slice instanceof HTMLImageElement && slice.complete && slice.naturalWidth === 1080);
          return;
        }
        requestAnimationFrame(scrollFrame);
      }
      requestAnimationFrame(scrollFrame);
    });
  });
  expect(loadedOnEntry).toBe(true);
  const secondImage = details.getByRole('img').nth(1);
  await expect(secondImage).toHaveJSProperty('naturalWidth', 1080);
  await expect(secondImage).toBeInViewport();
  await expect(details).toHaveText('');
});

for (const role of ['guest', 'consumer', 'pro']) {
  test(`院線長圖與價格依會員身分顯示（${role}）`, async ({ page }) => {
    const product = {
      ...mockProducts[1],
      is_pro_only: true,
      description_image: { storage_path: 'products/professional/intro.png', width: 10, height: 10 },
    };
    await mockEcladoApis(page, {
      products: [product],
      authUser: role === 'guest' ? null : authUser('member@example.com'),
      profiles: role === 'guest' ? [] : [profile(role)],
      promotions: [],
    });
    let requests = 0;
    await page.route('**/storage/v1/object/product-description-images/**', async route => {
      requests++;
      await route.fulfill({
        contentType: 'image/png',
        body: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jAx0AAAAASUVORK5CYII=', 'base64'),
      });
    });

    await page.goto(`/products/${product.slug}`);
    const details = page.getByRole('region', { name: '商品介紹' });
    await expect(page.getByRole('heading', { name: product.name_zh })).toBeVisible();
    await expect(page.getByText('商品描述', { exact: true })).toBeVisible();
    if (role === 'pro') {
      await expect(page.getByText('NT$ 2,980', { exact: true })).toBeVisible();
      await details.scrollIntoViewIfNeeded();
      await expect(details.getByRole('img')).toHaveJSProperty('naturalWidth', 1);
      expect(requests).toBeGreaterThan(0);
    } else {
      await expect(page.getByText('院線專業商品')).toBeVisible();
      await expect(page.getByText(/NT\$\s*(2,980|3,980)/)).toHaveCount(0);
      await expect(details).toHaveCount(0);
      expect(requests).toBe(0);
    }
  });
}

test('DB 的 price 覆蓋寫死的售價', async ({ page }) => {
  // 商品價格完全依 DB 回傳值顯示。
  await mockEcladoApis(page, {
    products: mockProducts.map(p => p.id === 2 ? { ...p, price: 2999 } : p),
    promotions: [],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByText('NT$ 2,999').first()).toBeVisible();
});

test('Storage 商品圖片優先於舊欄位，並套用首圖、排序與停用規則', async ({ page }) => {
  await mockEcladoApis(page, {
    productImages: [
      {
        id: 'image-secondary',
        product_id: 2,
        storage_path: 'products/asset-2/detail.webp',
        alt_text: '胜肽修護精華液細節圖',
        sort_order: 0,
        is_primary: false,
        active: true,
      },
      {
        id: 'image-primary',
        product_id: 2,
        storage_path: 'products/asset-2/hero.webp',
        alt_text: '胜肽修護精華液主圖',
        sort_order: 1,
        is_primary: true,
        active: true,
      },
      {
        id: 'image-inactive',
        product_id: 2,
        storage_path: 'products/asset-2/inactive.webp',
        alt_text: '停用圖片',
        sort_order: 2,
        is_primary: false,
        active: false,
      },
    ],
    promotions: [],
  });

  await page.goto('/shop');
  const cardImage = page.getByAltText('胜肽修護精華液').first();
  await expect(cardImage).toHaveAttribute(
    'src',
    /\/storage\/v1\/object\/public\/product-images\/products\/asset-2\/hero\.webp$/,
  );

  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
    'content',
    /\/storage\/v1\/object\/public\/product-images\/products\/asset-2\/hero\.webp$/,
  );
  await expect(page.getByRole('button', { name: '查看商品圖片 1' })).toBeVisible();
  await expect(page.getByRole('button', { name: '查看商品圖片 2' })).toBeVisible();
  await expect(page.getByRole('button', { name: '查看商品圖片 3' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '查看商品圖片 1' }).locator('img')).toHaveAttribute(
    'src',
    /\/storage\/v1\/object\/public\/product-images\/products\/asset-2\/hero\.webp$/,
  );
});

test('商品多容量規格可切換價格並分開加入購物車', async ({ page }) => {
  await mockEcladoApis(page, {
    products: mockProducts.map(product => product.id === 2 ? {
      ...product,
      variants: [
        { id: 'legacy-json', size: '舊 JSON 規格', price: 9999, proPrice: 8888, stock: 99, isDefault: true },
      ],
    } : product),
    productVariants: [
      { id: 201, product_id: 2, size: '30ml', price: 3980, pro_price: 2980, stock: 2, is_default: true, sort_order: 1, active: true },
      { id: 202, product_id: 2, size: '60ml', price: 6880, pro_price: 5200, stock: 4, is_default: false, sort_order: 2, active: true },
      { id: 203, product_id: 2, size: '停用規格', price: 1, pro_price: 1, stock: 1, is_default: false, sort_order: 3, active: false },
    ],
    promotions: [],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByText('容量規格')).toBeVisible();
  await expect(page.getByRole('button', { name: '30ml' })).toBeVisible();
  await expect(page.getByRole('button', { name: '舊 JSON 規格' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '停用規格' })).toHaveCount(0);
  await page.getByRole('button', { name: '60ml' }).click();
  await expect(page.getByText('Peptide Repair Serum · 60ml')).toBeVisible();
  await expect(page.getByText('NT$ 6,880').first()).toBeVisible();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  const cartDrawer = await openCart(page);
  await expect(cartDrawer.getByText('胜肽修護精華液', { exact: false })).toBeVisible();
  await expect(cartDrawer.getByText('60ml', { exact: false })).toBeVisible();
  await expect(cartDrawer.getByText('NT$ 6,880').first()).toBeVisible();
});

test('DB 新增的無圖商品會顯示在商城，單品分享縮圖使用 Logo', async ({ page }) => {
  await mockEcladoApis(page, {
    products: [
      ...mockProducts,
      {
        id: 10,
        name: 'New Hydration Cream',
        name_zh: '新款保濕乳霜',
        category: '面霜',
        size: '50ml',
        price: 1880,
        pro_price: 1380,
        stock: 12,
        min_stock: 3,
        is_pro_only: false,
        image_url: null,
        description: '新增商品測試',
        skin_type: '全膚質',
        ingredients: '玻尿酸',
        features: ['保濕'],
        active: true,
      },
    ],
    promotions: [],
  });

  await page.goto('/shop');
  const productLink = page.getByRole('link', { name: '新款保濕乳霜 · 50ml', exact: true });
  await expect(productLink).toBeVisible();
  const shareImage = page.locator('meta[property="og:image"]');
  await expect(shareImage).toHaveAttribute('content', 'https://ecladotaiwan.com/assets/images/shop-hero-cleansing-wide.png');
  await productLink.click();
  await expect(page.getByText('新增商品測試')).toBeVisible();
  await expect(page.getByText('NT$ 1,880').first()).toBeVisible();
  await expect(shareImage).toHaveAttribute('content', 'https://ecladotaiwan.com/assets/images/logo.jpg');
});

test('DB 下架的商品不會顯示在商城', async ({ page }) => {
  await mockEcladoApis(page, {
    products: mockProducts.map(product => product.id === 2 ? { ...product, active: false } : product),
    promotions: [],
  });

  await page.goto('/shop');
  await expect(page.getByText('胜肽修護精華液')).toHaveCount(0);
});

test('購物車中的商品收到下架更新後會被移除', async ({ page }) => {
  let products = [...mockProducts];
  await mockEcladoApis(page, {
    products: () => products,
    promotions: [],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  const cartDrawer = await openCart(page);
  await expect(cartDrawer.getByText('胜肽修護精華液', { exact: false })).toBeVisible();

  products = products.map(product => product.id === 2 ? { ...product, active: false } : product);
  await triggerProductsRealtime(page);

  await expect(cartDrawer.getByText('購物車還沒有商品')).toBeVisible();
});

test('購物車中的商品價格變更後會以最新價格重算', async ({ page }) => {
  let products = [...mockProducts];
  await mockEcladoApis(page, {
    products: () => products,
    promotions: [],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await expect(page.getByText('NT$ 3,980').first()).toBeVisible();

  products = products.map(product => product.id === 2 ? { ...product, price: 2999 } : product);
  await triggerProductsRealtime(page);

  await expect(page.getByText('NT$ 2,999').first()).toBeVisible();
});

test('購物車中的商品變成院線限定後一般會員不可繼續結帳', async ({ page }) => {
  let products = [...mockProducts];
  await mockEcladoApis(page, {
    products: () => products,
    promotions: [],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);

  products = products.map(product => product.id === 2 ? { ...product, is_pro_only: true } : product);
  await triggerProductsRealtime(page);

  await expect(page.getByText('購物車還沒有商品')).toBeVisible();
  await expect(page.getByRole('button', { name: /前往結帳/ })).toHaveCount(0);
});

test('購物車中的商品庫存變成零時會同步顯示預購', async ({ page }) => {
  let products = [...mockProducts];
  await mockEcladoApis(page, {
    products: () => products,
    promotions: [],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await expect(page.getByText(/現貨商品/).first()).toBeVisible();

  products = products.map(product => product.id === 2 ? { ...product, stock: 0 } : product);
  await triggerProductsRealtime(page);

  await expect(page.getByText(/預購商品/).first()).toBeVisible();
});

test('現貨、預購、活動折扣與購物車操作', async ({ page }) => {
  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByText(/現貨商品/).first()).toBeVisible();
  await expect(page.getByText('限時優惠')).toBeVisible();
  await page.getByRole('button', { name: /加入購物車/ }).click();

  await openCart(page);
  const cartDrawer = page.getByRole('dialog', { name: '購物車' });
  await expect(cartDrawer.getByTestId('cart-item-name')).toHaveText('胜肽修護精華液');
  await expect(cartDrawer.getByTestId('cart-item-specification')).toHaveText('30ml');
  await expect(cartDrawer.getByText('Peptide Repair Serum', { exact: true })).toHaveCount(0);
  await expect(cartDrawer.getByText('E2E 測試活動')).toBeVisible();
  await expect(cartDrawer.getByText('NT$ 3,702')).toBeVisible();

  await cartDrawer.getByRole('button', { name: '+' }).first().click();
  await expect(cartDrawer.getByText('NT$ 7,284')).toBeVisible();

  await cartDrawer.getByRole('button', { name: /移除/ }).click();
  await expect(cartDrawer.getByText('購物車還沒有商品')).toBeVisible();
});

test('優惠券專用活動不會在輸入優惠碼前當成自動折扣', async ({ page }) => {
  await mockEcladoApis(page, {
    promotions: [{ ...activePromotion, activation_type: 'coupon_only' }],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByText('限時優惠')).toHaveCount(0);
  await page.getByRole('button', { name: /加入購物車/ }).click();

  const cartDrawer = await openCart(page);
  await expect(cartDrawer.getByText('E2E 測試活動')).toHaveCount(0);
  await expect(cartDrawer.getByText('目前有限時優惠，此購物車尚未套用折扣，請確認商品是否符合活動條件。')).toHaveCount(0);
  await expect(cartDrawer.getByText('NT$ 3,980').last()).toBeVisible();
});

for (const scenario of [
  { name:'滿 3 件折 300 元', benefit_type:'fixed_discount', threshold_type:'quantity', threshold_value:3,
    discount_rate:1, discount_amount:300, prematurePrice:'NT$ 3,680', total:'NT$ 11,760' },
  { name:'滿 8,000 元打 9 折', benefit_type:'percentage_discount', threshold_type:'amount', threshold_value:8000,
    discount_rate:0.9, discount_amount:0, prematurePrice:'NT$ 3,582', total:'NT$ 10,866' },
]) {
  test(`${scenario.name}僅在購物車達標後折抵`, async ({ page }) => {
    const { prematurePrice, total, ...activity } = scenario;
    await mockEcladoApis(page, { promotions:[{
      ...activePromotion, ...activity, storefront_scope_type:'products',
      label_text:activity.name, description:`活動條件：${activity.name}`,
    }] });
    await page.goto('/shop');
    const card = page.locator('article').filter({ has:page.getByText('胜肽修護精華液 · 30ml', { exact:true }) });
    await expect(card.getByTestId('promotion-label')).toHaveText(activity.name);
    await expect(card.getByText('NT$ 3,980', { exact:true })).toBeVisible();
    await expect(card.getByText(prematurePrice, { exact:true })).toHaveCount(0);
    await card.getByRole('link').last().click();
    await expect(page.getByRole('region', { name:'活動說明' })).toContainText(`活動條件：${activity.name}`);
    await expect(page.getByText('NT$ 3,980', { exact:true }).first()).toBeVisible();
    await expect(page.getByText(prematurePrice, { exact:true })).toHaveCount(0);
    await page.getByRole('button', { name:/加入購物車/ }).click();

    const cart = await openCart(page);
    await expect(cart.getByText('NT$ 4,100', { exact:true })).toBeVisible();
    await expect(cart.getByText(activity.name, { exact:true })).toHaveCount(0);
    await cart.getByRole('button', { name:'+', exact:true }).first().click();
    await expect(cart.getByText('NT$ 8,080', { exact:true })).toBeVisible();
    await expect(cart.getByText(activity.name, { exact:true })).toHaveCount(0);
    await cart.getByRole('button', { name:'+', exact:true }).first().click();
    await expect(cart.getByText(activity.name, { exact:true })).toBeVisible();
    await expect(cart.getByText(total, { exact:true })).toBeVisible();
  });
}

test('活動折扣可先減金額再打折', async ({ page }) => {
  await mockEcladoApis(page, {
    promotions: [{
      ...activePromotion,
      name: '先減再折測試活動',
      discount_rate: 0.8,
      discount_amount: 100,
      discount_order: 'amount_then_rate',
    }],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByText('NT$ 3,104')).toBeVisible();
  await page.getByRole('button', { name: /加入購物車/ }).click();

  const cartDrawer = await openCart(page);
  await expect(cartDrawer.getByText('先減再折測試活動')).toBeVisible();
  await expect(cartDrawer.getByText('NT$ 3,224')).toBeVisible();
});

test('active=false 的停用活動不會顯示或套用折扣', async ({ page }) => {
  await mockEcladoApis(page, {
    promotions: [{
      ...activePromotion,
      name: '排程有效活動',
      active: false,
      start_at: '2020-01-01T00:00:00.000Z',
      end_at: '2099-12-31T23:59:59.000Z',
    }],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByText('限時優惠')).toHaveCount(0);
  await expect(page.getByText('NT$ 3,980').first()).toBeVisible();
});

test('多個活動符合時套用折抵金額最高的一個', async ({ page }) => {
  await mockEcladoApis(page, {
    promotions: [
      { ...activePromotion, id: 'promo-rate', name: '九折活動', discount_rate: 0.9, discount_amount: 0 },
      { ...activePromotion, id: 'promo-amount', name: '折五百活動', discount_rate: 1, discount_amount: 500 },
    ],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByText('NT$ 3,480')).toBeVisible();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  const cartDrawer = await openCart(page);
  await expect(cartDrawer.getByText('折五百活動', { exact: true })).toBeVisible();
  await expect(cartDrawer.getByText('NT$ 3,600', { exact: true })).toBeVisible();
});

test('異常折扣率與負折抵活動會被忽略', async ({ page }) => {
  await mockEcladoApis(page, {
    promotions: [
      { ...activePromotion, id: 'negative-rate', name: '負折扣率活動', discount_rate: -1, discount_amount: 0, label_text: '異常標籤' },
      { ...activePromotion, id: 'negative-amount', name: '負折抵活動', discount_rate: 1, discount_amount: -100, label_text: '異常標籤' },
      { ...activePromotion, id: 'excessive-rate', name: '超出範圍活動', discount_rate: 1.1, discount_amount: 0, label_text: '異常標籤' },
    ],
  });

  await page.goto('/shop');
  await expect(page.getByTestId('promotion-label')).toHaveCount(0);
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByRole('region', { name: '活動說明' })).toHaveCount(0);
  await expect(page.getByTestId('promotion-label')).toHaveCount(0);
  await expect(page.getByText('限時優惠')).toHaveCount(0);
  await expect(page.getByText('NT$ 3,980').first()).toBeVisible();
});

test('尚未開始與已結束的活動不會套用折扣', async ({ page }) => {
  for (const promotion of [
    { ...activePromotion, name: '尚未開始活動', start_at: '2099-01-01T00:00:00.000Z', end_at: null },
    { ...activePromotion, name: '已結束活動', start_at: null, end_at: '2020-01-01T00:00:00.000Z' },
  ]) {
    await mockEcladoApis(page, { promotions: [promotion] });
    await page.goto('/shop');
    await page.getByText('胜肽修護精華液').first().click();
    await expect(page.getByText('限時優惠')).toHaveCount(0);
    await expect(page.getByText('NT$ 3,980').first()).toBeVisible();
  }
});

test('首頁優惠商品排成單列，捲動時固定各活動標題', async ({ page }) => {
  await mockEcladoApis(page, {
    promotions: [
      { ...activePromotion, id: 'home-first', name: '首頁第一筆活動', product_ids: [2, 1, 3, 4, 5, 6] },
      { ...activePromotion, id: 'home-second', name: '首頁第二筆活動', product_ids: [1, 3, 4, 5] },
      { ...activePromotion, id: 'home-coupon', name: '首頁優惠碼活動', activation_type: 'coupon_only' },
    ],
  });

  await page.goto('/');
  const track = page.getByRole('group', { name: '優惠活動與商品' });
  await expect(page.getByRole('heading', { name: /限時優惠/ })).toHaveText('限時優惠 2');
  const groups = track.locator(':scope > article');
  await expect(groups).toHaveCount(2);
  const firstGroup = track.getByRole('article', { name: '首頁第一筆活動' });
  await expect(firstGroup.getByRole('link', { name: '查看胜肽修護精華液', exact: true })).toBeVisible();
  await expect(firstGroup.locator('.home-promotions-product')).toHaveCount(6);

  const layout = await track.evaluate(element => {
    const cards = [...element.querySelectorAll('.home-promotions-product')];
    const [firstTitle, secondTitle] = element.querySelectorAll('h3');
    const start = element.getBoundingClientRect().left;
    const firstCardLeft = cards[0].getBoundingClientRect().left;
    const groupPadding = parseFloat(getComputedStyle(cards[0].closest('article.home-promotions-group')!).paddingInlineStart);

    element.scrollLeft = 300;
    const stickyTitleOffset = firstTitle.getBoundingClientRect().left - start;
    const cardDistance = firstCardLeft - cards[0].getBoundingClientRect().left;

    element.scrollLeft = element.scrollWidth;
    return {
      rows: new Set(cards.map(card => card.getBoundingClientRect().top)).size,
      stickyTitleOffset,
      groupPadding,
      cardDistance,
      nextTitleVisible: secondTitle.getBoundingClientRect().left < element.getBoundingClientRect().right,
    };
  });

  expect(layout.rows).toBe(1);
  expect(layout.stickyTitleOffset).toBeCloseTo(layout.groupPadding, 0);
  expect(layout.cardDistance).toBeCloseTo(300, 0);
  expect(layout.nextTitleVisible).toBe(true);
});

test('首頁滿件贈與滿額贈在指定商品右側顯示贈品卡', async ({ page }) => {
  await mockEcladoApis(page, {
    promotions: [
      { ...activePromotion, id: 'quantity-gift', name: '滿件贈活動', benefit_type: 'quantity_gift' },
      { ...activePromotion, id: 'amount-gift', name: '滿額贈活動', benefit_type: 'amount_gift' },
    ],
  });
  await page.route('**/rest/v1/rpc/get_storefront_promotion_gifts', route => route.fulfill({
    json: [
      { promotion_id: 'quantity-gift', variant_id: 501, publication_status: 'gift_only', name: '贈品專用矽膠刷', quantity: 2 },
      { promotion_id: 'quantity-gift', variant_id: 502, publication_status: 'gift_only', name: '贈品旅行組', size: '10ml', quantity: 1, image_url: '/assets/images/journal-hydration-cover.png' },
      { promotion_id: 'amount-gift', variant_id: 503, product_id: 2, publication_status: 'active', quantity: 1 },
    ],
  }));

  const track = page.getByRole('group', { name: '優惠活動與商品' });
  await page.goto('/');
  const quantityPromotion = track.getByRole('article', { name: '滿件贈活動' });
  const gifts = quantityPromotion.getByRole('group', { name: '贈品' });
  await expect(gifts.getByText('贈', { exact: true })).toBeVisible();
  await expect(gifts.getByRole('img', { name: '贈品專用矽膠刷' })).toBeVisible();
  await expect(gifts.getByText('贈品 × 2', { exact: true })).toBeVisible();
  await expect(gifts.getByText('贈品旅行組 · 10ml')).toBeVisible();
  await expect(gifts.getByRole('img', { name: '贈品旅行組' })).toHaveAttribute('src', '/assets/images/journal-hydration-cover.png');
  await expect(gifts.getByRole('button')).toHaveCount(0);
  const ordered = await quantityPromotion.evaluate(element => {
    const row = element.querySelector('.home-promotions-products')!;
    return row.firstElementChild!.getBoundingClientRect().right
      < row.lastElementChild!.getBoundingClientRect().left;
  });
  expect(ordered).toBe(true);
  const productGift = track.getByRole('article', { name: '滿額贈活動' }).getByRole('group', { name: '贈品' });
  await expect(productGift.getByRole('link', { name: '查看胜肽修護精華液', exact: true })).toBeVisible();
});

test('活動開始與結束時間邊界依排程精確生效', async ({ page }) => {
  await page.addInitScript(() => {
    (window as any).__ecladoTestNow = Date.parse('2030-05-01T10:00:00.000Z');
    Date.now = () => (window as any).__ecladoTestNow;
  });
  await mockEcladoApis(page, {
    promotions: [{
      ...activePromotion,
      start_at: '2030-05-01T10:00:00.000Z',
      end_at: '2030-05-01T10:01:00.000Z',
    }],
  });
  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByText('限時優惠')).toBeVisible();

  await page.evaluate(() => {
    (window as any).__ecladoTestNow = Date.parse('2030-05-01T10:01:00.001Z');
  });
  await page.getByRole('button', { name: '返回商品列表' }).click();
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByText('限時優惠')).toHaveCount(0);
});

test('庫存為 0 顯示預購，且一般商品仍可加入購物車下單', async ({ page }) => {
  await mockEcladoApis(page, {
    products: mockProducts.map(product => product.id === 2 ? { ...product, stock: 0 } : product),
    promotions: [],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByText(/預購商品/).first()).toBeVisible();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  const cartDrawer = await openCart(page);
  await expect(cartDrawer.getByText('胜肽修護精華液', { exact: false })).toBeVisible();
});

test('購物車重新整理後仍保留，且 localStorage 不保存價格資料', async ({ page }) => {
  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();

  const storedCart = await page.evaluate(() => JSON.parse(
    window.localStorage.getItem('eclado_cart_v1') || '[]',
  ));
  expect(storedCart).toEqual([{
    id: 2,
    variantId: '',
    qty: 1,
  }]);
  expect(storedCart[0]).not.toHaveProperty('price');
  expect(storedCart[0]).not.toHaveProperty('proPrice');

  await page.evaluate(() => {
    const items = JSON.parse(window.localStorage.getItem('eclado_cart_v1') || '[]');
    items[0].price = 1;
    items[0].nameZh = '被竄改的商品';
    window.localStorage.setItem('eclado_cart_v1', JSON.stringify(items));
  });
  await page.reload();
  await openCart(page);
  const cartDrawer = page.getByRole('dialog', { name: '購物車' });
  await expect(cartDrawer.getByText('胜肽修護精華液', { exact: false })).toBeVisible();
  await expect(cartDrawer.getByText('NT$ 3,980').first()).toBeVisible();
});

test('數字型規格 ID 經 localStorage 還原後仍保留商品與正確價格', async ({ page }) => {
  await mockEcladoApis(page, {
    productVariants: [
      { id: 201, product_id: 2, size: '30ml', price: 3980, pro_price: 2980, stock: 2, is_default: true, sort_order: 1, active: true },
      { id: 202, product_id: 2, size: '60ml', price: 6880, pro_price: 5200, stock: 4, is_default: false, sort_order: 2, active: true },
    ],
    promotions: [],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: '60ml' }).click();
  await page.getByRole('button', { name: /加入購物車/ }).click();

  await expect.poll(() => page.evaluate(() => (
    JSON.parse(window.localStorage.getItem('eclado_cart_v1') || '[]')[0]?.variantId
  ))).toBe('202');

  await page.reload();
  const cartDrawer = await openCart(page);
  await expect(cartDrawer.getByText('胜肽修護精華液', { exact: false })).toBeVisible();
  await expect(cartDrawer.getByTestId('cart-item-name')).toHaveText('胜肽修護精華液');
  await expect(cartDrawer.getByTestId('cart-item-specification')).toHaveText('60ml');
  await expect(cartDrawer.getByText('NT$ 6,880').first()).toBeVisible();
  await expect(cartDrawer.getByText('NT$ 非數值')).toHaveCount(0);
});

test('結帳建立付款單但不寫入真實訂單或真金流', async ({ page }) => {
  const note = '請於出貨前聯繫收件人'.repeat(4);
  let pricingRequest: Record<string, unknown> | undefined;
  let paymentRequest: Record<string, unknown> | undefined;
  await mockEcladoApis(page, {
    onOrderPricingRequest: request => { pricingRequest = request; },
    onPaymentRequest: request => { paymentRequest = request; },
  });
  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  const checkoutInputs = page.locator('form input');
  await checkoutInputs.nth(0).fill('E2E 測試');
  await checkoutInputs.nth(1).fill('0912345678');
  await checkoutInputs.nth(2).fill('e2e@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('測試路 1 號');
  await page.getByPlaceholder('如有特殊需求請於此備註').fill(note);
  await page.getByRole('button', { name: /繼續確認付款/ }).click();

  await expect(page.getByText('付款方式')).toBeVisible();
  await page.getByRole('button', { name: /虛擬帳號匯款/ }).click();
  await page.getByRole('button', { name: /確認訂單/ }).click();

  await expect(page.getByRole('heading', { name: '請完成付款' })).toBeVisible();
  expect(pricingRequest).toMatchObject({ p_note: note });
  expect(paymentRequest).toBeDefined();
  expect(paymentRequest).not.toHaveProperty('memo');
  await expect(page.getByText('807 永豐銀行')).toBeVisible();
  await expect(page.getByText('8071234567890123')).toBeVisible();
  await expect(page.getByText('2026/08/19 23:59 前')).toBeVisible();
  await expect(page.getByText('請於期限前完成轉帳，逾期後訂單將自動取消。')).toBeVisible();
  await expect(page.getByRole('link', { name: '官方 LINE 聯繫客服' })).toHaveAttribute('href', 'https://lin.ee/5RLUjni');
});

test('專業會員公司發票帶入預設值並以本次修改內容保存訂單快照', async ({ page }) => {
  let pricingRequest: Record<string, unknown> | null = null;
  const memberProfile = {
    ...profile('pro', 'invoice-member@example.com'),
    default_invoice_company_name: 'A 公司',
    default_invoice_tax_id: '12345678',
  };
  await mockEcladoApis(page, {
    authUser: authUser('invoice-member@example.com'),
    profiles: [memberProfile],
    onOrderPricingRequest: request => { pricingRequest = request; },
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: '+' }).click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  await page.getByLabel('收件人姓名（請填寫證件上的姓名）').fill('發票測試會員');
  await page.getByLabel('手機號碼').fill('0912345678');
  await page.getByLabel('電子信箱').fill('invoice-member@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('發票路 1 號');
  await page.getByRole('button', { name: '公司', exact: true }).click();
  await expect(page.getByLabel('公司抬頭')).toHaveValue('A 公司');
  await expect(page.getByLabel('統一編號')).toHaveValue('12345678');
  await page.getByLabel('公司抬頭').fill('B 公司');
  await page.getByLabel('統一編號').fill('87654321');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();
  await expect(page.getByText('B 公司', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: /確認訂單/ }).click();

  await expect.poll(() => pricingRequest).not.toBeNull();
  expect(pricingRequest).toMatchObject({
    p_invoice_type: 'company',
    p_invoice_company_name: 'B 公司',
    p_invoice_tax_id: '87654321',
  });
  expect(memberProfile.default_invoice_company_name).toBe('A 公司');
  expect(memberProfile.default_invoice_tax_id).toBe('12345678');
});

test('一般會員公司發票不帶入會員預設值但可填寫本次訂單資料', async ({ page }) => {
  let pricingRequest: Record<string, unknown> | null = null;
  await mockEcladoApis(page, {
    authUser: authUser('consumer-invoice@example.com'),
    profiles: [{
      ...profile('consumer', 'consumer-invoice@example.com'),
      default_invoice_company_name: '不應帶入的公司',
      default_invoice_tax_id: '12345678',
    }],
    onOrderPricingRequest: request => { pricingRequest = request; },
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  await page.getByLabel('收件人姓名（請填寫證件上的姓名）').fill('一般會員');
  await page.getByLabel('手機號碼').fill('0912345678');
  await page.getByLabel('電子信箱').fill('consumer-invoice@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('發票路 2 號');
  await page.getByRole('button', { name: '公司', exact: true }).click();
  await expect(page.getByLabel('公司抬頭')).toHaveValue('');
  await expect(page.getByLabel('統一編號')).toHaveValue('');
  await page.getByLabel('公司抬頭').fill('本次訂單公司');
  await page.getByLabel('統一編號').fill('87654321');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();
  await page.getByRole('button', { name: /確認訂單/ }).click();

  await expect.poll(() => pricingRequest).not.toBeNull();
  expect(pricingRequest).toMatchObject({
    p_invoice_type: 'company',
    p_invoice_company_name: '本次訂單公司',
    p_invoice_tax_id: '87654321',
  });
});

test('付款單訂單明細優先顯示 product_images 的 Storage 首圖', async ({ page }) => {
  const storagePath = 'products/product-2/storage-primary.webp';
  await mockEcladoApis(page, {
    products: mockProducts.map(product => Number(product.id) === 2
      ? { ...product, image_url: 'https://legacy.example.com/product-2.jpg' }
      : product),
    productImages: [{
      id: 'product-2-primary', product_id: 2, storage_path: storagePath,
      is_primary: true, sort_order: 0, active: true,
    }],
  });
  await page.route(`**/storage/v1/object/public/product-images/${storagePath}`, route => route.fulfill({
    contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>',
  }));

  await createCheckoutPayment(page, /虛擬帳號匯款/);

  const orderImage = page.getByRole('img', { name: '胜肽修護精華液' });
  await expect(orderImage).toHaveAttribute('src', new RegExp(`/storage/v1/object/public/product-images/${storagePath}$`));
  await expect(orderImage).not.toHaveAttribute('src', 'https://legacy.example.com/product-2.jpg');
});

for (const scenario of [
  { name: 'ATM', method: /虛擬帳號匯款/, restoredAction: '8071234567890123' },
  { name: '信用卡', method: /信用卡/, restoredAction: '前往付款頁' },
  { name: 'Apple Pay', method: /Apple Pay/, restoredAction: '前往付款頁' },
  { name: 'Google Pay', method: /Google Pay/, restoredAction: '前往付款頁' },
]) {
  test(`${scenario.name} 付款單在重新整理後恢復原付款資訊`, async ({ page }) => {
    await mockEcladoApis(page, { paymentQueryStatus: 'pending' });
    await createCheckoutPayment(page, scenario.method);

    const saved = await page.evaluate(() => JSON.parse(
      sessionStorage.getItem('eclado_pending_payment') || 'null',
    ));
    expect(saved?.version).toBe(2);
    expect(saved?.orderNo).toMatch(/^ECL-/);
    expect(saved?.paymentToken).toBeTruthy();
    expect(saved?.summary?.items).toHaveLength(1);

    await page.reload();
    await expect(page.getByRole('heading', { name: '請完成付款' })).toBeVisible();
    if (scenario.name === 'ATM') {
      await expect(page.getByText(scenario.restoredAction)).toBeVisible();
      await expect(page.getByRole('button', { name: '複製虛擬帳號' })).toBeVisible();
    } else {
      await expect(page.getByRole('button', { name: scenario.restoredAction })).toBeVisible();
    }
  });
}

for (const state of ['paid', 'failed'] as const) {
  test(`恢復 ${state} 付款時顯示對應標題並維持原付款限制`, async ({ page }) => {
    await mockEcladoApis(page, { paymentQueryStatus: state });
    await createCheckoutPayment(page, /信用卡/);
    await page.reload();
    await expect(page.getByRole('heading', { name: state === 'paid' ? '付款成功' : '付款未完成', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '前往付款頁' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: '複製付款連結' })).toHaveCount(0);
    if (state === 'failed') {
      await expect(page.getByRole('status').filter({ hasText: '付款尚未完成，訂單仍為你保留。' })).toBeVisible();
      await expect(page.getByRole('button', { name: '繼續付款', exact: true })).toBeVisible();
    }
    await page.getByRole('button', { name: '重新選購商品', exact: true }).click();
    await expect(page).toHaveURL('/shop');
    expect(await page.evaluate(() => sessionStorage.getItem('eclado_pending_payment'))).toBeNull();
  });
}

test('購物車的新結帳可建立付款單，並把目前頁面切換到新訂單', async ({ page }) => {
  const paymentRequests: Record<string, unknown>[] = [];
  await mockEcladoApis(page, {
    paymentQueryStatus: 'paid',
    onPaymentRequest: request => paymentRequests.push(request),
  });
  await createCheckoutPayment(page, /虛擬帳號匯款/);
  expect(paymentRequests).toHaveLength(1);

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  await expect(page.getByRole('button', { name: /繼續確認付款/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: '請完成付款' })).toHaveCount(0);
  expect(paymentRequests).toHaveLength(1);

  const checkoutInputs = page.locator('form input');
  await checkoutInputs.nth(0).fill('第二筆付款測試');
  await checkoutInputs.nth(1).fill('0912345678');
  await checkoutInputs.nth(2).fill('second-payment@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('中山區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('新訂單路 2 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();
  await page.getByRole('button', { name: /^確認訂單$/ }).click();
  await expect(page.getByRole('heading', { name: '請完成付款' })).toBeVisible();
  expect(paymentRequests).toHaveLength(2);
  expect(paymentRequests[1].orderNo).not.toEqual(paymentRequests[0].orderNo);
});

test('逾期付款單重新整理後停用付款入口且不建立第二張付款單', async ({ page }) => {
  const paymentRequests: Record<string, unknown>[] = [];
  await mockEcladoApis(page, {
    paymentQueryStatus: 'expired',
    onPaymentRequest: request => paymentRequests.push(request),
  });
  await createCheckoutPayment(page, /信用卡/);
  expect(paymentRequests).toHaveLength(1);

  await page.reload();
  await expect(page.getByRole('heading', { name: '付款期限已過', exact: true })).toBeVisible();
  await expect(page.getByText('付款期限已過，此訂單已取消，無法重新付款。')).toBeVisible();
  await expect(page.getByRole('button', { name: '前往付款頁' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '複製付款連結' })).toHaveCount(0);
  expect(paymentRequests).toHaveLength(1);
  expect(await page.evaluate(() => sessionStorage.getItem('eclado_pending_payment'))).toBeNull();

  await page.reload();
  await expect(page.getByText('付款期限已過，此訂單已取消，無法重新付款。')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /繼續確認付款/ })).toBeVisible();
  expect(paymentRequests).toHaveLength(1);
});

test('後台取消訂單後清除本機付款恢復紀錄', async ({ page }) => {
  await mockEcladoApis(page, { paymentQueryStatus:'cancelled' });
  await createCheckoutPayment(page, /信用卡/);

  await page.reload();
  await expect(page.getByRole('heading', { name: '訂單已取消', exact: true })).toBeVisible();
  await expect(page.getByText('此筆訂單已取消，無法重新付款。')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('eclado_pending_payment'))).toBeNull();

  await page.reload();
  await expect(page.getByRole('heading', { name:'請完成付款' })).toHaveCount(0);
  await expect(page.getByRole('button', { name:/繼續確認付款/ })).toBeVisible();
});

test('付款查詢暫時失敗時可手動清除舊紀錄', async ({ page }) => {
  await mockEcladoApis(page, { paymentQueryError:'付款服務暫時無法連線' });
  await createCheckoutPayment(page, /信用卡/);

  await page.reload();
  await expect(page.getByRole('heading', { name: '付款狀態待確認' })).toBeVisible();
  await expect(page.getByText('付款狀態暫時無法確認，請稍後重新查詢，暫勿重複付款。')).toBeVisible();
  await page.getByRole('button', { name:'返回商城' }).click();
  await expect(page).toHaveURL(/\/shop$/);
  expect(await page.evaluate(() => sessionStorage.getItem('eclado_pending_payment'))).toBeNull();
});

test('後端成交價與預覽不同時須重新確認才建立付款單', async ({ page }) => {
  const paymentRequests: Record<string, unknown>[] = [];
  await mockEcladoApis(page, {
    authoritativePriceDelta: 100,
    onPaymentRequest: request => paymentRequests.push(request),
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  const checkoutInputs = page.locator('form input');
  await checkoutInputs.nth(0).fill('價差確認測試');
  await checkoutInputs.nth(1).fill('0912345678');
  await checkoutInputs.nth(2).fill('price-change@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('價差路 1 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();

  await page.getByRole('button', { name: /^確認訂單$/ }).click();
  const confirmation = page.getByRole('alert', { name: /訂單(金額|優惠內容)已更新/ });
  await expect(confirmation).toBeVisible();
  await expect(confirmation.getByText('NT$ 3,792', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: '確認更新金額並付款' })).toBeEnabled();
  expect(paymentRequests).toHaveLength(0);
  await page.getByRole('button', { name: '確認更新金額並付款', exact: true }).click();
  await expect(page.getByText('請完成付款')).toBeVisible();
  await expect(page.getByText('成交金額已由後端更新')).toHaveCount(0);
  expect(paymentRequests).toHaveLength(1);
  expect(paymentRequests[0].amount).toBe(3792);
});

test('登入會員結帳會寫入訂單 payload 與 user_id，付款前不扣庫存', async ({ page }) => {
  let capturedOrder: Record<string, unknown> | null = null;
  const orderEmails: Record<string, unknown>[] = [];

  await mockEcladoApis(page, {
    authUser: authUser('buyer@example.com'),
    profiles: [profile('consumer', 'buyer@example.com')],
    onOrderInsert: order => { capturedOrder = order; },
    onOrderEmail: body => orderEmails.push(body),
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  const checkoutInputs = page.locator('form input');
  await checkoutInputs.nth(0).fill('登入買家');
  await checkoutInputs.nth(1).fill('0911111111');
  await checkoutInputs.nth(2).fill('buyer@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('信義區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('測試路 99 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();
  await page.getByRole('button', { name: /虛擬帳號匯款/ }).click();
  await page.getByRole('button', { name: /確認訂單/ }).click();

  await expect(page.getByText('請完成付款')).toBeVisible();
  expect(capturedOrder).not.toBeNull();
  expect(capturedOrder?.user_id).toBe(TEST_USER_ID);
  expect(capturedOrder?.email).toBe('buyer@example.com');
  expect(capturedOrder?.phone).toBe('0911111111');
  expect(capturedOrder?.address).toContain('台北市');
  expect(capturedOrder?.status).toBe('awaiting_confirm');
  expect(capturedOrder?.fulfillment_method).toBe('delivery');
  expect(capturedOrder?.total).toBe(3702);
  expect(capturedOrder?.promotion_name).toBe('E2E 測試活動');
  const items = capturedOrder?.items as Array<Record<string, unknown>>;
  expect(items[0].stock_at_order).toBe(2);
  expect(items[0].is_custom_order).toBe(false);
  expect(orderEmails).toEqual([]);
});

test('登入會員可選擇購物金支付商品金額並保留至少一元外部付款', async ({ page }) => {
  let pricingRequest: Record<string, unknown> | null = null;
  let capturedOrder: Record<string, unknown> | null = null;
  const paymentRequests: Record<string, unknown>[] = [];
  await mockEcladoApis(page, {
    authUser: authUser('credit-checkout@example.com'),
    profiles: [profile('consumer', 'credit-checkout@example.com')],
    shoppingCreditByMember: {
      [TEST_USER_ID]: {
        available_balance: 1000, reserved_balance: 0, entries: [],
        lots: [{ id: 1, remaining: 550, expires_on: '2027-04-30' }, { id: 2, remaining: 450, expires_on: null }],
      },
    },
    onOrderPricingRequest: request => { pricingRequest = request; },
    onOrderInsert: order => { capturedOrder = order; },
    onPaymentRequest: request => paymentRequests.push(request),
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  await page.getByLabel('收件人姓名（請填寫證件上的姓名）').fill('購物金會員');
  await page.getByLabel('手機號碼').fill('0912345678');
  await page.getByLabel('電子信箱').fill('credit-checkout@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('信義區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('購物金路 1 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();

  const creditSwitch = page.getByRole('switch', { name: '使用購物金' });
  await expect(creditSwitch).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText('本次最多可使用 NT$ 1,000')).toBeVisible();
  await creditSwitch.click();
  await expect(page.getByLabel('購物金使用金額')).toHaveValue('1000');
  await page.getByLabel('購物金使用金額').fill('500');
  await expect(page.getByText('購物金支付', { exact: true })).toBeVisible();
  await expect(page.getByText('−NT$ 500', { exact: true })).toBeVisible();
  await expect(page.getByText('尚需付款', { exact: true })).toBeVisible();
  await expect(page.getByText('NT$ 3,202', { exact: true })).toBeVisible();

  await expect(page.getByText(/優先折抵最早到期的購物金.*2027\/4\/30/)).toBeVisible();
  await page.route('**/rest/v1/rpc/get_my_shopping_credit', route => route.fulfill({ json: {
    available_balance: 450, reserved_balance: 0, entries: [], lots: [{ id: 2, remaining: 450, expires_on: null }],
  } }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('本次最多可使用 NT$ 450')).toBeVisible();
  await expect(page.getByLabel('購物金使用金額')).toHaveValue('500');
  await page.getByRole('button', { name: /^確認訂單$/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: '使用購物金 NT$ 450' })).toBeVisible();
  expect(paymentRequests).toHaveLength(0);
  await page.getByRole('button', { name: '確認更新金額並付款' }).click();
  await expect(page.getByRole('heading', { name: '請完成付款' })).toBeVisible();
  expect(pricingRequest).toMatchObject({ p_shopping_credit_amount: 450 });
  expect(capturedOrder).toMatchObject({
    total: 3702,
    shopping_credit_amount: 450,
    payment_amount: 3252,
  });
  expect(paymentRequests).toHaveLength(1);
  expect(paymentRequests[0].amount).toBe(3252);
});

test('全部為客訂規格時可選現場自取且後端訂單運費為零', async ({ page }) => {
  let capturedOrder: Record<string, unknown> | null = null;
  await mockEcladoApis(page, {
    productVariants: [{
      id: 2001, product_id: 2, sku: 'CUSTOM-2', size: '客訂規格',
      price: 3980, pro_price: 2980, stock: 2, is_default: true,
      is_custom_order: true, sort_order: 0, active: true,
    }],
    onOrderInsert: order => { capturedOrder = order; },
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  await expect(page.getByRole('button', { name: /現場自取/ })).toBeVisible();
  await page.getByRole('button', { name: /現場自取/ }).click();
  await expect(page.getByPlaceholder('縣市')).toHaveCount(0);
  const inputs = page.locator('form input[type="text"], form input[type="tel"], form input[type="email"]');
  await inputs.nth(0).fill('客訂買家');
  await inputs.nth(1).fill('0912345678');
  await inputs.nth(2).fill('pickup@example.com');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();
  await expect(page.getByText('現場自取（客訂商品）')).toBeVisible();
  await page.getByRole('button', { name: /^確認訂單$/ }).click();

  await expect(page.getByText('請完成付款')).toBeVisible();
  expect(capturedOrder?.fulfillment_method).toBe('onsite_pickup');
  expect(capturedOrder?.address).toBe('');
  expect(capturedOrder?.total).toBe(3582);
});

test('一般商品與混合購物車都只能宅配', async ({ page }) => {
  await mockEcladoApis(page, {
    productVariants: [{
      id: 2001, product_id: 2, sku: 'CUSTOM-2', size: '客訂規格',
      price: 3980, pro_price: 2980, stock: 2, is_default: true,
      is_custom_order: true, sort_order: 0, active: true,
    }],
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await page.goto('/shop');
  await page.getByText('深層清潔泡沫洗面乳').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  await expect(page.getByRole('button', { name: /現場自取/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /宅配到府/ })).toBeVisible();
  await expect(page.getByPlaceholder('縣市')).toBeVisible();
  await expect(page.getByText('（宅配到府）')).toBeVisible();
});

test('結帳可試算一組優惠碼並以同一代碼建立權威訂單', async ({ page }) => {
  const quoteRequests: Record<string, unknown>[] = [];
  const orderRequests: Record<string, unknown>[] = [];
  await mockEcladoApis(page, {
    onCouponQuote: request => { if (request.p_coupon_code) quoteRequests.push(request); },
    onOrderPricingRequest: request => orderRequests.push(request),
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);
  const inputs = page.locator('form input');
  await inputs.nth(0).fill('優惠券測試');
  await inputs.nth(1).fill('0912345678');
  await inputs.nth(2).fill('coupon@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('中正區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('測試路 1 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();

  await page.getByPlaceholder('輸入優惠碼').fill('e2etest');
  await page.getByRole('button', { name: '套用' }).click();
  await expect(page.getByText(/已套用「E2E 優惠券」/)).toBeVisible();
  await expect(page.getByText('E2E 折抵')).toBeVisible();
  await expect.poll(() => quoteRequests.length).toBe(1);
  expect(quoteRequests[0]).toMatchObject({ p_coupon_code:'E2ETEST', p_guest_email:'coupon@example.com' });

  await page.getByRole('button', { name:'確認訂單' }).click();
  await expect.poll(() => orderRequests.length).toBe(1);
  expect(orderRequests[0]).toMatchObject({ p_coupon_code:'E2ETEST' });
});

test('竄改混合購物車為現場自取會被後端拒絕', async ({ page }) => {
  await mockEcladoApis(page, {
    productVariants: [{
      id: 2001, product_id: 2, sku: 'CUSTOM-2', size: '客訂規格',
      price: 3980, pro_price: 2980, stock: 2, is_default: true,
      is_custom_order: true, sort_order: 0, active: true,
    }],
  });
  await page.goto('/');

  const response = await page.evaluate(async () => {
    const result = await fetch('https://ilvdvlkdpntwmaijncaz.supabase.co/rest/v1/rpc/create_order_with_pricing', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        p_items: [
          { product_id: 2, variant_id: '2001', qty: 1 },
          { product_id: 1, variant_id: null, qty: 1 },
        ],
        p_member: '竄改測試', p_address: '', p_phone: '0912345678',
        p_email: 'tamper@example.com', p_note: '', p_payment_method: 'atm',
        p_fulfillment_method: 'onsite_pickup',
      }),
    });
    return { status: result.status, body: await result.json() };
  });

  expect(response.status).toBe(403);
  expect(String(response.body.message)).toContain('custom-order variants');
});

test('訪客付款單顯示短查詢碼與訂單成立信寄送結果', async ({ page }) => {
  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);
  const inputs = page.locator('form input');
  await inputs.nth(0).fill('訪客買家');
  await inputs.nth(1).fill('0912345678');
  await inputs.nth(2).fill('guest@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('訪客路 1 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();
  await page.getByRole('button', { name: /^確認訂單$/ }).click();
  await expect(page.getByText('ABCDE-12345')).toBeVisible();
  await expect(page.getByText(/訂單成立信已寄出/)).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('eclado_pending_payment') || 'null'));
  expect(saved.lookupCode).toBe('ABCDE-12345');
  expect(saved.orderEmailSent).toBe(true);
});

test('訪客可用短查詢碼與結帳手機查看訂單，並在待付款時返回付款單', async ({ page }) => {
  const lookupRequests: Array<{ lookupCode: string; phone: string }> = [];
  await mockEcladoApis(page, {
    paymentQueryStatus: 'pending',
    onGuestLookupRequest: request => lookupRequests.push(request),
    orders: [{
      id: 'ECL-GUEST-LOOKUP-001', user_id: null, member: '訪客買家', phone: '0912345678',
      public_lookup_code: 'ABCDE-12345', status: 'awaiting_confirm', payment_method: 'atm',
      subtotal: 3980, discount: 0, shipping: 120, total: 4100,
      items: [{ id: 2, product_id: 2, name: '胜肽修護精華液', qty: 1, price: 3980 }],
      payment_due_at: '2099-01-01T00:00:00.000Z',
    }],
  });
  await page.goto('/order-lookup?lookup=ABCDE-12345');
  await expect(page.getByLabel('訪客查詢碼')).toHaveValue('ABCDE-12345');
  await page.getByLabel('結帳手機號碼').fill('0912-345-678');
  await page.getByRole('button', { name: '查看訂單' }).click();
  await expect(page).toHaveURL(/\/order-lookup/);
  await expect(page.getByRole('heading', { name: '訪客訂單明細' })).toBeVisible();
  await expect(page.getByText('ECL-GUEST-LOOKUP-001')).toBeVisible();
  await expect(page.getByText('胜肽修護精華液')).toBeVisible();
  await expect(page.getByText('等待付款').first()).toBeVisible();
  await expect(page.getByText('目前尚未建立物流資料。')).toBeVisible();
  const guestSession = await page.evaluate(() => JSON.parse(sessionStorage.getItem('eclado_guest_order_session') || 'null'));
  expect(guestSession.orderNo).toBe('ECL-GUEST-LOOKUP-001');
  expect(guestSession.guestAccessToken).toBe('guest-access-token-e2e');
  expect(JSON.stringify(guestSession)).not.toContain('0912345678');

  await page.getByRole('button', { name: '查看付款資訊／繼續付款' }).click();
  await expect(page).toHaveURL(/\/checkout$/);
  await expect(page.getByRole('heading', { name: '請完成付款' })).toBeVisible();
  await expect(page.getByText('8071122334455667')).toBeVisible();
  expect(lookupRequests).toEqual([{ lookupCode: 'ABCDE-12345', phone: '0912-345-678' }]);
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('eclado_pending_payment') || 'null'));
  expect(saved.accessType).toBe('guest');
  expect(saved.guestAccessToken).toBe('guest-access-token-e2e');
  expect(JSON.stringify(saved)).not.toContain('0912345678');
});

test('訪客訂單查詢在重新整理後以短效憑證恢復，不需再次輸入手機', async ({ page }) => {
  const detailsRequests: Array<{ orderNo: string; guestAccessToken: string }> = [];
  await mockEcladoApis(page, {
    onGuestDetailsRequest: request => detailsRequests.push(request),
    orders: [{
      id: 'ECL-GUEST-RESTORE-001', user_id: null, member: '訪客買家', phone: '0912345678',
      public_lookup_code: 'ABCDE-12345', status: 'preparing', payment_method: 'card',
      subtotal: 3980, discount: 0, shipping: 0, total: 3980,
      items: [{ id: 2, product_id: 2, name: '胜肽修護精華液', qty: 1, price: 3980 }],
      created_at: '2026-08-17T01:00:00.000Z',
    }],
  });
  await page.goto('/order-lookup');
  await page.getByLabel('訪客查詢碼').fill('ABCDE-12345');
  await page.getByLabel('結帳手機號碼').fill('0912345678');
  await page.getByRole('button', { name: '查看訂單' }).click();
  await expect(page.getByText('備貨中')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('heading', { name: '訪客訂單明細' })).toBeVisible();
  await expect(page.getByText('備貨中')).toBeVisible();
  await expect(page.getByText('訂單正在備貨，出貨後將於此顯示托運單號。')).toBeVisible();
  expect(detailsRequests).toContainEqual({
    orderNo: 'ECL-GUEST-RESTORE-001',
    guestAccessToken: 'guest-access-token-e2e',
  });
  const guestSession = await page.evaluate(() => JSON.parse(sessionStorage.getItem('eclado_guest_order_session') || 'null'));
  expect(JSON.stringify(guestSession)).not.toContain('0912345678');
});

test('訪客重新驗證查詢碼與手機後可從訂單明細重新付款', async ({ page }) => {
  const retryRequests: Array<{ authorization:string; body:Record<string, unknown> }> = [];
  await mockEcladoApis(page, {
    paymentQueryStatus:'failed',
    onPaymentRetryRequest:request => retryRequests.push(request),
    orders:[{
      id:'ECL-GUEST-FAILED-001', user_id:null, member:'訪客買家', phone:'0912345678',
      public_lookup_code:'ABCDE-12345', status:'unpaid', payment_method:'card',
      subtotal:3980, discount:0, shipping:120, total:4100,
      items:[{ id:2, product_id:2, name:'胜肽修護精華液', qty:1, price:3980 }],
      payment_due_at:'2099-01-01T00:00:00.000Z',
    }],
  });
  await page.route('https://sandbox.sinopac.test/retry-pay', route => route.fulfill({ status:200, contentType:'text/html', body:'<h1>Retry</h1>' }));

  await page.goto('/order-lookup?lookup=ABCDE-12345');
  await page.getByLabel('結帳手機號碼').fill('0912345678');
  await page.getByRole('button', { name:'查看訂單' }).click();
  await expect(page.getByText('付款失敗').first()).toBeVisible();
  await expect(page.getByRole('button', { name:'重新付款' })).toBeVisible();
  await page.getByRole('button', { name:'重新付款' }).click();
  await expect(page).toHaveURL('https://sandbox.sinopac.test/retry-pay');
  expect(retryRequests).toEqual([{
    authorization:'',
    body:{ orderNo:'ECL-GUEST-FAILED-001', guestAccessToken:'guest-access-token-e2e' },
  }]);
  await page.goto('/');
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('eclado_pending_payment') || 'null'));
  expect(saved).toMatchObject({
    orderNo:'ECL-GUEST-FAILED-001', accessType:'guest', guestAccessToken:'guest-access-token-e2e', resultAccessToken:'retry-result-access-token',
  });
});

test('訪客可查看已出貨訂單與順豐托運資訊，已付款後不顯示付款入口', async ({ page }) => {
  await mockEcladoApis(page, {
    orders: [{
      id: 'ECL-GUEST-SHIPPED-001', user_id: null, member: '訪客買家', phone: '0912345678',
      public_lookup_code: 'ABCDE-12345', status: 'shipped', payment_method: 'card',
      subtotal: 3980, discount: 0, shipping: 120, total: 4100,
      items: [{ id: 2, product_id: 2, name: '胜肽修護精華液', qty: 1, price: 3980 }],
      tracking: 'SF1234567890', shipping_carrier: 'sf-express', shipped_at: '2026-08-17T03:00:00.000Z',
    }],
  });
  await page.goto('/order-lookup');
  await page.getByLabel('訪客查詢碼').fill('ABCDE-12345');
  await page.getByLabel('結帳手機號碼').fill('0912345678');
  await page.getByRole('button', { name: '查看訂單' }).click();

  await expect(page.getByText('已出貨')).toBeVisible();
  await expect(page.getByText('付款成功').first()).toBeVisible();
  await expect(page.getByText('托運單號：SF1234567890')).toBeVisible();
  await expect(page.getByRole('link', { name: '前往順豐查件' })).toHaveAttribute('href', /sf-express/);
  await expect(page.getByRole('button', { name: '查看付款資訊／繼續付款' })).toHaveCount(0);
});

test('訪客逾期或已取消訂單不可重新付款或建立第二張付款單', async ({ page }) => {
  const paymentRequests: unknown[] = [];
  await mockEcladoApis(page, {
    paymentQueryStatus: 'cancelled',
    onPaymentRequest: request => paymentRequests.push(request),
    onPaymentRetryRequest: request => paymentRequests.push(request),
    orders: [{
      id: 'ECL-GUEST-CANCELLED-001', user_id: null, member: '訪客買家', phone: '0912345678',
      public_lookup_code: 'ABCDE-12345', status: 'cancelled', payment_method: 'atm',
      subtotal: 3980, discount: 0, shipping: 120, total: 4100,
      items: [{ id: 2, product_id: 2, name: '胜肽修護精華液', qty: 1, price: 3980 }],
      payment_due_at: '2020-01-01T00:00:00.000Z',
    }],
  });
  await page.goto('/order-lookup');
  await page.getByLabel('訪客查詢碼').fill('ABCDE-12345');
  await page.getByLabel('結帳手機號碼').fill('0912345678');
  await page.getByRole('button', { name: '查看訂單' }).click();

  await expect(page.locator('span').filter({ hasText: /^已取消$/ })).toBeVisible();
  await expect(page.getByText('訂單付款期限已過。如已付款，可查看付款核對進度。')).toBeVisible();
  await expect(page.getByRole('button', { name: '付款核對與進度' })).toBeVisible();
  await expect(page.getByRole('button', { name: '查看付款資訊／繼續付款' })).toHaveCount(0);
  expect(paymentRequests).toHaveLength(0);
});

for (const method of [
  { name: '信用卡', button: /信用卡/, payType: 'C', choosePay: undefined },
  { name: 'Apple Pay', button: /Apple Pay/, payType: 'M', choosePay: 'A' },
  { name: 'Google Pay', button: /Google Pay/, payType: 'M', choosePay: 'G' },
]) {
  test(`${method.name} 會送出對應金流 payType`, async ({ page }) => {
    const paymentRequests: Record<string, unknown>[] = [];
    const orderInserts: Record<string, unknown>[] = [];
    await mockEcladoApis(page, {
      onPaymentRequest: request => paymentRequests.push(request),
      onOrderInsert: order => orderInserts.push(order),
    });
    await page.goto('/shop');
    await page.getByText('胜肽修護精華液').first().click();
    await page.getByRole('heading', { name: '胜肽修護精華液' })
      .locator('xpath=ancestor::div[1]')
      .getByRole('button', { name: /加入購物車/ })
      .click();
    await openCart(page);
    await proceedToCheckout(page);

    const checkoutInputs = page.locator('form input');
    await checkoutInputs.nth(0).fill('付款測試');
    await checkoutInputs.nth(1).fill('0912345678');
    await checkoutInputs.nth(2).fill('pay@example.com');
    await page.getByPlaceholder('縣市').fill('台北市');
    await page.getByPlaceholder('區域').fill('大安區');
    await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('支付路 1 號');
    await page.getByRole('button', { name: /繼續確認付款/ }).click();
    await page.getByRole('button', { name: method.button }).click();
    await page.getByRole('button', { name: /確認訂單/ }).click();

    await expect(page.getByText('請完成付款')).toBeVisible();
    expect(paymentRequests).toHaveLength(1);
    expect(orderInserts).toHaveLength(1);
    expect(paymentRequests[0]?.payType).toBe(method.payType);
    expect(paymentRequests[0]?.choosePay).toBe(method.choosePay);
    expect(paymentRequests[0]?.Param1).toBe(orderInserts[0]?.id);
    expect(paymentRequests[0]?.backendUrl).toContain(`orderNo=${encodeURIComponent(String(orderInserts[0]?.id))}`);
    expect(paymentRequests[0]?.amount).toBe(orderInserts[0]?.total);
    expect(orderInserts[0]?.status).toBe('unpaid');
  });
}

test('信用卡付款使用同分頁按鈕，並在付款結果頁權威確認成功', async ({ page }) => {
  await mockEcladoApis(page, { paymentQueryStatus: 'paid' });
  await page.route('https://sandbox.sinopac.test/pay', route => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: '<title>永豐 Sandbox</title><h1>Sandbox payment page</h1>',
  }));
  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  const checkoutInputs = page.locator('form input');
  await checkoutInputs.nth(0).fill('付款返回測試');
  await checkoutInputs.nth(1).fill('0912345678');
  await checkoutInputs.nth(2).fill('return@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('付款路 1 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();
  await page.getByRole('button', { name: /信用卡/ }).click();
  await page.getByRole('button', { name: /確認訂單/ }).click();

  const goToPayment = page.getByRole('button', { name: '前往付款頁' });
  await expect(goToPayment).toBeVisible();
  await expect(page.getByRole('link', { name: '前往付款頁' })).toHaveCount(0);

  const orderNo = await page.getByText(/^ECL-/).first().textContent();
  await goToPayment.click();
  await expect(page).toHaveURL('https://sandbox.sinopac.test/pay');
  // Simulate Sinopac's same-tab ReturnURL redirect. Going back to checkout first
  // would let its recovery flow confirm payment and clear the one-time token
  // before the result page can perform its own authoritative query.
  await page.goto(`/payment-result?orderNo=${encodeURIComponent(orderNo?.trim() || '')}&result=paid`);
  await expect(page.getByRole('heading', { name: '付款成功' })).toBeVisible();
  await expect(page.getByText('付款金額：')).toContainText('NT$ 3,702');
  expect(await page.evaluate(() => sessionStorage.getItem('eclado_pending_payment'))).toBeNull();
});

test('付款回站即使沒有原分頁 session，仍可用限時結果憑證確認成功', async ({ page }) => {
  await mockEcladoApis(page, { paymentQueryStatus: 'paid' });
  let queryBody: Record<string, unknown> | null = null;
  await page.route('https://pay.ecladotaiwan.com/api/sinopac/query-payment', async route => {
    queryBody = route.request().postDataJSON();
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ ok:true, paymentState:'paid', order:{ id:'ECL-CROSS-TAB-001', status:'paid', total:3980 }, response:{ OrderList:[{ PayStatus:'1C400' }] } }),
    });
  });

  await page.goto('/payment-result?orderNo=ECL-CROSS-TAB-001&result=paid&resultToken=signed-result-token');
  await expect(page.getByRole('heading', { name:'付款成功' })).toBeVisible();
  await expect(page).toHaveURL(/\/payment-result\?orderNo=ECL-CROSS-TAB-001&result=paid$/);
  expect(queryBody).toMatchObject({ orderNo:'ECL-CROSS-TAB-001', resultAccessToken:'signed-result-token' });

  queryBody = null;
  await page.reload();
  await expect(page.getByRole('heading', { name:'付款成功' })).toBeVisible();
  expect(queryBody).toMatchObject({ orderNo:'ECL-CROSS-TAB-001', resultAccessToken:'signed-result-token' });

  queryBody = null;
  await page.goto('/payment-result?orderNo=ECL-DIFFERENT-ORDER&result=paid');
  await expect(page.getByRole('heading', { name:'付款結果仍在確認中' })).toBeVisible();
  expect(queryBody).toBeNull();
});

test('付款結果憑證會從網址清除，只有此憑證時仍可查詢但顯示原訂單入口', async ({ page }) => {
  const requests: unknown[] = [];
  await page.route('**/api/sinopac/query-payment', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok:true, paymentState:'failed', order:{ id:'ECL-RESULT-ONLY', payment_amount:3980 } } });
  });
  await page.goto('/payment-result?orderNo=ECL-RESULT-ONLY&result=failed#resultToken=fixture-result');
  await expect(page.getByRole('heading', { name:'付款未完成' })).toBeVisible();
  await expect(page).toHaveURL(/\/payment-result\?orderNo=ECL-RESULT-ONLY&result=failed$/);
  await expect(page.getByRole('button', { name:'重新付款', exact:true })).toHaveCount(0);
  await expect(page.getByRole('button', { name:'付款核對與進度' })).toHaveCount(0);
  const orderButton = page.getByRole('button', { name:'查看我的訂單' });
  const guestButton = page.getByRole('button', { name:'訪客訂單查詢' });
  await expect(orderButton).toBeVisible();
  await expect(guestButton).toBeVisible();
  const heightDifference = await guestButton.evaluate(button => Math.abs(button.getBoundingClientRect().height
    - button.previousElementSibling!.getBoundingClientRect().height));
  expect(heightDifference).toBeLessThanOrEqual(2);
  expect(await guestButton.evaluate(button => button.getBoundingClientRect().right)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.getByRole('button', { name:'重新查詢付款狀態' }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toMatchObject({ orderNo:'ECL-RESULT-ONLY', resultAccessToken:'fixture-result' });
});

test('付款結果頁顯示購物金後的實際銀行付款金額', async ({ page }) => {
  await mockEcladoApis(page, { paymentQueryStatus: 'paid' });
  await page.route('https://pay.ecladotaiwan.com/api/sinopac/query-payment', route => route.fulfill({ json: {
    ok: true, paymentState: 'paid', order: { id: 'ECL-CREDIT-RESULT-001', status: 'paid',
      total: 6168, shopping_credit_amount: 300, payment_amount: 5868 },
    response: { OrderList: [{ PayStatus: '1C400' }] },
  } }));
  await page.goto('/payment-result?orderNo=ECL-CREDIT-RESULT-001&result=paid&resultToken=signed-result-token');
  await expect(page.getByRole('heading', { name: '付款成功' })).toBeVisible();
  await expect(page.getByText('付款金額：')).toContainText('NT$ 5,868');
});

test('付款回站遇到通知時間差會自動重查直到成功', async ({ page }) => {
  await mockEcladoApis(page, { paymentQueryStatus: 'pending' });
  let queryCount = 0;
  await page.route('https://pay.ecladotaiwan.com/api/sinopac/query-payment', async route => {
    queryCount += 1;
    const paid = queryCount >= 3;
    await route.fulfill({
      status:200,
      contentType:'application/json',
      body:JSON.stringify({ ok:true, paymentState:paid ? 'paid' : 'pending', order:{ id:'ECL-POLL-001', status:paid ? 'paid' : 'unpaid', total:3980 }, response:{ OrderList:[{ PayStatus:paid ? '1C400' : '1C200' }] } }),
    });
  });

  await page.goto('/payment-result?orderNo=ECL-POLL-001&result=pending&resultToken=poll-result-token');
  await expect(page.getByRole('heading', { name:'正在確認付款結果' })).toBeVisible();
  await expect(page.getByRole('heading', { name:'付款成功' })).toBeVisible({ timeout:8000 });
  expect(queryCount).toBe(3);
});

test('付款失敗頁保留原訂單並建立新的付款嘗試', async ({ page }) => {
  await mockEcladoApis(page, { paymentQueryStatus: 'failed' });
  await page.route('https://sandbox.sinopac.test/retry-pay', route => route.fulfill({
    status:200,
    contentType:'text/html',
    body:'<title>永豐重新付款</title><h1>Retry payment page</h1>',
  }));
  await page.goto('/');
  await expect(page.getByText('胜肽修護精華液').first()).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem('eclado_pending_payment', JSON.stringify({
    version:2,
    orderNo:'ECL-FAILED-001',
    paymentToken:'failed-payment-token',
    amount:3980,
    method:'card',
    methodLabel:'信用卡',
    summary:{
      subtotal:3980,
      discount:0,
      finalSubtotal:3980,
      shipping:0,
      total:3980,
      fulfillmentMethod:'delivery',
      items:[{ id:2, product_id:2, variant_id:'', qty:1 }],
    },
  })));

  await page.goto('/payment-result?orderNo=ECL-FAILED-001&result=failed');
  await expect(page.getByRole('heading', { name:'付款未完成' })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('付款尚未完成，你可以點選「重新付款」繼續完成原訂單。');
  await expect(page.getByRole('alert')).toContainText('逾期未付款，訂單將自動取消。');
  await page.getByRole('button', { name:'重新付款' }).click();
  await expect(page).toHaveURL('https://sandbox.sinopac.test/retry-pay');
  await page.goto('/');
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('eclado_pending_payment') || 'null'));
  expect(saved).toMatchObject({
    orderNo:'ECL-FAILED-001',
    paymentToken:'',
    resultAccessToken:'retry-result-access-token',
    paymentLink:'https://sandbox.sinopac.test/retry-pay',
  });
});

test('金流建單失敗時顯示錯誤且不進入付款完成畫面', async ({ page }) => {
  await mockEcladoApis(page, {
    promotions: [],
    paymentError: 'Mock gateway backend unavailable',
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  const checkoutInputs = page.locator('form input');
  await checkoutInputs.nth(0).fill('金流失敗測試');
  await checkoutInputs.nth(1).fill('0912345678');
  await checkoutInputs.nth(2).fill('failed@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('測試路 1 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();
  await page.getByRole('button', { name: /確認訂單/ }).click();

  await expect(page.getByText('目前無法繼續付款，請稍後再試，或聯繫客服協助。')).toBeVisible();
  await expect(page.getByText('Mock gateway backend unavailable', { exact: false })).toHaveCount(0);
  await expect(page.getByText('請完成付款')).toHaveCount(0);
});

test('快速重複點擊建立付款單只會送出一次金流請求', async ({ page }) => {
  const paymentRequests: Record<string, unknown>[] = [];
  await mockEcladoApis(page, {
    promotions: [],
    paymentResponseDelayMs: 250,
    onPaymentRequest: request => paymentRequests.push(request),
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  const checkoutInputs = page.locator('form input');
  await checkoutInputs.nth(0).fill('防重複付款測試');
  await checkoutInputs.nth(1).fill('0912345678');
  await checkoutInputs.nth(2).fill('idempotency@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('防重複路 1 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();

  const createPayment = page.getByRole('button', { name: /^確認訂單$/ });
  await createPayment.evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
    button.click();
  });

  await expect(page.getByRole('heading', { name: '請完成付款' })).toBeVisible();
  expect(paymentRequests).toHaveLength(1);
});

test('權威訂單建立失敗時不建立付款單', async ({ page }) => {
  const paymentRequests: Record<string, unknown>[] = [];
  await mockEcladoApis(page, {
    promotions: [],
    orderWriteError: 'Mock internal order write failure',
    onPaymentRequest: request => paymentRequests.push(request),
  });

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  const checkoutInputs = page.locator('form input');
  await checkoutInputs.nth(0).fill('訂單寫入失敗測試');
  await checkoutInputs.nth(1).fill('0912345678');
  await checkoutInputs.nth(2).fill('order-failed@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('大安區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('測試路 1 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();
  await page.getByRole('button', { name: /虛擬帳號匯款/ }).click();
  await page.getByRole('button', { name: /確認訂單/ }).click();

  await expect(page.getByText('目前無法繼續付款，請稍後再試，或聯繫客服協助。')).toBeVisible();
  await expect(page.getByRole('heading', { name: '請完成付款' })).toHaveCount(0);
  await expect(page.getByText('Mock internal order write failure', { exact: false })).toHaveCount(0);
  expect(paymentRequests).toHaveLength(0);
});

test('會員專區顯示自己的訂單與托運單號', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('member@example.com'),
    profiles: [profile('consumer')],
    orders: [
      {
        id: 'ACCOUNT-ORDER-001',
        user_id: TEST_USER_ID,
        member: 'E2E 會員',
        items: [{ name: '胜肽修護精華液', qty: 1, price: 3980 }],
        total: 3980,
        status: 'shipped',
        date: '2026-05-21',
        address: '台北市測試路 1 號',
        tracking: 'SF123456789',
        promotion_name: null,
        created_at: '2026-05-21T00:00:00.000Z',
      },
    ],
  });

  await page.goto('/account');
  await expect(page.getByText('您好，E2E 會員')).toBeVisible();
  await expect(page.getByText('ACCOUNT-ORDER-001')).toBeVisible();
  await expect(page.getByText('付款成功')).toBeVisible();
  await expect(page.getByText('已出貨')).toBeVisible();
  await expect(page.getByText('托運單號：SF123456789')).toBeVisible();
  await expect(page.getByRole('link', { name: '前往順豐查件' })).toHaveAttribute(
    'href',
    'https://htm.sf-express.com/tw/tc/',
  );
});

test('會員專區安全顯示歷史補登且不偽造付款物流或內部備註', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('member@example.com'),
    profiles: [profile('consumer')],
    orders: [{
      id: 'ECL-HISTORICAL-ACCOUNT-1',
      user_id: TEST_USER_ID,
      member: 'E2E 會員',
      items: [{ name: '呼吸安瓶', size: '10ml', qty: 2, price: 900 }],
      total: 1800,
      subtotal: 1800,
      discount: 0,
      status: 'delivered',
      order_source: 'historical_manual',
      transaction_date: '2025-11-20',
      date: '2025-11-20',
      note: '',
      admin_note: '會員不可看到的內部補登說明',
      created_at: '2026-09-29T00:00:00.000Z',
    }],
  });

  await page.goto('/account');
  await expect(page.getByText('ECL-HISTORICAL-ACCOUNT-1')).toBeVisible();
  await expect(page.getByText('歷史訂單 · 已完成')).toBeVisible();
  await expect(page.getByText('2025-11-20')).toBeVisible();
  await expect(page.getByText('呼吸安瓶 × 2')).toBeVisible();
  await expect(page.getByText('10ml')).toBeVisible();
  await expect(page.getByText('會員不可看到的內部補登說明')).toHaveCount(0);
  await expect(page.getByText('付款成功')).toHaveCount(0);
  await expect(page.getByText(/托運單號/)).toHaveCount(0);
});

test('會員專區隱藏後台已作廢的歷史補登但保留一般取消訂單', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('member@example.com'),
    profiles: [profile('consumer')],
    orders: [
      {
        id: 'ECL-HISTORICAL-CANCELLED', user_id: TEST_USER_ID, member: 'E2E 會員',
        items: [{ name: '錯誤補登商品', qty: 1, price: 900 }], total: 900,
        status: 'cancelled', order_source: 'historical_manual', transaction_date: '2025-11-20',
        date: '2025-11-20', created_at: '2026-09-29T00:00:00.000Z',
      },
      {
        id: 'ECL-ONLINE-CANCELLED', user_id: TEST_USER_ID, member: 'E2E 會員',
        items: [{ name: '一般取消商品', qty: 1, price: 1200 }], total: 1200,
        status: 'cancelled', order_source: 'online', date: '2026-09-20',
        created_at: '2026-09-20T00:00:00.000Z',
      },
    ],
  });

  await page.goto('/account');
  await expect(page.getByText('ECL-HISTORICAL-CANCELLED')).toHaveCount(0);
  await expect(page.getByText('錯誤補登商品')).toHaveCount(0);
  await expect(page.getByText('ECL-ONLINE-CANCELLED')).toBeVisible();
  await expect(page.getByText('一般取消商品 × 1')).toBeVisible();
});

test('會員專區顯示可用購物金並以收合明細呈現公開異動原因', async ({ page }) => {
  const entries = Array.from({ length: 12 }, (_, index) => ({
    id: `member-credit-${index + 1}`,
    event_type: index === 0 ? 'grant' : 'reserve',
    amount: index === 0 ? 500 : 10,
    available_delta: index === 0 ? 500 : -10,
    reserved_delta: index === 0 ? 0 : 10,
    available_balance_after: 500 - index * 10,
    reason_code: index === 0 ? 'campaign_grant' : 'order_checkout',
    order_id: index === 0 ? null : `ECL-CREDIT-${index}`,
    created_at: `2026-09-${String(24 - index).padStart(2, '0')}T06:00:00.000Z`,
  }));
  await mockEcladoApis(page, {
    authUser: authUser('member@example.com'),
    profiles: [profile('consumer')],
    shoppingCreditByMember: {
      [TEST_USER_ID]: {
        available_balance: 390,
        reserved_balance: 110,
        lots: [{ id: 1, remaining: 300, expires_on: '2027-04-30' }, { id: 2, remaining: 90, expires_on: null }],
        entries,
      },
    },
  });

  await page.goto('/account');
  const panel = page.getByRole('region', { name: '購物金' });
  await expect(panel.getByText('NT$ 390')).toBeVisible();
  const lots = panel.getByRole('list', { name: '可用購物金效期' }).getByRole('listitem');
  await expect(lots).toHaveText(['NT$ 300 · 2027/4/30 到期', 'NT$ 90 · 無期限']);
  await expect(panel.getByText('訂單保留')).toHaveCount(0);
  await expect(panel.getByText(/訂單保留餘額/)).toHaveCount(0);

  await panel.getByRole('button', { name: '查看異動明細（12）' }).click();
  await expect(panel.getByText('購物金入帳')).toBeVisible();
  await expect(panel.getByText('原因：活動贈送')).toBeVisible();
  await expect(panel.getByText('訂單保留')).toHaveCount(9);
  await expect(panel.getByRole('button', { name: '載入更多' })).toBeVisible();

  await panel.getByRole('button', { name: '載入更多' }).click();
  await expect(panel.getByText('訂單保留')).toHaveCount(11);
  await expect(panel.getByRole('button', { name: '載入更多' })).toHaveCount(0);
});

test('購物金通知連結登入後回到會員專區購物金區塊', async ({ page }) => {
  const member = authUser('member@example.com');
  await mockEcladoApis(page, { signInUser: member, profiles: [profile('consumer')] });

  await page.goto('/account#shopping-credit');
  await expect(page.getByText('請先登入會員後查看購物金。')).toBeVisible();
  await page.getByRole('button', { name: '前往登入' }).click();
  await page.locator('form input[type="email"]').fill(member.email);
  await page.locator('form input[type="password"]').fill('test-password');
  await page.locator('form').getByRole('button', { name: '登入', exact: true }).click();

  await expect(page).toHaveURL(/\/account#shopping-credit$/);
  await expect(page.getByRole('region', { name: '購物金' })).toHaveAttribute('id', 'shopping-credit');
  await expect(page.getByRole('region', { name: '購物金' })).toBeInViewport();
});

test('師資會員專區顯示以資格期間裁切的自然季採購統計', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('instructor@example.com'),
    profiles: [profile('instructor', 'instructor@example.com')],
    professionalSales: [{
      member_id: TEST_USER_ID,
      memberships: [{
        id: 'membership-1', role: 'instructor', started_on: '2026-09-07', ended_on: null,
      }],
      quarters: [{
        membership_id: 'membership-1', role: 'instructor', quarter_number: 1,
        quarter_start: '2026-07-01', calendar_year: 2026, calendar_quarter: 3,
        period_start: '2026-09-07', period_end_exclusive: '2026-10-01',
        is_current: true, is_partial: true, sales_amount: 28600, order_count: 3,
      }],
    }],
  });

  await page.goto('/account');
  await page.getByRole('tab', { name: '專業資格', exact: true }).click();
  const panel = page.getByRole('region', { name: '季度採購統計' });
  await expect(panel.getByText('2026 Q3（部分季度）')).toBeVisible();
  await expect(panel.getByText('2026/09/07－2026/09/30')).toBeVisible();
  await expect(panel.getByText('NT$ 28,600')).toBeVisible();
  await expect(panel.getByText('3 筆有效訂單')).toBeVisible();
});

test('師資會員專區的季度採購包含管理員補登的線下採購', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('instructor@example.com'),
    profiles: [profile('instructor', 'instructor@example.com')],
    professionalSales: [{
      member_id: TEST_USER_ID,
      memberships: [{ id: 'membership-1', role: 'instructor', started_on: '2026-09-07', ended_on: null }],
      quarters: [{
        membership_id: 'membership-1', role: 'instructor', quarter_number: 1,
        quarter_start: '2026-07-01', calendar_year: 2026, calendar_quarter: 3,
        period_start: '2026-09-07', period_end_exclusive: '2026-10-01',
        is_current: true, is_partial: true, sales_amount: 58600, online_sales_amount: 28600,
        offline_sales_amount: 30000, order_count: 3,
      }],
    }],
  });

  await page.goto('/account');
  await page.getByRole('tab', { name: '專業資格', exact: true }).click();
  const panel = page.getByRole('region', { name: '季度採購統計' });
  await expect(panel.getByText('NT$ 58,600')).toBeVisible();
  await expect(panel.getByText('含線下採購 NT$ 30,000')).toBeVisible();
});

test('從首頁捲動位置進入長訂單會員專區時回到頁首', async ({ page }) => {
  const orders = Array.from({ length: 24 }, (_, index) => ({
    id: `ACCOUNT-SCROLL-${String(index + 1).padStart(2, '0')}`,
    user_id: TEST_USER_ID,
    member: 'E2E 會員',
    items: [{ name: '胜肽修護精華液', qty: 1, price: 3980 }],
    total: 3980,
    status: 'paid',
    created_at: `2026-08-${String((index % 16) + 1).padStart(2, '0')}T00:00:00.000Z`,
  }));
  await mockEcladoApis(page, {
    authUser: authUser('member@example.com'),
    profiles: [profile('consumer')],
    orders,
  });

  await page.goto('/');
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  await page.locator('nav').getByRole('button', { name: '會員專區' }).click();

  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole('heading', { name: '會員專區' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(page.getByText('24 筆')).toBeVisible();
});

test('會員可從我的訂單安全返回尚未付款的原付款單', async ({ page }) => {
  const instructionRequests: Array<{ authorization: string; orderNo: string }> = [];
  await mockEcladoApis(page, {
    authUser: authUser('member@example.com'),
    profiles: [profile('consumer')],
    paymentQueryStatus: 'pending',
    onPaymentInstructionRequest: request => instructionRequests.push(request),
    orders: [
      {
        id: 'ECL-MEMBER-PENDING-001',
        user_id: TEST_USER_ID,
        member: 'E2E 會員',
        items: [{ id: 2, product_id: 2, name: '胜肽修護精華液', nameZh: '胜肽修護精華液', qty: 1, price: 3980, unit_price: 3980 }],
        subtotal: 3980,
        discount: 0,
        shipping: 120,
        total: 4100,
        status: 'awaiting_confirm',
        payment_method: 'atm',
        payment_due_at: '2099-01-01T00:00:00.000Z',
        created_at: '2026-08-17T00:00:00.000Z',
      },
    ],
  });

  await page.goto('/account');
  await page.getByRole('button', { name: '查看付款資訊' }).click();

  await expect(page).toHaveURL(/\/checkout$/);
  await expect(page.getByRole('heading', { name: '請完成付款' })).toBeVisible();
  await expect(page.getByText('8079988776655443')).toBeVisible();
  await expect(page.getByRole('button', { name: '複製虛擬帳號' })).toBeVisible();
  expect(instructionRequests).toEqual([{
    authorization: 'Bearer mock-access-token',
    orderNo: 'ECL-MEMBER-PENDING-001',
  }]);
  const saved = await page.evaluate(() => JSON.parse(
    sessionStorage.getItem('eclado_pending_payment') || 'null',
  ));
  expect(saved?.accessType).toBe('member');
  expect(saved?.paymentToken).toBe('');
});

test('一般訂單使用購物金後，會員中心與重新開啟的付款單維持原折抵與銀行應付額', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('member@example.com'), profiles: [profile('consumer')],
    paymentQueryStatus: 'pending',
    orders: [{
      id: 'ECL-CREDIT-RETURN-001', user_id: TEST_USER_ID, member: 'E2E 會員',
      items: [{ name: '積雪草泥膜', qty: 8, price: 756 }],
      subtotal: 6048, discount: 0, shipping: 120, total: 6168,
      shopping_credit_amount: 300, payment_amount: 5868,
      status: 'awaiting_confirm', payment_method: 'atm',
      payment_due_at: '2099-01-01T00:00:00.000Z', created_at: '2026-10-13T00:00:00.000Z',
    }],
  });
  await page.goto('/');
  // Reproduce a payment record written by the old client that lost its tender fields.
  await page.evaluate(() => sessionStorage.setItem('eclado_pending_payment', JSON.stringify({
    version: 2, orderNo: 'ECL-CREDIT-RETURN-001', accessType: 'member', amount: 6168,
    method: 'atm', summary: { subtotal: 6048, discount: 0, shipping: 120, total: 6168, items: [] },
  })));
  await page.goto('/account');
  await expect(page.getByText('訂單總額 NT$ 6,168')).toBeVisible();
  await expect(page.getByText('購物金折抵 −NT$ 300')).toBeVisible();
  await expect(page.getByText('尚需付款 NT$ 5,868')).toBeVisible();
  await page.getByRole('button', { name: '查看付款資訊' }).click();
  await expect(page).toHaveURL(/\/checkout$/);
  await expect(page.getByText('購物金支付', { exact: true })).toBeVisible();
  await expect(page.getByText('−NT$ 300', { exact: true })).toBeVisible();
  await expect(page.getByText('NT$ 5,868', { exact: true }).first()).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('eclado_pending_payment') || 'null'));
  expect(saved).toMatchObject({
    amount: 5868, summary: { total: 6168, shoppingCreditAmount: 300, paymentTotal: 5868 },
  });
  await page.reload();
  await expect(page.getByText('購物金支付', { exact: true })).toBeVisible();
  await expect(page.getByText('NT$ 5,868', { exact: true }).first()).toBeVisible();
});

test('舊分頁付款暫存缺購物金欄位時，以訂單權威資料恢復折抵', async ({ page }) => {
  await mockEcladoApis(page, { authUser: authUser('member@example.com'), profiles: [profile('consumer')] });
  await page.route('https://pay.ecladotaiwan.com/api/sinopac/query-payment', route => route.fulfill({ json: {
    ok: true, paymentState: 'pending', response: { Status: 'S', ATMParam: { AtmPayNo: '8079988776655443' } },
    order: { id: 'ECL-CREDIT-LEGACY-001', status: 'awaiting_confirm', total: 6168,
      shopping_credit_amount: 300, payment_amount: 5868, payment_due_at: '2099-01-01T00:00:00.000Z' },
  } }));
  await page.goto('/');
  await page.evaluate(() => sessionStorage.setItem('eclado_pending_payment', JSON.stringify({
    version: 2, orderNo: 'ECL-CREDIT-LEGACY-001', accessType: 'member', amount: 6168, method: 'atm',
    summary: { subtotal: 6048, discount: 0, shipping: 120, total: 6168, items: [] },
  })));
  await page.goto('/checkout');
  await expect(page.getByText('購物金支付', { exact: true })).toBeVisible();
  await expect(page.getByText('−NT$ 300', { exact: true })).toBeVisible();
  await expect(page.getByText('NT$ 5,868', { exact: true }).first()).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('eclado_pending_payment') || 'null'));
  expect(saved).toMatchObject({ amount: 5868, summary: { shoppingCreditAmount: 300, paymentTotal: 5868 } });
});

test('購物金與應付額不一致時會員中心不開啟付款資訊', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('member@example.com'), profiles: [profile('consumer')],
    orders: [{
      id: 'ECL-CREDIT-MISMATCH-001', user_id: TEST_USER_ID, member: 'E2E 會員',
      items: [], subtotal: 6048, total: 6168, shopping_credit_amount: 300,
      payment_amount: 6168, status: 'awaiting_confirm', payment_method: 'atm',
      payment_due_at: '2099-01-01T00:00:00.000Z', created_at: '2026-10-13T00:00:00.000Z',
    }],
  });
  await page.goto('/account');
  await expect(page.getByText('尚需付款金額待確認')).toBeVisible();
  await page.getByRole('button', { name: '查看付款資訊' }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole('alert')).toContainText('訂單付款金額與購物金資料不一致');
});

test('付款 API 回傳舊版未帶購物金資料時不顯示原價付款單', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('member@example.com'), profiles: [profile('consumer')],
    orders: [{
      id: 'ECL-CREDIT-OLD-API-001', user_id: TEST_USER_ID, member: 'E2E 會員',
      items: [], subtotal: 6048, total: 6168, shopping_credit_amount: 300,
      payment_amount: 5868, status: 'awaiting_confirm', payment_method: 'atm',
      payment_due_at: '2099-01-01T00:00:00.000Z', created_at: '2026-10-13T00:00:00.000Z',
    }],
  });
  await page.route('https://pay.ecladotaiwan.com/api/orders/payment-instructions', route => route.fulfill({ json: {
    ok: true, paymentState: 'pending',
    order: { id: 'ECL-CREDIT-OLD-API-001', subtotal: 6048, total: 6168 },
    instruction: { payment_method: 'atm', atm_account: '8079988776655443' },
  } }));
  await page.goto('/account');
  await page.getByRole('button', { name: '查看付款資訊' }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole('alert')).toContainText('訂單付款資料前後不一致');
});

test('購物金訂單信用卡失敗後重試保留銀行應付額', async ({ page }) => {
  let retryRequest: Record<string, unknown> | null = null;
  await mockEcladoApis(page, {
    authUser: authUser('member@example.com'), profiles: [profile('consumer')],
    paymentQueryStatus: 'failed',
    orders: [{
      id: 'ECL-CREDIT-RETRY-001', user_id: TEST_USER_ID, member: 'E2E 會員',
      items: [{ name: '積雪草泥膜', qty: 8, price: 756 }],
      subtotal: 6048, discount: 0, shipping: 120, total: 6168,
      shopping_credit_amount: 300, payment_amount: 5868,
      status: 'unpaid', payment_method: 'card',
      payment_due_at: '2099-01-01T00:00:00.000Z', created_at: '2026-10-13T00:00:00.000Z',
    }],
  });
  await page.route('https://pay.ecladotaiwan.com/api/sinopac/retry-payment', route => {
    retryRequest = route.request().postDataJSON();
    return route.fulfill({ json: {
      ok: true, order: { id: 'ECL-CREDIT-RETRY-001', status: 'unpaid',
        subtotal: 6048, discount: 0, shipping: 120, total: 6168,
        shopping_credit_amount: 300, payment_amount: 5868,
        payment_due_at: '2099-01-01T00:00:00.000Z' },
      response: { Status: 'S' }, paymentLink: 'https://sandbox.sinopac.test/retry-pay',
      resultAccessToken: 'retry-result-access-token',
    } });
  });
  await page.route('https://sandbox.sinopac.test/retry-pay', route => route.fulfill({
    status: 200, contentType: 'text/html', body: '<title>永豐 Sandbox</title>',
  }));
  await page.goto('/account');
  await page.getByRole('button', { name: '重新付款' }).click();
  await expect(page).toHaveURL('https://sandbox.sinopac.test/retry-pay');
  expect(retryRequest).toMatchObject({ orderNo: 'ECL-CREDIT-RETRY-001' });
  await page.goto('/');
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('eclado_pending_payment') || 'null'));
  expect(saved).toMatchObject({ amount: 5868, summary: {
    total: 6168, shoppingCreditAmount: 300, paymentTotal: 5868,
  } });
});

test('會員代客訂單顯示購物金與銀行應付額，從本人連結確認後再付款', async ({ page }) => {
  const instructionRequests: string[] = [];
  const linkRequests: Array<{ orderId:string; authorization:string }> = [];
  await mockEcladoApis(page, {
    authUser: authUser('member@example.com'), profiles:[profile('consumer')],
    onPaymentInstructionRequest:request => instructionRequests.push(request.orderNo),
    orders:[{
      id:'ECL-ASSISTED-MEMBER-001', user_id:TEST_USER_ID, order_source:'admin_assisted',
      member:'E2E 會員', items:[{ name:'完美潔面卸妝膏', qty:1, price:5000 }],
      subtotal:5000, shipping:120, total:5120, shopping_credit_amount:400, payment_amount:4720,
      status:'awaiting_confirm', payment_due_at:'2099-01-01T00:00:00.000Z', created_at:'2026-10-13T00:00:00.000Z',
    }],
  });
  await page.route('**/rest/v1/rpc/get_my_assisted_order_link', route => {
    linkRequests.push({orderId:route.request().postDataJSON().p_order_id,authorization:route.request().headers().authorization || ''});
    return route.fulfill({json:{order_id:'ECL-ASSISTED-MEMBER-001',link_token:'a'.repeat(64)}});
  });
  await page.route('**/api/orders/assisted-details', route => route.fulfill({json:{
    ok:true,paymentMethod:'atm',creditConsentRecorded:false,
    order:{id:'ECL-ASSISTED-MEMBER-001',member:'E2E 會員',phone:'0911111111',email:'member@example.com',address:'台北市',invoice_type:'personal',status:'awaiting_confirm',subtotal:5000,shipping:120,total:5120,shopping_credit_amount:400,payment_amount:4720,payment_due_at:'2099-01-01',is_member:true,items:[{name:'完美潔面卸妝膏',qty:1,unit_price:5000,line_total:5000}]},
    instruction:null,
  }}));

  await page.goto('/account');
  await expect(page.getByText('訂單總額 NT$ 5,120')).toBeVisible();
  await expect(page.getByText('購物金折抵 −NT$ 400')).toBeVisible();
  await expect(page.getByText('尚需付款 NT$ 4,720')).toBeVisible();
  await page.getByRole('button',{name:'確認明細與付款'}).click();
  await expect(page).toHaveURL(/\/order-payment#order=ECL-ASSISTED-MEMBER-001&token=/);
  await expect(page.getByRole('heading',{name:'訂單確認與付款'})).toBeVisible();
  await expect(page.getByRole('checkbox',{name:/同意本訂單使用購物金/})).toBeVisible();
  expect(instructionRequests).toEqual([]);
  expect(linkRequests).toEqual([{orderId:'ECL-ASSISTED-MEMBER-001',authorization:'Bearer mock-access-token'}]);
});

test('會員無法取得代客訂單連結時停留在原頁並顯示錯誤', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser:authUser('member@example.com'), profiles:[profile('consumer')],
    orders:[{id:'ECL-ASSISTED-002',user_id:TEST_USER_ID,order_source:'admin_assisted',member:'E2E 會員',items:[],total:5120,status:'unpaid',payment_due_at:'2099-01-01T00:00:00.000Z',created_at:'2026-10-13T00:00:00.000Z'}],
  });
  await page.route('**/rest/v1/rpc/get_my_assisted_order_link',route=>route.fulfill({status:403,json:{code:'42501',message:'此訂單無法繼續付款，請重新整理訂單狀態或聯繫客服'}}));
  await page.goto('/account');
  await page.getByRole('button',{name:'確認明細與付款'}).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByRole('alert')).toContainText('此訂單無法繼續付款');
});

test('會員可從我的訂單以本人登入憑證重新付款且保留原訂單', async ({ page }) => {
  const retryRequests: Array<{ authorization:string; body:Record<string, unknown> }> = [];
  const summaryAuth: string[] = [];
  await mockEcladoApis(page, {
    authUser:authUser('member@example.com'),
    profiles:[profile('consumer')],
    paymentQueryStatus:'failed',
    onPaymentRetryRequest:request => retryRequests.push(request),
    onPaymentSummaryRequest:authorization => summaryAuth.push(authorization),
    orders:[{
      id:'ECL-MEMBER-FAILED-001', user_id:TEST_USER_ID, member:'E2E 會員',
      items:[{ id:2, product_id:2, name:'胜肽修護精華液', qty:1, price:3980 }],
      subtotal:3980, discount:0, shipping:120, total:4100,
      status:'unpaid', payment_method:'card', payment_due_at:'2099-01-01T00:00:00.000Z',
      created_at:'2026-08-17T00:00:00.000Z',
    }],
  });
  await page.route('https://sandbox.sinopac.test/retry-pay', route => route.fulfill({ status:200, contentType:'text/html', body:'<h1>Retry</h1>' }));

  await page.goto('/account');
  await expect(page.getByText('付款失敗')).toBeVisible();
  await expect(page.getByRole('button', { name:'重新付款' })).toBeVisible();
  await page.getByRole('button', { name:'重新付款' }).click();
  await expect(page).toHaveURL('https://sandbox.sinopac.test/retry-pay');
  expect(summaryAuth).toContain('Bearer mock-access-token');
  expect(retryRequests).toEqual([{
    authorization:'Bearer mock-access-token',
    body:{ orderNo:'ECL-MEMBER-FAILED-001' },
  }]);
  await page.goto('/');
  const saved = await page.evaluate(() => JSON.parse(sessionStorage.getItem('eclado_pending_payment') || 'null'));
  expect(saved).toMatchObject({ orderNo:'ECL-MEMBER-FAILED-001', accessType:'member', resultAccessToken:'retry-result-access-token' });
});

test('會員訂單付款期限已過時不顯示付款入口', async ({ page }) => {
  await mockEcladoApis(page, {
    authUser: authUser('member@example.com'),
    profiles: [profile('consumer')],
    orders: [
      {
        id: 'ECL-MEMBER-EXPIRED-001',
        user_id: TEST_USER_ID,
        member: 'E2E 會員',
        items: [{ name: '胜肽修護精華液', qty: 1, price: 3980 }],
        total: 3980,
        status: 'unpaid',
        payment_method: 'card',
        payment_due_at: '2020-01-01T00:00:00.000Z',
        created_at: '2026-08-15T00:00:00.000Z',
      },
    ],
  });

  await page.goto('/account');
  await expect(page.getByText('付款期限已過')).toBeVisible();
  await expect(page.getByRole('button', { name: '查看付款資訊' })).toHaveCount(0);
});

test('手機版主要購物流程可使用', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'mobile project only');

  await page.goto('/');
  await page.locator('.nav-hamburger').getByRole('button').last().click();
  await expect(page.getByRole('link', { name: '所有產品' })).toBeVisible();
  await page.getByRole('link', { name: '所有產品' }).click();
  await expect(page.getByText('胜肽修護精華液').first()).toBeVisible();
});

test('手機版購物到結帳建立付款單可完成', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'mobile project only');

  await page.goto('/shop');
  await page.getByText('胜肽修護精華液').first().click();
  await page.getByRole('button', { name: /加入購物車/ }).click();
  await openCart(page);
  await proceedToCheckout(page);

  const checkoutInputs = page.locator('form input');
  await checkoutInputs.nth(0).fill('Mobile E2E');
  await checkoutInputs.nth(1).fill('0999999999');
  await checkoutInputs.nth(2).fill('mobile@example.com');
  await page.getByPlaceholder('縣市').fill('台北市');
  await page.getByPlaceholder('區域').fill('中山區');
  await page.getByPlaceholder('路/街/巷/弄/號/樓').fill('手機路 1 號');
  await page.getByRole('button', { name: /繼續確認付款/ }).click();
  await page.getByRole('button', { name: /虛擬帳號匯款/ }).click();
  await page.getByRole('button', { name: /確認訂單/ }).click();

  await expect(page.getByText('請完成付款')).toBeVisible();
  await expect(page.getByText('8071234567890123')).toBeVisible();
});

test('未符合身分與訪客資格時不顯示自動活動或購物車折扣', async ({ page }) => {
  await mockEcladoApis(page, { promotions:[{...activePromotion,audience_roles:['pro'],allow_guest:false}] });
  await page.goto('/shop');
  await expect(page.getByText('活動中', {exact:true})).toHaveCount(0);
  await page.getByText('胜肽修護精華液').first().click();
  await expect(page.getByText('限時優惠')).toHaveCount(0);
  await page.getByRole('button', {name:/加入購物車/}).click();
  const cartDrawer=await openCart(page);
  await expect(cartDrawer.getByText(activePromotion.name)).toHaveCount(0);
  await expect(cartDrawer.getByText('目前有限時優惠，此購物車尚未套用折扣，請確認商品是否符合活動條件。')).toHaveCount(0);
  await expect(cartDrawer.getByText('NT$ 3,980').last()).toBeVisible();
});

test('活動資格依目前身分判斷，訪客開關與會員身分各自獨立', async ({ page }) => {
  await page.goto('/shop');
  const results=await page.evaluate(async()=>{
    const modulePath='/src/domain/promotions.js';
    const {promotionAllowsUser,calculateDiscount,getPromoDisplayPrice}=await import(modulePath);
    const p={id:'target',active:true,product_ids:[1],discount_rate:0.9,discount_amount:0,audience_roles:['pro','instructor'],allow_guest:false};
    const product={id:1,price:1000,proPrice:1000,qty:1};
    const roles=['consumer','pro','instructor','distributor','staff','pending'];
    return {
      eligibility:roles.map(role=>promotionAllowsUser(p,{role})),
      guest:promotionAllowsUser(p,null),
      guestOnly:[promotionAllowsUser({...p,audience_roles:[],allow_guest:true},null),promotionAllowsUser({...p,audience_roles:[],allow_guest:true},{role:'consumer'})],
      legacy:roles.map(role=>promotionAllowsUser({}, {role})),
      rejected:calculateDiscount([product],[p],{role:'consumer'}).discount,
      accepted:calculateDiscount([product],[p],{role:'pro'}).discount,
      display:getPromoDisplayPrice(product,{role:'consumer'},[p]),
    };
  });
  expect(results).toEqual({eligibility:[false,true,true,false,false,false],guest:false,guestOnly:[true,false],legacy:[true,true,true,true,true,true],rejected:0,accepted:100,display:null});
});

test('指定商品活動標籤與完整說明依範圍及狀態顯示', async ({ page }, testInfo) => {
  const promotion = { ...activePromotion, storefront_scope_type:'products', label_text:'限時 9 折', label_color:'#267A50', description:'指定商品享優惠\n結帳時自動套用，詳見活動條件。' };
  await mockEcladoApis(page, { promotions:[
    promotion,
    {...promotion,id:'gift',benefit_type:'quantity_gift',discount_rate:1,discount_amount:0,label_text:'滿件贈',name:'滿件好禮'},
    {...promotion,id:'store',storefront_scope_type:'all_regular',label_text:'全館不顯示'},
    {...promotion,id:'sellable',storefront_scope_type:'all_sellable',label_text:'全商品不顯示'},
    {...promotion,id:'inactive',active:false,label_text:'停用不顯示'},
    {...promotion,id:'expired',end_at:'2020-01-01',label_text:'過期不顯示'},
    {...promotion,id:'future',start_at:'2099-01-01',label_text:'未來不顯示'},
    {...promotion,id:'member',allow_guest:false,label_text:'會員不顯示'},
    {...promotion,id:'coupon',activation_type:'coupon_only',label_text:'券不顯示'},
    {...promotion,id:'other',product_ids:[99999],label_text:'他品不顯示'},
  ] });
  await page.goto('/shop');
  const card = page.locator('article').filter({ has:page.getByText('胜肽修護精華液 · 30ml', {exact:true}) });
  await expect(card.getByTestId('promotion-label')).toHaveText(['限時 9 折','滿件贈']);
  await expect(card.getByText('限時 9 折')).toHaveCSS('background-color','rgb(38, 122, 80)');
  await expect(page.getByText(/不顯示/)).toHaveCount(0);
  await expect(page.getByText('結帳時自動套用，詳見活動條件。', {exact:false})).toHaveCount(0);
  await page.screenshot({path:testInfo.outputPath('promotion-list.png'),fullPage:true});
  await card.getByRole('link').last().click();
  const details = page.getByRole('region', {name:'活動說明'});
  await expect(details).toContainText(promotion.description);
  await expect(details).toContainText('滿件好禮');
  await page.screenshot({path:testInfo.outputPath('promotion-detail.png'),fullPage:true});
  await expect(page.getByText(/不顯示/)).toHaveCount(0);
});

test('指定規格活動顯示在品項小卡與詳情，切換容量後仍列出適用規格', async ({ page }) => {
  await mockEcladoApis(page, {
    productVariants: [
      { id:201, product_id:2, size:'30ml', price:3980, stock:2, is_default:true, active:true },
      { id:202, product_id:2, size:'60ml', price:6880, stock:4, active:true },
    ],
    promotions:[{ ...activePromotion, benefit_type:'percentage_discount', storefront_scope_type:'products',
      product_ids:[], storefront_variant_ids:['202'], label_text:'大容量九折', description:'60ml 限時優惠' }],
  });
  await page.goto('/shop');
  const card = page.locator('article').filter({ has:page.getByText('胜肽修護精華液 · 30ml', { exact:true }) });
  await expect(card.getByTestId('promotion-label')).toHaveText('大容量九折');
  await card.getByRole('link').last().click();
  const details = page.getByRole('region', { name:'活動說明' });
  for (const size of ['30ml', '60ml', '30ml']) {
    await page.getByRole('button', { name:size, exact:true }).click();
    await expect(details.getByTestId('promotion-label')).toHaveText('大容量九折');
    await expect(details.getByText('60ml 限時優惠')).toBeVisible();
    await expect(details.getByText('適用規格：60ml', { exact:true })).toBeVisible();
  }
});

test('全站公告緊接導覽列並在首頁隨主列換色，各頁保留內容間距', async ({page},testInfo)=>{
  await mockEcladoApis(page,{siteAnnouncement:{content:'任選2件即免運',enabled:true}});
  await page.goto('/');
  const banner=page.getByRole('region',{name:'全站公告',exact:true});
  await expect(banner).toBeVisible();
  await expect(banner).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  const bounds=await banner.boundingBox();
  expect(bounds?.y).toBe(68);expect(bounds?.height).toBe(36);
  await page.screenshot({path:testInfo.outputPath('announcement-home.png')});
  await page.evaluate(()=>window.scrollTo(0,500));
  await expect(banner).toHaveCSS('background-color','rgb(250, 250, 249)');
  for(const path of ['/shop','/products/peptide-fixed-url','/info','/login']){
    await page.goto(path);
    await expect(banner).toBeVisible();
    await expect(banner).toHaveCSS('background-color','rgb(250, 250, 249)');
    await expect(page.getByTestId('announcement-spacer')).toHaveCSS('height','36px');
  }
  await page.goto('/shop');
  await expect(banner).toBeVisible();
  if(testInfo.project.name==='mobile-chrome'){
    await page.getByRole('button',{name:'開啟選單',exact:true}).click();
    await expect(page.locator('.mobile-drawer')).toHaveCSS('top','104px');
  }
  await page.screenshot({animations:'disabled',path:testInfo.outputPath('announcement-shop.png')});
});

test('全站公告停用、空白或讀取失敗時不留空列，減少動態時改為靜態文字', async ({page})=>{
  for(const setup of [{siteAnnouncement:{content:'已停用',enabled:false}},{siteAnnouncement:{content:' ',enabled:true}},{siteAnnouncementReadError:true}]){
    await mockEcladoApis(page,setup);
    await page.goto('/shop');
    await expect(page.getByRole('region',{name:'全站公告',exact:true})).toHaveCount(0);
    await expect(page.getByTestId('announcement-spacer')).toHaveCount(0);
  }
  await page.emulateMedia({reducedMotion:'reduce'});
  await mockEcladoApis(page,{siteAnnouncement:{content:'運送公告',enabled:true}});
  await page.goto('/shop');
  const banner=page.getByRole('region',{name:'全站公告',exact:true});
  await expect(banner).toBeVisible();
  await expect(banner.locator('.announcement-marquee__track')).toBeHidden();
  await expect(banner.locator('.announcement-marquee__accessible')).toBeVisible();
});

test('首頁輪播預留導覽與公告高度，三張內容不覆蓋公告或輪播指示', async ({page},testInfo)=>{
  const sizes=testInfo.project.name==='mobile-chrome'
    ? [{width:390,height:667},{width:844,height:390}]
    : [{width:1280,height:600},{width:1440,height:900}];
  for(const enabled of [true,false]){
    await mockEcladoApis(page,{siteAnnouncement:{content:'雙11活動即將開始 詳細留意品牌訊息',enabled}});
    for(const size of sizes){
      await page.setViewportSize(size);
      await page.goto('/');
      await page.evaluate(()=>document.fonts.ready);
      const hero=page.locator('.home-hero');
      for(let index=0;index<3;index++){
        await page.getByRole('button',{name:`查看首頁輪播第 ${index+1} 張`,exact:true}).click();
        const copy=hero.locator('.home-hero-copy');
        await expect(copy.getByRole('heading',{level:1})).toContainText(["Korea's",'Care For','Glow'][index]);
        await expect(copy).toHaveCSS('opacity','1');
        await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
        const header=await page.locator('nav.site-nav').boundingBox();
        const eyebrow=await copy.locator('span').first().boundingBox();
        const cta=await copy.getByRole('button').boundingBox();
        const dots=await page.getByRole('button',{name:'查看首頁輪播第 1 張',exact:true}).boundingBox();
        expect(eyebrow!.y).toBeGreaterThanOrEqual(header!.y+header!.height+20);
        expect(cta!.y+cta!.height).toBeLessThan(dots!.y-8);
        if(enabled && size.width===1280) await page.screenshot({path:testInfo.outputPath(`hero-safe-${index+1}.png`)});
      }
    }
  }
});

test('公告排程在已開啟的頁面到時顯示與隱藏，同步收回主視覺留白',async({page})=>{
  const now=new Date('2026-11-10T15:59:57Z');
  await page.clock.install({time:now});
  await page.clock.pauseAt(now);
  await mockEcladoApis(page,{siteAnnouncement:{content:'雙11排程公告',enabled:true,start_at:'2026-11-10T16:00:00Z',end_at:'2026-11-10T16:00:03Z'}});
  await page.goto('/');
  const banner=page.getByRole('region',{name:'全站公告',exact:true});
  await expect(banner).toHaveCount(0);
  await page.clock.fastForward(3000);
  await expect(banner).toBeVisible();
  await expect(page.locator('.home-hero')).toHaveCSS('--hero-header-height','104px');
  await page.clock.fastForward(3000);
  await expect(banner).toHaveCount(0);
  await expect(page.locator('.home-hero')).toHaveCSS('--hero-header-height','68px');
});
