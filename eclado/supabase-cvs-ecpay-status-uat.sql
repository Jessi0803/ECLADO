-- ECLADO TEST only. Apply after supabase-cvs-ecpay-box-guard-uat.sql.
begin;

alter table public.cvs_ecpay_label_test
  add column progress text check (progress in ('pending','shipped','in_transit','at_store','picked_up','returning','returned','exception')),
  add column progress_at timestamptz,
  add column handed_off_at timestamptz,
  add column provider_status_code integer;

-- Keep the carrier tied to the selected store for every order-level update.
create function public.cvs_keep_store_carrier_test()
returns trigger language plpgsql set search_path='' as $$
begin
  if new.fulfillment_method='cvs_pickup' then
    new.shipping_carrier:=case when new.cvs_store->>'carrier'='family' then '全家' else '7-ELEVEN' end;
  end if;
  return new;
end $$;
revoke all on function public.cvs_keep_store_carrier_test() from public,anon,authenticated,service_role;
create trigger cvs_keep_store_carrier_test before update on public.orders
  for each row when (old.fulfillment_method='cvs_pickup') execute function public.cvs_keep_store_carrier_test();
update public.orders set shipping_carrier='全家'
  where fulfillment_method='cvs_pickup' and cvs_store->>'carrier'='family' and shipping_carrier is distinct from '全家';

create function public.cvs_record_ecpay_status_test(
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
  return true;
end $$;
revoke all on function public.cvs_record_ecpay_status_test(text,text,text,integer,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.cvs_record_ecpay_status_test(text,text,text,integer,timestamptz) to service_role;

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
    select jsonb_agg(box.tracking order by box.box_no) as legacy_boxes,
      count(*) filter (where visible.handed_off) as shipped_count,
      jsonb_agg(jsonb_build_object('box',box.box_no,'tracking',case when visible.handed_off then box.tracking end,
        'status',coalesce(nullif(l.progress,'pending'),case when visible.handed_off then 'shipped' else 'pending' end),
        'updatedAt',coalesce(l.progress_at,case when visible.handed_off then o.shipped_at end)) order by box.box_no) as packages
    from public.order_shipment_boxes box
    left join public.cvs_ecpay_label_test l on l.order_id=box.order_id and l.box=box.box_no
    cross join lateral (select l.handed_off_at is not null or
      (o.status in ('shipped','delivered') and box.tracking is not null) as handed_off) visible
    where box.order_id=o.id and o.status in ('paid','preparing','shipped','delivered','returned')
  ) b on true
  where o.id=p_order_id and o.fulfillment_method='cvs_pickup'
    and ((auth.uid() is not null and o.user_id=auth.uid()) or current_setting('request.jwt.claim.role',true)='service_role'
      or nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role'='service_role')
$$;

notify pgrst,'reload schema';
commit;
