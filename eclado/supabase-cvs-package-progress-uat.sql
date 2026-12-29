-- TEST only. Apply after supabase-cvs-ecpay-status-uat.sql.
begin;
set local lock_timeout='5s';
lock table public.cvs_ecpay_label_test in share row exclusive mode;

create table if not exists public.cvs_package_status_events_test (
  order_id text not null,
  box integer not null,
  status text not null check (status in ('pending','shipped','in_transit','at_store','picked_up','returning','returned','exception')),
  event_at timestamptz not null,
  primary key (order_id,box,event_at,status),
  foreign key (order_id,box) references public.cvs_ecpay_label_test(order_id,box) on delete cascade
);
alter table public.cvs_package_status_events_test enable row level security;
revoke all on public.cvs_package_status_events_test from public,anon,authenticated,service_role;

-- Keep the last event actually stored by the old implementation. Earlier
-- events are unknown. Installing this migration never advances an order.
insert into public.cvs_package_status_events_test (order_id,box,status,event_at)
select l.order_id,l.box,l.progress,l.progress_at
from public.cvs_ecpay_label_test l
where l.progress is not null and l.progress_at is not null
  and not exists (select 1 from public.cvs_package_status_events_test e
    where e.order_id=l.order_id and e.box=l.box)
on conflict do nothing;

create or replace function public.cvs_record_ecpay_status_test(
  p_trade text,p_logistics_id text,p_subtype text,p_code integer,p_event_at timestamptz
) returns boolean language plpgsql security definer set search_path='' as $$
declare
  o public.orders%rowtype;
  s public.cvs_ecpay_label_test%rowtype;
  next_progress text;
  next_rank integer;
  prev_rank integer;
  proves_handoff boolean;
  phase_order constant text[] := array['pending','shipped','in_transit','at_store','picked_up','returning','returned','exception'];
begin
  if p_event_at is null or p_event_at>now()+interval '10 minutes'
    or p_subtype is null or p_subtype not in ('UNIMARTC2C','FAMIC2C') then return false; end if;
  select orders.* into o from public.orders orders
    join public.cvs_ecpay_label_test label on label.order_id=orders.id
    where label.trade_no=p_trade and label.logistics_id=p_logistics_id
      and orders.fulfillment_method='cvs_pickup' and orders.cvs_store->>'provider'='ecpay'
      and orders.cvs_store->>'carrier'=case when p_subtype='FAMIC2C' then 'family' else '7eleven' end
    for update of orders;
  if not found then return false; end if;
  select * into strict s from public.cvs_ecpay_label_test
    where order_id=o.id and trade_no=p_trade and logistics_id=p_logistics_id for update;
  if p_event_at<s.created_at-interval '10 minutes' then return true; end if;

  -- Official ECPay logistics status table, scoped to each C2C carrier.
  if p_subtype='UNIMARTC2C' then
    next_progress:=case
      when p_code=300 then 'pending'
      when p_code=2068 then 'shipped'
      when p_code in (2030,2041,2043,2058) then 'in_transit'
      when p_code in (2073,2098) then 'at_store'
      when p_code=2067 then 'picked_up'
      when p_code in (2051,2053,2074,2076,2078,2097) then 'returning'
      when p_code in (2070,2072,2099) then 'returned'
      when p_code in (2042,2048,2061,2094,2104,4444,7013,7017,7018,7019,7020,7038,9999) then 'exception'
    end;
  else
    next_progress:=case
      when p_code in (300,310,7014) then 'pending'
      when p_code=3032 then 'shipped'
      when p_code=3024 then 'in_transit'
      when p_code in (3018,3029) then 'at_store'
      when p_code=3022 then 'picked_up'
      when p_code in (3020,3025) then 'returning'
      when p_code in (3019,3023,3031) then 'returned'
      when p_code in (4444,5009,7006,7007,7008,7009,7010,7011,7012,7013,7015,7016,7032,7034,7035,7036) then 'exception'
    end;
  end if;
  if next_progress is null then return true; end if;
  next_rank:=array_position(phase_order,next_progress);
  prev_rank:=array_position(phase_order,s.progress);
  proves_handoff:=next_progress not in ('pending','exception');
  if (s.progress_at is not null and (p_event_at<s.progress_at
      or (p_event_at=s.progress_at and next_rank<=prev_rank)))
    or (s.handed_off_at is not null and next_progress='pending')
    or (s.progress='at_store' and next_progress in ('shipped','in_transit'))
    or (s.progress='returning' and next_progress in ('shipped','in_transit','at_store'))
    or (s.progress='returned' and next_progress not in ('returned','exception'))
    or (s.progress='picked_up' and next_progress not in ('picked_up','exception') and p_code<>2053) then
    return true;
  end if;
  update public.cvs_ecpay_label_test set progress=next_progress,progress_at=p_event_at,provider_status_code=p_code,
    handed_off_at=case when proves_handoff then coalesce(handed_off_at,p_event_at) else handed_off_at end
    where order_id=s.order_id and box=s.box;

  if s.progress is distinct from next_progress then
    insert into public.cvs_package_status_events_test (order_id,box,status,event_at)
    values (s.order_id,s.box,next_progress,p_event_at)
    on conflict do nothing;
  end if;

  -- Keep paid/preparing until every planned box has a verified handoff. Do not touch payment state.
  if proves_handoff and o.status in ('paid','preparing') and o.shipped_at is null
    and o.cvs_box_count is not null and public.cvs_shipment_balance(o)=0
    and (select count(*) from public.order_shipment_boxes b join public.cvs_ecpay_label_test l
      on l.order_id=b.order_id and l.box=b.box_no
      where b.order_id=o.id and b.tracking is not null and l.handed_off_at is not null)=o.cvs_box_count then
    update public.orders set status='shipped',shipped_at=greatest(o.created_at,(
      select max(l.handed_off_at) from public.cvs_ecpay_label_test l where l.order_id=o.id))
      where id=o.id;
  end if;
  -- Use the existing order transition so the reward ledger can validate payment
  -- proof and reconcile once. A callback for one box cannot complete another.
  if next_progress='picked_up' and o.cvs_box_count is not null and public.cvs_shipment_balance(o)=0
    and (select count(*) from public.order_shipment_boxes b
      join public.cvs_ecpay_label_test l on l.order_id=b.order_id and l.box=b.box_no
      where b.order_id=o.id and b.tracking is not null and l.handed_off_at is not null
        and l.progress='picked_up')=o.cvs_box_count then
    update public.orders set status='delivered' where id=o.id and status='shipped';
  end if;
  return true;
end $$;
revoke all on function public.cvs_record_ecpay_status_test(text,text,text,integer,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.cvs_record_ecpay_status_test(text,text,text,integer,timestamptz) to service_role;

create or replace function public.get_admin_cvs_package_progress(p_order_id text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.is_eclado_admin() or not public.has_backoffice_permission('orders.read') then
    raise exception '沒有訂單操作權限' using errcode='42501';
  end if;
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'box',b.box_no,
    'status',coalesce(l.progress,case when l.handed_off_at is not null
      or (o.status in ('shipped','delivered') and b.tracking is not null) then 'shipped' else 'pending' end),
    'updatedAt',coalesce(l.progress_at,l.handed_off_at,
      case when o.status in ('shipped','delivered') and b.tracking is not null then o.shipped_at end),
    'events',coalesce((select jsonb_agg(jsonb_build_object('status',e.status,'updatedAt',e.event_at)
      order by e.event_at,array_position(array['pending','shipped','in_transit','at_store','picked_up','returning','returned','exception'],e.status))
      from public.cvs_package_status_events_test e where e.order_id=b.order_id and e.box=b.box_no),'[]'::jsonb)
  ) order by b.box_no),'[]'::jsonb)
  from public.orders o
  join public.order_shipment_boxes b on b.order_id=o.id
  left join public.cvs_ecpay_label_test l on l.order_id=b.order_id and l.box=b.box_no
  where o.id=p_order_id and o.fulfillment_method='cvs_pickup');
end $$;
revoke all on function public.get_admin_cvs_package_progress(text) from public,anon,authenticated,service_role;
grant execute on function public.get_admin_cvs_package_progress(text) to authenticated;

notify pgrst,'reload schema';
commit;
