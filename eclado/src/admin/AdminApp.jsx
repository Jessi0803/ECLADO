import React, { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { supabase } from '../services/supabase.js';
import { PRODUCT_DESCRIPTION_IMAGE_BUCKET, withProductDescriptionImage, withProductImagePublicUrl } from '../services/catalogData.js';
import { normalizeMember, normalizeOrder, normalizeProduct } from './domain/mappers.js';
import { normalizeProfessionalSales } from '../domain/professionalSales.js';
import { optimizeProductImageFile, readImageDimensions } from '../utils/imageOptimization.js';
import { createHistoricalOrder } from '../services/historicalOrders.js';
import { fetchSidebarFavorites, saveSidebarFavorites } from '../services/adminPreferences.js';
import { fetchAdminDashboard } from '../services/adminDashboard.js';
import { fetchMemberValidOrderCounts } from '../services/adminOrders.js';
import {
  saveProfessionalSalesAdjustment,
  setProfessionalMembershipStart,
  updateMemberRoleWithMembership,
} from '../services/professionalSales.js';
const RewardManagementPage = lazy(() => import('./pages/RewardManagementPage.jsx'));
import Sidebar from './components/Sidebar.jsx';
const AIReorder = lazy(() => import('./pages/AIReorderPage.jsx'));
const Analytics = lazy(() => import('./pages/AnalyticsPage.jsx'));
const AuditLogsPage = lazy(() => import('./pages/AuditLogsPage.jsx'));
const Catalog = lazy(() => import('./pages/CatalogPage.jsx'));
const BackordersPage = lazy(() => import('./pages/BackordersPage.jsx'));
const InventoryReceiptsPage = lazy(() => import('./pages/InventoryReceiptsPage.jsx'));
const InventoryCountsPage = lazy(() => import('./pages/InventoryCountsPage.jsx'));
import Dashboard from './pages/DashboardPage.jsx';
const AdminCoursesPage = lazy(() => import('./pages/CoursesPage.jsx'));
const Members = lazy(() => import('./pages/MembersPage.jsx'));
const Orders = lazy(() => import('./pages/OrdersPage.jsx'));
const AssistedOrderDialog = lazy(() => import('./components/AssistedOrderDialog.jsx'));
const ProcurementPage = lazy(() => import('./pages/ProcurementPage.jsx'));
const Promotions = lazy(() => import('./pages/PromotionsPage.jsx'));
const ProfessionalRenewalsPage = lazy(() => import('./pages/ProfessionalRenewalsPage.jsx'));
const MemberPricingPage = lazy(() => import('./pages/MemberPricingPage.jsx'));
import {
  BACKOFFICE_PERMISSIONS,
  canAccessBackofficePage,
  getDefaultBackofficePage,
  hasBackofficePermission,
} from './domain/access.js';

export default function AdminApp({ adminEmail, adminUserId, backofficeAccess, onSignOut }) {
  const defaultPage = getDefaultBackofficePage(backofficeAccess);
  const [page, setPage] = useState(defaultPage);
  const mainRef = useRef(null);
  const [ordersDefaultFilter, setOrdersDefaultFilter] = useState('all');
  const [membersDefaultFilter, setMembersDefaultFilter] = useState('all');
  // 訂單 ↔ 會員互相跳轉：記住來源，讓詳情面板顯示返回列。
  const [crossLink, setCrossLink] = useState(null);
  const [purchaseReceipt, setPurchaseReceipt] = useState(null);
  const [products, setProducts] = useState([]);
  const [memberPricing, setMemberPricing] = useState(null);
  const [audienceScope, setAudienceScope] = useState(null);
  const [members, setMembers] = useState([]);
  const [memberNotes, setMemberNotes] = useState({});
  // null = 尚未載入或資料表不存在（此時不顯示「常用」功能）
  const [sidebarFavorites, setSidebarFavorites] = useState(null);

  useEffect(() => {
    if (!adminUserId) return undefined;
    let cancelled = false;
    fetchSidebarFavorites(adminUserId).then(({ data, error }) => {
      if (cancelled) return;
      if (error) {
        console.error('sidebar favorites fetch failed', error);
        return;
      }
      setSidebarFavorites(Array.isArray(data?.sidebar_favorites) ? data.sidebar_favorites : []);
    });
    return () => { cancelled = true; };
  }, [adminUserId]);

  async function toggleSidebarFavorite(pageId) {
    if (!sidebarFavorites) return;
    const previous = sidebarFavorites;
    const next = previous.includes(pageId) ? previous.filter(id => id !== pageId) : [...previous, pageId];
    setSidebarFavorites(next);
    const { error } = await saveSidebarFavorites(adminUserId, next);
    if (error) {
      console.error('sidebar favorites save failed', error);
      setSidebarFavorites(previous);
    }
  }
  const [orders, setOrders] = useState([]);
  const [orderRefreshVersion, setOrderRefreshVersion] = useState(0);
  const [applications, setApplications] = useState([]);
  const [applicationsLoading, setApplicationsLoading] = useState(true);
  const [applicationsError, setApplicationsError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [dashboard, setDashboard] = useState(null);
  const [dashboardLoading, setDashboardLoading] = useState(true);
  const [dashboardError, setDashboardError] = useState('');
  const dashboardRequest = useRef(0);

  async function fetchDashboard() {
    const request = ++dashboardRequest.current;
    setDashboardLoading(true);
    setDashboardError('');
    try {
      const data = await fetchAdminDashboard();
      if (request === dashboardRequest.current) setDashboard(data);
    } catch (error) {
      if (request === dashboardRequest.current) setDashboardError('無法載入儀表板，請稍後重試。');
      console.error('dashboard fetch failed', error);
    } finally {
      if (request === dashboardRequest.current) setDashboardLoading(false);
    }
  }

  const hasPermission = permission => hasBackofficePermission(backofficeAccess, permission);
  const canReadOrders = hasPermission(BACKOFFICE_PERMISSIONS.ORDERS_READ);
  const canWriteOrders = hasPermission(BACKOFFICE_PERMISSIONS.ORDERS_WRITE);
  const canReadMembers = hasPermission(BACKOFFICE_PERMISSIONS.MEMBERS_READ);
  const canWriteMembers = hasPermission(BACKOFFICE_PERMISSIONS.MEMBERS_WRITE);
  const canReadCatalog = hasPermission(BACKOFFICE_PERMISSIONS.CATALOG_READ);
  const canManageProcurementCost = hasPermission(BACKOFFICE_PERMISSIONS.PROCUREMENT_MANAGE);
  const canManageShoppingCredit = hasPermission(BACKOFFICE_PERMISSIONS.SHOPPING_CREDIT_MANAGE);
  const canManageInstructorStudents = hasPermission(BACKOFFICE_PERMISSIONS.INSTRUCTOR_STUDENTS_MANAGE);
  const isMemberPage = page === 'members' || page === 'applications';
  const [assistedOrderOpen,setAssistedOrderOpen] = useState(false);
  const [assistedInitialMember,setAssistedInitialMember] = useState(null);
  const canCreateAssistedOrder = canWriteOrders && canReadMembers && canReadCatalog;
  async function openAssistedOrder(member=null) {
    if (page === 'orders') await fetchAll({ includeOrders: false });
    setAssistedInitialMember(member); setAssistedOrderOpen(true);
  }

  async function refreshCurrentData() {
    if (page === 'orders') setOrderRefreshVersion(version => version + 1);
    else if (page === 'dashboard') await fetchDashboard();
    else await fetchAll();
  }

  async function sendApplicationNotice(id) {
    try {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token;
      if (!token) return { ok: false, message: '審核已完成，但管理員登入狀態失效，通知尚未發送。' };

      const response = await fetch('/api/professional-application-notice', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ applicationId: id }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result?.ok === false) {
        return { ok: false, message: `審核已完成，但通知發送失敗：${result?.error || `HTTP ${response.status}`}` };
      }
      return {
        ok: true,
        message: result.channel === 'line' ? '審核結果已透過 LINE 通知。' : '審核結果已透過 Email 通知。',
      };
    } catch (error) {
      return { ok: false, message: `審核已完成，但通知發送失敗：${error.message || '網路錯誤'}` };
    }
  }

  // 從 Supabase 載入訂單 + 會員 + 商品庫存
  async function updateApplicationStatus(id, status) {
    const { error } = await supabase.from('professional_applications').update({ status }).eq('id', id);
    if (error) {
      console.error('update application failed', error);
      return { ok: false, updated: false, message: `審核狀態更新失敗：${error.message || '請稍後再試'}` };
    }
    const app = applications.find(a => a.id === id);
    if (app?.user_id) {
      let profileResult;
      if (status === 'approved') {
        profileResult = await updateMemberRoleWithMembership(app.user_id, 'pro');
      } else if (status === 'rejected') {
        profileResult = await updateMemberRoleWithMembership(app.user_id, 'consumer');
      } else if (status === 'pending') {
        profileResult = await updateMemberRoleWithMembership(app.user_id, 'pending');
      }
      if (profileResult?.error) {
        console.error('update profile role failed', profileResult.error);
        return { ok: false, updated: false, message: `申請狀態已更新，但會員類型更新失敗：${profileResult.error.message || '請稍後再試'}` };
      }
    }
    setApplications(prev => prev.map(a => a.id === id ? { ...a, status } : a));
    const notice = ['approved', 'rejected'].includes(status)
      ? await sendApplicationNotice(id)
      : { ok: true, message: '申請狀態已更新。' };
    await fetchAll();
    return { ...notice, updated: true };
  }

  async function fetchAll({ includeOrders = true } = {}) {
    setApplicationsLoading(canReadMembers);
    try {
      const emptyResult = () => Promise.resolve({ data: [], error: null });
      const [ordersRes, profilesRes, catalogRes, applicationsRes, paymentMethodsRes, paymentDetailsRes, inventoryAllocationsRes, professionalSalesRes, memberNotesRes, shippingGroupsRes, orderNotesRes, validOrderCounts] = await Promise.all([
        canReadOrders && includeOrders ? supabase.from('orders').select('*').order('created_at', { ascending: false }) : emptyResult(),
        canReadMembers ? supabase.from('profiles').select('*').order('created_at', { ascending: false }) : emptyResult(),
        canReadCatalog ? supabase.rpc('get_admin_catalog') : Promise.resolve({ data: { products: [], variants: [], images: [] }, error: null }),
        canReadMembers ? supabase.from('professional_applications').select('*, professional_application_certificates(*)').order('created_at', { ascending: false }) : emptyResult(),
        canReadOrders && includeOrders ? supabase.rpc('get_admin_order_payment_methods') : emptyResult(),
        canReadOrders && includeOrders ? supabase.rpc('get_admin_order_payment_details') : emptyResult(),
        canReadOrders && includeOrders ? supabase.rpc('get_admin_inventory_allocations') : emptyResult(),
        canReadMembers ? supabase.rpc('get_admin_professional_sales') : emptyResult(),
        (canReadMembers || canReadOrders) ? supabase.rpc('get_admin_member_notes') : emptyResult(),
        canReadOrders && includeOrders ? supabase.rpc('get_admin_shipping_groups') : emptyResult(),
        canReadOrders && includeOrders ? supabase.rpc('get_admin_order_notes') : emptyResult(),
        isMemberPage && canReadMembers && canReadOrders && includeOrders
          ? fetchMemberValidOrderCounts().catch(error => {
            console.error('member valid order counts fetch failed', error);
            return null;
          })
          : null,
      ]);
      if (ordersRes.error) throw ordersRes.error;
      if (profilesRes.error) throw profilesRes.error;

      const paymentMethodByOrder = new Map(
        (paymentMethodsRes.data || []).map(row => [String(row.order_id), row.payment_method]),
      );
      const paymentDetailsByOrder = (paymentDetailsRes.error ? [] : (paymentDetailsRes.data || []))
        .reduce((map, row) => {
          const orderId = String(row.order_id);
          if (!map.has(orderId)) map.set(orderId, []);
          map.get(orderId).push(row);
          return map;
        }, new Map());
      const inventoryAllocationsByOrder = (inventoryAllocationsRes.error ? [] : (inventoryAllocationsRes.data || []))
        .reduce((map, allocation) => {
          const orderId = String(allocation.order_id);
          if (!map.has(orderId)) map.set(orderId, []);
          map.get(orderId).push(allocation);
          return map;
        }, new Map());
      const shippingGroupByOrder = new Map(
        (shippingGroupsRes.error ? [] : (shippingGroupsRes.data || []))
          .map(row => [String(row.order_id), row.shipping_group]),
      );
      if (shippingGroupsRes.error) console.error('shipping groups fetch failed', shippingGroupsRes.error);
      const orderNoteByOrder = new Map(
        (orderNotesRes.error ? [] : (orderNotesRes.data || []))
          .map(row => [String(row.order_id), row.note || '']),
      );
      if (orderNotesRes.error) console.error('order admin notes fetch failed', orderNotesRes.error);
      const realOrders = includeOrders ? (ordersRes.data || []).map(row => normalizeOrder({
        ...row,
        admin_note: orderNoteByOrder.get(String(row.id)) || '',
        inventory_allocations: inventoryAllocationsByOrder.get(String(row.id)) || [],
        shipping_group: shippingGroupByOrder.get(String(row.id)) || null,
        ...(() => {
          const attempts = (paymentDetailsByOrder.get(String(row.id)) || [])
            .sort((a, b) => Number(a.attempt_no || 0) - Number(b.attempt_no || 0));
          const latest = attempts[attempts.length - 1] || {};
          return {
            payment_method: latest.payment_method || paymentMethodByOrder.get(String(row.id)) || '',
            payment_state: latest.payment_state || '',
            payment_attempt_count: attempts.length,
            payment_attempts: attempts,
            payment_updated_at: latest.updated_at || latest.created_at || null,
            provider_status: latest.provider_status || '',
            provider_description: latest.provider_description || '',
          };
        })(),
      })) : orders;
      if (includeOrders) setOrders(realOrders);
      if (memberNotesRes.error) console.error('member notes fetch failed', memberNotesRes.error);
      setMemberNotes(Object.fromEntries((memberNotesRes.error ? [] : (memberNotesRes.data || [])).map(row => [
        String(row.user_id),
        { note: row.note || '', updatedByEmail: row.updated_by_email || '', updatedAt: row.updated_at || '' },
      ])));

      const professionalSalesByMember = new Map(
        (professionalSalesRes.error ? [] : (professionalSalesRes.data || []))
          .map(payload => [String(payload.member_id), normalizeProfessionalSales(payload)]),
      );
      if (professionalSalesRes.error) console.error('professional sales fetch failed', professionalSalesRes.error);
      const realMembers = (profilesRes.data || []).map(p => ({
        ...normalizeMember(p, realOrders, professionalSalesByMember.get(String(p.id)) || null),
        validOrderCount: validOrderCounts ? (validOrderCounts.get(p.id) ?? 0) : null,
      }));
      const apps = applicationsRes.error ? [] : (applicationsRes.data || []);

      // 沒對到 profile 的 pending 申請（user_id null 或 user_id 對不到任何 profile）
      // 包成虛擬會員加入列表，讓後台「待審核申請」tab 看得到
      const profileIds = new Set(realMembers.map(m => m.id));
      const orphanMembers = apps
        .filter(a => a.status === 'pending' && (!a.user_id || !profileIds.has(a.user_id)))
        .map(a => ({
          id: `app:${a.id}`,
          name: a.contact_name || '未登入申請',
          email: a.user_email || '',
          phone: a.phone || '',
          type: 'pending',
          cert: a.certificate || '',
          joined: a.created_at ? a.created_at.slice(0, 10) : '',
          orders: 0,
          validOrderCount: 0,
          total: 0,
        }));
      const allMembers = [...realMembers, ...orphanMembers];
      setMembers(allMembers);

      const catalog = catalogRes.data || {};
      setMemberPricing(catalog.member_pricing_version === 1 ? catalog.pricing_defaults : null);
      setAudienceScope(catalog.member_audience_supported === true ? 'all' : catalog.event_audience_supported === true ? 'event' : null);
      const productsRes = { data: catalog.products || [], error: catalogRes.error };
      const variantsRes = { data: catalog.variants || [], error: catalogRes.error };
      const imagesRes = { data: catalog.images || [], error: catalogRes.error };
      if (!catalogRes.error) {
        const variantsByProduct = (variantsRes.data || []).reduce((map, variant) => {
          const productId = Number(variant.product_id);
          if (!map.has(productId)) map.set(productId, []);
          map.get(productId).push(variant);
          return map;
        }, new Map());
        const imagesByProduct = (imagesRes.data || []).reduce((map, image) => {
          const productId = Number(image.product_id);
          if (!map.has(productId)) map.set(productId, []);
          map.get(productId).push(withProductImagePublicUrl(image));
          return map;
        }, new Map());
        setProducts((productsRes.data || []).map(row => (
          normalizeProduct(
            withProductDescriptionImage(row),
            variantsByProduct.get(Number(row.id)) || [],
            imagesByProduct.get(Number(row.id)) || [],
          )
        )));
      }
      if (productsRes.error) {
        setProducts([]);
        setLoadError('無法載入商品庫存：' + (productsRes.error.message || '請確認 Supabase products 資料表與權限設定'));
      } else {
        setLoadError('');
      }
      if (canReadMembers && applicationsRes.error) {
        console.error('applications fetch failed', applicationsRes.error);
        setApplications([]);
        setApplicationsError('無法載入專業申請：' + (applicationsRes.error.message || '請確認已建立 professional_applications 資料表'));
      } else {
        setApplications(apps);
        setApplicationsError('');
      }

    } catch (err) {
      console.error('fetch failed', err);
      setOrders([]);
      setMembers([]);
      setProducts([]);
      setApplications([]);
      setLoadError('無法連接 Supabase（' + (err.message || '') + '），請確認連線後重新整理。');
      setApplicationsError('無法載入專業申請資料');
    } finally {
      setApplicationsLoading(false);
    }
  }

  const isDashboard = page === 'dashboard';
  const dataMode = isDashboard ? 'dashboard' : ['analytics', 'courses', 'orders'].includes(page) ? page : isMemberPage ? 'members' : 'full';
  useEffect(() => {
    // Analytics owns its aggregate query; do not load raw orders or member data.
    if (dataMode === 'analytics' || dataMode === 'courses') return;
    // Keep full order/member/catalog payloads off the dashboard startup path.
    const refresh = isDashboard ? fetchDashboard : dataMode === 'orders'
      ? () => setOrderRefreshVersion(version => version + 1) : fetchAll;
    if (dataMode !== 'orders') refresh();
    let channel = supabase.channel('admin-realtime');
    if (canReadOrders) {
      channel = channel.on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, () => refresh());
    }
    if (canReadMembers) {
      channel = channel
        .on('postgres_changes', { event: '*', schema: 'public', table: 'profiles' }, () => refresh())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'professional_applications' }, () => refresh())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'professional_memberships' }, () => refresh());
    }
    if (canReadCatalog) {
      channel = channel
        .on('postgres_changes', { event: '*', schema: 'public', table: 'membership_tiers' }, () => refresh())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'products' }, () => refresh())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'product_variants' }, () => refresh())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'product_images' }, () => refresh());
    }
    if ((isDashboard || dataMode === 'orders') && canReadOrders) {
      channel = channel
        .on('postgres_changes', { event: '*', schema: 'public', table: 'order_payment_attempts' }, () => refresh())
        .on('postgres_changes', { event: '*', schema: 'public', table: 'order_payment_instructions' }, () => refresh());
    }
    channel.subscribe();
    return () => { dashboardRequest.current += 1; supabase.removeChannel(channel); };
  }, [dataMode, backofficeAccess?.role, backofficeAccess?.permissions?.join('|')]);

  useEffect(() => {
    if (!canAccessBackofficePage(backofficeAccess, page)) {
      setPage(defaultPage);
    }
  }, [backofficeAccess, defaultPage, page]);

  useEffect(() => {
    if (mainRef.current) mainRef.current.scrollTop = 0;
    window.scrollTo({ top: 0, left: 0, behavior: 'auto' });
    if (page !== 'orders') setOrdersDefaultFilter('all');
  }, [page]);

  async function persistOrderPatch(id, patch, { expectedStatus } = {}) {
    const request = supabase.from('orders').update(patch).eq('id', id);
    if (expectedStatus) {
      const { data, error } = await request.eq('status', expectedStatus).select('id').maybeSingle();
      if (error) throw error;
      if (!data) throw new Error('訂單已變更或目前無法更新，請核對最新狀態。');
    } else {
      const { error } = await request;
      if (error) throw error;
    }
    const localPatch = {
      ...patch,
      ...('shipping_carrier' in patch ? { shippingCarrier: patch.shipping_carrier || '' } : {}),
      ...('shipped_at' in patch ? { shippedAt: patch.shipped_at || null } : {}),
      ...('shipment_notification_sent_at' in patch ? { shipmentNotificationSentAt: patch.shipment_notification_sent_at || null } : {}),
      ...('shipment_notification_channel' in patch ? { shipmentNotificationChannel: patch.shipment_notification_channel || '' } : {}),
      ...('shipment_notification_error' in patch ? { shipmentNotificationError: patch.shipment_notification_error || '' } : {}),
    };
    setOrders(prev => prev.map(order => order.id === id ? { ...order, ...localPatch } : order));
  }

  async function saveOrderInvoiceNumber(id, invoiceNumber) {
    const { data, error } = await supabase.rpc('save_order_invoice_number', {
      p_order_id: id,
      p_invoice_number: invoiceNumber,
    });
    if (error) throw error;
    const normalizedInvoiceNumber = data || '';
    setOrders(prev => prev.map(order => order.id === id
      ? { ...order, invoiceNumber: normalizedInvoiceNumber }
      : order));
    return normalizedInvoiceNumber;
  }

  async function deleteCancelledOrder(id) {
    const { data, error } = await supabase.rpc('delete_cancelled_order', {
      p_order_id: id,
    });
    if (error) throw error;
    setOrders(prev => prev.filter(order => order.id !== id));
    return data;
  }

  async function cancelHistoricalOrder(id) {
    const { data, error } = await supabase.rpc('cancel_historical_order', {
      p_order_id: id,
    });
    if (error) throw error;
    setOrders(prev => prev.map(order => order.id === id
      ? { ...order, status: 'cancelled' }
      : order));
    return data;
  }

  async function assignGuestOrderToMember(orderId, memberId) {
    const { data, error } = await supabase.rpc('assign_guest_order_to_member', {
      p_order_id: orderId,
      p_member_id: memberId,
    });
    if (error) {
      const message = error.message || '請稍後再試';
      if (/already assigned|another administrator|duplicate/i.test(message)) {
        return { ok: false, message: '此訂單已由其他管理員完成歸戶，請重新整理後確認。' };
      }
      if (/permission|not allowed|42501/i.test(message)) {
        return { ok: false, message: '目前帳號沒有訂單歸戶權限。' };
      }
      return { ok: false, message: `訂單歸戶失敗：${message}` };
    }
    await refreshCurrentData();
    return { ok: true, ...(data || {}), order_id: data?.order_id || orderId, member_id: data?.member_id || memberId };
  }

  async function createMemberHistoricalOrder(payload) {
    const { data, error } = await createHistoricalOrder(payload);
    if (error) {
      const message = error.message || '請稍後再試';
      if (/permission|access required|42501/i.test(message)) {
        return { ok: false, message: '目前帳號沒有補登歷史訂單的權限。' };
      }
      return { ok: false, message: `歷史訂單補登失敗：${message}` };
    }
    await fetchAll();
    return { ok: true, orderId: data?.id || '' };
  }

  async function saveProductWithVariants(product) {
    const audienceChanged = JSON.stringify(product.memberAllowedRoles?.slice().sort() ?? null)
      !== JSON.stringify(product.expectedMemberAllowedRoles?.slice().sort() ?? null);
    const audienceKey = audienceScope === 'all' ? 'member_allowed_roles'
      : audienceScope === 'event' && product.publicationStatus === 'event_only' ? 'event_allowed_roles' : null;
    const productPayload = {
      ...(product.id ? { id: product.id } : {}),
      ...(product.assetKey ? { asset_key: product.assetKey } : {}),
      name: product.name || '',
      name_zh: product.nameZh || '',
      subtitle: product.subtitle || null,
      category: product.category || '',
      series: product.series || null,
      min_stock: Math.max(0, Number(product.minStock) || 0),
      is_pro_only: !!product.isProOnly,
      ...(product.memberPricingReady ? Object.fromEntries(['instructor','distributor','staff'].map(role => [`${role}_price_multiplier`, product.pricingOverrides?.[role] ?? null])) : {}),
      ...(product.id && product.memberPricingReady ? { expected_pricing_overrides:product.expectedPricingOverrides } : {}),
      description: product.desc || '',
      skin_type: product.skinType || '',
      ingredients: product.ingredients || '',
      features: Array.isArray(product.features) ? product.features : [],
      source_folder_name: product.sourceFolderName || null,
      imported_from_drive: !!product.importedFromDrive,
      product_list_image_scale: product.listImageScale || null,
      publication_status: product.publicationStatus || (product.active === false ? 'archived' : 'active'),
      ...(audienceKey && audienceChanged ? {
        [audienceKey]: product.memberAllowedRoles,
        ...(product.id ? { [`expected_${audienceKey}`]: product.expectedMemberAllowedRoles } : {}),
      } : {}),
    };
    const variantsPayload = (product.variants || []).map((variant, index) => ({
      ...(/^[0-9]+$/.test(String(variant.id || '')) ? { id: String(variant.id) } : {}),
      sku: String(variant.sku || '').trim(),
      size: String(variant.size || '').trim(),
      price: Number(variant.price) || 0,
      pro_price: Number(variant.proPrice) || 0,
      stock: Math.max(0, Number(variant.stock) || 0),
      ...(variant.expectedStock != null ? { expected_stock: variant.expectedStock } : {}),
      ...(canManageProcurementCost && variant.unitWeightChanged
        ? { unit_weight_g: variant.unitWeightG === '' ? null : Number(variant.unitWeightG) } : {}),
      is_default: !!variant.isDefault,
      sort_order: index,
      active: variant.active !== false,
      is_custom_order: !!variant.isCustomOrder,
      gift_enabled: !!variant.giftEnabled,
      gift_stock: variant.giftEnabled ? Math.max(0, Number(variant.giftStock) || 0) : 0,
      gift_min_stock: variant.giftEnabled ? Math.max(0, Number(variant.giftMinStock) || 0) : 0,
      ...(canManageProcurementCost ? {
        procurement_unit_cost_usd: variant.procurementUnitCostUsd === '' || variant.procurementUnitCostUsd == null
          ? null
          : Number(variant.procurementUnitCostUsd),
      } : {}),
    }));

    const uploadedPaths = [];
    const preparedImages = [];
    const descriptionImages = [];
    const descriptionUploads = [];
    const descriptionFiles = product.descriptionImagesChanged ? product.descriptionImages : [];
    for (const [index, image] of (descriptionFiles || []).entries()) {
      const file = image.pendingFile;
      if (!file) {
        descriptionImages.push({ storage_path: image.storagePath, original_name: image.originalName, width: image.width, height: image.height });
        continue;
      }
      try {
        const dimensions = await readImageDimensions(file);
        const extension = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }[file.type];
        const path = `products/${product.assetKey}/${crypto.randomUUID()}.${extension}`;
        descriptionImages.push({ storage_path: path, original_name: file.name, ...dimensions });
        descriptionUploads.push({ index, path, file });
      } catch (error) {
        return `商品介紹圖片 ${index + 1} 無法讀取：${error.message || '請重新選擇圖片'}`;
      }
    }
    for (const [index, image] of (product.productImages || []).entries()) {
      if (!image.pendingFile) {
        preparedImages.push(image);
        continue;
      }
      let optimizedImage;
      try {
        optimizedImage = await optimizeProductImageFile(image.pendingFile);
      } catch (optimizationError) {
        if (uploadedPaths.length) {
          await supabase.storage.from('product-images').remove(uploadedPaths);
        }
        return `圖片 ${index + 1} 轉換失敗：${optimizationError.message || '請稍後再試'}`;
      }
      const extension = optimizedImage.file.type === 'image/jpeg' ? 'jpg' : 'webp';
      const storagePath = `products/${product.assetKey}/${crypto.randomUUID()}.${extension}`;
      const { error: uploadError } = await supabase.storage
        .from('product-images')
        .upload(storagePath, optimizedImage.file, {
          cacheControl: '31536000',
          contentType: optimizedImage.file.type,
          upsert: false,
        });
      if (uploadError) {
        if (uploadedPaths.length) {
          await supabase.storage.from('product-images').remove(uploadedPaths);
        }
        return `圖片 ${index + 1} 上傳失敗：${uploadError.message || '請稍後再試'}`;
      }
      uploadedPaths.push(storagePath);
      preparedImages.push({
        ...image,
        storagePath,
        originalName: image.pendingFile.name,
        mimeType: optimizedImage.file.type,
        fileSize: optimizedImage.file.size,
        width: optimizedImage.width,
        height: optimizedImage.height,
      });
    }

    const descriptionBucket = supabase.storage.from(PRODUCT_DESCRIPTION_IMAGE_BUCKET);
    const uploadedDescriptionPaths = [];
    for (const { index, path, file } of descriptionUploads) {
      const { error: uploadError } = await descriptionBucket.upload(path, file, {
        cacheControl: '0',
        contentType: file.type,
        upsert: false,
      });
      if (uploadError) {
        if (uploadedDescriptionPaths.length) await descriptionBucket.remove(uploadedDescriptionPaths);
        if (uploadedPaths.length) await supabase.storage.from('product-images').remove(uploadedPaths);
        return `商品介紹圖片 ${index + 1} 上傳失敗：${uploadError.message || '請稍後再試'}`;
      }
      uploadedDescriptionPaths.push(path);
    }

    const { data, error } = await supabase.rpc('save_product_with_variants', {
      p_product: product.descriptionImagesChanged
        ? { ...productPayload, description_image: descriptionImages.length ? descriptionImages : null }
        : productPayload,
      p_variants: variantsPayload,
    });
    if (error) {
      // A database error confirms rollback. A lost response may follow a commit.
      if (uploadedDescriptionPaths.length && /^[0-9A-Z]{5}$/.test(error.code || '')) {
        await descriptionBucket.remove(uploadedDescriptionPaths);
      }
      if (uploadedPaths.length) {
        await supabase.storage.from('product-images').remove(uploadedPaths);
      }
      console.error('save product with variants failed', error);
      if (error.code === '23505' && String(error.message || '').includes('products_slug_unique')) {
        return '儲存商品失敗：英文名稱產生的商品網址已存在，請調整英文名稱。';
      }
      return '儲存商品失敗：' + (error.message || '請稍後再試');
    }
    const imagesPayload = preparedImages.map((image, index) => ({
      ...(/^[0-9a-f-]{36}$/i.test(String(image.id || '')) ? { id: image.id } : {}),
      storage_path: image.storagePath,
      original_name: image.originalName || '',
      alt_text: image.altText || product.nameZh || '',
      sort_order: index,
      is_primary: !!image.isPrimary,
      active: image.active !== false,
      mime_type: image.mimeType || null,
      file_size: image.fileSize,
      width: image.width,
      height: image.height,
    }));
    const { error: imagesError } = await supabase.rpc('save_product_images', {
      p_product_id: Number(data?.product_id),
      p_images: imagesPayload,
    });
    if (imagesError) {
      if (uploadedPaths.length) {
        await supabase.storage.from('product-images').remove(uploadedPaths);
      }
      console.error('save product images failed', imagesError);
      return '商品已儲存，但圖片資料儲存失敗：' + (imagesError.message || '請稍後再試');
    }
    await fetchAll();
    return data?.product_id ? '' : '儲存商品失敗：後端回傳格式不完整';
  }

  async function archiveProduct(product) {
    const { error } = await supabase.rpc('set_product_publication_status', {
      p_product_id: Number(product.id),
      p_publication_status: 'archived',
    });
    if (error) {
      return '下架商品失敗：' + (error.message || '請稍後再試');
    }
    setProducts(prev => prev.map(p => p.id === product.id
      ? { ...p, publicationStatus: 'archived', active: false }
      : p));
    return '';
  }

  async function restoreProduct(product) {
    const { error } = await supabase.rpc('set_product_publication_status', {
      p_product_id: Number(product.id),
      p_publication_status: 'active',
    });
    if (error) {
      return '重新上架失敗：' + (error.message || '請稍後再試');
    }
    setProducts(prev => prev.map(p => p.id === product.id
      ? { ...p, publicationStatus: 'active', active: true }
      : p));
    return '';
  }

  // 角色與師資／經銷資格歷程由同一 RPC 原子化更新。
  async function changeMemberRole(memberId, role) {
    const { error } = await updateMemberRoleWithMembership(memberId, role);
    if (error) {
      console.error('update role with membership failed', error);
      return { ok: false, message: `會員類型更新失敗：${error.message || '請稍後再試'}` };
    }
    await fetchAll();
    return { ok: true, message: '會員類型與季度起算日已更新。' };
  }

  async function saveMemberNote(memberId, note) {
    const { error } = await supabase.rpc('save_member_admin_note', { p_user_id: memberId, p_note: note });
    if (error) {
      console.error('save member note failed', error);
      return { ok: false, message: `備註儲存失敗：${error.message || '請稍後再試'}` };
    }
    await fetchAll();
    return { ok: true };
  }

  function openMemberDetails(memberId, orderId) {
    if (!canReadMembers || !memberId) return;
    setCrossLink({ memberId, backOrderId: orderId });
    setMembersDefaultFilter('all');
    setPage('members');
  }

  function openOrderFromMember(orderId, memberId, memberName) {
    if (!canReadOrders || !orderId) return;
    setCrossLink({ orderId, backMemberId: memberId, backMemberName: memberName });
    setOrdersDefaultFilter('all');
    setPage('orders');
  }

  async function changeMembershipStart(membershipId, startedOn) {
    const { error } = await setProfessionalMembershipStart(membershipId, startedOn);
    if (error) {
      console.error('update membership start failed', error);
      const message = /overlaps/i.test(error.message || '') ? '起始日與其他資格期間重疊'
        : /orphan an offline sales adjustment/i.test(error.message || '') ? '此日期會讓既有線下補登失去對應季度，請先調整補登資料'
        : /future|empty/i.test(error.message || '') ? '起始日不可空白或晚於今天'
        : error.message || '請稍後再試';
      return { ok: false, message: `資格起始日更新失敗：${message}` };
    }
    await fetchAll();
    return { ok: true, message: '資格起始日已更新，季度已重新計算。' };
  }

  async function saveSalesAdjustment(membershipId, quarterStart, amount, note) {
    const { error } = await saveProfessionalSalesAdjustment(membershipId, quarterStart, amount, note);
    if (error) {
      console.error('save sales adjustment failed', error);
      return { ok: false, message: `線下採購補登失敗：${error.message || '請稍後再試'}` };
    }
    await fetchAll();
    return { ok: true, message: '線下採購已補登。' };
  }

  async function deleteMemberWithSync(member) {
    if (!member?.id) return '找不到會員 ID，無法刪除。';
    if (member.id === adminUserId) return '不可刪除目前登入中的管理員帳號。';
    try {
      const { data } = await supabase.auth.getSession();
      const token = data?.session?.access_token;
      if (!token) return '管理員登入狀態已失效，請重新登入後再試。';

      const response = await fetch('/api/admin-delete-member', {
        method: 'DELETE',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ memberId: member.id }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || result?.ok === false) {
        return '刪除會員失敗：' + (result?.error || '請稍後再試');
      }

      setMembers(prev => prev.filter(m => m.id !== member.id));
      await fetchAll();
      return '';
    } catch (error) {
      console.error('delete member failed', error);
      return '刪除會員失敗：' + (error.message || '請稍後再試');
    }
  }

  function renderPage() {
    const activeProducts = products.filter(product => product.active !== false);
    if (!canAccessBackofficePage(backofficeAccess, page)) {
      return canReadCatalog
        ? <Catalog products={products} audienceScope={audienceScope} onSaveProduct={saveProductWithVariants} onArchiveProduct={archiveProduct} onRestoreProduct={restoreProduct} canManageProcurementCost={canManageProcurementCost} />
        : null;
    }
    switch (page) {
      case 'courses': return <AdminCoursesPage canNotify={hasPermission(BACKOFFICE_PERMISSIONS.NOTIFICATIONS_SEND)} />;
      case 'dashboard': return <Dashboard summary={dashboard} loading={dashboardLoading} error={dashboardError} onRetry={fetchDashboard} adminEmail={adminEmail} onGoToPendingMembers={() => { setMembersDefaultFilter('app_pending'); setPage('members'); }} onGoToOrders={() => { setOrdersDefaultFilter('all'); setPage('orders'); }} onGoToAnalytics={canAccessBackofficePage(backofficeAccess, 'analytics') ? () => setPage('analytics') : undefined} onOpenMember={canReadOrders && canReadMembers ? openMemberDetails : undefined} key={adminUserId} />;
      case 'orders': return <Orders refreshVersion={orderRefreshVersion} persistOrderPatch={persistOrderPatch} onSaveInvoiceNumber={saveOrderInvoiceNumber} onDeleteCancelledOrder={deleteCancelledOrder} onCancelHistoricalOrder={cancelHistoricalOrder} canWriteOrders={canWriteOrders} onAssignGuestOrder={canWriteOrders && canWriteMembers && canReadMembers ? assignGuestOrderToMember : null} defaultFilter={ordersDefaultFilter} focusOrderId={crossLink?.orderId || ''} backToMember={crossLink?.backMemberId ? { id: crossLink.backMemberId, name: crossLink.backMemberName } : null} onOpenMember={canReadMembers ? openMemberDetails : null} onClearCrossLink={() => setCrossLink(null)} onCreateAssistedOrder={canCreateAssistedOrder ? ()=>openAssistedOrder() : null} canConfirmPayments={canWriteOrders && ['admin','super_admin'].includes(backofficeAccess?.role)} />;
      case 'reward_management':
      case 'withdrawals':
      case 'reward_notifications':
      case 'reward_reconciliation':
      case 'rewards': return <RewardManagementPage key={adminUserId} adminUserId={adminUserId} access={backofficeAccess} page={page} onChange={setPage} />;
      case 'audit': return <AuditLogsPage />;
      case 'settings': return <MemberPricingPage onSaved={fetchAll} canManageMemberPricing={hasPermission(BACKOFFICE_PERMISSIONS.MEMBER_PRICING_MANAGE)} canManageCvsSender={canWriteOrders && hasPermission(BACKOFFICE_PERMISSIONS.MEMBER_PRICING_MANAGE)} canManageInstructorStudents={canManageInstructorStudents} canManageNotifications={hasPermission(BACKOFFICE_PERMISSIONS.NOTIFICATIONS_SEND)} />;
      case 'catalog': return <Catalog products={products} memberPricing={memberPricing} audienceScope={audienceScope} onSaveProduct={saveProductWithVariants} onArchiveProduct={archiveProduct} onRestoreProduct={restoreProduct} canManageProcurementCost={canManageProcurementCost} />;
      case 'backorders': return <BackordersPage onInventoryChanged={fetchAll} />;
      case 'inventory_counts': return <InventoryCountsPage adminUserId={adminUserId} isSuperAdmin={backofficeAccess?.role === 'super_admin'} onInventoryChanged={fetchAll} />;
      // 舊路徑相容，避免有人記住 /admin#products 之類的
      case 'products':
      case 'inventory': return <Catalog products={products} memberPricing={memberPricing} audienceScope={audienceScope} onSaveProduct={saveProductWithVariants} onArchiveProduct={archiveProduct} onRestoreProduct={restoreProduct} canManageProcurementCost={canManageProcurementCost} />;
      case 'promotions': return <Promotions products={products} />;
      case 'procurement': return <ProcurementPage onOpenReceipt={receipt => { setPurchaseReceipt(receipt); setPage('inventory_receipts'); }} />;
      case 'inventory_receipts': return <InventoryReceiptsPage initialReceipt={purchaseReceipt}
        onInitialReceiptOpened={() => setPurchaseReceipt(null)} onInventoryChanged={fetchAll} />;
      case 'members': return <Members members={members} orders={orders} products={products} applications={applications} applicationsLoading={applicationsLoading} applicationsError={applicationsError} onChangeMemberRole={changeMemberRole} onChangeMembershipStart={canWriteMembers ? changeMembershipStart : null} onSaveSalesAdjustment={saveSalesAdjustment} onUpdateApplicationStatus={updateApplicationStatus} onSendApplicationNotice={sendApplicationNotice} onDeleteMember={canWriteMembers ? deleteMemberWithSync : null} currentAdminUserId={adminUserId} onAssignGuestOrder={assignGuestOrderToMember} onCreateHistoricalOrder={canWriteOrders ? createMemberHistoricalOrder : null} onCreateAssistedOrder={canCreateAssistedOrder ? openAssistedOrder : null} defaultFilter={membersDefaultFilter} memberNotes={memberNotes} onSaveMemberNote={canWriteMembers ? saveMemberNote : null} focusMemberId={crossLink?.memberId || ''} backToOrderId={crossLink?.backOrderId || ''} onOpenOrder={canReadOrders ? openOrderFromMember : null} onClearCrossLink={() => setCrossLink(null)} canManageShoppingCredit={canManageShoppingCredit} canManageInstructorStudents={canManageInstructorStudents} />;
      case 'renewals': return <ProfessionalRenewalsPage canWrite={canWriteMembers} />;
      case 'applications': return <Members members={members} orders={orders} products={products} applications={applications} applicationsLoading={applicationsLoading} applicationsError={applicationsError} onChangeMemberRole={changeMemberRole} onChangeMembershipStart={canWriteMembers ? changeMembershipStart : null} onSaveSalesAdjustment={saveSalesAdjustment} onUpdateApplicationStatus={updateApplicationStatus} onSendApplicationNotice={sendApplicationNotice} onDeleteMember={canWriteMembers ? deleteMemberWithSync : null} currentAdminUserId={adminUserId} onAssignGuestOrder={assignGuestOrderToMember} onCreateHistoricalOrder={canWriteOrders ? createMemberHistoricalOrder : null} defaultFilter="app_pending" canManageShoppingCredit={canManageShoppingCredit} canManageInstructorStudents={canManageInstructorStudents} />;
      case 'analytics': return <Analytics canApproveCosts={canManageProcurementCost} />;
      case 'ai': return <AIReorder products={activeProducts} orders={orders} />;
      default: return null;
    }
  }

  const [drawerOpen, setDrawerOpen] = useState(false);

  return (
    <div className="app-shell">
      {/* 手機頂部 bar */}
      <div className="mobile-topbar">
        <button onClick={() => setDrawerOpen(true)} style={{
          background: 'none', border: 'none', cursor: 'pointer', padding: 8,
          display: 'flex', flexDirection: 'column', gap: 4,
        }} aria-label="開啟選單">
          <span style={{ display: 'block', width: 22, height: 1.5, background: '#fff' }} />
          <span style={{ display: 'block', width: 16, height: 1.5, background: '#fff' }} />
          <span style={{ display: 'block', width: 22, height: 1.5, background: '#fff' }} />
        </button>
        <img src="/assets/images/ECLADO LOGO with CI_WHITE.png" alt="ECLADO Laboratory" style={{ width:80, height:'auto', display:'block' }} />
        <div style={{ width: 38 }} />
      </div>

      {/* 手機抽屜遮罩 */}
      {drawerOpen && <div className="mobile-overlay" onClick={() => setDrawerOpen(false)} />}

      <Sidebar page={page} setPage={setPage} open={drawerOpen} onClose={() => setDrawerOpen(false)} adminEmail={adminEmail} backofficeAccess={backofficeAccess} onSignOut={onSignOut} favorites={sidebarFavorites} onToggleFavorite={sidebarFavorites ? toggleSidebarFavorite : null} />
      <main ref={mainRef} className="app-main">
        {page !== 'courses' && loadError && (
          <div style={{ background: 'oklch(0.60 0.18 25 / 0.08)', border: '1px solid oklch(0.60 0.18 25 / 0.3)', padding: '10px 16px', marginBottom: 20, fontSize: 12, color: 'var(--red)' }}>
            ⚠ {loadError}
          </div>
        )}
        <Suspense fallback={<div className="admin-message" role="status" style={{ padding: 32, color: 'var(--mid)' }}>載入頁面中…</div>}>{renderPage()}</Suspense>
        {assistedOrderOpen&&canCreateAssistedOrder&&<Suspense fallback={<div className="admin-message" role="status">載入代客訂單中…</div>}><AssistedOrderDialog members={members} products={products} initialMember={assistedInitialMember} onClose={()=>setAssistedOrderOpen(false)} onCreated={refreshCurrentData}/></Suspense>}
      </main>
    </div>
  );
}
