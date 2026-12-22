import { supabase } from './supabase.js';

export async function fetchAdminDashboard() {
  const { data, error } = await supabase.rpc('get_admin_dashboard');
  if (error) throw error;
  if (!data || !Array.isArray(data.monthlyRevenue) || data.monthlyRevenue.length !== 6
    || !Array.isArray(data.recentOrders) || data.recentOrders.length > 5
    || !Array.isArray(data.lowStock)
    || !Number.isFinite(data.paidOrderCount) || !Number.isFinite(data.pendingApplicationCount)) {
    throw new Error('Invalid dashboard response');
  }
  return data;
}

export async function fetchAdminBeauticianOrders({ period, bucket, page, signal }) {
  const { data, error } = await supabase.rpc('get_admin_beautician_orders', {
    p_period: period,
    p_bucket: bucket,
    p_page: page,
  }).abortSignal(signal);
  if (error) throw error;
  if (!data || (bucket === null
    ? !Array.isArray(data.groups) || data.groups.length !== 4 || !Array.isArray(data.months) || data.months.length !== 6
    : !Array.isArray(data.members) || !Number.isInteger(data.total) || !(data.pageSize > 0))) {
    throw new Error('Invalid beautician orders response');
  }
  return data;
}
