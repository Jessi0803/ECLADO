-- TEST only. Apply after supabase-cvs-return-pending-uat.sql.
begin;
set local lock_timeout='5s';

-- A shipping label identifies a box. Only an accepted carrier event proves
-- that box has left the sender, including when an intermediate event was missed.
create or replace function public.cvs_require_ecpay_handoffs_test()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if old.fulfillment_method='cvs_pickup' and old.cvs_store->>'provider'='ecpay' then
    if (new.status in ('shipped','delivered','ready_for_pickup','picked_up') and new.status is distinct from old.status)
      or (new.shipped_at is not null and old.shipped_at is null) then
      if new.cvs_box_count is null or (select count(*) from public.order_shipment_boxes b
        join public.cvs_ecpay_label_test l on l.order_id=b.order_id and l.box=b.box_no
        where b.order_id=old.id and b.tracking is not null and l.handed_off_at is not null)<>new.cvs_box_count then
        raise exception '請等待所有箱子的綠界交寄回傳' using errcode='22023';
      end if;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.cvs_require_ecpay_handoffs_test() from public,anon,authenticated,service_role;
drop trigger if exists cvs_require_ecpay_handoffs_test on public.orders;
create trigger cvs_require_ecpay_handoffs_test before update of status,shipped_at on public.orders
  for each row execute function public.cvs_require_ecpay_handoffs_test();

create or replace function public.cvs_public_shipment(p_order_id text)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'store',o.cvs_store,'balance',public.cvs_shipment_balance(o),
    'boxes',case when o.status in ('shipped','delivered') then coalesce(b.legacy_boxes,'[]'::jsonb) else '[]'::jsonb end,
    'boxCount',coalesce(o.cvs_box_count,1),'shippedCount',coalesce(b.shipped_count,0),
    'packages',coalesce(b.packages,'[]'::jsonb)
  )
  from public.orders o
  left join lateral (
    select jsonb_agg(case when o.cvs_store->>'provider' is distinct from 'ecpay' or visible.handed_off then box.tracking end
        order by box.box_no) as legacy_boxes,
      count(*) filter (where visible.handed_off) as shipped_count,
      jsonb_agg(jsonb_build_object('box',box.box_no,'tracking',case when visible.handed_off then box.tracking end,
        'status',coalesce(nullif(l.progress,'pending'),case when visible.handed_off then 'shipped' else 'pending' end),
        'updatedAt',coalesce(l.progress_at,l.handed_off_at,case when visible.handed_off then o.shipped_at end)) order by box.box_no) as packages
    from public.order_shipment_boxes box
    left join public.cvs_ecpay_label_test l on l.order_id=box.order_id and l.box=box.box_no
    cross join lateral (select l.handed_off_at is not null or
      (o.cvs_store->>'provider' is distinct from 'ecpay' and o.status in ('shipped','delivered')
        and box.tracking is not null) as handed_off) visible
    where box.order_id=o.id and o.status in ('paid','preparing','shipped','delivered','returned')
  ) b on true
  where o.id=p_order_id and o.fulfillment_method='cvs_pickup'
    and ((auth.uid() is not null and o.user_id=auth.uid()) or current_setting('request.jwt.claim.role',true)='service_role'
      or nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role'='service_role')
$$;

create or replace function public.get_admin_cvs_package_progress(p_order_id text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_eclado_admin() or not public.has_backoffice_permission('orders.read') then
    raise exception '沒有訂單操作權限' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'box',b.box_no,
    'status',coalesce(nullif(l.progress,'pending'),case when visible.handed_off then 'shipped' else 'pending' end),
    'updatedAt',coalesce(l.progress_at,l.handed_off_at,case when visible.handed_off then o.shipped_at end),
    'events',coalesce((select jsonb_agg(jsonb_build_object('status',e.status,'updatedAt',e.event_at)
      order by e.event_at,array_position(array['pending','shipped','in_transit','at_store','picked_up','returning','returned','exception'],e.status))
      from public.cvs_package_status_events_test e where e.order_id=b.order_id and e.box=b.box_no),'[]'::jsonb)
  ) order by b.box_no),'[]'::jsonb)
  from public.orders o
  join public.order_shipment_boxes b on b.order_id=o.id
  left join public.cvs_ecpay_label_test l on l.order_id=b.order_id and l.box=b.box_no
  cross join lateral (select l.handed_off_at is not null or
    (o.cvs_store->>'provider' is distinct from 'ecpay' and o.status in ('shipped','delivered')
      and b.tracking is not null) as handed_off) visible
  where o.id=p_order_id and o.fulfillment_method='cvs_pickup');
end $$;
revoke all on function public.get_admin_cvs_package_progress(text) from public,anon,authenticated,service_role;
grant execute on function public.get_admin_cvs_package_progress(text) to authenticated;

create or replace function public.get_admin_cvs_dispatch_summary(p_order_ids text[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_eclado_admin() or not public.has_backoffice_permission('orders.read') then
    raise exception '沒有訂單操作權限' using errcode='42501';
  end if;
  if p_order_ids is null or cardinality(p_order_ids)>50 then
    raise exception '訂單查詢範圍無效' using errcode='22023';
  end if;
  return (select coalesce(jsonb_object_agg(o.id,jsonb_build_object(
    'boxCount',coalesce(o.cvs_box_count,0),
    'shippedCount',boxes.shipped,
    'returnedCount',boxes.returned,
    'hasException',boxes.exceptions>0,
    'returnPending',o.status in ('paid','preparing','shipped','delivered') and coalesce(o.cvs_box_count,0)>0
      and boxes.total=o.cvs_box_count and boxes.returned=o.cvs_box_count
  )),'{}'::jsonb)
  from public.orders o
  cross join lateral (
    select count(*) as total,
      count(*) filter (where l.handed_off_at is not null) as shipped,
      count(*) filter (where l.progress='returned') as returned,
      count(*) filter (where l.progress='exception') as exceptions
    from public.order_shipment_boxes b
    left join public.cvs_ecpay_label_test l on l.order_id=b.order_id and l.box=b.box_no
    where b.order_id=o.id
  ) boxes
  where o.id=any(p_order_ids) and o.fulfillment_method='cvs_pickup' and o.cvs_store->>'provider'='ecpay');
end $$;
revoke all on function public.get_admin_cvs_dispatch_summary(text[]) from public,anon,authenticated,service_role;
grant execute on function public.get_admin_cvs_dispatch_summary(text[]) to authenticated;

notify pgrst,'reload schema';
commit;
