-- After member pricing, professional sales/shipping, and assisted AUTO pricing.
begin;
set local lock_timeout = '5s';

alter table public.professional_memberships add column if not exists distributor_plan text;
alter table public.professional_memberships drop constraint if exists professional_memberships_distributor_plan_check;
alter table public.professional_memberships add constraint professional_memberships_distributor_plan_check
  check (distributor_plan is null or (role = 'distributor' and distributor_plan in ('wholesale', 'mixed')));

create table if not exists public.distributor_order_purchases (
  order_id text primary key references public.orders(id) on delete cascade,
  membership_id uuid not null references public.professional_memberships(id),
  amount numeric(14, 2) not null check (amount >= 0),
  invalidated_at timestamptz,
  imported boolean not null default false,
  recorded_by uuid references auth.users(id),
  recorded_at timestamptz not null default now()
);
alter table public.distributor_order_purchases enable row level security;
revoke all on public.distributor_order_purchases from public, anon, authenticated;
create index if not exists distributor_order_purchases_membership_idx
  on public.distributor_order_purchases(membership_id);

create or replace function public.distributor_contract(p_member_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with season as (
    select date_trunc('quarter', now() at time zone 'Asia/Taipei')::date as starts
  ), contract as (
    select m.id, m.started_on, m.distributor_plan as plan
    from public.professional_memberships m join public.profiles p on p.id = m.user_id
    where m.user_id = p_member_id and m.role = 'distributor' and p.role = 'distributor'
      and (now() at time zone 'Asia/Taipei')::date >= m.started_on
      and (m.ended_on is null or (now() at time zone 'Asia/Taipei')::date < m.ended_on)
    order by m.started_on desc limit 1
  ), totals as (
    select c.*, s.starts, coalesce(t.current_total, 0) as current_total,
      coalesce(t.prior_total, 0) as prior_total
    from contract c cross join season s
    cross join lateral (
      select
        sum(e.amount) filter (where o.paid_at >= s.starts::timestamp at time zone 'Asia/Taipei'
          and o.status in ('paid','preparing','ready_for_pickup','picked_up','shipped','delivered')) as current_total,
        sum(e.amount) filter (where o.paid_at < s.starts::timestamp at time zone 'Asia/Taipei'
          and (e.invalidated_at >= s.starts::timestamp at time zone 'Asia/Taipei'
            or (e.invalidated_at is null and o.status in ('paid','preparing','ready_for_pickup','picked_up','shipped','delivered')))) as prior_total
      from public.distributor_order_purchases e join public.orders o on o.id = e.order_id
      where c.plan = 'mixed' and o.user_id = p_member_id
        and o.paid_at >= (s.starts - interval '3 months') at time zone 'Asia/Taipei'
        and o.paid_at < (s.starts + interval '3 months') at time zone 'Asia/Taipei'
        and exists (select 1 from public.professional_memberships earned
          where earned.user_id = p_member_id and earned.distributor_plan = 'mixed'
            and (o.paid_at at time zone 'Asia/Taipei')::date >= earned.started_on
            and (earned.ended_on is null or (o.paid_at at time zone 'Asia/Taipei')::date < earned.ended_on))
    ) t
  )
  select jsonb_build_object('membership_id', id, 'plan', plan, 'started_on', started_on,
    'quarter_start', starts, 'quarter_total', current_total, 'carryover', prior_total >= 50000,
    'multiplier', case when plan = 'wholesale' or (plan = 'mixed' and (current_total >= 50000 or prior_total >= 50000)) then 0.65
      when plan = 'mixed' then 0.75 end)
  from totals;
$$;

create or replace function public.get_my_distributor_contract()
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.distributor_contract(auth.uid());
$$;

create or replace function public.get_admin_distributor_contract(p_member_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.has_backoffice_permission('members.read') then
    raise exception 'Member read access required' using errcode = '42501';
  end if;
  return public.distributor_contract(p_member_id);
end;
$$;

create or replace function public.save_admin_distributor_plan(p_membership_id uuid, p_plan text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  target public.professional_memberships%rowtype;
begin
  if auth.uid() is null or not public.has_backoffice_permission('members.write') then
    raise exception 'Member write access required' using errcode = '42501';
  end if;
  if p_plan is null or p_plan not in ('mixed', 'wholesale') then
    raise exception '請選擇有效的經銷簽約方案' using errcode = '22023';
  end if;
  select * into target from public.professional_memberships where id = p_membership_id for update;
  if not found or target.role <> 'distributor' or target.ended_on is not null then
    raise exception '找不到目前的經銷資格' using errcode = '22023';
  end if;
  if target.distributor_plan is not null and target.distributor_plan is distinct from p_plan and (
    exists (select 1 from public.distributor_order_purchases e where e.membership_id = target.id)
    or exists (select 1 from public.orders o where o.user_id = target.user_id
      and o.pricing_snapshot #>> '{distributor_contract,membership_id}' = target.id::text)
  ) then
    raise exception '本段資格已有採計或合約訂單；請在下一段資格設定新方案。' using errcode = '22023';
  end if;
  update public.professional_memberships set distributor_plan = p_plan where id = target.id;
  return public.distributor_contract(target.user_id);
end;
$$;

-- A catalog-level distributor override designates separately priced merchandise.
-- It retains its existing unit price and is omitted from the contract thresholds.
create or replace function public.distributor_contract_unit_price(
  p_contract jsonb, p_product public.products, p_professional_price numeric, p_previous_price numeric
) returns numeric language plpgsql immutable set search_path = '' as $$
begin
  if p_contract->>'plan' is null or p_product.distributor_price_multiplier is not null then
    return p_previous_price;
  end if;
  if coalesce(p_professional_price, 0) <= 0 then
    raise exception '商品缺少專業價，請聯絡客服確認。' using errcode = '22023';
  end if;
  return round(p_professional_price * (p_contract->>'multiplier')::numeric);
end;
$$;

create or replace function public.check_distributor_order_quantity(p_contract jsonb, p_items jsonb, p_additional boolean)
returns void language plpgsql stable set search_path = '' as $$
declare
  largest numeric;
  units numeric;
begin
  if p_contract->>'plan' is null or p_additional then return; end if;
  select coalesce(max(grouped.qty), 0), coalesce(sum(grouped.qty), 0) into largest, units
  from (
    select v.id, sum((line->>'qty')::numeric) as qty
    from jsonb_array_elements(p_items) line
    join public.product_variants v on v.id::text = line->>'variant_id'
    join public.products p on p.id = v.product_id
    where p.distributor_price_multiplier is null and coalesce(line->>'line_type', 'merchandise') <> 'gift'
    group by v.id
  ) grouped;
  if p_contract->>'plan' = 'wholesale' and largest < 20 then
    raise exception '批發首單同一規格須滿 20 件，目前最多 % 件。', largest using errcode = '22023';
  elsif p_contract->>'plan' = 'mixed' and units < 10 then
    raise exception '小額混發首單須滿 10 件，尚差 % 件。', 10-units using errcode = '22023';
  end if;
end;
$$;

create or replace function public.stamp_distributor_order_contract()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  contract jsonb;
begin
  if new.user_id is null or new.order_source not in ('online','admin_assisted') then return new; end if;
  contract := public.distributor_contract(new.user_id);
  if contract->>'plan' is not null then
    new.pricing_snapshot := coalesce(new.pricing_snapshot, '{}'::jsonb) || jsonb_build_object(
      'distributor_contract', jsonb_build_object('membership_id', contract->'membership_id',
        'plan', contract->'plan', 'multiplier', contract->'multiplier'));
  end if;
  return new;
end;
$$;
revoke all on function public.stamp_distributor_order_contract() from public, anon, authenticated;
drop trigger if exists trg_stamp_distributor_order_contract on public.orders;
create trigger trg_stamp_distributor_order_contract before insert on public.orders
  for each row execute function public.stamp_distributor_order_contract();

-- New orders freeze the undiscounted amount in a private table. A return keeps its
-- effective time so a whole-quarter carryover can be evaluated at the season boundary.
create or replace function public.record_distributor_order_purchase()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  contract jsonb;
  eligible_amount numeric;
begin
  if tg_op = 'UPDATE' then
    if new.status in ('returned','cancelled') and old.status is distinct from new.status then
      update public.distributor_order_purchases set invalidated_at = coalesce(invalidated_at, clock_timestamp())
      where order_id = new.id;
    elsif old.status in ('returned','cancelled') and new.status not in ('returned','cancelled') then
      update public.distributor_order_purchases set invalidated_at = null where order_id = new.id;
    end if;
    return new;
  end if;
  if new.user_id is null or new.order_source not in ('online','admin_assisted') then return new; end if;
  contract := new.pricing_snapshot->'distributor_contract';
  if contract->>'plan' is null then return new; end if;
  perform public.check_distributor_order_quantity(contract, new.items, new.shipping_group_id is not null);
  if new.shipping_group_id is null and new.subtotal - coalesce(new.discount, 0) < 5000 then
    raise exception '經銷首單折扣後商品小計須滿 NT$ 5,000。' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(new.items) line
    join public.product_variants v on v.id::text = line->>'variant_id'
    join public.products p on p.id = v.product_id
    where p.distributor_price_multiplier is null and coalesce(line->>'line_type','merchandise') <> 'gift'
      and (line->>'unit_price')::numeric is distinct from public.distributor_contract_unit_price(contract,p,v.pro_price,null)
  ) then
    raise exception '經銷方案折數已更新，請重新報價並確認。' using errcode = '40001';
  end if;
  if contract->>'plan' = 'mixed' then
    select coalesce(sum(v.pro_price * (line->>'qty')::numeric), 0) into eligible_amount
    from jsonb_array_elements(new.items) line
    join public.product_variants v on v.id::text = line->>'variant_id'
    join public.products p on p.id = v.product_id
    where p.distributor_price_multiplier is null and coalesce(line->>'line_type','merchandise') <> 'gift';
    insert into public.distributor_order_purchases(order_id, membership_id, amount)
    values(new.id, (contract->>'membership_id')::uuid, eligible_amount);
  end if;
  return new;
end;
$$;
drop trigger if exists trg_distributor_order_purchase on public.orders;
create trigger trg_distributor_order_purchase after insert or update of status on public.orders
  for each row execute function public.record_distributor_order_purchase();

-- Historical list prices and rounded net prices cannot establish the former
-- professional price. Import only amounts verified against the original order.
create or replace function public.import_distributor_order_purchase(p_member_id uuid, p_order_id text, p_amount numeric)
returns void language plpgsql security definer set search_path = '' as $$
declare
  customer_order public.orders%rowtype;
  membership uuid;
begin
  if auth.uid() is null or not public.has_backoffice_permission('members.write')
    or not public.has_backoffice_permission('orders.read') then
    raise exception 'Member and order access required' using errcode = '42501';
  end if;
  if p_amount is null or p_amount < 0 or p_amount >= 1000000000000 or p_amount <> round(p_amount,2) then
    raise exception '請輸入已核對的未折扣專業價金額' using errcode = '22023';
  end if;
  select * into customer_order from public.orders where id = btrim(p_order_id) and user_id = p_member_id for update;
  if not found or customer_order.paid_at is null
    or customer_order.status not in ('paid','preparing','ready_for_pickup','picked_up','shipped','delivered') then
    raise exception '僅可帶入已付清的有效訂單' using errcode = '22023';
  end if;
  select m.id into membership from public.professional_memberships m where m.user_id = customer_order.user_id
    and m.role = 'distributor' and m.distributor_plan = 'mixed'
    and (customer_order.paid_at at time zone 'Asia/Taipei')::date >= m.started_on
    and (m.ended_on is null or (customer_order.paid_at at time zone 'Asia/Taipei')::date < m.ended_on);
  if membership is null then raise exception '訂單付款日不在小額混發資格期間' using errcode = '22023'; end if;
  insert into public.distributor_order_purchases(order_id, membership_id, amount, imported, recorded_by)
  values(customer_order.id, membership, p_amount, true, auth.uid())
  on conflict (order_id) do update set amount = excluded.amount, recorded_by = excluded.recorded_by,
    recorded_at = now() where distributor_order_purchases.imported;
  if not found then raise exception '此訂單已自動採計' using errcode = '22023'; end if;
end;
$$;

revoke all on function public.distributor_contract(uuid), public.distributor_contract_unit_price(jsonb,public.products,numeric,numeric),
  public.check_distributor_order_quantity(jsonb,jsonb,boolean), public.record_distributor_order_purchase(),
  public.get_my_distributor_contract(), public.get_admin_distributor_contract(uuid),
  public.save_admin_distributor_plan(uuid,text), public.import_distributor_order_purchase(uuid,text,numeric)
  from public, anon, authenticated;
grant execute on function public.get_my_distributor_contract(), public.get_admin_distributor_contract(uuid),
  public.save_admin_distributor_plan(uuid,text), public.import_distributor_order_purchase(uuid,text,numeric) to authenticated;

create or replace function public.carry_distributor_plan_at_renewal()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role = 'distributor' and new.ended_on is null and new.distributor_plan is null
    and new.change_reason like 'annual_renewal_%' then
    select m.distributor_plan into new.distributor_plan from public.professional_memberships m
    where m.user_id = new.user_id and m.role = 'distributor' and m.ended_on = new.started_on
    order by m.started_on desc limit 1;
  end if;
  return new;
end;
$$;
revoke all on function public.carry_distributor_plan_at_renewal() from public, anon, authenticated;
drop trigger if exists trg_carry_distributor_plan_at_renewal on public.professional_memberships;
create trigger trg_carry_distributor_plan_at_renewal before insert or update of ended_on on public.professional_memberships
  for each row execute function public.carry_distributor_plan_at_renewal();

-- Patch only the pricing/validation points in the installed version. This keeps the
-- complete payment, wallet, promotion, inventory and idempotency pipelines in place.
create function pg_temp.distributor_patch(p_source text, p_anchor text, p_text text)
returns text language plpgsql as $$
begin
  if (length(p_source) - length(replace(p_source, p_anchor, ''))) / length(p_anchor) <> 1 then
    raise exception 'Unexpected distributor migration anchor: %', p_anchor;
  end if;
  return replace(p_source, p_anchor, p_text);
end;
$$;

do $migration$
declare
  source text;
  anchor text;
  signature regprocedure;
  base_signature regprocedure := 'public.quote_order_pricing_internal_20260916(jsonb,text)'::regprocedure;
  allocation_signature regprocedure := to_regprocedure('public.quote_order_pricing_allocation_base(jsonb,text)');
  base_hash text := md5(pg_get_functiondef(base_signature));
begin
  if allocation_signature is not null then
    if (select base_source_hash from public.automatic_price_allocation_settings where singleton) is distinct from base_hash then
      raise exception 'Installed automatic allocation authority is out of sync';
    end if;
  end if;
  foreach signature in array array[base_signature, allocation_signature] loop
    if signature is null then continue; end if;
    source := pg_get_functiondef(signature);
    if position('public.distributor_contract_unit_price' in source) > 0 then continue; end if;
    anchor := '  current_user_id uuid := auth.uid();';
    source := pg_temp.distributor_patch(source, anchor, anchor || ' distributor_contract_context jsonb;');
    anchor := '  for requested_item in';
    source := pg_temp.distributor_patch(source, anchor, $patch$
  if member_role = 'distributor' then distributor_contract_context := public.distributor_contract(current_user_id); end if;
$patch$ || anchor);
    anchor := '    if requested_item.value ? ''expected_unit_price''';
    source := pg_temp.distributor_patch(source, anchor, $patch$
    unit_price := public.distributor_contract_unit_price(distributor_contract_context, product_row, professional_price, unit_price);
$patch$ || anchor);
    execute source;
  end loop;
  if allocation_signature is not null then
    update public.automatic_price_allocation_settings set base_source_hash = md5(pg_get_functiondef(base_signature))
    where singleton and base_source_hash = base_hash and base_source_hash <> md5(pg_get_functiondef(base_signature));
  end if;

  source := pg_get_functiondef('public.quote_order_pricing_discount_v2(jsonb,text,text,text)'::regprocedure);
  if position('public.check_distributor_order_quantity' in source) = 0 then
    if position('and effective_merchandise_amount < 5000' in source) = 0 then
      raise exception 'Installed professional order minimum not found';
    end if;
    anchor := $anchor$    is_additional_order := appendable_group_id is not null;
  end if;$anchor$;
    source := pg_temp.distributor_patch(source, anchor, anchor || $patch$

  if member_role = 'distributor' then
    perform public.check_distributor_order_quantity(public.distributor_contract(auth.uid()), base_quote->'items', is_additional_order);
  end if;
$patch$);
    execute source;
  end if;

  source := pg_get_functiondef('public.quote_assisted_order(jsonb)'::regprocedure);
  if position('public.distributor_contract_unit_price' in source) = 0 then
    anchor := '  customer_id uuid;';
    source := pg_temp.distributor_patch(source, anchor, anchor || ' distributor_contract_context jsonb;');
    anchor := $anchor$  for entry in select value from jsonb_array_elements(p_payload->'items') loop$anchor$;
    source := pg_temp.distributor_patch(source, anchor, $patch$
  if customer_role = 'distributor' then distributor_contract_context := public.distributor_contract(customer_id); end if;
$patch$ || anchor);
    anchor := '    all_custom:=all_custom and coalesce(variant.is_custom_order,false);';
    source := pg_temp.distributor_patch(source, anchor, $patch$
    price := public.distributor_contract_unit_price(distributor_contract_context, product, variant.pro_price, price);
$patch$ || anchor);
    anchor := '  default_shipping:=(result->>''shipping'')::numeric;';
    source := pg_temp.distributor_patch(source, anchor, $patch$
  if distributor_contract_context->>'plan' is not null then
    perform public.check_distributor_order_quantity(distributor_contract_context, lines, false);
    if subtotal - (result->>'discount')::numeric < 5000 then
      raise exception '經銷首單折扣後商品小計須滿 NT$ 5,000。' using errcode='22023';
    end if;
    result := result || jsonb_build_object('distributor_contract', distributor_contract_context);
  end if;
$patch$ || anchor);
    execute source;
  end if;

  source := pg_get_functiondef('public.create_assisted_order(uuid,jsonb)'::regprocedure);
  if position('經銷合約商品須重新報價並確認' in source) = 0 then
    anchor := '  benefit_quote:=public.quote_assisted_order(p_payload);';
    source := pg_temp.distributor_patch(source, anchor, anchor || $patch$
  if benefit_quote #>> '{distributor_contract,plan}' is not null and not (p_payload ? 'expected_quote') then
    raise exception '經銷合約商品須重新報價並確認' using errcode = '22023';
  end if;
$patch$);
    execute source;
  end if;
end $migration$;

drop function pg_temp.distributor_patch(text,text,text);
notify pgrst, 'reload schema';
commit;
