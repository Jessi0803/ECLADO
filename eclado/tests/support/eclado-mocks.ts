import cartReminderConfig from '../../src/config/cartReminder.json';
import type { Page, Route } from '@playwright/test';
import { buildMonthlyRevenue } from '../../src/admin/domain/analytics.js';
import { normalizeOrder, normalizeProduct } from '../../src/admin/domain/mappers.js';
import { getOrderInventoryState } from '../../src/admin/domain/orderInventory.js';

export const mockProducts = [
  { id: 1, name: 'Deep Cleansing Foam', name_zh: '深層清潔泡沫洗面乳', category: '清潔', size: '200ml', stock: 48, is_pro_only: false, price: 1280, pro_price: 960, series: 'Deep', image_url: 'https://example.com/mock-product-1.jpg', description: '溫和清潔肌膚並維持水潤。', skin_type: '全膚質、敏感肌', ingredients: '胺基酸系界面活性劑、綠茶萃取', features: ['溫和低刺激配方', '洗後保濕不緊繃'], active: true },
  { id: 2, slug: 'peptide-fixed-url', name: 'Peptide Repair Serum', name_zh: '胜肽修護精華液', category: '精華液', size: '30ml', stock: 2, is_pro_only: false, price: 3980, pro_price: 2980, series: 'Cell', image_url: 'https://example.com/mock-product-2.jpg', description: '多重胜肽與保濕修護配方。', skin_type: '乾燥肌、熟齡肌', ingredients: '乙醯六胜肽-8、玻尿酸鈉', features: ['多重胜肽複合修護', '深層長效補水'], active: true },
  { id: 3, name: 'SOS Ampoule Set', name_zh: '急救修護安瓶組', category: '急救安瓶', size: '5ml×6', stock: 15, is_pro_only: false, price: 4800, pro_price: 3600, image_url: 'https://example.com/mock-product-3.jpg', description: '膚況不穩定時的集中護理。', skin_type: '敏弱肌', ingredients: '積雪草萃取、玻尿酸鈉', features: ['即時鎮靜舒緩'], active: true },
  { id: 4, name: 'Intensive Hydra Mask', name_zh: '密集保濕面膜', category: '面膜', size: '35ml×10', stock: 1, is_pro_only: false, price: 2200, pro_price: 1650, image_url: 'https://example.com/mock-product-4.jpg', description: '密集補水面膜。', skin_type: '乾燥缺水肌', ingredients: '玻尿酸鈉', features: ['長效肌膚保濕'], active: true },
  { id: 5, name: 'Eye Contour Complex', name_zh: '眼周緊緻精華', category: '眼霜', size: '30ml', stock: 22, is_pro_only: false, price: 2800, pro_price: 2100, image_url: 'https://example.com/mock-product-5.jpg', description: '眼周高保濕修護精華。', skin_type: '乾燥眼周肌膚', ingredients: '植物性角鯊烷', features: ['眼周深層滋養'], active: true },
  { id: 6, name: 'Cell Recovery Cream', name_zh: '細胞修護乳霜', category: '面霜', size: '50g', stock: 8, is_pro_only: false, price: 3600, pro_price: 2700, image_url: 'https://example.com/mock-product-6.jpg', description: '滋潤型修護乳霜。', skin_type: '熟齡肌、乾燥肌', ingredients: '維他命E、腺苷', features: ['強化肌膚保水屏障'], active: true },
  { id: 7, name: 'NK Cell Activator', name_zh: 'NK細胞活化安瓶', category: '急救安瓶', size: '3.5ml×10', stock: 0, is_pro_only: true, price: 8800, pro_price: 6600, series: 'Air jet', image_url: 'https://example.com/mock-product-7.jpg', description: '針對彈性不足膚況設計的安瓶。', skin_type: '彈性不足肌', ingredients: '植物培養萃取', features: ['院線專業集中護理'], active: true },
  { id: 8, name: 'AHA/BHA Peeling Gel', name_zh: 'AHA·BHA·PHA 煥膚凝膠', category: '清潔', size: '120ml', stock: 31, is_pro_only: false, price: 1980, pro_price: 1485, image_url: 'https://example.com/mock-product-8.jpg', description: '三酸溫和煥膚凝膠。', skin_type: '混合肌', ingredients: '乳酸、葡萄糖酸內酯', features: ['三酸溫和煥膚'], active: true },
  { id: 9, name: 'Payment Test Product', name_zh: '金流測試商品', category: '清潔', size: '測試用', stock: 100, is_pro_only: false, price: 5, pro_price: 5, image_url: 'https://example.com/mock-product-9.jpg', description: '僅供自動化金流測試。', skin_type: '測試用途', ingredients: '測試品項', features: ['低金額測試'], active: true },
];

export const activePromotion = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'E2E 測試活動',
  description: 'Playwright mock promotion',
  product_ids: [2],
  discount_rate: 0.9,
  discount_amount: 0,
  discount_order: 'rate_then_amount',
  active: true,
  created_at: '2026-05-20T00:00:00.000Z',
};

export const adminProductRows = [
  { id: 1, name: 'Deep Cleansing Foam', name_zh: '深層清潔泡沫洗面乳', category: '清潔', series: 'Deep', size: '200ml', price: 1280, pro_price: 960, stock: 48, min_stock: 3, is_pro_only: false, active: true },
  { id: 2, name: 'Peptide Repair Serum', name_zh: '胜肽修護精華液', category: '精華液', series: 'Cell', size: '30ml', price: 3980, pro_price: 2980, stock: 2, min_stock: 3, is_pro_only: false, active: true },
  { id: 7, name: 'NK Cell Activator', name_zh: 'NK細胞活化安瓶', category: '急救安瓶', series: 'Air jet', size: '3.5ml×10', price: 8800, pro_price: 6600, stock: 0, min_stock: 3, is_pro_only: true, active: true },
];

export const adminOrderRows = [
  {
    id: 'E2E-ORDER-001',
    member: '測試會員',
    type: 'consumer',
    items: [{ name: '胜肽修護精華液', size: '30ml', qty: 1, price: 3980 }],
    total: 3980,
    status: 'awaiting_confirm',
    date: '2026-05-21',
    address: '台北市測試路 1 號',
    phone: '0912345678',
    email: 'member@example.com',
    payment_method: 'atm',
    transfer_last5: '12345',
    tracking: '',
    user_id: 'user-consumer-1',
    created_at: '2026-05-21T01:00:00.000Z',
  },
  {
    id: 'E2E-ORDER-002',
    member: 'LINE 會員',
    type: 'pro',
    items: [{ name: 'NK細胞活化安瓶', qty: 1, price: 6600 }],
    total: 6600,
    status: 'paid',
    date: '2026-05-21',
    address: '新北市測試路 2 號',
    phone: '0922222222',
    email: 'line-member@example.com',
    payment_method: 'card',
    transfer_last5: '',
    tracking: '',
    user_id: 'user-line-1',
    created_at: '2026-05-21T02:00:00.000Z',
  },
];

export const adminProfileRows = [
  { id: 'user-consumer-1', email: 'member@example.com', name: '測試會員', phone: '0912345678', role: 'consumer', created_at: '2026-05-01T00:00:00.000Z' },
  { id: 'user-line-1', email: 'line-member@example.com', name: 'LINE 會員', phone: '0922222222', role: 'pro', line_user_id: 'U1234567890', created_at: '2026-05-02T00:00:00.000Z' },
  { id: 'user-pending-1', email: 'pending@example.com', name: '審核中會員', phone: '0933333333', role: 'pending', created_at: '2026-05-03T00:00:00.000Z' },
];

export const adminApplicationRows = [
  {
    id: 'app-pending-1',
    user_id: 'user-pending-1',
    user_email: 'pending@example.com',
    studio_name: '審核中工作室',
    contact_name: '審核中會員',
    phone: '0933333333',
    address: '台中市測試路 3 號',
    social_media: '@pending',
    invoice_company_name: '審核中美容有限公司',
    invoice_tax_id: '12345678',
    certificate: '美容證書',
    status: 'pending',
    source: 'registration',
    created_at: '2026-05-20T00:00:00.000Z',
  },
];

export const procurementProductVariants = [
  { id: 1, product_id: 11, sku: 'E-96A', name_zh: '氧氣泡泡', name_en: 'Oxygen Bubble Cleanser', specification: '120g', unit_cost: 8.52, cost_configured: true, available_stock: 11 },
  { id: 2, product_id: 12, sku: 'F-588C', name_zh: '金箔片', name_en: 'Gold Foil Sheet', specification: '1pc', unit_cost: 12.4, cost_configured: true, available_stock: 0 },
  { id: 3, product_id: 13, sku: 'F-63', name_zh: 'VONO煥膚組', name_en: 'VONO Peeling Set', specification: '1set', unit_cost: 21.85, cost_configured: true, available_stock: 4 },
  { id: 4, product_id: 14, sku: '239', name_zh: '精萃防曬乳', name_en: 'Exo Clinica UV Suncream', specification: '50g', unit_cost: null, cost_configured: false, available_stock: 7 },
];

export const procurementAddresses = [
  { id: 1, address_text: '이름:우리무역\n주소:04569\n서울특별시 중구 흥인동 125 써니빌딩 505호 (ZC8)\n전화:010-5851-0702', is_default: true, active: true, usage_count: 2 },
];

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({
    status,
    contentType: 'application/json',
    body: JSON.stringify(body),
  });
}

function hasObjectAccept(route: Route) {
  return route.request().headers().accept?.includes('vnd.pgrst.object+json');
}

function queryValue(url: string, key: string) {
  return new URL(url).searchParams.get(key) || '';
}

function filterRows<T extends Record<string, unknown>>(rows: T[], url: string) {
  const idEq = queryValue(url, 'id');
  if (idEq.startsWith('eq.')) {
    const id = idEq.slice(3);
    return rows.filter(row => String(row.id) === id);
  }

  const emailEq = queryValue(url, 'email');
  if (emailEq.startsWith('eq.')) {
    const email = decodeURIComponent(emailEq.slice(3));
    return rows.filter(row => String(row.email || row.user_email || '').toLowerCase() === email.toLowerCase());
  }

  const userIdEq = queryValue(url, 'user_id');
  if (userIdEq.startsWith('eq.')) {
    const userId = userIdEq.slice(3);
    return rows.filter(row => String(row.user_id) === userId);
  }

  const lineIdEq = queryValue(url, 'line_user_id');
  if (lineIdEq.startsWith('eq.')) {
    const lineUserId = lineIdEq.slice(3);
    return rows.filter(row => String(row.line_user_id || '') === lineUserId);
  }

  const activeEq = queryValue(url, 'active');
  if (activeEq === 'eq.true') {
    return rows.filter(row => row.active !== false);
  }

  const archivedAt = queryValue(url, 'archived_at');
  if (archivedAt === 'is.null') {
    return rows.filter(row => row.archived_at == null);
  }

  return rows;
}

function authSessionPayload(user: MockAuthUser) {
  return {
    access_token: 'mock-access-token',
    refresh_token: 'mock-refresh-token',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    token_type: 'bearer',
    user,
  };
}

export type MockAuthUser = {
  id: string;
  email: string;
  user_metadata?: Record<string, unknown>;
  app_metadata?: Record<string, unknown>;
  aud?: string;
  role?: string;
  created_at?: string;
};

export type MockEcladoApiOptions = {
  paymentMode?: 'mock' | 'live';
  onOrderInsert?: (order: Record<string, unknown>) => void;
  onOrderPricingRequest?: (request: Record<string, unknown>) => void;
  onCouponQuote?: (request: Record<string, unknown>) => void;
  onOrderUpdate?: (update: Record<string, unknown>, url: string) => void;
  onInvoiceNumberSave?: (orderId: string, invoiceNumber: string | null) => void;
  onCancelledOrderDelete?: (orderId: string) => void;
  onProductInsert?: (product: Record<string, unknown>) => void;
  onProductUpdate?: (update: Record<string, unknown>, url: string) => void;
  onProductWithVariantsSave?: (request: Record<string, unknown>) => void;
  onProductImagesSave?: (request: Record<string, unknown>) => void;
  onProductImageUpload?: (path: string) => void;
  onProfessionalCertificateUpload?: (path: string) => void;
  onProfileUpdate?: (update: Record<string, unknown>, url: string) => void;
  onMemberRoleChange?: (memberId: string, role: string) => void;
  onMembershipStartChange?: (payload: Record<string, unknown>) => void;
  onSalesAdjustmentSave?: (payload: Record<string, unknown>) => void;
  onMemberDelete?: (memberId: string) => void;
  onPromotionInsert?: (promotion: Record<string, unknown>) => void;
  onPromotionUpdate?: (update: Record<string, unknown>, url: string) => void;
  onPromotionDelete?: (url: string) => void;
  onDiscountPromotionSave?: (payload: Record<string, unknown>) => void;
  onCouponCampaignSave?: (payload: Record<string, unknown>) => void;
  onApplicationUpdate?: (update: Record<string, unknown>, url: string) => void;
  onApplicationInsert?: (application: Record<string, unknown>) => void;
  onApplicationNotice?: (request: Record<string, unknown>) => void;
  onApplicationAdminNotice?: (request: Record<string, unknown>) => void;
  onPurchaseOrderSave?: (request: Record<string, unknown>) => void;
  onPurchaseOrderDelete?: (orderId: number) => void;
  onLinePush?: (body: Record<string, unknown>) => void;
  onOrderEmail?: (body: Record<string, unknown>) => void;
  onPaymentRequest?: (body: Record<string, unknown>) => void;
  onPaymentRetryRequest?: (request: { authorization: string; body: Record<string, unknown> }) => void;
  onPaymentSummaryRequest?: (authorization: string) => void;
  onPaymentInstructionRequest?: (request: { authorization: string; orderNo: string }) => void;
  onGuestLookupRequest?: (request: { lookupCode: string; phone: string }) => void;
  onGuestDetailsRequest?: (request: { orderNo: string; guestAccessToken: string }) => void;
  paymentQueryStatus?: 'paid' | 'pending' | 'failed' | 'expired' | 'cancelled';
  paymentQueryError?: string;
  productWriteError?: string;
  orderWriteError?: string;
  couponQuoteError?: string;
  promotionWriteError?: string;
  linePushError?: string;
  paymentError?: string;
  paymentInstructionError?: string;
  guestLookupError?: string;
  paymentResponseDelayMs?: number;
  productResponseDelayMs?: number;
  authoritativePriceDelta?: number;
  authUser?: MockAuthUser | null;
  memberCartItems?: Record<string, unknown>[];
  onCartReminderSettingsSave?: (payload: Record<string, unknown>) => void;
  signInUser?: MockAuthUser;
  signInError?: string;
  adminAccess?: boolean;
  backofficeAccess?: { role: string; permissions: string[] };
  products?: Record<string, unknown>[] | (() => Record<string, unknown>[]);
  productVariants?: Record<string, unknown>[] | (() => Record<string, unknown>[]);
  productImages?: Record<string, unknown>[] | (() => Record<string, unknown>[]);
  siteAnnouncement?: { content:string; enabled:boolean; start_at?:string|null; end_at?:string|null };
  showFulfillment?: boolean;
  siteAnnouncementReadError?: boolean;
  siteAnnouncementSaveError?: boolean;
  onSiteAnnouncementSave?: (payload: Record<string, unknown>) => void;
  promotions?: Record<string, unknown>[];
  promotionScopes?: Record<string, unknown>[];
  couponCampaigns?: Record<string, unknown>[];
  couponPromotions?: Record<string, unknown>[];
  couponCampaignMembers?: Record<string, unknown>[];
  orders?: Record<string, unknown>[];
  getOrderRefundAttention?: (orderId: string) => string | null;
  shippingGroups?: Record<string, unknown>[];
  onShipShippingGroup?: (payload: Record<string, unknown>) => void;
  myAppendableShippingGroup?: Record<string, unknown> | null;
  profiles?: Record<string, unknown>[];
  professionalSales?: Record<string, unknown>[];
  memberNotes?: Record<string, unknown>[];
  orderNotes?: Record<string, unknown>[];
  sidebarFavorites?: string[] | null;
  onSidebarFavoritesSave?: (favorites: string[]) => void;
  onMemberNoteSave?: (payload: Record<string, unknown>) => void;
  shoppingCreditByMember?: Record<string, Record<string, unknown>>;
  shoppingCreditAdjustError?: string;
  onShoppingCreditAdjust?: (payload: Record<string, unknown>) => void;
  inventoryCountItems?: Record<string, unknown>[];
  inventoryCountConflictOnce?: boolean;
  onInventoryCountUpdate?: (payload: Record<string, unknown>) => void;
  onInventoryCountComplete?: (sessionId: string) => void;
  applications?: Record<string, unknown>[];
  auditLogs?: Record<string, unknown>[];
  procurementOrders?: Record<string, unknown>[];
  inventoryAllocations?: Record<string, unknown>[];
  backorders?: Record<string, unknown>[];
  onBackorderAllocate?: (variantId: number) => void;
  onOrderMemberAssign?: (orderId: string, memberId: string) => void;
  onHistoricalOrderCreate?: (payload: Record<string, unknown>) => void;
  onHistoricalOrderCancel?: (orderId: string) => void;
  orderAssignmentError?: string;
};

export async function mockEcladoApis(page: Page, options: MockEcladoApiOptions = {}) {
  if (process.env.ECLADO_TEST_BLOCK_EXTERNAL === '1') {
    await page.route('https://**/*', route => route.abort());
  }
  const products = () => typeof options.products === 'function'
    ? options.products()
    : (options.products || mockProducts);
  const productVariants = () => typeof options.productVariants === 'function'
    ? options.productVariants()
    : (options.productVariants || []);
  const productImages = () => typeof options.productImages === 'function'
    ? options.productImages()
    : (options.productImages || []);
  const promotions = options.promotions || [activePromotion];
  const promotionScopes = options.promotionScopes || [];
  const couponCampaigns = options.couponCampaigns || [];
  const couponPromotions = options.couponPromotions || [];
  const couponCampaignMembers = options.couponCampaignMembers || [];
  const orders = (options.orders || []).map(order => ({ ...order }));
  const profiles = [...(options.profiles || [])];
  const applications = (options.applications || []).map(application => ({ ...application }));
  const auditLogs = options.auditLogs || [];
  const inventoryAllocations = options.inventoryAllocations || [];
  const orderNotes = (options.orderNotes || []).map(note => ({ ...note }));
  const backorders = (options.backorders || []).map(item => ({
    ...item,
    orders: Array.isArray(item.orders) ? item.orders.map(order => ({ ...order })) : [],
  }));
  const shoppingCreditByMember = Object.fromEntries(
    Object.entries(options.shoppingCreditByMember || {}).map(([memberId, value]) => [
      memberId,
      {
        user_id: memberId,
        available_balance: Number(value.available_balance || 0),
        reserved_balance: Number(value.reserved_balance || 0),
        entries: Array.isArray(value.entries) ? value.entries.map(entry => ({ ...entry })) : [],
        lots: Array.isArray(value.lots) ? value.lots.map(lot => ({ ...lot })) : [],
      },
    ]),
  ) as Record<string, Record<string, unknown>>;
  const inventoryCountItems = (options.inventoryCountItems || []).map(item => ({ ...item }));
  const inventoryCountSessions: Record<string, unknown>[] = [];
  const inventoryCountShortages: Record<string, unknown>[] = [];
  let inventoryCountConflictPending = options.inventoryCountConflictOnce === true;
  const authUser = options.authUser;
  let memberCartItems = options.memberCartItems || [];
  const cartOperations = new Set<string>();
  await page.route('**/rest/v1/rpc/sync_my_cart', async route => {
    const body = route.request().postDataJSON();
    if (body.p_operation_id && !cartOperations.has(body.p_operation_id)) {
      const items = new Map(memberCartItems.map(item => [`${item.id}:${item.variantId || ''}`, item]));
      for (const item of body.p_items) {
        const key = `${item.id}:${item.variantId || ''}`;
        const old = items.get(key);
        if (body.p_mode === 'consume') {
          if (old && Number(old.qty) > item.qty) items.set(key, { ...old, qty: Number(old.qty) - item.qty });
          else items.delete(key);
        }
        else if (item.qty === 0) items.delete(key);
        else if (body.p_mode === 'merge' && old) items.set(key, { ...item, qty: Math.max(Number(old.qty), item.qty) });
        else items.set(key, item);
      }
      memberCartItems = [...items.values()];
      cartOperations.add(body.p_operation_id);
    }
    return json(route, { items: memberCartItems });
  });
  const procurement = {
    product_variants: procurementProductVariants.map(item => ({ ...item })) as Record<string, unknown>[],
    addresses: procurementAddresses.map(address => ({ ...address })) as Record<string, unknown>[],
    orders: (options.procurementOrders || []).map(order => ({ ...order })) as Record<string, unknown>[],
  };

  if (authUser) {
    const project = process.env.VITE_SUPABASE_URL
      ? new URL(process.env.VITE_SUPABASE_URL).hostname.split('.')[0]
      : 'ilvdvlkdpntwmaijncaz';
    await page.addInitScript(({ key, session }) => {
      window.localStorage.setItem(key, JSON.stringify(session));
    }, { key: `sb-${project}-auth-token`, session: authSessionPayload(authUser) });
  }

  await page.route('**/auth/v1/token**', async route => {
    if (options.signInError) {
      return json(route, { error: 'invalid_grant', error_description: options.signInError }, 400);
    }
    const user = options.signInUser || authUser || {
      id: 'mock-user-id',
      email: 'member@example.com',
      user_metadata: { name: '測試會員' },
      app_metadata: { provider: 'email' },
      aud: 'authenticated',
      role: 'authenticated',
      created_at: '2026-05-01T00:00:00.000Z',
    };
    return json(route, authSessionPayload(user));
  });

  if (authUser || options.signInUser) {
    await page.route('**/auth/v1/user', async route => {
      return json(route, authUser || options.signInUser);
    });
  }

  await page.route('**/auth/v1/logout', async route => json(route, {}, 204));

  await page.route('**/storage/v1/object/product-images/**', async route => {
    const marker = '/storage/v1/object/product-images/';
    const path = decodeURIComponent(route.request().url().split(marker)[1] || '');
    if (route.request().method() === 'POST') options.onProductImageUpload?.(path);
    return json(route, { Key: `product-images/${path}` });
  });

  await page.route('**/storage/v1/object/professional-certificates/**', async route => {
    const marker = '/storage/v1/object/professional-certificates/';
    const path = decodeURIComponent(route.request().url().split(marker)[1] || '');
    if (route.request().method() === 'POST') options.onProfessionalCertificateUpload?.(path);
    return json(route, { Key: `professional-certificates/${path}` });
  });

  await page.route('**/storage/v1/object/sign/professional-certificates/**', async route => {
    const marker = '/storage/v1/object/sign/professional-certificates/';
    const path = decodeURIComponent(route.request().url().split(marker)[1] || '');
    return json(route, { signedURL: `/mock-professional-certificate/${encodeURIComponent(path)}` });
  });

  await page.route('**/rest/v1/product_variants**', async route => {
    if (route.request().method() === 'GET') return json(route, productVariants());
    return json(route, []);
  });

  await page.route('**/rest/v1/rpc/is_eclado_admin', async route => {
    const currentUser = options.signInUser || authUser;
    const allowed = options.adminAccess ?? Boolean(currentUser?.email && [
      'baby90522@gmail.com',
      'ecladotaiwan@gmail.com',
      'k0919933386@gmail.com',
      'line.u6f71cfa36c3fb2188f54396a5cb58882@ecladotaiwan.com',
    ].includes(currentUser.email.toLowerCase()));
    return json(route, allowed);
  });

  await page.route('**/rest/v1/rpc/get_my_backoffice_access', async route => {
    if (options.backofficeAccess) return json(route, options.backofficeAccess);
    const currentUser = options.signInUser || authUser;
    const allowed = options.adminAccess ?? Boolean(currentUser?.email && [
      'baby90522@gmail.com',
      'ecladotaiwan@gmail.com',
      'k0919933386@gmail.com',
      'line.u6f71cfa36c3fb2188f54396a5cb58882@ecladotaiwan.com',
    ].includes(currentUser.email.toLowerCase()));
    return json(route, allowed ? {
      role: 'admin',
      permissions: [
        'catalog.read', 'catalog.write', 'orders.read', 'orders.write',
        'members.read', 'members.write', 'promotions.manage', 'procurement.manage',
        'analytics.read', 'audit_logs.read', 'notifications.send', 'shopping_credit.manage',
        'inventory_counts.manage',
      ],
    } : { role: '', permissions: [] });
  });

  // Phase 1B read foundations: keep legacy admin tests isolated from live RPCs.
  await page.route('**/rest/v1/rpc/get_admin_instructor_student_member', async route => {
    const memberId = route.request().postDataJSON()?.p_member_id;
    const profile = profiles.find(row => String(row.id) === String(memberId));
    return json(route, { context: { has_binding:false, binding_id:null, instructor_id:null,
      student_role_eligible:profile?.role === 'pro', instructor_role_eligible:false,
      instructor_type_set:false, student_price_type:null, student_pricing_eligible:false,
      prices_applied:false }, instructor_settings:null, students:[], history:[] });
  });
  await page.route('**/rest/v1/rpc/get_my_student_product_prices', async route => json(route, { enabled:false, prices:[] }));
  await page.route('**/rest/v1/rpc/get_my_reward_withdrawals',r=>json(r,{code:'PGRST202',message:'stage 5 not installed'},404));
  await page.route('**/rest/v1/rpc/get_admin_reward_notifications',r=>json(r,{code:'PGRST202',message:'stage 6 not installed'},404));
  await page.route('**/rest/v1/rpc/get_admin_course_guest_payment_issues', r => json(r, []));
  await page.route('**/rest/v1/rpc/get_admin_reward_reconciliation',r=>json(r,{code:'PGRST202',message:'stage 6 not installed'},404));
  await page.route('**/rest/v1/rpc/get_my_reward_credit', r => json(r, {code:'PGRST202',message:'stage 4 not installed'},404));
  await page.route('**/rest/v1/rpc/get_my_instructor_reward_report', r => json(r, {summary:{balance:0,available_balance:0,pending_balance:0,credited_total:0,reversed_total:0},order_count:0,ledger_count:0,orders:[],entries:[]}));
  await page.route('**/rest/v1/rpc/get_admin_instructor_reward_accounts', r => json(r, {total:0,accounts:[]}));
  await page.route('**/rest/v1/rpc/get_admin_reward_purchase_sales', r => json(r, {accounts:(r.request().postDataJSON().p_instructor_ids || []).map((id:string)=>({id,months:[],quarters:[]}))}));
  await page.route('**/rest/v1/rpc/get_admin_instructor_reward_report', r => json(r, {summary:{balance:0,available_balance:0,pending_balance:0,credited_total:0,reversed_total:0},order_count:0,ledger_count:0,orders:[],entries:[]}));
  await page.route('**/rest/v1/rpc/get_admin_reward_payment_requirement', async route => json(route, { applicable:false,confirmed:false }));
  await page.route('**/rest/v1/rpc/confirm_admin_instructor_reward_payment', async route => json(route, { applicable:false }));
  await page.route('**/rest/v1/rpc/get_admin_student_pricing_settings', route => json(route,
    { multipliers:{ student_1:0.9, student_2:0.95 }, version:0, prices_applied:false }));
  await page.route('**/rest/v1/rpc/get_admin_student_pricing_history', route => json(route, []));

  await page.route('**/rest/v1/rpc/get_storefront_catalog', async route => {
    if (options.productResponseDelayMs) {
      await new Promise(resolve => setTimeout(resolve, options.productResponseDelayMs));
    }
    const viewer = authUser || (route.request().headers().authorization?.includes('mock-access-token') ? options.signInUser : undefined);
    const role = String(profiles.find(profile => String(profile.id) === String(viewer?.id))?.role || 'consumer');
    const canViewProfessionalPrice = ['pro', 'instructor', 'distributor', 'staff'].includes(role);
    const visibleProducts = products()
      .filter(product => product.active !== false && (product.publication_status || 'active') === 'active')
      .filter(product => !Array.isArray(product.member_allowed_roles)
        || (viewer && product.member_allowed_roles.includes(role) && (!product.is_pro_only || canViewProfessionalPrice)))
      .map(product => ({
        ...product,
        member_only: Array.isArray(product.member_allowed_roles),
        member_allowed_roles: undefined,
        event_allowed_roles: undefined,
        min_stock: undefined,
        variants: undefined,
        pro_price: canViewProfessionalPrice ? product.pro_price : null,
        stock: Number(product.stock) > 0 ? 1 : 0,
      }));
    const visibleProductIds = new Set(visibleProducts.map(product => Number(product.id)));
    const visibleVariants = productVariants()
      .filter(variant => variant.active !== false && visibleProductIds.has(Number(variant.product_id)))
      .map(variant => ({
        ...variant,
        sku: undefined,
        pro_price: canViewProfessionalPrice ? variant.pro_price : null,
        stock: Number(variant.stock) > 0 ? 1 : 0,
      }));
    return json(route, {
      products: visibleProducts,
      variants: visibleVariants,
      images: productImages().filter(image => image.active !== false && visibleProductIds.has(Number(image.product_id))),
    });
  });

  await page.route('**/rest/v1/rpc/get_event_catalog', async route => {
    if (options.productResponseDelayMs) {
      await new Promise(resolve => setTimeout(resolve, options.productResponseDelayMs));
    }
    const viewer = authUser || (route.request().headers().authorization?.includes('mock-access-token') ? options.signInUser : undefined);
    const role = String(profiles.find(profile => String(profile.id) === String(viewer?.id))?.role || 'consumer');
    const canViewProfessionalPrice = ['pro', 'instructor', 'distributor', 'staff'].includes(role);
    const eventRows = products().filter(product => {
      const audience = product.member_allowed_roles ?? product.event_allowed_roles;
      return product.publication_status === 'event_only'
        && (!Array.isArray(audience) || (viewer && audience.includes(role) && (!product.is_pro_only || canViewProfessionalPrice)));
    });
    const eventProductIds = new Set(eventRows.map(product => Number(product.id)));
    return json(route, {
      products: eventRows.map(product => ({
        ...product,
        member_allowed_roles: undefined,
        event_allowed_roles: undefined,
        min_stock: undefined,
        variants: undefined,
        pro_price: canViewProfessionalPrice ? product.pro_price : null,
        stock: Number(product.stock) > 0 ? 1 : 0,
      })),
      variants: productVariants()
        .filter(variant => variant.active !== false && eventProductIds.has(Number(variant.product_id)))
        .map(variant => ({
          ...variant,
          sku: undefined,
          pro_price: canViewProfessionalPrice ? variant.pro_price : null,
          stock: Number(variant.stock) > 0 ? 1 : 0,
        })),
      images: productImages().filter(image => (
        image.active !== false && eventProductIds.has(Number(image.product_id))
      )),
    });
  });

  // Analytics also mounts the cost summary; keep ordinary UI tests local.
  await page.route('**/rest/v1/rpc/get_product_cost_summary', route => json(route, { started_at: null }));

  await page.route('**/rest/v1/rpc/get_admin_analytics', async route => {
    const { p_start_date: startDate, p_end_date: endDate } = route.request().postDataJSON();
    const daily = new Map<string, any>();
    const productSales: any[] = [];
    const memberRevenue = new Map<string, any>();
    for (const order of orders) {
      if (!['paid','preparing','ready_for_pickup','picked_up','shipped','delivered'].includes(String(order.status)) || order.order_source === 'historical_manual') continue;
      const rawDate = order.date || order.created_at;
      const date = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : new Date(new Date(rawDate).getTime()+8*3600000).toISOString().slice(0,10);
      if (date < startDate || date > endDate) continue;
      const day = daily.get(date) || { date, revenue: 0, orders: 0, proRevenue: 0 };
      day.revenue += Number(order.total); day.orders++;
      if (['pro','instructor','distributor'].includes(order.type)) day.proRevenue += Number(order.total);
      daily.set(date,day);
      const role = ['pro','instructor','distributor','staff'].includes(order.type) ? order.type
        : order.type === 'consumer' && order.user_id ? 'consumer'
        : ['consumer','guest'].includes(order.type) && !order.user_id ? 'guest' : 'other';
      day.byRole ||= {}; day.byRole[role] = (day.byRole[role] || 0) + Number(order.total);
      const group = memberRevenue.get(role) || { role,revenue:0,orders:0 };
      group.revenue += Number(order.total); group.orders++; memberRevenue.set(role,group);

      for (const item of order.items || []) {
        const gift = item.line_type === 'gift' || item.is_gift === true;
        productSales.push({ date, productKey: String(item.product_id ?? item.id ?? item.name), variantKey: String(item.variant_id ?? item.size ?? 'unknown'), name: item.nameZh || item.name, size: item.size || '未記錄規格', quantity: gift ? 0 : Number(item.qty), gifts: gift ? Number(item.qty) : 0 });
      }
    }
    return json(route, { startDate,endDate,daily:[...daily.values()],productSales,memberRevenue:[...memberRevenue.values()] });
  });

  await page.route('**/rest/v1/rpc/get_admin_dashboard', async route => {
    const permissions = options.backofficeAccess?.permissions;
    const normalizedOrders = orders.map(order => normalizeOrder({
      ...order,
      payment_state: ['paid', 'preparing', 'ready_for_pickup', 'picked_up', 'shipped', 'delivered'].includes(String(order.status)) ? 'paid' : 'pending',
    }));
    return json(route, {
      monthlyRevenue: buildMonthlyRevenue(normalizedOrders),
      paidOrderCount: normalizedOrders.filter(order => order.status === 'paid').length,
      pendingApplicationCount: !permissions || permissions.includes('members.read')
        ? applications.filter(app => app.status === 'pending').length : 0,
      lowStock: !permissions || permissions.includes('catalog.read')
        ? products().map(product => normalizeProduct(product)).filter(product => product.active && product.stock <= product.minStock) : [],
      recentOrders: normalizedOrders.slice(0, 5),
    });
  });

  await page.route('**/rest/v1/rpc/get_admin_beautician_orders', async route => json(route, {
    asOf: '2026-12-22',
    recentStartsOn: '2026-11-23',
    totalMembers: 0,
    unknownStartMembers: 0,
    groups: [0, 1, 2, 6].map(bucket => ({ bucket, all: 0, recent: 0 })),
    recentZeroGroups: { neverOrdered: 0, previouslyOrdered: 0 },
    months: Array.from({ length: 6 }, (_, index) => ({
      month: `2026-${String(index + 7).padStart(2, '0')}`, eligibleMembers: 0, orderingMembers: 0,
    })),
  }));

  await page.route('**/rest/v1/rpc/get_admin_catalog', async route => {
    const canManageProcurement = !options.backofficeAccess
      || options.backofficeAccess.permissions.includes('procurement.manage');
    return json(route, {
      event_audience_supported: true,
      member_audience_supported: true,
      products: products(),
      variants: productVariants().map(variant => {
        if (canManageProcurement) return variant;
        const { procurement_unit_cost_usd: _hidden, ...safeVariant } = variant;
        return safeVariant;
      }),
      images: productImages().filter(image => image.active !== false),
    });
  });

  await page.route('**/rest/v1/rpc/get_admin_order_payment_methods', async route => json(route,
    orders
      .filter(order => order.payment_method)
      .map(order => ({ order_id: order.id, payment_method: order.payment_method })),
  ));

  const mockPaymentDetails = () => (
    orders
      .filter(order => order.payment_method)
      .flatMap(order => order.id === 'E2E-ORDER-001' ? [
        {
          order_id: order.id, attempt_no: 1, payment_method: order.payment_method,
          payment_state: 'pending', provider_status: '1C200', provider_description: '等待付款',
          created_at: order.created_at, updated_at: order.created_at,
        },
        {
          order_id: order.id, attempt_no: 2, payment_method: order.payment_method,
          payment_state: 'failed', provider_status: '1C500', provider_description: '授權未完成',
          created_at: order.created_at, updated_at: order.created_at,
        },
      ] : [{
        order_id: order.id, attempt_no: 1, payment_method: order.payment_method,
        payment_state: ['paid', 'preparing', 'ready_for_pickup', 'picked_up', 'shipped', 'delivered'].includes(String(order.status)) ? 'paid' : 'pending',
        provider_status: ['paid', 'preparing', 'ready_for_pickup', 'picked_up', 'shipped', 'delivered'].includes(String(order.status)) ? '1C400' : '1C200',
        provider_description: ['paid', 'preparing', 'ready_for_pickup', 'picked_up', 'shipped', 'delivered'].includes(String(order.status)) ? '交易成功' : '等待付款',
        created_at: order.created_at, updated_at: order.created_at,
      }])
  );
  await page.route('**/rest/v1/rpc/get_admin_order_payment_details', async route => json(route, mockPaymentDetails()));

  await page.route('**/rest/v1/rpc/ship_shipping_group', async route => {
    const request = route.request().postDataJSON() || {};
    const group = (options.shippingGroups || []).map(row => (row as Record<string, any>).shipping_group)
      .find(item => item?.id === request.p_group_id);
    const rows: Array<Record<string, any>> = group?.orders || [];
    const unpaid = rows.filter(row => ['awaiting_confirm', 'unpaid'].includes(row.status));
    if (unpaid.length > 0) {
      return json(route, { message: `此批次還有 ${unpaid.length} 張未付款訂單，請先確認付款或取消後再出貨` }, 400);
    }
    const shipped = rows.filter(row => ['paid', 'preparing'].includes(row.status)).map(row => row.id);
    const skipped = rows.filter(row => ['shipped', 'delivered', 'picked_up', 'ready_for_pickup'].includes(row.status)).map(row => row.id);
    if (shipped.length === 0) return json(route, { message: '此批次沒有可出貨的訂單' }, 400);
    options.onShipShippingGroup?.({ ...request, shipped, skipped });
    return json(route, {
      group_id: request.p_group_id,
      tracking: request.p_tracking,
      shipped_order_ids: shipped,
      skipped_order_ids: skipped,
    });
  });

  await page.route('**/rest/v1/rpc/get_admin_shipping_groups', async route => json(
    route,
    options.shippingGroups || [],
  ));

  await page.route('**/rest/v1/rpc/get_admin_order_notes', async route => json(route, orderNotes));

  await page.route('**/rest/v1/rpc/get_admin_inventory_allocations', async route => json(route, inventoryAllocations));

  await page.route('**/rest/v1/rpc/get_inventory_count_sessions', async route => {
    const rows = inventoryCountSessions.map(session => {
      const sessionItems = inventoryCountItems.filter(item => item.session_id === session.id);
      return {
        ...session,
        total_count: sessionItems.length,
        uncounted_count: sessionItems.filter(item => item.actual_quantity == null).length,
        gain_count: sessionItems.filter(item => Number(item.variance) > 0).length,
        loss_count: sessionItems.filter(item => Number(item.variance) < 0).length,
      };
    });
    return json(route, rows);
  });

  await page.route('**/rest/v1/rpc/create_inventory_count', async route => {
    const request = route.request().postDataJSON() || {};
    const id = 'inventory-count-session-1';
    inventoryCountSessions.push({
      id,
      name: request.p_name,
      status: 'draft',
      created_by: String((options.signInUser || authUser)?.id || ''),
      created_by_email: String((options.signInUser || authUser)?.email || ''),
      created_at: '2026-09-24T07:00:00.000Z',
      completed_at: null,
    });
    inventoryCountItems.forEach(item => { item.session_id = id; });
    return json(route, id);
  });

  await page.route('**/rest/v1/rpc/get_inventory_count_detail', async route => {
    const request = route.request().postDataJSON() || {};
    const session = inventoryCountSessions.find(item => item.id === request.p_session_id) || null;
    return json(route, session ? {
      session,
      items: inventoryCountItems.filter(item => item.session_id === session.id),
      shortages: inventoryCountShortages,
    } : null);
  });

  await page.route('**/rest/v1/rpc/update_inventory_count_item', async route => {
    const request = route.request().postDataJSON() || {};
    options.onInventoryCountUpdate?.(request);
    const item = inventoryCountItems.find(candidate => Number(candidate.id) === Number(request.p_item_id));
    if (!item) return json(route, { message: '盤點項目不存在' }, 404);
    if (inventoryCountConflictPending) {
      inventoryCountConflictPending = false;
      item.actual_quantity = Number(item.expected_physical_snapshot);
      item.variance = 0;
      item.version = Number(item.version || 0) + 1;
      return json(route, { message: '盤點資料已由其他工作階段更新，請重新整理後再試' }, 409);
    }
    if (Number(request.p_expected_version) !== Number(item.version || 0)) {
      return json(route, { message: '盤點資料版本已變更，請重新整理後再試' }, 409);
    }
    item.actual_quantity = request.p_actual_quantity;
    item.variance = request.p_actual_quantity == null
      ? null
      : Number(request.p_actual_quantity) - Number(item.expected_physical_snapshot || 0);
    item.version = Number(item.version || 0) + 1;
    return json(route, item);
  });

  await page.route('**/rest/v1/rpc/complete_inventory_count', async route => {
    const request = route.request().postDataJSON() || {};
    const session = inventoryCountSessions.find(item => item.id === request.p_session_id);
    if (!session) return json(route, { message: '盤點單不存在' }, 404);
    if (inventoryCountItems.some(item => item.actual_quantity == null)) {
      return json(route, { message: '仍有尚未盤點的項目，無法完成盤點' }, 400);
    }
    session.status = 'completed';
    session.completed_at = '2026-09-24T08:00:00.000Z';
    const lossItem = inventoryCountItems.find(item => item.inventory_type === 'sale' && Number(item.variance) < 0);
    if (lossItem) {
      inventoryCountShortages.push({
        id: 1,
        count_item_id: lossItem.id,
        inventory_type: 'sale',
        order_id: 'E2E-ORDER-RESERVED',
        quantity: Math.abs(Number(lossItem.variance)),
        resolved_quantity: 0,
        status: 'pending',
      });
    }
    options.onInventoryCountComplete?.(String(session.id));
    return json(route, {
      completed_items: inventoryCountItems.length,
      shortage_quantity: inventoryCountShortages.reduce((sum, item) => sum + Number(item.quantity || 0), 0),
    });
  });

  await page.route('**/rest/v1/rpc/delete_draft_inventory_count', async route => json(route, { ok: true }));

  await page.route('**/rest/v1/rpc/get_inventory_count_gift_shortages', async route => json(route, []));

  await page.route('**/rest/v1/rpc/allocate_inventory_count_gift_shortages', async route => json(route, {
    allocated_qty: 0,
    affected_orders: [],
    remaining_gift_stock: 0,
  }));

  await page.route('**/rest/v1/rpc/get_admin_professional_sales', async route => {
    return json(route, options.professionalSales || []);
  });


  let sidebarFavorites = options.sidebarFavorites ?? null;
  await page.route('**/rest/v1/admin_preferences**', async route => {
    const method = route.request().method();
    if (method === 'GET') {
      const row = sidebarFavorites ? { sidebar_favorites: sidebarFavorites } : null;
      return json(route, hasObjectAccept(route) ? row : (row ? [row] : []));
    }
    const body = route.request().postDataJSON() || {};
    sidebarFavorites = Array.isArray(body.sidebar_favorites) ? body.sidebar_favorites : [];
    options.onSidebarFavoritesSave?.(sidebarFavorites);
    return json(route, [body], 201);
  });

  const memberNotes = (options.memberNotes || []).map(note => ({ ...note }));
  function detailedOrder(row: Record<string, any>) {
    const attempts = mockPaymentDetails().filter(attempt => attempt.order_id === row.id).sort((a,b) => a.attempt_no - b.attempt_no);
    const latest = attempts.at(-1) || {};
    const shippingGroup = (options.shippingGroups || []).find(group => group.order_id === row.id)?.shipping_group;
    return {
      ...row,
      payment_method: latest.payment_method || row.payment_method || '',
      payment_state: latest.payment_state || '',
      payment_attempt_count: attempts.length, payment_attempts: attempts,
      payment_updated_at: latest.updated_at || latest.created_at || null,
      provider_status: latest.provider_status || '', provider_description: latest.provider_description || '',
      inventory_allocations: inventoryAllocations.filter(a => a.order_id === row.id),
      shipping_group: shippingGroup || null,
      admin_note: orderNotes.find(note => note.order_id === row.id)?.note || '',
    };
  }
  await page.route('**/rest/v1/rpc/get_admin_orders_page', async route => {
    const { p_page=1, p_page_size=50, p_status='all', p_inventory='all', p_search='' } = route.request().postDataJSON() || {};
    const all = orders.map(row => {
      const normalized = normalizeOrder(detailedOrder(row));
      return { ...normalized,
        memberNote: memberNotes.find(note => note.user_id === row.user_id)?.note || '',
        inventoryState: getOrderInventoryState(normalized),
        searchText: [row.id,row.member,row.email,row.phone,row.tracking].join(' ').toLowerCase(),
      };
    }).filter(row => row.searchText.includes(String(p_search).trim().toLowerCase()));
    const byStatus = all.filter(row => p_status === 'all' ? row.status !== 'cancelled'
      : p_status === 'shipped' ? ['shipped','ready_for_pickup'].includes(row.status)
      : p_status === 'delivered' ? ['delivered','picked_up'].includes(row.status) : row.status === p_status);
    const filtered = byStatus.filter(row => p_inventory === 'all' || row.inventoryState === p_inventory);
    const actualPage = Math.min(p_page,Math.max(1,Math.ceil(filtered.length/p_page_size)));
    return json(route, {
      page: actualPage, pageSize:p_page_size, total:filtered.length,
      statusCounts: { awaiting_confirm:all.filter(row=>row.status==='awaiting_confirm').length, unpaid:all.filter(row=>row.status==='unpaid').length },
      inventoryCounts: {
        eligible:byStatus.filter(row=>row.orderSource!=='historical_manual' && (['paid','preparing','ready_for_pickup','picked_up','shipped','delivered'].includes(row.status) || (row.orderSource==='admin_assisted' && ['unpaid','awaiting_confirm'].includes(row.status)))).length,
        in_stock:byStatus.filter(row=>row.inventoryState==='in_stock').length,
        backordered:byStatus.filter(row=>row.inventoryState==='backordered').length,
      },
      orders:filtered.slice((actualPage-1)*p_page_size,actualPage*p_page_size).map(row=>({
        id:row.id,member:row.member,type:row.type,total:row.total,status:row.status,date:row.date,user_id:row.user_id,
        order_source:row.orderSource,fulfillment_method:row.fulfillmentMethod,created_at:row.createdAt,
        payment_method:row.paymentMethod,payment_state:row.paymentState,note:row.note,member_note:row.memberNote,inventory_state:row.inventoryState,
        refund_attention:options.getOrderRefundAttention?.(row.id) ?? null,
      })),
    });
  });
  await page.route('**/rest/v1/rpc/get_admin_order_payment_diagnostics', route => json(route, []));
  await page.route('**/rest/v1/rpc/get_admin_order_status_history', route => json(route, []));
  await page.route('**/rest/v1/rpc/get_admin_order_detail', async route => {
    const id = route.request().postDataJSON()?.p_order_id;
    const row = orders.find(row => row.id === id);
    if (!row) return json(route, { message:'Order not found', code:'P0002' },404);
    return json(route, {
      order:detailedOrder(row), memberNote:memberNotes.find(note=>note.user_id===row.user_id)?.note || '',
      linkedMemberExists:(!options.backofficeAccess || options.backofficeAccess.permissions.includes('members.read')) && profiles.some(profile=>profile.id===row.user_id),
    });
  });

  await page.route('**/rest/v1/rpc/get_admin_member_notes', async route => json(route, memberNotes));
  await page.route('**/rest/v1/rpc/save_member_admin_note', async route => {
    const request = route.request().postDataJSON() || {};
    options.onMemberNoteSave?.(request);
    const note = String(request.p_note || '').trim();
    const index = memberNotes.findIndex(item => item.user_id === request.p_user_id);
    if (!note) {
      if (index >= 0) memberNotes.splice(index, 1);
    } else {
      const row = { user_id: request.p_user_id, note, updated_by_email: 'admin@example.com', updated_at: '2026-09-22T02:00:00.000Z' };
      if (index >= 0) memberNotes[index] = row; else memberNotes.push(row);
    }
    return json(route, { user_id: request.p_user_id, note: note || null, changed: true });
  });

  await page.route('**/rest/v1/rpc/get_member_shopping_credit', async route => {
    const request = route.request().postDataJSON() || {};
    const memberId = String(request.p_user_id || '');
    return json(route, shoppingCreditByMember[memberId] || {
      user_id: memberId,
      available_balance: 0,
      reserved_balance: 0,
      entries: [],
    });
  });

  await page.route('**/rest/v1/rpc/get_my_shopping_credit', async route => {
    const memberId = String(authUser?.id || '');
    const account = shoppingCreditByMember[memberId];
    return json(route, account || { available_balance: 0, entries: [] });
  });

  await page.route('**/rest/v1/rpc/get_my_appendable_shipping_group', async route => json(
    route,
    options.myAppendableShippingGroup ?? null,
  ));

  await page.route('**/rest/v1/rpc/adjust_member_shopping_credit', async route => {
    const request = route.request().postDataJSON() || {};
    options.onShoppingCreditAdjust?.(request);
    if (options.shoppingCreditAdjustError) {
      return json(route, { message: options.shoppingCreditAdjustError }, 400);
    }
    const memberId = String(request.p_user_id || '');
    const direction = String(request.p_direction || '');
    const amount = Number(request.p_amount || 0);
    const current = shoppingCreditByMember[memberId] || {
      user_id: memberId,
      available_balance: 0,
      reserved_balance: 0,
      entries: [],
    };
    const currentAvailable = Number(current.available_balance || 0);
    const nextAvailable = direction === 'grant' ? currentAvailable + amount : currentAvailable - amount;
    if (nextAvailable < 0) {
      return json(route, { message: 'Insufficient available shopping credit' }, 400);
    }
    const entry = {
      id: `credit-entry-${Date.now()}`,
      event_type: direction,
      amount,
      available_delta: direction === 'grant' ? amount : -amount,
      reserved_delta: 0,
      available_balance_after: nextAvailable,
      reserved_balance_after: Number(current.reserved_balance || 0),
      reason_code: request.p_reason_code,
      internal_note: request.p_internal_note,
      actor_email: 'baby90522@gmail.com',
      request_id: request.p_request_id,
      created_at: '2026-09-24T06:00:00.000Z',
    };
    current.available_balance = nextAvailable;
    current.entries = [entry, ...((current.entries as Record<string, unknown>[]) || [])];
    if (direction === 'grant') {
      current.lots = [
        ...((current.lots as Record<string, unknown>[]) || []),
        { id: entry.id, remaining: amount, expires_on: request.p_expires_on || null },
      ];
    }
    shoppingCreditByMember[memberId] = current;
    return json(route, {
      ok: true,
      already_processed: false,
      entry_id: entry.id,
      user_id: memberId,
      available_balance: nextAvailable,
      reserved_balance: current.reserved_balance,
    });
  });

  await page.route('**/rest/v1/rpc/get_my_professional_sales', async route => {
    const payload = (options.professionalSales || [])
      .find(item => String(item.member_id) === String(authUser?.id));
    return json(route, payload || { member_id: authUser?.id || '', memberships: [], quarters: [] });
  });

  const professionalSales = (options.professionalSales || []) as Array<{
    memberships?: Array<Record<string, unknown>>;
    quarters?: Array<Record<string, unknown>>;
  }>;
  await page.route('**/rest/v1/rpc/set_professional_membership_start', async route => {
    const request = route.request().postDataJSON() || {};
    options.onMembershipStartChange?.(request);
    for (const payload of professionalSales) {
      const membership = payload.memberships?.find(item => item.id === request.p_membership_id);
      if (membership) membership.started_on = request.p_started_on;
    }
    return json(route, { membership_id: request.p_membership_id, started_on: request.p_started_on, changed: true });
  });
  const handleProfessionalSalesAdjustment = async (route: Route) => {
    const request = route.request().postDataJSON() || {};
    options.onSalesAdjustmentSave?.(request);
    for (const payload of professionalSales) {
      const quarter = payload.quarters?.find(item => (
        item.membership_id === request.p_membership_id
        && (request.p_quarter_start
          ? item.quarter_start === request.p_quarter_start
          : Number(item.quarter_number) === Number(request.p_quarter_number))
      ));
      if (!quarter) continue;
      const online = Number(quarter.online_sales_amount ?? quarter.sales_amount ?? 0);
      quarter.online_sales_amount = online;
      quarter.offline_sales_amount = Number(request.p_amount) || 0;
      quarter.offline_note = request.p_note || null;
      quarter.sales_amount = online + (Number(request.p_amount) || 0);
    }
    return json(route, {
      membership_id: request.p_membership_id,
      quarter_number: request.p_quarter_number,
      quarter_start: request.p_quarter_start,
      amount: request.p_amount,
      note: request.p_note,
    });
  };
  await page.route('**/rest/v1/rpc/save_professional_sales_adjustment', handleProfessionalSalesAdjustment);
  await page.route('**/rest/v1/rpc/save_professional_sales_adjustment_v2', handleProfessionalSalesAdjustment);

  await page.route('**/rest/v1/rpc/set_member_role_with_membership', async route => {
    const request = route.request().postDataJSON() || {};
    const memberId = String(request.p_member_id || '');
    const role = String(request.p_role || '');
    const profile = profiles.find(item => String(item.id) === memberId);
    if (!profile) return json(route, { message: 'Member not found' }, 404);
    const previousRole = String(profile.role || 'consumer');
    profile.role = role;
    options.onMemberRoleChange?.(memberId, role);
    return json(route, {
      member_id: memberId,
      previous_role: previousRole,
      role,
      effective_on: '2026-09-07',
      changed: previousRole !== role,
    });
  });

  await page.route('**/rest/v1/rpc/get_backorder_management_data', async route => json(route,
    backorders.filter(item => Number(item.total_backorder_qty) > 0),
  ));

  await page.route('**/rest/v1/rpc/allocate_backordered_inventory', async route => {
    const variantId = Number(route.request().postDataJSON()?.p_variant_id);
    options.onBackorderAllocate?.(variantId);
    const item = backorders.find(candidate => Number(candidate.variant_id) === variantId);
    if (!item) return json(route, { message: 'Product variant not found' }, 404);
    let stock = Number(item.available_stock || 0);
    let allocated = 0;
    const affected = new Set<string>();
    for (const order of item.orders as Record<string, unknown>[]) {
      if (stock <= 0) break;
      const assign = Math.min(stock, Number(order.backorder_qty || 0));
      if (assign <= 0) continue;
      order.allocated_qty = Number(order.allocated_qty || 0) + assign;
      order.backorder_qty = Number(order.backorder_qty || 0) - assign;
      stock -= assign;
      allocated += assign;
      affected.add(String(order.order_id));
    }
    item.available_stock = stock;
    item.total_backorder_qty = (item.orders as Record<string, unknown>[])
      .reduce((sum, order) => sum + Number(order.backorder_qty || 0), 0);
    item.order_count = (item.orders as Record<string, unknown>[])
      .filter(order => Number(order.backorder_qty || 0) > 0).length;
    item.orders = (item.orders as Record<string, unknown>[])
      .filter(order => Number(order.backorder_qty || 0) > 0);
    return json(route, {
      variant_id: variantId,
      allocated_qty: allocated,
      remaining_stock: stock,
      affected_orders: [...affected],
    });
  });

  await page.route('**/rest/v1/rpc/assign_guest_order_to_member', async route => {
    const request = route.request().postDataJSON();
    const orderId = String(request?.p_order_id || '');
    const memberId = String(request?.p_member_id || '');
    if (options.orderAssignmentError) return json(route, { message: options.orderAssignmentError }, 409);
    const order = orders.find(candidate => String(candidate.id) === orderId);
    const member = profiles.find(candidate => String(candidate.id) === memberId);
    if (!order || !member) return json(route, { message: 'Order or member not found' }, 404);
    if (order.user_id) return json(route, { message: 'Order is already assigned to a member' }, 409);
    order.user_id = memberId;
    options.onOrderMemberAssign?.(orderId, memberId);
    return json(route, {
      order_id: orderId,
      member_id: memberId,
      member_name: member.name || '',
      member_email: member.email || '',
    });
  });

  await page.route('**/rest/v1/rpc/create_historical_order', async route => {
    const request = route.request().postDataJSON() || {};
    options.onHistoricalOrderCreate?.(request);
    const member = profiles.find(candidate => String(candidate.id) === String(request.p_member_id));
    if (!member) return json(route, { message: 'Member not found' }, 404);
    const items = (Array.isArray(request.p_items) ? request.p_items : []).map((requested, index) => {
      const variant = productVariants().find(candidate => Number(candidate.id) === Number(requested.variant_id));
      const product = products().find(candidate => Number(candidate.id) === Number(variant?.product_id));
      return {
        id: Number(product?.id || index + 1), product_id: Number(product?.id || index + 1),
        variant_id: Number(requested.variant_id), sku: variant?.sku || '',
        name: product?.name_zh || product?.name || '歷史商品', nameZh: product?.name_zh || product?.name || '歷史商品',
        size: variant?.size || '', qty: Number(requested.qty),
        price: Number(requested.unit_price), unit_price: Number(requested.unit_price),
        line_total: Number(requested.unit_price) * Number(requested.qty), historical_manual: true,
      };
    });
    const total = items.reduce((sum, item) => sum + Number(item.line_total), 0);
    const id = `ECL-HISTORICAL-${orders.length + 1}`;
    const order = {
      id, member: member.name || member.email, type: member.role || 'consumer', items,
      total, subtotal: total, discount: 0, status: 'delivered', date: request.p_transaction_date,
      transaction_date: request.p_transaction_date, order_source: 'historical_manual', user_id: member.id,
      address: '', phone: member.phone || '', email: member.email || '', note: '',
      created_at: '2026-09-29T02:00:00.000Z', payment_amount: total, shopping_credit_amount: 0,
    };
    orders.unshift(order);
    if (request.p_admin_note) orderNotes.push({ order_id: id, note: request.p_admin_note, created_at: order.created_at });
    return json(route, { ...order, admin_note: request.p_admin_note || null });
  });

  await page.route('**/rest/v1/rpc/cancel_historical_order', async route => {
    const orderId = String(route.request().postDataJSON()?.p_order_id || '');
    const order = orders.find(candidate => String(candidate.id) === orderId);
    if (!order) return json(route, { message: 'Order not found' }, 404);
    if (String(order.order_source) !== 'historical_manual') {
      return json(route, { message: 'Only historical orders can use this cancellation workflow' }, 400);
    }
    if (String(order.status) !== 'delivered' && String(order.status) !== 'cancelled') {
      return json(route, { message: 'Only completed historical orders can be cancelled' }, 400);
    }
    const alreadyCancelled = String(order.status) === 'cancelled';
    order.status = 'cancelled';
    options.onHistoricalOrderCancel?.(orderId);
    return json(route, {
      order_id: orderId,
      status: 'cancelled',
      cancelled: true,
      already_cancelled: alreadyCancelled,
    });
  });

  await page.route('**/rest/v1/rpc/delete_cancelled_order', async route => {
    const orderId = String(route.request().postDataJSON()?.p_order_id || '');
    const index = orders.findIndex(order => String(order.id) === orderId);
    if (index < 0) return json(route, { message: 'Order not found' }, 404);
    if (String(orders[index].status) !== 'cancelled') {
      return json(route, { message: 'Only cancelled orders can be permanently deleted' }, 400);
    }
    if (orders[index].paid_at) {
      return json(route, { message: 'Paid order records cannot be permanently deleted' }, 400);
    }
    orders.splice(index, 1);
    options.onCancelledOrderDelete?.(orderId);
    return json(route, { deleted: true, order_id: orderId });
  });

  await page.route('**/rest/v1/rpc/save_order_invoice_number', async route => {
    const request = route.request().postDataJSON();
    const orderId = String(request?.p_order_id || '');
    const invoiceNumber = String(request?.p_invoice_number || '').trim().toUpperCase() || null;
    options.onInvoiceNumberSave?.(orderId, invoiceNumber);
    const order = orders.find(row => String(row.id) === orderId);
    if (order) order.invoice_number = invoiceNumber;
    return json(route, invoiceNumber);
  });

  await page.route('**/rest/v1/rpc/get_procurement_management_data', async route => json(route, procurement));

  await page.route('**/rest/v1/rpc/save_procurement_address', async route => {
    const request = route.request().postDataJSON();
    const incoming = request.p_address || {};
    const id = Number(incoming.id || Math.max(0, ...procurement.addresses.map(address => Number(address.id))) + 1);
    const saved = { ...incoming, id, active: true, usage_count: Number(incoming.usage_count || 0) };
    const index = procurement.addresses.findIndex(address => Number(address.id) === id);
    if (index >= 0) procurement.addresses[index] = saved;
    else procurement.addresses.unshift(saved);
    return json(route, saved);
  });

  await page.route('**/rest/v1/rpc/archive_procurement_address', async route => {
    const id = Number(route.request().postDataJSON()?.p_address_id);
    procurement.addresses = procurement.addresses.filter(address => Number(address.id) !== id);
    return json(route, null);
  });

  await page.route('**/rest/v1/rpc/save_purchase_order', async route => {
    const request = route.request().postDataJSON();
    options.onPurchaseOrderSave?.(request);
    const incoming = request.p_order || {};
    const incomingItems = Array.isArray(request.p_items) ? request.p_items : [];
    const id = Number(incoming.id || procurement.orders.length + 1);
    const totalUsd = incomingItems.reduce((sum: number, item: Record<string, unknown>) => (
      sum + Number(item.quantity || 0) * Number(item.unit_cost || 0)
    ), 0);
    const savedItems = incomingItems.map((item: Record<string, unknown>, index: number) => {
      const source = procurement.product_variants.find(candidate => Number(candidate.id) === Number(item.product_variant_id));
      return {
        ...item,
        id: index + 1,
        purchase_order_id: id,
        product_sku: source?.sku,
        name_zh: source?.name_zh,
        name_en: source?.name_en,
        specification: source?.specification,
        subtotal_usd: Number(item.quantity || 0) * Number(item.unit_cost || 0),
        sort_order: index,
      };
    });
    const saved = {
      ...incoming,
      id,
      po_number: incoming.po_number || `PO-20260827-${String(id).padStart(4, '0')}`,
      supplier_name: 'ECLADO',
      supplier_code: 'ECLADO',
      total_usd: totalUsd,
      total_twd: totalUsd * Number(incoming.exchange_rate || 0),
      created_at: incoming.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
      items: savedItems,
    };
    const index = procurement.orders.findIndex(order => Number(order.id) === id);
    if (index >= 0) procurement.orders[index] = saved;
    else procurement.orders.unshift(saved);
    return json(route, saved);
  });

  await page.route('**/rest/v1/rpc/update_purchase_order_status', async route => {
    const request = route.request().postDataJSON();
    const order = procurement.orders.find(item => Number(item.id) === Number(request.p_order_id));
    if (!['draft', 'pending', 'ordered', 'shipping', 'received'].includes(String(request.p_status))) {
      return json(route, { message: 'Invalid purchase order status' }, 400);
    }
    if (order && ['ordered', 'shipping', 'received'].includes(String(order.status)) && ['draft', 'pending'].includes(String(request.p_status))) {
      return json(route, { message: 'Processed purchase orders cannot return to draft or pending' }, 400);
    }
    if (order) order.status = request.p_status;
    return json(route, order || null);
  });

  await page.route('**/rest/v1/rpc/delete_purchase_order', async route => {
    const orderId = Number(route.request().postDataJSON()?.p_order_id);
    const index = procurement.orders.findIndex(item => Number(item.id) === orderId);
    if (index < 0) return json(route, { message: 'Purchase order not found' }, 404);
    if (!['draft', 'pending'].includes(String(procurement.orders[index].status))) {
      return json(route, { message: 'Only draft or pending purchase orders can be deleted' }, 400);
    }
    procurement.orders.splice(index, 1);
    options.onPurchaseOrderDelete?.(orderId);
    return json(route, null);
  });

  await page.route('**/rest/v1/rpc/set_product_publication_status', async route => {
    const request = route.request().postDataJSON();
    options.onProductUpdate?.(
      { publication_status: request.p_publication_status },
      `id=eq.${request.p_product_id}`,
    );
    if (options.productWriteError) return json(route, { message: options.productWriteError }, 400);
    return json(route, null);
  });

  await page.route('**/rest/v1/product_images**', async route => {
    if (route.request().method() === 'GET') return json(route, productImages());
    return json(route, []);
  });

  await page.route('**/rest/v1/products**', async route => {
    const method = route.request().method();
    if (method === 'GET') {
      if (options.productResponseDelayMs) {
        await new Promise(resolve => setTimeout(resolve, options.productResponseDelayMs));
      }
      const url = route.request().url();
      const rows = filterRows(products(), url);
      if (queryValue(url, 'order') === 'id.desc' && queryValue(url, 'limit') === '1') {
        return json(route, [...rows].sort((a, b) => Number(b.id) - Number(a.id)).slice(0, 1));
      }
      return json(route, rows);
    }
    if (method === 'POST') {
      const body = route.request().postDataJSON();
      options.onProductInsert?.(body);
      if (options.productWriteError) return json(route, { message: options.productWriteError }, 400);
      return json(route, [body], 201);
    }
    if (method === 'PATCH') {
      const body = route.request().postDataJSON();
      options.onProductUpdate?.(body, route.request().url());
      if (options.productWriteError) return json(route, { message: options.productWriteError }, 400);
      return json(route, [body]);
    }
    return json(route, []);
  });

  await page.route('**/rest/v1/promotions**', async route => {
    const method = route.request().method();
    if (method === 'GET') return json(route, filterRows(promotions, route.request().url()));
    if (method === 'POST') {
      const body = route.request().postDataJSON();
      options.onPromotionInsert?.(body);
      if (options.promotionWriteError) return json(route, { message: options.promotionWriteError }, 400);
      return json(route, [{ id: 'promo-new-1', ...body, created_at: new Date().toISOString() }], 201);
    }
    if (method === 'PATCH') {
      const body = route.request().postDataJSON();
      options.onPromotionUpdate?.(body, route.request().url());
      if (options.promotionWriteError) return json(route, { message: options.promotionWriteError }, 400);
      return json(route, [body]);
    }
    if (method === 'DELETE') {
      options.onPromotionDelete?.(route.request().url());
      return json(route, []);
    }
    return json(route, []);
  });

  let cartReminderSettings = { enabled:false, content:cartReminderConfig.defaultContent, version:0, enabled_at:null as string | null };
  await page.route('**/rest/v1/rpc/get_cart_reminder_settings', route => json(route,cartReminderSettings));
  await page.route('**/rest/v1/rpc/save_cart_reminder_settings', route => {
    const body = route.request().postDataJSON();
    options.onCartReminderSettingsSave?.(body);
    if (body.p_expected_version !== cartReminderSettings.version) return json(route,{message:'設定已被其他管理員修改'},409);
    cartReminderSettings = { enabled:body.p_enabled, content:body.p_content, version:cartReminderSettings.version+1,
      enabled_at:body.p_enabled ? new Date().toISOString() : null };
    return json(route,cartReminderSettings);
  });

  let showFulfillment = options.showFulfillment ?? true;
  await page.route('**/rest/v1/storefront_display_settings**', route => json(route, {show_fulfillment:showFulfillment}));
  await page.route('**/rest/v1/rpc/save_storefront_display_settings', route => {
    showFulfillment = route.request().postDataJSON().p_show_fulfillment;
    return json(route, {show_fulfillment:showFulfillment});
  });

  let siteAnnouncement = options.siteAnnouncement || {content:'', enabled:false, start_at:null, end_at:null};
  await page.route('**/rest/v1/site_announcement**', route => options.siteAnnouncementReadError
    ? json(route,{message:'Announcement unavailable'},500)
    : json(route,siteAnnouncement));
  await page.route('**/rest/v1/rpc/save_site_announcement_schedule', route => {
    const payload = route.request().postDataJSON();
    options.onSiteAnnouncementSave?.(payload);
    if(options.siteAnnouncementSaveError) return json(route,{message:'Permission denied'},403);
    siteAnnouncement = {content:payload.p_content, enabled:payload.p_enabled, start_at:payload.p_start_at, end_at:payload.p_end_at};
    return json(route,siteAnnouncement);
  });

  await page.route('**/rest/v1/promotion_scopes**', async route => json(route, promotionScopes));
  await page.route('**/rest/v1/coupon_campaigns**', async route => {
    if (route.request().method() === 'PATCH') return json(route, [route.request().postDataJSON()]);
    return json(route, couponCampaigns);
  });
  await page.route('**/rest/v1/coupon_promotions**', async route => json(route, couponPromotions));
  await page.route('**/rest/v1/coupon_campaign_members**', async route => json(route, couponCampaignMembers));
  const couponMemberRow = (profile: Record<string, unknown>) => {
    const application = applications
      .filter(row => row.user_id === profile.id)
      .sort((a, b) => Number(b.status === 'approved') - Number(a.status === 'approved') || String(b.created_at).localeCompare(String(a.created_at)))[0];
    return {
      user_id:profile.id, name:profile.name, email:profile.email, phone:profile.phone, role:profile.role,
      contact_name:application?.contact_name ?? null, studio_name:application?.studio_name ?? null,
    };
  };
  await page.route('**/rest/v1/rpc/get_coupon_campaign_members', async route => {
    const request = route.request().postDataJSON();
    const selectedIds = couponCampaignMembers
      .filter(link => link.coupon_campaign_id === request?.p_coupon_campaign_id)
      .map(link => link.user_id);
    return json(route, profiles.filter(profile => selectedIds.includes(profile.id)).map(couponMemberRow));
  });
  await page.route('**/rest/v1/rpc/search_coupon_members', async route => {
    const request = route.request().postDataJSON();
    const query = String(request?.p_query || '').toLowerCase();
    const limit = Math.min(Math.max(Number(request?.p_limit) || 20, 1), 50);
    return json(route, profiles.map(couponMemberRow).filter(member => [member.name, member.email, member.phone, member.contact_name, member.studio_name].some(value => String(value || '').toLowerCase().includes(query))).slice(0, limit));
  });
  await page.route('**/rest/v1/rpc/save_discount_promotion', async route => {
    const request = route.request().postDataJSON();
    options.onDiscountPromotionSave?.(request?.p_payload || {});
    if (options.promotionWriteError) return json(route, { message: options.promotionWriteError }, 400);
    return json(route, 'promo-new-1');
  });
  await page.route('**/rest/v1/rpc/save_coupon_campaign', async route => {
    const request = route.request().postDataJSON();
    options.onCouponCampaignSave?.(request?.p_payload || {});
    if (options.promotionWriteError) return json(route, { message: options.promotionWriteError }, 400);
    return json(route, 'coupon-new-1');
  });

  await page.route('**/rest/v1/rpc/save_product_with_variants', async route => {
    const request = route.request().postDataJSON();
    options.onProductWithVariantsSave?.(request);
    if (options.productWriteError) return json(route, { message: options.productWriteError }, 400);
    return json(route, {
      product_id: Number(request?.p_product?.id || 999),
      default_variant_id: Number(request?.p_variants?.[0]?.id || 9991),
      variants: request?.p_variants || [],
    });
  });

  await page.route('**/rest/v1/rpc/save_product_images', async route => {
    const request = route.request().postDataJSON();
    options.onProductImagesSave?.(request);
    if (options.productWriteError) return json(route, { message: options.productWriteError }, 400);
    return json(route, {
      product_id: Number(request?.p_product_id),
      images: request?.p_images || [],
    });
  });

  await page.route('**/rest/v1/rpc/create_order_with_pricing', async route => {
    const request = route.request().postDataJSON();
    options.onOrderPricingRequest?.(request);
    if (options.orderWriteError) {
      return json(route, { message: options.orderWriteError }, 400);
    }

    const role = String(
      profiles.find(profile => String(profile.id) === String(authUser?.id))?.role || 'consumer',
    );
    const multiplier = role === 'pro' ? 1 : role === 'instructor' ? 0.7 : role === 'distributor' ? 0.65 : role === 'staff' ? 0.5 : null;
    const canBuyPro = ['pro', 'instructor', 'distributor', 'staff'].includes(role);
    const requestedItems = Array.isArray(request.p_items) ? request.p_items : [];
    const authoritativeItems = requestedItems.map((requested: Record<string, unknown>, index: number) => {
      const product = products().find(row => Number(row.id) === Number(requested.product_id));
      const publicationStatus = String(product?.publication_status || (product?.active === false ? 'archived' : 'active'));
      if (!product || !['active', 'event_only'].includes(publicationStatus)) throw new Error('mock product not found');
      if (product.is_pro_only && !canBuyPro) throw new Error('mock professional membership required');

      const requestedVariant = requested.variant_id == null ? '' : String(requested.variant_id);
      const variant = requestedVariant
        ? productVariants().find(row =>
          Number(row.product_id) === Number(product.id)
          && [row.id, row.sku, row.size].some(value => String(value || '') === requestedVariant))
        : null;
      const listPrice = Number(variant?.price ?? product.price ?? 0);
      const professionalPrice = Number(variant?.pro_price ?? product.pro_price ?? 0);
      const calculatedUnitPrice = multiplier == null
        ? listPrice
        : Math.round(professionalPrice * (product.apply_tier_multiplier === false ? 1 : multiplier));
      const unitPrice = calculatedUnitPrice + (index === 0 ? Number(options.authoritativePriceDelta || 0) : 0);
      const qty = Number(requested.qty);
      const stock = Number(variant?.stock ?? product.stock ?? 0);
      const primaryImage = productImages()
        .filter(row => Number(row.product_id) === Number(product.id) && row.active !== false)
        .sort((a, b) => Number(Boolean(b.is_primary)) - Number(Boolean(a.is_primary))
          || Number(a.sort_order || 0) - Number(b.sort_order || 0))[0];
      return {
        id: Number(product.id),
        product_id: Number(product.id),
        publication_status: publicationStatus,
        variant_id: requested.variant_id || null,
        name: Number(product.id) === 2 ? '胜肽修護精華液' : `商品 ${product.id}`,
        nameZh: Number(product.id) === 2 ? '胜肽修護精華液' : `商品 ${product.id}`,
        size: String(variant?.size || ''),
        image_storage_path: primaryImage?.storage_path || null,
        img: '',
        qty,
        list_price: listPrice,
        member_role: role,
        price: unitPrice,
        unit_price: unitPrice,
        line_total: unitPrice * qty,
        stock_at_order: Math.max(0, stock),
        available_qty_at_order: Math.min(qty, Math.max(0, stock)),
        backorder_qty_at_order: Math.max(0, qty - Math.max(0, stock)),
        is_custom_order: variant?.is_custom_order === true,
        fulfillment_type: stock >= qty ? 'in_stock' : 'preorder',
        fulfillment: stock >= qty ? '現貨商品' : '含預購商品',
        shipping_time: stock >= qty ? '出貨時間為 5 個工作天內，每週二出貨' : '出貨時間為 7-14 個工作天',
      };
    });
    const subtotal = authoritativeItems.reduce((sum, item) => sum + item.line_total, 0);
    const promotionCandidates = promotions
      .filter(promotion => {
        const now = Date.now();
        return promotion.active !== false
          && (!promotion.start_at || new Date(String(promotion.start_at)).getTime() <= now)
          && (!promotion.end_at || new Date(String(promotion.end_at)).getTime() > now);
      })
      .map(promotion => {
        const productIds = new Set(((promotion.product_ids as number[]) || []).map(Number));
        const eligibleSubtotal = authoritativeItems
          .filter(item => (item.publication_status === 'active' || promotion.benefit_type === 'percentage_discount')
            && productIds.has(Number(item.product_id)))
          .reduce((sum, item) => sum + item.line_total, 0);
        const rate = Number(promotion.discount_rate);
        const amount = Number(promotion.discount_amount);
        if (
          eligibleSubtotal <= 0
          || !Number.isFinite(rate) || rate < 0 || rate > 1
          || !Number.isFinite(amount) || amount < 0
        ) return null;
        const finalSubtotal = promotion.discount_order === 'amount_then_rate'
          ? Math.max(0, (eligibleSubtotal - amount) * rate)
          : Math.max(0, eligibleSubtotal * rate - amount);
        return { promotion, discount: Math.round(eligibleSubtotal - finalSubtotal) };
      })
      .filter((candidate): candidate is { promotion: Record<string, unknown>; discount: number } =>
        !!candidate && candidate.discount > 0)
      .sort((a, b) => b.discount - a.discount);
    const selectedPromotion = promotionCandidates[0] || null;
    const couponApplied = Boolean(String(request.p_coupon_code || '').trim());
    const discount = (selectedPromotion?.discount || 0) + (couponApplied ? 100 : 0);
    const discountedSubtotal = Math.max(0, subtotal - discount);
    const fulfillmentMethod = String(request.p_fulfillment_method || 'delivery');
    if (!['delivery', 'onsite_pickup'].includes(fulfillmentMethod)) {
      return json(route, { message: 'Invalid fulfillment method' }, 400);
    }
    if (fulfillmentMethod === 'onsite_pickup' && !authoritativeItems.every(item => item.is_custom_order)) {
      return json(route, { message: 'Onsite pickup is available only for custom-order variants' }, 403);
    }
    const professionalRole = ['pro', 'instructor', 'distributor'].includes(role);
    const appendableShippingGroup = fulfillmentMethod === 'delivery' && professionalRole
      ? (options.myAppendableShippingGroup ?? null)
      : null;
    const shipping = fulfillmentMethod === 'onsite_pickup'
      ? 0
      : appendableShippingGroup?.id
      ? 0
      : role === 'staff'
      ? 0
      : professionalRole && discountedSubtotal >= 10000
      ? 0
      : (authoritativeItems.every(item => item.product_id === 9) ? 0 : 120);
    const orderId = `ECL-E2E-${Date.now()}`;
    const status = request.p_payment_method === 'atm' ? 'awaiting_confirm' : 'unpaid';
    const grossTotal = subtotal - discount + shipping;
    const requestedCredit = Math.max(0, Math.floor(Number(request.p_shopping_credit_amount) || 0));
    const creditAccount = shoppingCreditByMember[String(authUser?.id || '')];
    const creditAvailable = Number(creditAccount?.available_balance || 0);
    const maximumCredit = authUser
      ? Math.max(0, Math.min(creditAvailable, discountedSubtotal, grossTotal - 1))
      : 0;
    if (requestedCredit > maximumCredit) {
      return json(route, { message: 'Shopping credit exceeds the eligible merchandise amount or minimum gateway payment' }, 400);
    }
    const paymentAmount = grossTotal - requestedCredit;
    if (creditAccount && requestedCredit > 0) {
      creditAccount.available_balance = creditAvailable - requestedCredit;
      creditAccount.reserved_balance = Number(creditAccount.reserved_balance || 0) + requestedCredit;
    }
    const result = {
      order_id: orderId,
      member_role: role,
      items: authoritativeItems,
      subtotal,
      discount,
      shipping,
      total: grossTotal,
      shopping_credit_amount: requestedCredit,
      payment_amount: paymentAmount,
      status,
      fulfillment_method: fulfillmentMethod,
      shipping_group_id: appendableShippingGroup?.id || null,
      shipping_group: appendableShippingGroup,
      is_additional_order: Boolean(appendableShippingGroup?.id),
      promotion_id: selectedPromotion?.promotion.id || null,
      promotion_name: selectedPromotion?.promotion.name || null,
      coupon_campaign_id: couponApplied ? 'coupon-e2e-1' : null,
      coupon_name: couponApplied ? 'E2E 優惠券' : null,
      coupon_code_mask: couponApplied ? 'E2***' : null,
      invoice_type: request.p_invoice_type || 'personal',
      invoice_company_name: request.p_invoice_type === 'company' ? request.p_invoice_company_name : null,
      invoice_tax_id: request.p_invoice_type === 'company' ? request.p_invoice_tax_id : null,
      adjustments: couponApplied ? [{ promotion_id:'coupon-benefit-1', coupon_campaign_id:'coupon-e2e-1', adjustment_type:'fixed_discount', name:'E2E 折抵', amount:100, sort_order:1 }] : [],
      payment_token: `payment-token-${orderId}`,
    };
    options.onOrderInsert?.({
      id: orderId,
      member: request.p_member,
      type: role,
      items: authoritativeItems,
      subtotal,
      discount,
      total: grossTotal,
      shopping_credit_amount: requestedCredit,
      payment_amount: paymentAmount,
      status,
      fulfillment_method: fulfillmentMethod,
      shipping_group_id: appendableShippingGroup?.id || null,
      address: request.p_address,
      phone: request.p_phone,
      email: request.p_email,
      note: request.p_note,
      user_id: authUser?.id || null,
      promotion_id: selectedPromotion?.promotion.id || null,
      promotion_name: selectedPromotion?.promotion.name || null,
      invoice_type: request.p_invoice_type || 'personal',
      invoice_company_name: request.p_invoice_type === 'company' ? request.p_invoice_company_name : null,
      invoice_tax_id: request.p_invoice_type === 'company' ? request.p_invoice_tax_id : null,
    });
    return json(route, result);
  });

  await page.route('**/rest/v1/rpc/quote_order_pricing', async route => {
    const request = route.request().postDataJSON();
    options.onCouponQuote?.(request);
    if (options.couponQuoteError) return json(route, { message: options.couponQuoteError }, 400);
    if (!String(request.p_coupon_code || '').trim()) {
    const role = String(
      profiles.find(profile => String(profile.id) === String(authUser?.id))?.role || 'consumer',
    );
    const multiplier = role === 'pro' ? 1 : role === 'instructor' ? 0.7 : role === 'distributor' ? 0.65 : role === 'staff' ? 0.5 : null;
    const canBuyPro = ['pro', 'instructor', 'distributor', 'staff'].includes(role);
    const requestedItems = Array.isArray(request.p_items) ? request.p_items : [];
    const catalog = products();
    const quoteItems = requestedItems.map((requested: Record<string, unknown>) => {
      const product = catalog.find(row => Number(row.id) === Number(requested.product_id));
      const publicationStatus = String(product?.publication_status || (product?.active === false ? 'archived' : 'active'));
      return { requested, product, publicationStatus };
    });
    if (quoteItems.some(({ product, publicationStatus }) => !product || !['active', 'event_only'].includes(publicationStatus))) {
      return json(route, { message: '商品已下架或不存在。' }, 400);
    }
    if (quoteItems.some(({ product }) => product?.is_pro_only && !canBuyPro)) {
      return json(route, { message: '此商品限專業會員購買。' }, 403);
    }

    const authoritativeItems = quoteItems.map(({ requested, product, publicationStatus }, index: number) => {
      const requestedVariant = requested.variant_id == null ? '' : String(requested.variant_id);
      const variant = requestedVariant
        ? productVariants().find(row =>
          Number(row.product_id) === Number(product.id)
          && [row.id, row.sku, row.size].some(value => String(value || '') === requestedVariant))
        : null;
      const listPrice = Number(variant?.price ?? product.price ?? 0);
      const professionalPrice = Number(variant?.pro_price ?? product.pro_price ?? 0);
      const calculatedUnitPrice = multiplier == null
        ? listPrice
        : Math.round(professionalPrice * (product.apply_tier_multiplier === false ? 1 : multiplier));
      const unitPrice = calculatedUnitPrice + (index === 0 ? Number(options.authoritativePriceDelta || 0) : 0);
      const qty = Number(requested.qty);
      const stock = Number(variant?.stock ?? product.stock ?? 0);
      const primaryImage = productImages()
        .filter(row => Number(row.product_id) === Number(product.id) && row.active !== false)
        .sort((a, b) => Number(Boolean(b.is_primary)) - Number(Boolean(a.is_primary))
          || Number(a.sort_order || 0) - Number(b.sort_order || 0))[0];
      return {
        id: Number(product.id),
        product_id: Number(product.id),
        publication_status: publicationStatus,
        variant_id: requested.variant_id || null,
        name: Number(product.id) === 2 ? '胜肽修護精華液' : `商品 ${product.id}`,
        nameZh: Number(product.id) === 2 ? '胜肽修護精華液' : `商品 ${product.id}`,
        size: String(variant?.size || ''),
        image_storage_path: primaryImage?.storage_path || null,
        img: '',
        qty,
        list_price: listPrice,
        member_role: role,
        price: unitPrice,
        unit_price: unitPrice,
        line_total: unitPrice * qty,
        stock_at_order: Math.max(0, stock),
        available_qty_at_order: Math.min(qty, Math.max(0, stock)),
        backorder_qty_at_order: Math.max(0, qty - Math.max(0, stock)),
        is_custom_order: variant?.is_custom_order === true,
        fulfillment_type: stock >= qty ? 'in_stock' : 'preorder',
        fulfillment: stock >= qty ? '現貨商品' : '含預購商品',
        shipping_time: stock >= qty ? '出貨時間為 5 個工作天內，每週二出貨' : '出貨時間為 7-14 個工作天',
      };
    });
    const subtotal = authoritativeItems.reduce((sum, item) => sum + item.line_total, 0);
    const promotionCandidates = promotions
      .filter(promotion => {
        const now = Date.now();
        return promotion.active !== false
          && (!promotion.start_at || new Date(String(promotion.start_at)).getTime() <= now)
          && (!promotion.end_at || new Date(String(promotion.end_at)).getTime() > now);
      })
      .map(promotion => {
        const productIds = new Set(((promotion.product_ids as number[]) || []).map(Number));
        const eligibleItems = authoritativeItems
          .filter(item => (item.publication_status === 'active' || promotion.benefit_type === 'percentage_discount')
            && productIds.has(Number(item.product_id)));
        const eligibleSubtotal = eligibleItems.reduce((sum, item) => sum + item.line_total, 0);
        const qualification = promotion.threshold_type === 'quantity'
          ? eligibleItems.reduce((sum, item) => sum + item.qty, 0)
          : eligibleSubtotal;
        if (qualification < Number(promotion.threshold_value ?? 0)) return null;
        const rate = Number(promotion.discount_rate);
        const amount = Number(promotion.discount_amount);
        if (
          eligibleSubtotal <= 0
          || !Number.isFinite(rate) || rate < 0 || rate > 1
          || !Number.isFinite(amount) || amount < 0
        ) return null;
        const finalSubtotal = promotion.discount_order === 'amount_then_rate'
          ? Math.max(0, (eligibleSubtotal - amount) * rate)
          : Math.max(0, eligibleSubtotal * rate - amount);
        return { promotion, discount: Math.round(eligibleSubtotal - finalSubtotal) };
      })
      .filter((candidate): candidate is { promotion: Record<string, unknown>; discount: number } =>
        !!candidate && candidate.discount > 0)
      .sort((a, b) => b.discount - a.discount);
    const selectedPromotion = promotionCandidates[0] || null;
    const couponApplied = Boolean(String(request.p_coupon_code || '').trim());
    const discount = (selectedPromotion?.discount || 0) + (couponApplied ? 100 : 0);
    const discountedSubtotal = Math.max(0, subtotal - discount);
    const fulfillmentMethod = String(request.p_fulfillment_method || 'delivery');
    if (!['delivery', 'onsite_pickup'].includes(fulfillmentMethod)) {
      return json(route, { message: 'Invalid fulfillment method' }, 400);
    }
    if (fulfillmentMethod === 'onsite_pickup' && !authoritativeItems.every(item => item.is_custom_order)) {
      return json(route, { message: 'Onsite pickup is available only for custom-order variants' }, 403);
    }
    const professionalRole = ['pro', 'instructor', 'distributor'].includes(role);
    const appendableShippingGroup = fulfillmentMethod === 'delivery' && professionalRole
      ? (options.myAppendableShippingGroup ?? null)
      : null;
    const shipping = fulfillmentMethod === 'onsite_pickup'
      ? 0
      : appendableShippingGroup?.id
      ? 0
      : role === 'staff'
      ? 0
      : professionalRole && discountedSubtotal >= 10000
      ? 0
      : (authoritativeItems.every(item => item.product_id === 9) ? 0 : 120);

      return json(route, { member_role:role, items:authoritativeItems, subtotal, discount, shipping,
        total:subtotal-discount+shipping, fulfillment_method:fulfillmentMethod,
        shipping_group:appendableShippingGroup, is_additional_order:Boolean(appendableShippingGroup?.id),
        promotion_id:selectedPromotion?.promotion.id || null, promotion_name:selectedPromotion?.promotion.name || null,
        adjustments:[] });
    }
    const requestedItems = Array.isArray(request.p_items) ? request.p_items : [];
    const items = requestedItems.map((requested: Record<string, unknown>) => {
      const product = products().find(row => Number(row.id) === Number(requested.product_id)) || {};
      const price = Number(product.price || 0);
      return { id:Number(requested.product_id), product_id:Number(requested.product_id), variant_id:requested.variant_id || null, nameZh:product.name_zh || product.name || '商品', size:product.size || '', qty:Number(requested.qty), unit_price:price, line_total:price * Number(requested.qty), stock_at_order:Number(product.stock || 0), fulfillment_type:'in_stock', shipping_time:'出貨時間為 5 個工作天內，每週二出貨' };
    });
    const subtotal = items.reduce((sum, item) => sum + item.line_total, 0);
    const appendableShippingGroup = options.myAppendableShippingGroup ?? null;
    const shipping = appendableShippingGroup?.id ? 0 : 120;
    return json(route, { member_role:'consumer', items, subtotal, discount:100, shipping, total:subtotal - 100 + shipping, fulfillment_method:request.p_fulfillment_method || 'delivery', shipping_group_id:appendableShippingGroup?.id || null, shipping_group:appendableShippingGroup, is_additional_order:Boolean(appendableShippingGroup?.id), promotion_id:null, promotion_name:null, coupon_campaign_id:'coupon-e2e-1', coupon_name:'E2E 優惠券', coupon_code_mask:'E2***', adjustments:[{ promotion_id:'coupon-benefit-1', coupon_campaign_id:'coupon-e2e-1', adjustment_type:'fixed_discount', name:'E2E 折抵', amount:100, sort_order:1 }] });
  });

  await page.route('**/rest/v1/rpc/get_public_sales_stats', async route => {
    const totals = new Map<number, number>();
    orders
      .filter(order => ['paid', 'preparing', 'ready_for_pickup', 'picked_up', 'shipped', 'delivered'].includes(String(order.status)))
      .forEach(order => (order.items || []).forEach((item: Record<string, unknown>) => {
        if (item.is_custom_order === true || item.isCustomOrder === true) return;
        const productId = Number(item.product_id);
        if (Number.isFinite(productId) && productId > 0) {
          totals.set(productId, (totals.get(productId) || 0) + Math.max(1, Number(item.qty) || 1));
        }
      }));
    return json(route, [...totals.entries()].map(([product_id, sold_qty]) => ({ product_id, sold_qty })));
  });

  await page.route('**/rest/v1/rpc/submit_professional_application', async route => {
    const body = route.request().postDataJSON();
    if (!authUser) return json(route, { message: 'Authentication required' }, 403);
    const application = {
      id: `app-e2e-${Date.now()}`,
      studio_name: body.p_studio_name,
      contact_name: body.p_contact_name,
      phone: body.p_phone,
      address: body.p_address,
      social_media: body.p_social_media,
      invoice_company_name: body.p_invoice_company_name,
      invoice_tax_id: body.p_invoice_tax_id,
      certificate: body.p_certificate,
      user_id: authUser.id,
      user_email: authUser.email,
      status: 'pending',
      source: 'standalone',
    };
    options.onApplicationInsert?.(application);
    const profile = profiles.find(row => String(row.id) === String(authUser.id));
    if (profile) profile.role = 'pending';
    return json(route, application.id);
  });

  await page.route('**/rest/v1/rpc/submit_professional_application_with_certificates', async route => {
    const body = route.request().postDataJSON();
    const applicant = authUser || options.signInUser;
    if (!applicant || route.request().headers().authorization !== 'Bearer mock-access-token') {
      return json(route, { message: 'Authentication required' }, 403);
    }
    const certificates = Array.isArray(body.p_certificates) ? body.p_certificates : [];
    const application = {
      id: body.p_application_id || `app-e2e-${Date.now()}`,
      studio_name: body.p_studio_name,
      contact_name: body.p_contact_name,
      phone: body.p_phone,
      address: body.p_address,
      social_media: body.p_social_media,
      invoice_company_name: body.p_invoice_company_name,
      invoice_tax_id: body.p_invoice_tax_id,
      certificate: body.p_certificate,
      user_id: applicant.id,
      user_email: applicant.email,
      status: 'pending',
      source: 'standalone',
      professional_application_certificates: certificates.map((certificate: Record<string, unknown>, index: number) => ({
        id: `certificate-${index + 1}`,
        application_id: body.p_application_id,
        ...certificate,
        sort_order: index,
      })),
    };
    options.onApplicationInsert?.(application);
    const profile = profiles.find(row => String(row.id) === String(applicant.id));
    if (profile) profile.role = 'pending';
    return json(route, application.id);
  });

  await page.route('**/rest/v1/orders**', async route => {
    const method = route.request().method();
    if (method === 'GET') return json(route, filterRows(orders, route.request().url()));
    if (method === 'POST') {
      const order = route.request().postDataJSON();
      options.onOrderInsert?.(order);
      if (options.orderWriteError) return json(route, { message: options.orderWriteError }, 400);
      return json(route, [{ ...order, created_at: new Date().toISOString() }], 201);
    }
    if (method === 'PATCH') {
      const body = route.request().postDataJSON();
      options.onOrderUpdate?.(body, route.request().url());
      if (options.orderWriteError) return json(route, { message: options.orderWriteError }, 400);
      const query = new URL(route.request().url()).searchParams;
      const targetId = query.get('id')?.replace(/^eq\./, '');
      const expectedStatus = query.get('status')?.replace(/^eq\./, '');
      const saved = orders.find(row => row.id === targetId && (!expectedStatus || row.status === expectedStatus));
      if (saved) Object.assign(saved,body);
      if (query.get('select') === 'id') return json(route, saved ? [{ id: saved.id }] : []);
      return json(route, [{ ...body }]);
    }
    return json(route, []);
  });

  await page.route('**/rest/v1/profiles**', async route => {
    const method = route.request().method();
    if (method === 'GET') {
      const rows = filterRows(profiles, route.request().url());
      return json(route, hasObjectAccept(route) ? (rows[0] || null) : rows);
    }
    if (method === 'PATCH') {
      const body = route.request().postDataJSON();
      options.onProfileUpdate?.(body, route.request().url());
      const profileId = new URL(route.request().url()).searchParams.get('id')?.replace(/^eq\./, '');
      const profile = profiles.find(row => String(row.id) === String(profileId));
      if (profile) Object.assign(profile, body);
      const updated = profile || body;
      return json(route, hasObjectAccept(route) ? updated : [updated]);
    }
    return json(route, []);
  });

  await page.route('**/rest/v1/audit_logs**', async route => {
    if (route.request().method() === 'GET') return json(route, filterRows(auditLogs, route.request().url()));
    return json(route, []);
  });

  await page.route('**/api/admin-delete-member', async route => {
    const body = route.request().postDataJSON();
    const memberId = String(body?.memberId || '');
    options.onMemberDelete?.(memberId);
    const index = profiles.findIndex(profile => String(profile.id) === memberId);
    if (index >= 0) profiles.splice(index, 1);
    return json(route, { ok: true, memberId });
  });

  await page.route('**/api/professional-application-notice', async route => {
    const body = route.request().postDataJSON();
    options.onApplicationNotice?.(body);
    return json(route, { ok: true, channel: 'line', status: 'approved' });
  });

  await page.route('**/api/professional-application-admin-notice', async route => {
    const body = route.request().postDataJSON();
    options.onApplicationAdminNotice?.(body);
    return json(route, { ok: true, sent: true });
  });

  await page.route('**/rest/v1/professional_applications**', async route => {
    if (route.request().method() === 'GET') return json(route, filterRows(applications, route.request().url()));
    if (route.request().method() === 'POST') {
      return json(route, [{ id: '22222222-2222-4222-8222-222222222222', status: 'pending' }], 201);
    }
    if (route.request().method() === 'PATCH') {
      const body = route.request().postDataJSON();
      options.onApplicationUpdate?.(body, route.request().url());
      const id = queryValue(route.request().url(), 'id').replace(/^eq\./, '');
      const application = applications.find(row => String(row.id) === id);
      if (application) {
        Object.assign(application, body);
        if (body.status === 'approved' && application.user_id) {
          const profile = profiles.find(row => String(row.id) === String(application.user_id));
          if (profile) {
            if (application.invoice_company_name) profile.default_invoice_company_name = application.invoice_company_name;
            if (application.invoice_tax_id) profile.default_invoice_tax_id = application.invoice_tax_id;
          }
        }
      }
      return json(route, [body]);
    }
    return json(route, []);
  });

  if (options.paymentMode !== 'live') {
    await page.route('**/api/sinopac/create-payment', async route => {
      const request = route.request().postDataJSON();
      options.onPaymentRequest?.(request);
      if (options.paymentResponseDelayMs) {
        await new Promise(resolve => setTimeout(resolve, options.paymentResponseDelayMs));
      }
      if (!request.paymentToken) {
        return json(route, { ok: false, error: 'paymentToken is required' }, 401);
      }
      if (options.paymentError) return json(route, { ok: false, error: options.paymentError }, 502);
      const payToken = `PAYTOKEN${Date.now()}`;
      return json(route, {
        ok: true,
        recoveryStored: true,
        guestLookupCode: authUser ? '' : 'ABCDE-12345',
        orderEmailSent: !authUser,
        order: {
          id: request.orderNo,
          status: request.payType === 'A' ? 'awaiting_confirm' : 'unpaid',
          total: request.amount,
          payment_due_at: '2026-08-19T15:59:00.000Z',
        },
        request: {
          PayType: request.payType,
          ATMParam: request.payType === 'A'
            ? { ExpireDate: '20260819', ExpireTime: '2359' }
            : undefined,
        },
        response: {
          Status: 'S',
          Description: '付款單建立成功',
          TSNo: `E2E${Date.now()}`,
          PayToken: request.payType === 'C' ? undefined : payToken,
          CardParam: request.payType === 'C'
            ? { PayToken: payToken, CardPayURL: 'https://sandbox.sinopac.test/pay' }
            : undefined,
          MobileParam: request.payType === 'M'
            ? { PayToken: payToken, MobilePayURL: 'https://sandbox.sinopac.test/mobile-pay' }
            : undefined,
          ATMParam: request.payType === 'A'
            ? { AtmPayNo: '8071234567890123' }
            : undefined,
          Echo: request,
        },
      });
    });
    await page.route('**/api/sinopac/query-payment', async route => {
      if (options.paymentQueryError) {
        return json(route, { ok:false, code:'PAYMENT_QUERY_FAILED', error:options.paymentQueryError }, 503);
      }
      const status = options.paymentQueryStatus || 'paid';
      const payStatus = status === 'paid' ? '1C400' : status === 'pending' || status === 'expired' || status === 'cancelled' ? '1C200' : '1C250';
      const orderStatus = status === 'paid' ? 'paid' : status === 'cancelled' || status === 'expired' ? 'cancelled' : 'unpaid';
      return json(route, {
        ok: true,
        paymentState: status,
        order: {
          id: route.request().postDataJSON()?.orderNo,
          status: orderStatus,
          total: 3702,
          payment_due_at: status === 'expired' ? '2020-01-01T00:00:00.000Z' : '2026-08-19T15:59:00.000Z',
        },
        response: {
          Status: 'S',
          OrderList: [{ OrderNo: route.request().postDataJSON()?.orderNo, PayStatus: payStatus }],
        },
      });
    });
    await page.route('https://pay.ecladotaiwan.com/api/sinopac/retry-payment', async route => {
      const request = route.request().postDataJSON();
      options.onPaymentRetryRequest?.({
        authorization:route.request().headers().authorization || '',
        body:request,
      });
      return json(route, {
        ok: true,
        order: orders.find(order => order.id === request.orderNo) || { id: request.orderNo, status: 'unpaid', total: 3980 },
        response: {
          Status: 'S',
          Description: '重新付款單建立成功',
          CardParam: { CardPayURL: 'https://sandbox.sinopac.test/retry-pay' },
        },
        paymentLink: 'https://sandbox.sinopac.test/retry-pay',
        resultAccessToken: 'retry-result-access-token',
        attemptNo: 2,
      });
    });
    await page.route('https://pay.ecladotaiwan.com/api/orders/member-payment-summaries', async route => {
      const authorization = route.request().headers().authorization || '';
      options.onPaymentSummaryRequest?.(authorization);
      if (!authorization) return json(route, { ok:false, error:'請先登入會員' }, 401);
      const summaries = orders
        .filter(order => order.user_id)
        .map(order => {
          const paymentState = options.paymentQueryStatus
            || (['paid', 'preparing', 'ready_for_pickup', 'picked_up', 'shipped', 'delivered'].includes(String(order.status))
              ? 'paid'
              : order.status === 'cancelled' ? 'cancelled' : 'pending');
          return {
            order_id:order.id,
            payment_method:order.payment_method || 'atm',
            payment_state:paymentState,
            payment_due_at:order.payment_due_at || '2099-01-01T00:00:00.000Z',
            can_retry:(paymentState === 'failed')
              && order.status === 'unpaid'
              && ['card', 'apple', 'google'].includes(String(order.payment_method || '').toLowerCase()),
          };
        });
      return json(route, { ok:true, summaries });
    });
    await page.route('https://pay.ecladotaiwan.com/api/orders/payment-instructions', async route => {
      if (options.paymentInstructionError) {
        return json(route, { ok: false, error: options.paymentInstructionError }, 400);
      }
      const orderNo = String(route.request().postDataJSON()?.orderNo || '');
      options.onPaymentInstructionRequest?.({
        authorization: route.request().headers().authorization || '',
        orderNo,
      });
      const order = orders.find(candidate => String(candidate.id) === orderNo);
      if (!order) return json(route, { ok: false, error: 'Payment instruction not found' }, 404);
      return json(route, {
        ok: true,
        paymentState: options.paymentQueryStatus || 'pending',
        order,
        instruction: {
          order_id: orderNo,
          payment_method: order.payment_method || 'atm',
          payment_state: options.paymentQueryStatus || 'pending',
          provider_transaction_no: 'MEMBER-E2E-TSNO',
          provider_status: 'S',
          provider_description: '付款單建立成功',
          atm_bank_code: order.payment_method === 'atm' ? '807' : null,
          atm_account: order.payment_method === 'atm' ? '8079988776655443' : null,
          payment_url: order.payment_method === 'atm' ? null : 'https://sandbox.sinopac.test/member-pay',
          payment_due_at: order.payment_due_at || '2099-01-01T00:00:00.000Z',
        },
      });
    });
    await page.route('https://pay.ecladotaiwan.com/api/orders/guest-lookup', async route => {
      const request = route.request().postDataJSON() || {};
      options.onGuestLookupRequest?.({
        lookupCode: String(request.lookupCode || ''),
        phone: String(request.phone || ''),
      });
      if (options.guestLookupError) {
        return json(route, { ok: false, error: options.guestLookupError }, 400);
      }
      const compactCode = String(request.lookupCode || '').toUpperCase().replace(/[^0-9A-F]/g, '');
      const normalizedPhone = String(request.phone || '').replace(/\D/g, '');
      const order = orders.find(candidate => (
        String(candidate.public_lookup_code || '').replace(/[^0-9A-F]/gi, '').toUpperCase() === compactCode
        && String(candidate.phone || '').replace(/\D/g, '') === normalizedPhone
        && !candidate.user_id
      ));
      if (!order) return json(route, { ok: false, error: '查詢資料不正確，請確認查詢碼與手機號碼。' }, 400);
      const paymentState = options.paymentQueryStatus
        || (['paid', 'preparing', 'ready_for_pickup', 'picked_up', 'shipped', 'delivered'].includes(String(order.status)) ? 'paid'
          : order.status === 'cancelled' ? 'cancelled' : 'pending');
      const pending = paymentState === 'pending';
      return json(route, {
        ok: true,
        paymentState,
        order,
        guestAccessToken: 'guest-access-token-e2e',
        instruction: {
          order_id: order.id,
          payment_method: order.payment_method || 'atm',
          payment_state: paymentState,
          provider_transaction_no: 'GUEST-E2E-TSNO',
          provider_status: 'S',
          provider_description: '付款單建立成功',
          atm_bank_code: pending && order.payment_method === 'atm' ? '807' : null,
          atm_account: pending && order.payment_method === 'atm' ? '8071122334455667' : null,
          payment_url: pending && order.payment_method !== 'atm' ? 'https://sandbox.sinopac.test/guest-pay' : null,
          payment_due_at: order.payment_due_at || '2099-01-01T00:00:00.000Z',
        },
      });
    });
    await page.route('https://pay.ecladotaiwan.com/api/orders/guest-details', async route => {
      const request = route.request().postDataJSON() || {};
      const orderNo = String(request.orderNo || '');
      const guestAccessToken = String(request.guestAccessToken || '');
      options.onGuestDetailsRequest?.({ orderNo, guestAccessToken });
      if (options.guestLookupError || guestAccessToken !== 'guest-access-token-e2e') {
        return json(route, { ok: false, error: '訪客訂單查詢授權已過期，請重新輸入查詢碼與手機號碼。' }, 401);
      }
      const order = orders.find(candidate => String(candidate.id) === orderNo && !candidate.user_id);
      if (!order) return json(route, { ok: false, error: '訪客訂單查詢授權已過期，請重新輸入查詢碼與手機號碼。' }, 401);
      const paymentState = options.paymentQueryStatus
        || (['paid', 'preparing', 'ready_for_pickup', 'picked_up', 'shipped', 'delivered'].includes(String(order.status)) ? 'paid'
          : order.status === 'cancelled' ? 'cancelled' : 'pending');
      const pending = paymentState === 'pending';
      return json(route, {
        ok: true,
        paymentState,
        order,
        guestAccessToken,
        instruction: {
          order_id: order.id,
          payment_method: order.payment_method || 'atm',
          payment_state: paymentState,
          provider_status: 'S',
          provider_description: '付款單建立成功',
          atm_bank_code: pending && order.payment_method === 'atm' ? '807' : null,
          atm_account: pending && order.payment_method === 'atm' ? '8071122334455667' : null,
          payment_url: pending && order.payment_method !== 'atm' ? 'https://sandbox.sinopac.test/guest-pay' : null,
          payment_due_at: order.payment_due_at || '2099-01-01T00:00:00.000Z',
        },
      });
    });
  }

  await page.route('**/api/line-push', async route => {
    options.onLinePush?.(route.request().postDataJSON());
    if (options.linePushError) return json(route, { error: options.linePushError }, 500);
    return json(route, { ok: true });
  });

  await page.route('**/api/order-email', async route => {
    options.onOrderEmail?.(route.request().postDataJSON());
    return json(route, { status: 'sent', id: 'email_mock' });
  });
}
