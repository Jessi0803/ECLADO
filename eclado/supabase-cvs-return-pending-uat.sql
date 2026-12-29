-- TEST only. Apply after supabase-cvs-package-progress-uat.sql.
begin;

create or replace function public.get_admin_cvs_returns_pending(p_order_ids text[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_eclado_admin() or not public.has_backoffice_permission('orders.read') then
    raise exception '沒有訂單操作權限' using errcode='42501';
  end if;
  if p_order_ids is null or cardinality(p_order_ids)>50 then
    raise exception '訂單查詢範圍無效' using errcode='22023';
  end if;

  -- A provider return can mean arrival at the sender's store. This query
  -- only surfaces a work item and never confirms a merchandise return.
  return (select coalesce(jsonb_object_agg(pending.id,pending.cvs_box_count),'{}'::jsonb)
    from (
      select o.id,o.cvs_box_count
      from public.orders o
      join public.order_shipment_boxes b on b.order_id=o.id
      left join public.cvs_ecpay_label_test l on l.order_id=b.order_id and l.box=b.box_no
      where o.id=any(p_order_ids) and o.fulfillment_method='cvs_pickup'
        and o.cvs_store->>'provider'='ecpay' and o.status in ('paid','preparing','shipped','delivered')
        and o.cvs_box_count>0
      group by o.id,o.cvs_box_count
      having count(*)=o.cvs_box_count and count(*) filter (where l.progress='returned')=o.cvs_box_count
    ) pending);
end $$;

revoke all on function public.get_admin_cvs_returns_pending(text[]) from public,anon,authenticated,service_role;
grant execute on function public.get_admin_cvs_returns_pending(text[]) to authenticated;
notify pgrst,'reload schema';
commit;
