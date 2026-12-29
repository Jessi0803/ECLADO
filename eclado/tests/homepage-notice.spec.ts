import { expect, test, type Locator, type Page } from '@playwright/test';
import { mockEcladoApis } from './support/eclado-mocks';

const adminId = '11111111-1111-1111-1111-111111111111';
const landscape = 'public/assets/images/hero-cover.jpg';
const square = 'public/assets/images/about-eclado-clinic.jpg';
const portrait = 'public/assets/images/journal/essence-sunscreen-portrait.webp';
type Slide = { image_path: string | null; title: string; content: string; button_text: string; button_href?: string };
const notice = { enabled: false, slides: [] as Slide[], version: 0 };
const slide = (fields: Partial<Slide>): Slide => ({ image_path: null, title: '', content: '', button_text: '', ...fields });

async function openAdminSettings(page: Page) {
  await page.goto('/admin');
  if ((page.viewportSize()?.width || 0) <= 900) await page.getByRole('button', { name: '開啟選單' }).click();
  await page.locator('.app-sidebar button:not(.sidebar-star)').filter({ hasText: '系統設定' }).first().click();
  await page.getByRole('button', { name: '通知設定', exact: true }).click();
}

async function expectNoticeToFit(dialog: Locator) {
  await expect.poll(() => dialog.evaluate(node => {
    const frame = node.getBoundingClientRect();
    const close = node.querySelector('.homepage-notice__close')!.getBoundingClientRect();
    const action = node.querySelector('.homepage-notice__action')!.getBoundingClientRect();
    return frame.top >= 0 && frame.bottom <= innerHeight && frame.left >= 0 && frame.right <= innerWidth
      && close.top >= frame.top && close.right <= frame.right
      && action.top >= frame.top && action.bottom <= frame.bottom
      && node.scrollHeight <= node.clientHeight + 1
      && getComputedStyle(node).overflowY === 'clip';
  })).toBe(true);
}

async function expectSlide(dialog: Locator, index: number) {
  await expect(dialog.getByRole('button', { name: `查看第 ${index} 組通知` })).toHaveAttribute('aria-current', 'true');
  await expect.poll(() => dialog.locator('.homepage-notice__track').evaluate((track, slide) => {
    return Math.abs(track.children[slide].getBoundingClientRect().left - track.getBoundingClientRect().left);
  }, index - 1)).toBeLessThanOrEqual(1);
}

async function expectFrameFitsImage(dialog: Locator, index: number) {
  const image = dialog.getByRole('img', { name: `通知圖片 ${index}` });
  await expect.poll(() => image.evaluate((node: HTMLImageElement) => {
    const { width, height } = node.getBoundingClientRect();
    return node.naturalWidth > 0 && getComputedStyle(node).objectFit === 'contain'
      && Math.abs(width * node.naturalHeight / node.naturalWidth - height) < 1.5;
  })).toBe(true);
}

async function swipeNotice(page: Page, track: Locator, direction: 'left' | 'right') {
  const frame = await track.boundingBox();
  if (!frame) throw new Error('找不到通知圖片');
  const y = Math.round(frame.y + frame.height / 2);
  const client = await page.context().newCDPSession(page);
  try {
    for (const [index, position] of [0.85, 0.70, 0.55, 0.40, 0.25, 0.15].entries()) {
      const x = Math.round(frame.x + frame.width * (direction === 'left' ? position : 1 - position));
      await client.send('Input.dispatchTouchEvent', {
        type: index === 0 ? 'touchStart' : 'touchMove',
        touchPoints: [{ x, y }],
      });
    }
    await client.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally {
    await client.detach();
  }
}

test('後台最多五組，可編輯、排序、刪除、預覽及儲存', async ({ page }, testInfo) => {
  await mockEcladoApis(page, {
    authUser: { id: adminId, email: 'admin@example.com', user_metadata: { name: '通知管理員' },
      app_metadata: { provider: 'email' }, aud: 'authenticated', role: 'authenticated', created_at: '2026-05-01T00:00:00Z' },
    adminAccess: true,
    backofficeAccess: { role: 'admin', permissions: ['member_pricing.manage', 'notifications.send'] },
  });
  let saved = { ...notice };
  const uploads: string[] = [];
  await page.route('**/rest/v1/homepage_notice?**', route => route.fulfill({ json: saved }));
  await page.route('**/storage/v1/object/homepage-notice-images/**', route => {
    const path = route.request().url().split('/homepage-notice-images/')[1];
    uploads.push(path);
    return route.fulfill({ json: { Key: path } });
  });
  await page.route('**/storage/v1/object/public/homepage-notice-images/**', route => route.fulfill({ path: landscape }));
  await page.route('**/rest/v1/rpc/save_homepage_notice_slides', route => {
    const body = route.request().postDataJSON();
    expect(body.p_expected_version).toBe(saved.version);
    saved = { enabled: body.p_enabled, slides: body.p_slides, version: saved.version + 1 };
    return route.fulfill({ json: saved });
  });

  await openAdminSettings(page);
  const form = page.getByRole('form', { name: '首頁通知彈窗' });
  await expect(page.getByRole('form', { name: '購物車未結帳提醒' })).toBeVisible();
  await form.getByRole('switch').check();
  const save = form.getByRole('button', { name: '儲存首頁通知設定' });
  await save.click();
  await expect(form.getByRole('alert')).toContainText('至少新增一組');

  const add = form.getByRole('button', { name: '新增一組通知' });
  const duplicate = form.getByRole('button', { name: '複製一組通知' });
  const picker = form.getByLabel('通知圖片（選填）');
  const order = form.getByRole('list', { name: '通知組別順序' });
  const title = form.getByRole('textbox', { name: '標題（選填）' });
  const content = form.getByRole('textbox', { name: '內容（選填）' });
  const button = form.getByRole('textbox', { name: '按鈕文字（選填）' });
  const link = form.getByRole('textbox', { name: '通知連結（選填）' });
  const preview = form.getByRole('button', { name: '預覽首頁通知' });

  await expect(duplicate).toBeDisabled();
  await add.click();
  await picker.setInputFiles(landscape);
  await title.fill('  全館保養優惠  ');
  await content.fill('全館滿額享優惠\n活動詳情請見商品頁');
  await button.fill('查看全系列商品');
  await link.fill('https://outside.example/products/not-from-this-shop');
  await save.click();
  await expect(form.getByRole('alert')).toContainText('通知連結請使用本站網址');
  expect(uploads).toHaveLength(0);
  const productHref = '/products/peptide-fixed-url?from=notice#details';
  await link.fill(`https://ecladotaiwan.com${productHref}`);
  await duplicate.click();
  await expect(order.getByRole('button', { name: /第 2 組 · 全館保養優惠/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(title).toHaveValue('  全館保養優惠  ');
  await expect(content).toHaveValue('全館滿額享優惠\n活動詳情請見商品頁');
  await expect(button).toHaveValue('查看全系列商品');
  await expect(link).toHaveValue(`https://ecladotaiwan.com${productHref}`);
  await form.getByRole('button', { name: '刪除第 1 組' }).click();
  await add.click();
  await picker.setInputFiles(square);
  await title.fill('品牌故事');
  await content.fill('了解專業皮膚管理。');
  await link.fill('/about?from=notice');
  await add.click();
  await add.click();
  await add.click();
  await expect(add).toBeDisabled();
  await expect(duplicate).toBeDisabled();
  await expect(order.getByRole('listitem')).toHaveCount(5);
  await save.click();
  await expect(form.getByRole('alert')).toContainText('第 3 組');
  expect(uploads).toHaveLength(0);
  for (const index of [5, 4, 3]) await form.getByRole('button', { name: `刪除第 ${index} 組` }).click();

  await form.getByRole('button', { name: '第 2 組上移' }).click();
  await expect(order.getByRole('listitem').first()).toContainText('品牌故事');
  await page.getByRole('button', { name: '一般設定', exact: true }).click();
  await expect(page.getByRole('heading', { name: '會員定價', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '通知設定', exact: true }).click();
  await expect(title).toHaveValue('品牌故事');

  await order.getByRole('button', { name: /第 2 組 · 全館保養優惠/ }).click();
  await expect(title).toHaveValue('  全館保養優惠  ');
  await preview.click();
  const dialog = page.getByRole('dialog');
  await expectSlide(dialog, 2);
  await expect(dialog.getByRole('heading')).toHaveText('全館保養優惠');
  await expect.poll(() => dialog.getByRole('img').evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  await expect(dialog.getByRole('button', { name: '查看全系列商品' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: '通知圖片 2' })).toHaveCount(0);
  await expectNoticeToFit(dialog);
  await dialog.getByRole('button', { name: '查看第 1 組通知' }).click();
  await expectSlide(dialog, 1);
  await expect(dialog.getByRole('heading')).toHaveText('品牌故事');
  await expect(dialog.getByText('了解專業皮膚管理。')).toBeVisible();
  await expect(dialog.getByRole('button', { name: '查看全系列商品' })).toHaveCount(0);
  await expect(dialog.getByRole('img', { name: '通知圖片 1' })).toBeVisible();
  const previewImage = dialog.getByRole('button', { name: '通知圖片 1' });
  await expect(previewImage).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('notice-preview.png') });
  await previewImage.click();
  await expect(dialog).toBeHidden();
  await expect(preview).toBeFocused();
  await expect(page).toHaveURL(/\/admin$/);

  await duplicate.click();
  await title.fill('保養優惠第二波');
  await expect(order.getByRole('button', { name: /第 2 組 · 全館保養優惠/ })).toBeVisible();
  await save.click();
  await expect(form.getByRole('status')).toHaveText('首頁通知設定已儲存。');
  expect(uploads).toHaveLength(2);
  expect(saved).toEqual({ enabled: true, version: 1, slides: [
    slide({ image_path: uploads[0], title: '品牌故事', content: '了解專業皮膚管理。', button_href: '/about?from=notice' }),
    slide({ image_path: uploads[1], title: '全館保養優惠', content: '全館滿額享優惠\n活動詳情請見商品頁', button_text: '查看全系列商品', button_href: productHref }),
    slide({ image_path: uploads[1], title: '保養優惠第二波', content: '全館滿額享優惠\n活動詳情請見商品頁', button_text: '查看全系列商品', button_href: productHref }),
  ] });

  await openAdminSettings(page);
  await expect(form.getByRole('switch')).toBeChecked();
  await expect(title).toHaveValue('品牌故事');
  await expect(link).toHaveValue('/about?from=notice');
  await form.getByRole('button', { name: '刪除第 1 組' }).click();
  await expect(title).toHaveValue('全館保養優惠');
  await expect(link).toHaveValue(productHref);
  await save.click();
  await expect(form.getByRole('status')).toHaveText('首頁通知設定已儲存。');
  expect(saved.slides.map(entry => entry.image_path)).toEqual([uploads[1], uploads[1]]);
  expect(uploads).toHaveLength(2);
  await page.screenshot({ path: testInfo.outputPath('notification-settings.png'), fullPage: true });
});

test('首頁切換圖片，純圖片收合文案，按鈕可前往商品列表', async ({ page }, testInfo) => {
  await mockEcladoApis(page);
  const published = { ...notice, enabled: true, version: 1, slides: [
    slide({ image_path: `${adminId}/hero.jpg`, title: '全館保養優惠', content: '點下方按鈕選購', button_text: '查看全系列商品' }),
    slide({ image_path: `${adminId}/clinic.jpg` }),
    slide({ title: '會員公告', content: '活動詳情請見商品頁。' }),
  ] };
  let reads = 0;
  await page.route('**/rest/v1/homepage_notice?**', route => {
    expect(new URL(route.request().url()).searchParams.get('enabled')).toBe('eq.true');
    reads++;
    return route.fulfill({ json: published.enabled ? [published] : [] });
  });
  await page.route('**/storage/v1/object/public/homepage-notice-images/**', route => route.fulfill({
    path: route.request().url().endsWith('/clinic.jpg') ? square : landscape,
  }));
  await page.goto('/shop');
  expect(reads).toBe(0);

  await page.goto('/');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading')).toHaveText('全館保養優惠');
  await expect(dialog.getByRole('link')).toHaveCount(1);
  await expect(dialog.getByRole('link', { name: '通知圖片 1' })).toHaveCount(0);
  await expectNoticeToFit(dialog);
  const track = dialog.locator('.homepage-notice__track');
  if (testInfo.project.use.hasTouch) {
    await swipeNotice(page, track, 'left');
  } else {
    await track.hover();
    await page.mouse.wheel(500, 0);
  }
  await expectSlide(dialog, 2);
  await expect(dialog.getByRole('img', { name: '通知圖片 2' })).toBeVisible();
  await expect(dialog.getByRole('link', { name: '通知圖片 2' })).toHaveAttribute('href', '/shop');
  await expect(dialog.getByRole('heading')).toHaveCount(0);
  await expect(dialog.locator('.homepage-notice__copy')).toHaveCount(0);
  await expectFrameFitsImage(dialog, 2);
  await page.screenshot({ path: testInfo.outputPath('image-only.png') });
  if (testInfo.project.use.hasTouch) {
    await swipeNotice(page, track, 'right');
    await expectSlide(dialog, 1);
  }
  await dialog.getByRole('button', { name: '查看第 3 組通知' }).click();
  await expectSlide(dialog, 3);
  await expect(dialog.getByRole('heading')).toHaveText('會員公告');
  await expect(dialog.getByText('活動詳情請見商品頁。')).toBeVisible();
  await expect(dialog.getByRole('img')).toHaveCount(0);
  await expect(dialog.getByRole('link')).toHaveCount(0);
  const copy = dialog.locator('.homepage-notice__copy');
  if (testInfo.project.use.hasTouch) {
    await swipeNotice(page, copy, 'right');
  } else {
    await copy.hover();
    await page.mouse.wheel(-500, 0);
  }
  await expectSlide(dialog, 2);
  await expect(copy).toHaveCount(0);
  await dialog.getByRole('button', { name: '查看第 1 組通知' }).click();
  await expectSlide(dialog, 1);
  await expect(dialog.getByRole('link', { name: '查看全系列商品' })).toHaveAttribute('href', '/shop');
  await page.screenshot({ path: testInfo.outputPath('storefront-notice.png') });
  await dialog.getByRole('link', { name: '查看全系列商品' }).click();
  await expect(page).toHaveURL(/\/shop(?:\?|$)/);

  await page.goto('/');
  await expect.poll(() => reads).toBe(2);
  await expect(dialog).toHaveCount(0);
  published.version++;
  await page.reload();
  await expect(dialog.getByRole('heading')).toHaveText('全館保養優惠');
  published.enabled = false;
  await page.reload();
  await expect.poll(() => reads).toBe(4);
  await expect(dialog).toHaveCount(0);
});

test('相同文案在圖片滑動時固定，不同文案在停妥後淡入淡出', async ({ page }) => {
  await mockEcladoApis(page);
  const shared = slide({ title: '全館保養優惠', content: '點下方按鈕選購', button_text: '查看全系列商品' });
  await page.route('**/rest/v1/homepage_notice?**', route => route.fulfill({ json: [{
    ...notice,
    enabled: true,
    slides: [
      { ...shared, image_path: `${adminId}/hero.jpg` },
      { ...shared, image_path: `${adminId}/clinic.jpg` },
      slide({ title: '會員公告', image_path: `${adminId}/hero.jpg` }),
    ],
  }] }));
  await page.route('**/storage/v1/object/public/homepage-notice-images/**', route => route.fulfill({
    path: route.request().url().endsWith('/clinic.jpg') ? square : landscape,
  }));
  await page.goto('/');
  const dialog = page.getByRole('dialog');
  const heading = dialog.getByRole('heading');
  await expect(heading).toHaveText(shared.title);
  const recorder = await dialog.evaluateHandle(node => {
    const samples: { position: number; width: number; title: string | null; opacity: number }[] = [];
    const copy = node.querySelector('.homepage-notice__copy')!;
    const track = node.querySelector('.homepage-notice__track')!;
    let frame: number;
    function record() {
      samples.push({ position: track.scrollLeft, width: track.clientWidth,
        title: copy.querySelector('h2')?.textContent ?? null, opacity: Number(getComputedStyle(copy).opacity) });
      frame = requestAnimationFrame(record);
    }
    record();
    return { stop() { cancelAnimationFrame(frame); return samples; } };
  });

  await dialog.getByRole('button', { name: '查看第 2 組通知' }).click();
  await expectSlide(dialog, 2);
  await expect(heading).toHaveText(shared.title);
  await expect(dialog.getByRole('link', { name: shared.button_text })).toBeVisible();
  await dialog.getByRole('button', { name: '查看第 3 組通知' }).click();
  await expectSlide(dialog, 3);
  await expect(heading).toHaveText('會員公告');
  await expect(dialog.locator('.homepage-notice__copy')).toHaveCSS('opacity', '1');
  const samples = await recorder.evaluate(recording => recording.stop());
  const sliding = samples.filter(({ position, width }) =>
    (position > 4 && position < width - 4) || (position > width + 4 && position < 2 * width - 4));
  expect(sliding.length).toBeGreaterThan(0);
  expect(sliding.every(sample => sample.title === shared.title && sample.opacity === 1)).toBe(true);
  const settled = samples.filter(({ position, width }) => Math.abs(position - 2 * width) <= 1);
  expect(settled.some(sample => sample.title === shared.title && sample.opacity < 1)).toBe(true);
  expect(settled.some(sample => sample.title === '會員公告' && sample.opacity < 1)).toBe(true);
  await expect(dialog.getByRole('link', { name: shared.button_text })).toHaveCount(0);
});

test('純圖片通知依橫式及直式圖片調整外框，輪播停妥後才縮放', async ({ page }, testInfo) => {
  await mockEcladoApis(page);
  const productHref = '/products/peptide-fixed-url?from=notice';
  await page.route('**/rest/v1/homepage_notice?**', route => route.fulfill({ json: [{
    ...notice, enabled: true, slides: [
      slide({ image_path: `${adminId}/hero.jpg` }),
      slide({ image_path: `${adminId}/portrait.webp`, button_href: productHref }),
    ],
  }] }));
  await page.route('**/storage/v1/object/public/homepage-notice-images/**', route => route.fulfill({
    path: route.request().url().endsWith('/portrait.webp') ? portrait : landscape,
  }));

  await page.goto('/');
  const dialog = page.getByRole('dialog', { name: '首頁通知' });
  await expectFrameFitsImage(dialog, 1);
  await page.screenshot({ path: testInfo.outputPath('adaptive-wide.png'), scale: 'css' });
  const before = (await dialog.boundingBox())!;
  const recorder = await dialog.evaluateHandle(node => {
    const samples: { width: number; height: number }[] = [];
    const track = node.querySelector('.homepage-notice__track')!;
    let frame: number;
    function record() {
      if (track.scrollLeft > 4 && track.scrollLeft < track.clientWidth - 4) {
        const { width, height } = node.getBoundingClientRect();
        samples.push({ width, height });
      }
      frame = requestAnimationFrame(record);
    }
    frame = requestAnimationFrame(record);
    return { stop() { cancelAnimationFrame(frame); return samples; } };
  });

  await dialog.getByRole('button', { name: '查看第 2 組通知' }).click();
  await expectSlide(dialog, 2);
  await expectFrameFitsImage(dialog, 2);
  const samples = await recorder.evaluate(recording => recording.stop());
  expect(samples.length).toBeGreaterThan(0);
  for (const sample of samples) {
    expect(sample.width).toBeCloseTo(before.width, 0);
    expect(sample.height).toBeCloseTo(before.height, 0);
  }
  const after = (await dialog.boundingBox())!;
  expect(after.height).toBeGreaterThan(before.height + 50);
  expect(after.y).toBeGreaterThan(0);
  expect(after.y + after.height).toBeLessThan(page.viewportSize()!.height);
  await page.screenshot({ path: testInfo.outputPath('adaptive-portrait.png'), scale: 'css' });

  const linkedImage = dialog.getByRole('link', { name: '通知圖片 2' }).getByRole('img');
  if (testInfo.project.use.hasTouch) await linkedImage.tap();
  else await linkedImage.click();
  await expect(page).toHaveURL(url => url.pathname + url.search === productHref);
});

test('短視窗維持單屏，滑到另一組後關閉和行動按鈕完整可用', async ({ page }, testInfo) => {
  await mockEcladoApis(page);
  await page.route('**/rest/v1/homepage_notice?**', route => route.fulfill({ json: [{
    ...notice,
    enabled: true,
    slides: [
      slide({ image_path: `${adminId}/clinic.jpg` }),
      slide({ image_path: `${adminId}/hero.jpg`, title: '全館保養優惠與本月新品上市，活動商品享會員優惠',
        content: '活動詳情請見商品頁。本優惠期間適用於指定商品，歡迎查看優惠商品與完整使用說明。\n'.repeat(12).trim(),
        button_text: '查看全系列商品與會員活動詳情' }),
    ],
  }] }));
  await page.route('**/storage/v1/object/public/homepage-notice-images/**', route => route.fulfill({ path: landscape }));
  await page.setViewportSize({ width: 320, height: 460 });
  await page.goto('/');
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '查看第 2 組通知' }).click();
  await expectSlide(dialog, 2);
  await expectNoticeToFit(dialog);
  await expectFrameFitsImage(dialog, 2);
  await page.screenshot({ path: testInfo.outputPath('short-portrait.png') });

  await page.setViewportSize({ width: 680, height: 320 });
  await expectNoticeToFit(dialog);
  await expectFrameFitsImage(dialog, 2);
  await page.screenshot({ path: testInfo.outputPath('short-landscape.png') });
  await dialog.getByRole('link', { name: '查看全系列商品與會員活動詳情' }).click();
  await expect(page).toHaveURL(/\/shop(?:\?|$)/);
});

test('大幅切換圖片比例或旋轉視窗時，整張通知圖片留在可視範圍內', async ({ page }) => {
  await mockEcladoApis(page);
  await page.route('**/rest/v1/homepage_notice?**', route => route.fulfill({ json: [{
    ...notice, enabled: true, slides: [
      slide({ image_path: `${adminId}/tall.svg`, button_href: '/shop' }),
      slide({ image_path: `${adminId}/wide.svg`, title: '本月保養優惠', content: '查看活動商品與使用說明。', button_text: '前往商品頁' }),
    ],
  }] }));
  await page.route('**/storage/v1/object/public/homepage-notice-images/**', route => {
    const [width, height] = route.request().url().endsWith('/tall.svg') ? [200, 1200] : [1200, 200];
    return route.fulfill({ contentType: 'image/svg+xml',
      body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>` });
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/');
  const dialog = page.locator('dialog.homepage-notice');
  await expect.poll(() => dialog.getByRole('img').evaluate((image: HTMLImageElement) => image.naturalHeight)).toBe(1200);
  await expect.poll(() => dialog.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
  const monitor = await dialog.evaluateHandle(node => {
    const media = node.querySelector('.homepage-notice__media')!;
    const violations: string[] = [];
    let frame: number;
    let samples = 0;
    function measure() {
      const viewport = visualViewport!;
      const bounds = node.getBoundingClientRect();
      const imageArea = media.getBoundingClientRect();
      samples++;
      if (bounds.left < viewport.offsetLeft - 1 || bounds.top < viewport.offsetTop - 1
        || bounds.right > viewport.offsetLeft + viewport.width + 1 || bounds.bottom > viewport.offsetTop + viewport.height + 1
        || imageArea.left < bounds.left - 1 || imageArea.top < bounds.top - 1
        || imageArea.right > bounds.right + 1 || imageArea.bottom > bounds.bottom + 1) {
        violations.push(`${innerWidth}×${innerHeight}: frame ${bounds.width}×${bounds.height}, image area ${imageArea.width}×${imageArea.height}`);
      }
    }
    function record() {
      measure();
      frame = requestAnimationFrame(record);
    }
    record();
    window.addEventListener('resize', measure);
    return { stop() { cancelAnimationFrame(frame); window.removeEventListener('resize', measure); return { samples, violations }; } };
  });

  for (const viewport of [{ width: 1280, height: 720 }, { width: 320, height: 460 }, { width: 680, height: 320 }]) {
    await page.setViewportSize(viewport);
    for (const [index, naturalHeight] of [[2, 200], [1, 1200]]) {
      await dialog.getByRole('button', { name: `查看第 ${index} 組通知` }).click();
      await expectSlide(dialog, index);
      const image = dialog.getByRole('img', { name: `通知圖片 ${index}` });
      await expect.poll(() => image.evaluate((node: HTMLImageElement) => node.naturalHeight)).toBe(naturalHeight);
      await expect.poll(() => dialog.evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
      await expect(image).toBeInViewport({ ratio: 0.99 });
      await expect(image).toHaveCSS('object-fit', 'contain');
    }
  }
  const { samples, violations } = await monitor.evaluate(recording => recording.stop());
  expect(samples).toBeGreaterThan(10);
  expect(violations).toEqual([]);
});

test('首頁通知的按鈕、純圖片及圖文圖片可前往指定站內頁面', async ({ page }, testInfo) => {
  await mockEcladoApis(page);
  let version = 1;
  const productHref = '/products/peptide-fixed-url?from=notice';
  const courseHref = '/courses?from=notice#faculty';
  const imagePath = `${adminId}/hero.jpg`;
  let entry = slide({ title: '最新消息', button_text: '查看詳情', button_href: productHref });
  await page.route('**/rest/v1/homepage_notice?**', route => route.fulfill({ json: [{
    enabled: true, version, slides: [entry],
  }] }));
  await page.route('**/storage/v1/object/public/homepage-notice-images/**', route => route.fulfill({ path: landscape }));
  await page.goto('/');
  const dialog = page.getByRole('dialog');
  const action = dialog.getByRole('link', { name: '查看詳情' });
  await expect(action).toHaveAttribute('href', productHref);
  await action.click();
  await expect(page).toHaveURL(/\/products\/peptide-fixed-url\?from=notice$/);
  await expect(page.getByRole('heading', { name: '胜肽修護精華液' })).toBeVisible();

  version++;
  entry = slide({ image_path: imagePath, button_href: productHref });
  await page.goto('/');
  const imageLink = dialog.getByRole('link', { name: '通知圖片 1' });
  await expect(imageLink).toHaveAttribute('href', productHref);
  if (testInfo.project.use.hasTouch) await imageLink.tap();
  else await imageLink.click();
  await expect(page).toHaveURL(/\/products\/peptide-fixed-url\?from=notice$/);

  version++;
  entry = slide({ image_path: imagePath, title: '最新消息', content: '課程資訊', button_href: courseHref });
  await page.goto('/');
  await expect(dialog.getByRole('heading', { name: '最新消息' })).toBeVisible();
  await expect(dialog.getByText('課程資訊')).toBeVisible();
  await expect(dialog.getByRole('link')).toHaveCount(1);
  await expect(imageLink).toHaveAttribute('href', courseHref);
  await page.screenshot({ path: testInfo.outputPath('image-and-copy.png') });
  await page.keyboard.press('Tab');
  await expect(imageLink).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/courses\?from=notice#faculty$/);

  version++;
  entry = slide({ image_path: imagePath, button_text: '查看詳情', button_href: '//outside.example/' });
  await page.goto('/');
  await expect(action).toHaveAttribute('href', '/shop');
  await expect(imageLink).toHaveCount(0);
});
