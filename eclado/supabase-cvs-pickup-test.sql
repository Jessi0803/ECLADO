-- Install only on the isolated ECLADO test database, after checkout idempotency.
begin;

do $migration$
declare
  target regprocedure;
  original text;
  changed text;
  base regprocedure := 'public.quote_order_pricing_internal_20260916(jsonb,text)'::regprocedure;
  allocation regprocedure := to_regprocedure('public.quote_order_pricing_allocation_base(jsonb,text)');
  base_hash text := md5(pg_get_functiondef(base));
  pricing_expression text;
begin
  if allocation is not null then
    if (select base_source_hash from public.automatic_price_allocation_settings where singleton) is distinct from base_hash then
      raise exception 'Automatic allocation pricing source has changed';
    end if;
  end if;
  foreach target in array array[base, allocation, 'public.quote_order_pricing_discount_v2(jsonb,text,text,text)'::regprocedure] loop
    if target is null then continue; end if;
    original := pg_get_functiondef(target);
    if target = base or target = allocation then
      if strpos(original, $$not in ('delivery', 'onsite_pickup')$$) = 0 then raise exception 'Unexpected fulfillment guard in %', target; end if;
      changed := replace(original, $$not in ('delivery', 'onsite_pickup')$$, $$not in ('delivery', 'onsite_pickup', 'cvs_pickup')$$);
      pricing_expression := 'public.calculate_order_shipping(order_items)';
      changed := replace(changed, 'shipping_amount := '||pricing_expression||';',
        'shipping_amount := case when normalized_fulfillment_method = ''cvs_pickup'' then least(60, '||pricing_expression||') else '||pricing_expression||' end;');
    else
      pricing_expression := 'public.calculate_order_shipping(base_quote -> ''items'')';
      changed := replace(original, 'shipping_amount := '||pricing_expression||';',
        'shipping_amount := case when normalized_fulfillment = ''cvs_pickup'' then least(60, '||pricing_expression||') else '||pricing_expression||' end;');
    end if;
    if strpos(original, 'shipping_amount := '||pricing_expression||';') = 0 or changed = original then
      raise exception 'Unexpected shipping calculation in %', target;
    end if;
    execute changed;
  end loop;
  if allocation is not null then
    update public.automatic_price_allocation_settings set base_source_hash=md5(pg_get_functiondef(base)) where singleton;
  end if;
end $migration$;

alter table public.orders
  drop constraint orders_fulfillment_method_check,
  add constraint orders_fulfillment_method_check check (fulfillment_method in ('delivery','onsite_pickup','cvs_pickup')),
  add column cvs_store jsonb,
  add column cvs_first_box_shipping integer check (cvs_first_box_shipping in (0,60)),
  add column cvs_box_count integer check (cvs_box_count between 1 and 99);

create table public.cvs_checkout_selections (
  checkout_token text primary key check (checkout_token ~ '^[0-9a-f]{64}$'),
  callback_token text not null unique check (callback_token ~ '^[0-9a-f]{64}$'),
  owner_id uuid,
  carrier text not null check (carrier='7eleven'),
  store jsonb,
  expires_at timestamptz not null default (now()+interval '30 minutes'),
  consumed_at timestamptz
);

create table public.order_shipment_boxes (
  order_id text not null references public.orders(id) on delete cascade,
  box_no integer not null check (box_no between 1 and 99),
  tracking text check (char_length(tracking) between 1 and 64),
  primary key (order_id,box_no),
  unique (order_id,tracking)
);

create table public.order_shipping_adjustments (
  id uuid primary key default gen_random_uuid(),
  order_id text not null references public.orders(id) on delete restrict,
  amount integer not null check (amount>0),
  token_hash text not null unique,
  state text not null check (state in ('open','paid','revoked','expired')),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now()+interval '48 hours'),
  paid_at timestamptz,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
create unique index order_shipping_one_open on public.order_shipping_adjustments(order_id) where state='open';

create table public.order_shipping_payment_attempts (
  provider_order_no text primary key default ('CSF'||upper(replace(gen_random_uuid()::text,'-',''))),
  adjustment_id uuid not null references public.order_shipping_adjustments(id),
  method text not null check (method in ('atm','card','apple','google')),
  state text not null check (state in ('creating','undelivered','waiting','unknown','closed','paid')),
  provider_transaction_no text,
  instructions jsonb,
  last_checked_at timestamptz,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create unique index order_shipping_one_live_attempt on public.order_shipping_payment_attempts(adjustment_id)
  where state in ('creating','undelivered','waiting','unknown');

create table public.order_shipping_receipts (
  provider_transaction_no text primary key,
  provider_order_no text not null references public.order_shipping_payment_attempts(provider_order_no),
  order_id text not null references public.orders(id),
  amount integer not null check (amount>0),
  disposition text not null check (disposition in ('applied','late','duplicate')),
  received_at timestamptz not null default now()
);
create index order_shipping_receipts_order on public.order_shipping_receipts(order_id);

alter table public.cvs_checkout_selections enable row level security;
alter table public.order_shipment_boxes enable row level security;
alter table public.order_shipping_adjustments enable row level security;
alter table public.order_shipping_payment_attempts enable row level security;
alter table public.order_shipping_receipts enable row level security;
revoke all on public.cvs_checkout_selections,public.order_shipment_boxes,public.order_shipping_adjustments,
  public.order_shipping_payment_attempts,public.order_shipping_receipts from public,anon,authenticated,service_role;

create function public.cvs_map_selection(p_action text,p_token text,p_callback text,p_owner uuid,p_store jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s public.cvs_checkout_selections%rowtype;
begin
  if p_action='start' then
    delete from public.cvs_checkout_selections where expires_at<now()-interval '1 day';
    insert into public.cvs_checkout_selections(checkout_token,callback_token,owner_id,carrier)
      values(p_token,p_callback,p_owner,'7eleven');
    return '{}'::jsonb;
  elsif p_action='callback' then
    if coalesce(p_store->>'code','') !~ '^[0-9]{6}$'
      or coalesce(char_length(p_store->>'name'),0) not between 1 and 100
      or coalesce(char_length(p_store->>'address'),0) not between 1 and 250 then
      raise exception '門市資料不完整';
    end if;
    update public.cvs_checkout_selections set store=jsonb_build_object('carrier',carrier,
      'code',p_store->>'code','name',p_store->>'name','address',p_store->>'address')
      where callback_token=p_callback and store is null and expires_at>now()
      returning * into s;
  elsif p_action='result' then
    select * into s from public.cvs_checkout_selections where checkout_token=p_token
      and owner_id is not distinct from p_owner and expires_at>now() and consumed_at is null;
  end if;
  return case when s.checkout_token is not null then jsonb_build_object('store',s.store,'expiresAt',s.expires_at) else null end;
end $$;

create function public.cvs_store_order_guard()
returns trigger language plpgsql security definer set search_path='' as $$
declare s public.cvs_checkout_selections%rowtype;
begin
  if new.fulfillment_method is distinct from 'cvs_pickup' then return new; end if;
  if new.order_source is distinct from 'online' and new.order_source is not null then raise exception '目前僅支援前台超商取貨'; end if;
  select * into s from public.cvs_checkout_selections
    where checkout_token=current_setting('eclado.cvs_checkout_token',true) and store is not null
      and owner_id is not distinct from auth.uid() and expires_at>now() and consumed_at is null for update;
  if not found then raise exception '請重新選擇 7-ELEVEN 取貨門市' using errcode='22023'; end if;
  if nullif(btrim(new.member),'') is null or regexp_replace(coalesce(new.phone,''),'[^0-9]','','g') !~ '^09[0-9]{8}$' then
    raise exception '超商取貨請填寫收件人姓名及台灣手機號碼' using errcode='22023';
  end if;
  new.cvs_store := s.store;
  new.address := s.store->>'address';
  new.shipping_carrier := '7-ELEVEN';
  new.cvs_first_box_shipping := (new.pricing_snapshot->>'shipping')::integer;
  if new.cvs_first_box_shipping is null then raise exception '缺少首箱運費報價'; end if;
  update public.cvs_checkout_selections set consumed_at=now() where checkout_token=s.checkout_token;
  return new;
end $$;
create trigger cvs_store_order_guard before insert on public.orders for each row execute function public.cvs_store_order_guard();

create function public.create_cvs_checkout_order(p_request_key uuid,p_request_secret text,p_expected_user_id uuid,p_payload jsonb,p_cvs_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare created jsonb;
begin
  if p_cvs_token is null or p_cvs_token !~ '^[0-9a-f]{64}$' then raise exception '請選擇 7-ELEVEN 取貨門市' using errcode='22023'; end if;
  perform set_config('eclado.cvs_checkout_token',p_cvs_token,true);
  created:=public.create_checkout_order_once(p_request_key,p_request_secret,p_expected_user_id,
    p_payload||jsonb_build_object('address','','fulfillment_method','cvs_pickup','pickup_token',p_cvs_token));
  perform set_config('eclado.cvs_checkout_token','',true);
  created:=created||jsonb_build_object('cvs_store',(select cvs_store from public.orders where id=created->>'order_id'));
  update public.checkout_order_requests set result=created where request_key=p_request_key and result is distinct from created;
  return created;
end $$;

create function public.cvs_shipment_balance(p_order public.orders)
returns integer language sql stable set search_path='' as $$
  select greatest(0, (coalesce(p_order.cvs_box_count,1)-1)*60 -
    coalesce((select sum(amount) from public.order_shipping_receipts where order_id=p_order.id and disposition='applied'),0))::integer
$$;

create function public.cvs_ship_order_guard()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if old.fulfillment_method is distinct from 'cvs_pickup' then
    if new.fulfillment_method='cvs_pickup' or new.cvs_store is not null or new.cvs_first_box_shipping is not null or new.cvs_box_count is not null then
      raise exception '超商取貨方式須在前台成立訂單時選擇';
    end if;
    return new;
  end if;
  if new.fulfillment_method is distinct from old.fulfillment_method or new.cvs_store is distinct from old.cvs_store
      or new.cvs_first_box_shipping is distinct from old.cvs_first_box_shipping then
    raise exception '取貨門市及原始運費不可直接變更';
  end if;
  if new.cvs_box_count is distinct from old.cvs_box_count
    and (old.status not in ('paid','preparing') or old.shipped_at is not null or new.cvs_box_count is distinct from
      (select count(*)::integer from public.order_shipment_boxes where order_id=new.id)) then
    raise exception '請透過後台分箱功能儲存出貨箱數';
  end if;
  if ((new.status in ('shipped','delivered','ready_for_pickup','picked_up') and new.status is distinct from old.status)
      or (new.shipped_at is not null and old.shipped_at is null))
    and old.status not in ('shipped','delivered')
    and (old.status not in ('paid','preparing') or new.cvs_box_count is null
      or public.cvs_shipment_balance(new)>0 or (select count(*) from public.order_shipment_boxes
        where order_id=new.id and tracking is not null)<>new.cvs_box_count) then
    raise exception '請先確認出貨箱數、完成補款並填寫每箱物流單號';
  end if;
  if new.tracking is distinct from old.tracking then
    new.tracking:=(select tracking from public.order_shipment_boxes where order_id=new.id and box_no=1);
  end if;
  if new.status in ('cancelled','returned','refunded') and new.status is distinct from old.status then
    update public.order_shipping_adjustments set state='revoked',updated_at=now(),updated_by=auth.uid()
      where order_id=new.id and state in ('open','expired');
  end if;
  return new;
end $$;
create trigger cvs_ship_order_guard before update on public.orders for each row execute function public.cvs_ship_order_guard();

create function public.cvs_manage_shipment(p_order_id text,p_action text,p_boxes jsonb,p_token text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  o public.orders%rowtype;
  adjustment public.order_shipping_adjustments%rowtype;
  box_count integer;
  outstanding integer;
  paid integer;
begin
  if auth.uid() is null or not public.is_eclado_admin() or not public.has_backoffice_permission(
    case when p_action='read' then 'orders.read' else 'orders.write' end) then
    raise exception '沒有訂單操作權限' using errcode='42501';
  end if;
  select * into o from public.orders where id=p_order_id and fulfillment_method='cvs_pickup' for update;
  if not found then raise exception '找不到超商訂單'; end if;
  if p_action<>'read' and (o.status not in ('paid','preparing') or o.shipped_at is not null) then
    raise exception '請先確認原訂單已付款且尚未出貨';
  end if;
  if p_action='save' then
    box_count:=jsonb_array_length(p_boxes);
    if box_count is null or box_count not between 1 and 99 then raise exception '出貨箱數須介於 1 至 99 箱'; end if;
    if exists(select 1 from jsonb_array_elements(p_boxes) b where jsonb_typeof(b) not in ('string','null') or length(b#>>'{}')>64) then
      raise exception '物流單號格式有誤';
    end if;
    select coalesce(sum(amount),0) into paid from public.order_shipping_receipts where order_id=o.id and disposition='applied';
    if paid>(box_count-1)*60 then raise exception '變更箱數將使已補款超過運費，請先交由財務處理'; end if;
    if coalesce(o.cvs_box_count,1)<>box_count then
      update public.order_shipping_adjustments set state='revoked',updated_at=now(),updated_by=auth.uid()
        where order_id=o.id and state in ('open','expired');
    end if;
    delete from public.order_shipment_boxes where order_id=o.id;
    insert into public.order_shipment_boxes(order_id,box_no,tracking)
      select o.id,b.ordinality,nullif(btrim(b.value#>>'{}'),'') from jsonb_array_elements(p_boxes) with ordinality b;
    update public.orders set cvs_box_count=box_count,tracking=(select tracking from public.order_shipment_boxes where order_id=o.id and box_no=1)
      where id=o.id returning * into o;
  elsif p_action='revoke' then
    update public.order_shipping_adjustments set state='revoked',updated_at=now(),updated_by=auth.uid()
      where order_id=o.id and state in ('open','expired');
  elsif p_action='issue' then
    outstanding:=public.cvs_shipment_balance(o);
    if outstanding=0 or p_token is null or p_token !~ '^[0-9a-f]{64}$' then raise exception '此訂單目前無法建立補款連結'; end if;
    if exists(select 1 from public.order_shipping_adjustments a
      join public.order_shipping_payment_attempts t on t.adjustment_id=a.id
      where a.order_id=o.id and t.state in ('creating','undelivered','waiting','unknown')) then
      raise exception '舊付款單尚待銀行確認，確認後才可開新連結';
    end if;
    update public.order_shipping_adjustments set state='revoked',updated_at=now(),updated_by=auth.uid()
      where order_id=o.id and state in ('open','expired');
    insert into public.order_shipping_adjustments(order_id,amount,token_hash,state,created_by)
      values(o.id,outstanding,encode(sha256(convert_to(p_token,'UTF8')),'hex'),'open',auth.uid()) returning * into adjustment;
  elsif p_action<>'read' then
    raise exception '不支援的出貨操作';
  end if;
  if adjustment.id is null then
    select * into adjustment from public.order_shipping_adjustments where order_id=o.id order by created_at desc,id desc limit 1;
  end if;
  return jsonb_build_object('store',o.cvs_store,'firstBoxShipping',o.cvs_first_box_shipping,
    'balance',public.cvs_shipment_balance(o),'boxes',coalesce((select jsonb_agg(tracking order by box_no)
      from public.order_shipment_boxes where order_id=o.id),'[]'::jsonb),'adjustment',
    case when adjustment.id is not null then jsonb_build_object('state',case when adjustment.state='open' and adjustment.expires_at<=now() then 'expired' else adjustment.state end,
       'id',adjustment.id,'amount',adjustment.amount,'expiresAt',adjustment.expires_at) end,
    'attempts',coalesce((select jsonb_agg(jsonb_build_object('provider_order_no',t.provider_order_no,'state',t.state,'method',t.method,
        'expiresAt',t.expires_at) order by t.created_at desc)
      from public.order_shipping_payment_attempts t join public.order_shipping_adjustments a on a.id=t.adjustment_id
      where a.order_id=o.id),'[]'::jsonb),
    'exceptions',coalesce((select jsonb_agg(jsonb_build_object('transaction',provider_transaction_no,'providerOrderNo',provider_order_no,
        'amount',amount,'state',disposition,'receivedAt',received_at) order by received_at desc)
      from public.order_shipping_receipts where order_id=o.id and disposition<>'applied'),'[]'::jsonb));
end $$;

create function public.cvs_payment_access(p_token text,p_method text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  a public.order_shipping_adjustments%rowtype;
  o public.orders%rowtype;
  t public.order_shipping_payment_attempts%rowtype;
  allocated boolean:=false;
  active_state text;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return null; end if;
  select * into a from public.order_shipping_adjustments where token_hash=encode(sha256(convert_to(p_token,'UTF8')),'hex');
  if not found then return null; end if;
  select * into o from public.orders where id=a.order_id for update;
  select * into a from public.order_shipping_adjustments where id=a.id;
  active_state:=case when a.state='open' and a.expires_at<=now() then 'expired' else a.state end;
  if active_state='open' and (o.status not in ('paid','preparing') or public.cvs_shipment_balance(o)<>a.amount) then active_state:='revoked'; end if;
  if active_state='open' then
    select candidate.* into t from public.order_shipping_payment_attempts candidate where adjustment_id=a.id
      and candidate.state in ('creating','undelivered','waiting','unknown') for update;
    if p_method is not null and t.provider_order_no is null and a.expires_at>now()+interval '2 minutes' then
      insert into public.order_shipping_payment_attempts(adjustment_id,method,state,expires_at)
        values(a.id,p_method,'creating',case when p_method='atm' then date_trunc('minute',a.expires_at) else least(a.expires_at,now()+interval '10 minutes') end)
        returning * into t;
      allocated:=true;
    end if;
  end if;
  return jsonb_build_object('number','SF-'||upper(left(a.id::text,8)),'state',active_state,'amount',a.amount,'expiresAt',a.expires_at,
    'allocated',allocated,'attempt',case when t.provider_order_no is not null then to_jsonb(t) end);
end $$;

create function public.cvs_bank_target(p_provider_order_no text)
returns jsonb language sql stable security definer set search_path='' as $$
  select to_jsonb(t)||jsonb_build_object('amount',a.amount,'orderId',a.order_id,'adjustmentState',a.state)
  from public.order_shipping_payment_attempts t join public.order_shipping_adjustments a on a.id=t.adjustment_id
  where t.provider_order_no=p_provider_order_no
$$;

create function public.cvs_bank_record(p_provider_order_no text,p_state text,p_transaction text,p_instructions jsonb)
returns text language plpgsql security definer set search_path='' as $$
declare
  o public.orders%rowtype;
  a public.order_shipping_adjustments%rowtype;
  t public.order_shipping_payment_attempts%rowtype;
  disposition text;
begin
  select * into t from public.order_shipping_payment_attempts where provider_order_no=p_provider_order_no;
  if not found then raise exception 'Unknown shipping payment'; end if;
  select * into a from public.order_shipping_adjustments where id=t.adjustment_id;
  select * into o from public.orders where id=a.order_id for update;
  select * into a from public.order_shipping_adjustments where id=a.id for update;
  select * into t from public.order_shipping_payment_attempts where provider_order_no=p_provider_order_no for update;
  if p_state='paid' then
    if p_transaction is null or p_transaction !~ '^[A-Za-z0-9-]{1,20}$' then raise exception 'Missing verified transaction'; end if;
    select r.disposition into disposition from public.order_shipping_receipts r
      where r.provider_transaction_no=p_transaction and r.provider_order_no=p_provider_order_no;
    if found then return disposition; end if;
    disposition:=case when a.state='paid' then 'duplicate'
      when a.state<>'open' or a.expires_at<=now() or o.status not in ('paid','preparing') then 'late'
      when public.cvs_shipment_balance(o)<>a.amount then 'duplicate' else 'applied' end;
    insert into public.order_shipping_receipts values(p_transaction,p_provider_order_no,o.id,a.amount,disposition,now());
    update public.order_shipping_payment_attempts set state='paid',provider_transaction_no=p_transaction,updated_at=now()
      where provider_order_no=p_provider_order_no;
    if disposition='applied' then
      update public.order_shipping_adjustments set state='paid',paid_at=now(),updated_at=now() where id=a.id;
    end if;
    return disposition;
  end if;
  if t.state='paid' or t.state='closed' then return t.state; end if;
  if p_state='closed' and p_instructions is distinct from '{"terminal":true}'::jsonb and t.expires_at>now() and not (t.state in ('creating','undelivered','unknown') and t.instructions is null
      and t.created_at<=now()-interval '2 minutes') then
    return t.state;
  end if;
  if p_state='undelivered' and t.state='waiting' then return t.state; end if;
  update public.order_shipping_payment_attempts set state=p_state,
    provider_transaction_no=coalesce(p_transaction,t.provider_transaction_no),instructions=coalesce(p_instructions,t.instructions),updated_at=now()
    where provider_order_no=p_provider_order_no;
  return p_state;
end $$;

create function public.cvs_begin_bank_check(p_provider_order_no text)
returns boolean language sql security definer set search_path='' as $$
  with claimed as (
    update public.order_shipping_payment_attempts set last_checked_at=now()
    where provider_order_no=p_provider_order_no and state<>'paid'
      and (last_checked_at is null or last_checked_at<=now()-interval '25 seconds')
    returning 1
  ) select exists(select 1 from claimed)
$$;

create function public.cvs_bank_pending()
returns setof text language sql stable security definer set search_path='' as $$
  select provider_order_no from public.order_shipping_payment_attempts
  where state<>'paid' and (state<>'closed' or expires_at>now()-interval '2 days')
    and greatest(updated_at, coalesce(last_checked_at,updated_at))<=
      case when state in ('waiting','closed') then now()-interval '5 minutes' else now()-interval '30 seconds' end
  order by greatest(updated_at,coalesce(last_checked_at,updated_at)) limit 30
$$;

create function public.cvs_public_shipment(p_order_id text)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object('store',o.cvs_store,'balance',public.cvs_shipment_balance(o),
    'boxes',case when o.status in ('shipped','delivered') then coalesce((select jsonb_agg(tracking order by box_no)
      from public.order_shipment_boxes where order_id=o.id),'[]'::jsonb) else '[]'::jsonb end)
  from public.orders o where o.id=p_order_id and o.fulfillment_method='cvs_pickup'
    and ((auth.uid() is not null and o.user_id=auth.uid()) or current_setting('request.jwt.claim.role',true)='service_role'
      or nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'role'='service_role')
$$;

revoke all on function public.cvs_map_selection(text,text,text,uuid,jsonb),public.cvs_store_order_guard(),
  public.create_cvs_checkout_order(uuid,text,uuid,jsonb,text),public.cvs_shipment_balance(public.orders),
  public.cvs_ship_order_guard(),public.cvs_manage_shipment(text,text,jsonb,text),public.cvs_bank_pending(),public.cvs_begin_bank_check(text),
  public.cvs_public_shipment(text),public.cvs_payment_access(text,text),public.cvs_bank_target(text),public.cvs_bank_record(text,text,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.cvs_map_selection(text,text,text,uuid,jsonb),public.cvs_payment_access(text,text),
  public.cvs_bank_target(text),public.cvs_bank_pending(),public.cvs_begin_bank_check(text),public.cvs_bank_record(text,text,text,jsonb) to service_role;
grant execute on function public.create_cvs_checkout_order(uuid,text,uuid,jsonb,text) to anon,authenticated;
grant execute on function public.cvs_manage_shipment(text,text,jsonb,text) to authenticated;
grant execute on function public.cvs_public_shipment(text) to authenticated,service_role;

commit;
