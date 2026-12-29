import { supabase } from './supabase.js';
import { normalizeMember, normalizeOrder } from '../admin/domain/mappers.js';
import { isHistoricalOrder, SALES_COUNTED_STATUSES } from '../domain/sales.js';
import { CVS_PICKUP_ENABLED } from '../config/runtime.js';

export const ADMIN_ORDER_PAGE_SIZE = 50;
const MEMBER_ORDER_COUNT_PAGE_SIZE = 250;

async function fetchCvsReturnsPending(orderIds, signal) {
  if (!orderIds.length) return {};
  let request = supabase.rpc('get_admin_cvs_returns_pending', { p_order_ids: orderIds });
  if (signal) request = request.abortSignal(signal);
  const result = await Promise.resolve(request).catch(() => null);
  return result?.error ? {} : result?.data ?? {};
}

export async function fetchMemberValidOrderCounts() {
  const counts = new Map();
  let cursor = null;
  while (true) {
    let query = supabase.from('orders')
      .select('id,user_id,status,order_source')
      .order('id')
      .limit(MEMBER_ORDER_COUNT_PAGE_SIZE);
    if (cursor !== null) query = query.gt('id', cursor);
    const { data, error } = await query;
    if (error) throw error;
    for (const order of data) {
      if (!order.user_id || !SALES_COUNTED_STATUSES.has(order.status) || isHistoricalOrder(order)) continue;
      counts.set(order.user_id, (counts.get(order.user_id) ?? 0) + 1);
    }
    if (data.length < MEMBER_ORDER_COUNT_PAGE_SIZE) return counts;
    const nextCursor = data.at(-1).id;
    if (nextCursor == null || nextCursor === cursor) throw new Error('Invalid member order count cursor');
    cursor = nextCursor;
  }
}

export async function fetchAdminOrdersPage({ page, status, inventory, search }, signal) {
  let request = supabase.rpc('get_admin_orders_page', {
    p_page: page, p_page_size: ADMIN_ORDER_PAGE_SIZE,
    p_status: status, p_inventory: inventory, p_search: search,
  });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request;
  if (error) throw error;
  if (!data || !Array.isArray(data.orders) || data.orders.length > ADMIN_ORDER_PAGE_SIZE
    || !Number.isInteger(data.page) || data.page < 1 || !Number.isFinite(data.total)
    || !data.statusCounts || !data.inventoryCounts) throw new Error('Invalid orders page response');
  const cvsIds = CVS_PICKUP_ENABLED ? data.orders
    .filter(order => order.fulfillment_method === 'cvs_pickup' && ['paid', 'preparing', 'shipped', 'delivered'].includes(order.status))
    .map(order => order.id) : [];
  const returnsPending = await fetchCvsReturnsPending(cvsIds, signal);
  return {
    ...data,
    orders: data.orders.map(row => ({
      ...normalizeOrder(row), memberNote: row.member_note || '', inventoryState: row.inventory_state ?? null,
      refundAttention: row.refund_attention ?? null,
      cvsReturnPendingCount: returnsPending[row.id] ?? 0,
    })),
  };
}

export async function fetchAdminOrderDetail(orderId, signal, { includeDiagnostics = true, includeStatusHistory = false } = {}) {
  let request = supabase.rpc('get_admin_order_detail', { p_order_id: orderId });
  let diagnostics = includeDiagnostics ? supabase.rpc('get_admin_order_payment_diagnostics', { p_order_id: orderId }) : null;
  let history = includeStatusHistory ? supabase.rpc('get_admin_order_status_history', { p_order_id: orderId }) : null;
  if (signal) request = request.abortSignal(signal);
  if (signal && diagnostics) diagnostics = diagnostics.abortSignal(signal);
  if (signal && history) history = history.abortSignal(signal);
  const [{ data, error }, diagnosticResult, historyResult] = await Promise.all([
    request, Promise.resolve(diagnostics).catch(() => null), Promise.resolve(history).catch(() => null),
  ]);
  if (error) throw error;
  if (!data?.order || data.order.id !== orderId || !Array.isArray(data.order.items)
    || !Array.isArray(data.order.payment_attempts)) throw new Error('Invalid order detail response');
  let cvsPackages;
  let cvsReturnPendingCount = 0;
  if (includeStatusHistory && CVS_PICKUP_ENABLED && data.order.fulfillment_method === 'cvs_pickup') {
    let progress = supabase.rpc('get_admin_cvs_package_progress', { p_order_id: orderId });
    if (signal) progress = progress.abortSignal(signal);
    const [result, returnsPending] = await Promise.all([
      Promise.resolve(progress).catch(() => null), fetchCvsReturnsPending([orderId], signal),
    ]);
    cvsPackages = !result?.error && Array.isArray(result?.data) ? result.data : null;
    cvsReturnPendingCount = returnsPending[orderId] ?? 0;
  }
  return {
    ...normalizeOrder(data.order), storedStatus: data.order.status,
    memberNote: data.memberNote || '', linkedMemberExists: data.linkedMemberExists === true,
    statusHistory: !historyResult?.error && Array.isArray(historyResult?.data) ? historyResult.data : null,
    cvsPackages,
    cvsReturnPendingCount,
    paymentDiagnostics: !diagnosticResult?.error && Array.isArray(diagnosticResult?.data) ? diagnosticResult.data.slice(0,30) : [],
    paymentDiagnosticsStatus: !diagnosticResult?.error && Array.isArray(diagnosticResult?.data) ? 'ready' : 'unavailable',
  };
}

// Used only when opening the guest assignment dialog, never for the list startup.
export async function fetchOrderAssignmentMembers() {
  const { data, error } = await supabase.from('profiles').select('id,name,email,phone,role,created_at');
  if (error) throw error;
  return (data || []).map(row => normalizeMember(row, []));
}
