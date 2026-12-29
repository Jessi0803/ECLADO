-- TEST only. Apply after the CVS checkout migration.
begin;
alter table public.cvs_checkout_selections drop constraint cvs_checkout_selections_carrier_check,
  add constraint cvs_checkout_selections_carrier_check check (carrier in ('7eleven','family')),
  add column provider text not null default 'presco' check (provider in ('presco','ecpay'));

create or replace function public.cvs_map_selection(p_action text,p_token text,p_callback text,p_owner uuid,p_store jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.cvs_checkout_selections%rowtype;
begin
  if p_action='start' then
    delete from public.cvs_checkout_selections where expires_at<now()-interval '1 day';
    insert into public.cvs_checkout_selections(checkout_token,callback_token,owner_id,carrier,provider)
      values(p_token,p_callback,p_owner,coalesce(p_store->>'carrier','7eleven'),coalesce(p_store->>'provider','presco'));
    return '{}'::jsonb;
  elsif p_action='callback' then
    if coalesce(p_store->>'code','') !~ '^[0-9]{6}$'
      or coalesce(char_length(p_store->>'name'),0) not between 1 and 100
      or coalesce(char_length(p_store->>'address'),0) not between 1 and 250 then
      raise exception '門市資料不完整';
    end if;
    update public.cvs_checkout_selections set store=jsonb_build_object('carrier',carrier,
      'provider',provider,'code',p_store->>'code','name',p_store->>'name','address',p_store->>'address')
      where callback_token=p_callback and store is null and expires_at>now()
        and provider=coalesce(p_store->>'provider','presco') and carrier=coalesce(p_store->>'carrier','7eleven')
      returning * into s;
  elsif p_action='result' then
    select * into s from public.cvs_checkout_selections where checkout_token=p_token
      and owner_id is not distinct from p_owner and expires_at>now() and consumed_at is null;
  end if;
  return case when s.checkout_token is not null then jsonb_build_object('store',s.store,'expiresAt',s.expires_at) else null end;
end $$;

create or replace function public.cvs_store_order_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare s public.cvs_checkout_selections%rowtype;
begin
  if new.fulfillment_method is distinct from 'cvs_pickup' then return new; end if;
  if new.order_source is distinct from 'online' and new.order_source is not null then raise exception '目前僅支援前台超商取貨'; end if;
  select * into s from public.cvs_checkout_selections
    where checkout_token=current_setting('eclado.cvs_checkout_token',true) and store is not null
      and owner_id is not distinct from auth.uid() and expires_at>now() and consumed_at is null for update;
  if not found then raise exception '請重新選擇超商取貨門市' using errcode='22023'; end if;
  if nullif(btrim(new.member),'') is null or regexp_replace(coalesce(new.phone,''),'[^0-9]','','g') !~ '^09[0-9]{8}$' then
    raise exception '超商取貨請填寫收件人姓名及台灣手機號碼' using errcode='22023';
  end if;
  new.cvs_store := s.store;
  new.address := s.store->>'address';
  new.shipping_carrier := case when s.carrier='family' then '全家' else '7-ELEVEN' end;
  new.cvs_first_box_shipping := (new.pricing_snapshot->>'shipping')::integer;
  if new.cvs_first_box_shipping is null then raise exception '缺少首箱運費報價'; end if;
  update public.cvs_checkout_selections set consumed_at=now() where checkout_token=s.checkout_token;
  return new;
end $$;
create table public.cvs_ecpay_label_test (
  order_id text not null references public.orders(id),
  box integer not null check (box between 1 and 99),
  trade_no text not null unique default ('UAT'||upper(left(replace(gen_random_uuid()::text,'-',''),17))),
  logistics_id text unique,
  payment_no text,
  validation_no text,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  primary key (order_id,box)
);
alter table public.cvs_ecpay_label_test enable row level security;
revoke all on public.cvs_ecpay_label_test from public,anon,authenticated,service_role;

create function public.cvs_ecpay_shipment(p_actor uuid,p_order_id text,p_action text,p_box integer,p_info jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare o public.orders%rowtype; s public.cvs_ecpay_label_test%rowtype; fresh boolean := false; label_code text;
begin
  perform set_config('request.jwt.claim.sub',coalesce(p_actor::text,''),true);
  if auth.uid() is null or not public.is_eclado_admin() or not public.has_backoffice_permission(
    case when p_action in ('view','print') then 'orders.read' else 'orders.write' end) then
    raise exception '沒有訂單操作權限' using errcode='42501';
  end if;
  select * into o from public.orders where id=p_order_id and fulfillment_method='cvs_pickup' for update;
  if not found or o.cvs_store->>'provider' is distinct from 'ecpay' then
    raise exception '請從綠界選店建立測試訂單' using errcode='22023';
  end if;
  if p_action='view' then
    return jsonb_build_object('shipments',coalesce((select jsonb_agg(jsonb_build_object(
      'box',box,'tradeNo',trade_no,'logisticsId',logistics_id) order by box)
      from public.cvs_ecpay_label_test where order_id=o.id),'[]'::jsonb));
  end if;
  if p_box is null or p_box not between 1 and 99 then
    raise exception '出貨箱號無效' using errcode='22023';
  end if;
  if p_action in ('reserve','record') and (o.status not in ('paid','preparing') or o.shipped_at is not null
      or public.cvs_shipment_balance(o)>0
      or not exists(select 1 from public.order_shipment_boxes where order_id=o.id and box_no=p_box)) then
    raise exception '請先儲存箱數並確認原訂單及追加運費已付款' using errcode='22023';
  end if;
  if p_action='reserve' then
    insert into public.cvs_ecpay_label_test(order_id,box,created_by) values(o.id,p_box,p_actor)
      on conflict (order_id,box) do nothing returning * into s;
    fresh:=found;
  end if;
  if not fresh then
    select * into s from public.cvs_ecpay_label_test where order_id=o.id and box=p_box for update;
    if not found then raise exception '此箱尚未建立物流單' using errcode='22023'; end if;
  end if;
  if p_action='record' then
    if (p_info->>'tradeNo') is distinct from s.trade_no or coalesce(p_info->>'logisticsId','') !~ '^\d{1,20}$'
      or (s.logistics_id is not null and s.logistics_id is distinct from p_info->>'logisticsId') then
      raise exception '物流單資料不符' using errcode='22023';
    end if;
    update public.cvs_ecpay_label_test set logistics_id=p_info->>'logisticsId',
      payment_no=p_info->>'paymentNo',validation_no=p_info->>'validationNo'
      where order_id=o.id and box=p_box returning * into s;
    label_code:=s.payment_no||coalesce(s.validation_no,'');
    update public.order_shipment_boxes set tracking=label_code where order_id=o.id and box_no=p_box;
    if p_box=1 then update public.orders set tracking=label_code where id=o.id; end if;
  elsif p_action='print' and s.logistics_id is null then
    raise exception '物流單尚待綠界確認' using errcode='22023';
  elsif p_action not in ('reserve','print') then
    raise exception '不支援的物流操作' using errcode='22023';
  end if;
  return jsonb_build_object('box',s.box,'tradeNo',s.trade_no,'logisticsId',s.logistics_id,'fresh',fresh,
    'store',o.cvs_store->>'code','carrier',o.cvs_store->>'carrier',
    'paymentNo',s.payment_no,'validationNo',s.validation_no);
end $$;
revoke all on function public.cvs_ecpay_shipment(uuid,text,text,integer,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.cvs_ecpay_shipment(uuid,text,text,integer,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
