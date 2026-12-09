import { supabase } from './supabase.js';

export function getMyDistributorContract() {
  return supabase.rpc('get_my_distributor_contract');
}

export function getAdminDistributorContract(memberId) {
  return supabase.rpc('get_admin_distributor_contract', { p_member_id: memberId });
}

export function saveAdminDistributorPlan(membershipId, plan) {
  return supabase.rpc('save_admin_distributor_plan', { p_membership_id: membershipId, p_plan: plan });
}
