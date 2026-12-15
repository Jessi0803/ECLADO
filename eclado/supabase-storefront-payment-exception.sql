-- Run after supabase-storefront-payment-followup.sql.
begin;

create table if not exists public.storefront_payment_exceptions (
  order_id text primary key references public.orders(id) on delete cascade,
  source_provider text not null unique references public.storefront_payment_followups(provider_order_no) on delete cascade,
  replacement_order_id text not null unique references public.orders(id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.storefront_payment_refunds (
  provider_order_no text primary key references public.storefront_payment_followups(provider_order_no) on delete cascade,
  order_id text not null references public.orders(id) on delete cascade,
  amount_cents bigint not null check (amount_cents>0),
  payment_method text not null,
  state text not null default 'pending' check (state in ('pending','submitted','returning','complete','failed')),
  refund_reference text,
  bank_observation text check (bank_observation in ('2A260','2A290')),
  last_changed_by uuid,
  next_check_at timestamptz,
  check_until timestamptz,
  check_lease uuid,
  updated_at timestamptz not null default now()
);
alter table public.storefront_payment_refunds drop constraint if exists storefront_payment_refunds_state_check;
alter table public.storefront_payment_refunds add constraint storefront_payment_refunds_state_check
  check (state in ('pending','submitted','returning','complete','failed'));
alter table public.storefront_payment_refunds add column if not exists next_check_at timestamptz,
  add column if not exists check_until timestamptz,add column if not exists check_lease uuid,
  add column if not exists bank_observation text check (bank_observation in ('2A260','2A290'));
create unique index if not exists storefront_payment_refund_reference on public.storefront_payment_refunds(refund_reference)
  where refund_reference is not null;
create index if not exists storefront_payment_refunds_open_order on public.storefront_payment_refunds(order_id)
  where state<>'complete';

create table if not exists public.storefront_payment_refund_events (
  id bigint generated always as identity primary key,
  provider_order_no text not null references public.storefront_payment_refunds(provider_order_no) on delete cascade,
  state text not null,
  refund_reference text not null,
  changed_by uuid,
  created_at timestamptz not null default now()
);
alter table public.storefront_payment_refund_events alter column changed_by drop not null;

alter table public.storefront_payment_exceptions enable row level security;
alter table public.storefront_payment_refunds enable row level security;
alter table public.storefront_payment_refund_events enable row level security;
revoke all on public.storefront_payment_exceptions,public.storefront_payment_refunds,public.storefront_payment_refund_events from public,anon,authenticated;
grant all on public.storefront_payment_exceptions,public.storefront_payment_refunds,public.storefront_payment_refund_events to service_role;

create or replace function public.storefront_exception_candidate(p_order_id text)
returns jsonb language sql security definer set search_path=public as $$
  select jsonb_build_object('provider',f.provider_order_no,'method',i.payment_method,'attemptNo',i.attempt_no,
    'replacementRequired',o.status='cancelled' or o.payment_due_at<=clock_timestamp())
  from public.orders o join public.order_payment_instructions i on i.order_id=o.id
  join public.storefront_payment_followups f on f.provider_order_no=i.provider_order_no
  where o.id=p_order_id and o.order_source='online' and o.status in ('unpaid','awaiting_confirm','cancelled')
    and o.payment_due_at is not null and o.payment_amount>0
    and i.delivery_state='released' and i.payment_state<>'paid'
    and i.payment_method in ('card','apple','google','atm')
    and (i.payment_method='atm' or i.link_expires_at<=clock_timestamp())
    and f.customer_report='unpaid' and f.state='missing' and f.review_at<=clock_timestamp()
    and not exists(select 1 from public.storefront_payment_exceptions e where e.order_id=o.id or e.replacement_order_id=o.id)
    and not exists(select 1 from public.order_payment_attempts a where a.order_id=o.id
      and (a.bank_paid_at is not null or a.payment_state='paid'));
$$;

-- Add a separate authorization to the existing locked renewal. A customer
-- report does not take the NOT_DELIVERED path and does not change bank status.
do $migration$
declare definition text;
begin
  definition:=pg_get_functiondef('public.begin_verified_order_payment_retry(text,text,text,boolean)'::regprocedure);
  if position('EXCEPTION_UNKNOWN' in definition)=0 then
    definition:=replace(definition,
      $$    or (instruction.payment_method='card'$$,
      $$    or (p_bank_pay_status='EXCEPTION_UNKNOWN' and storefront and exists(
        select 1 from public.storefront_payment_exceptions e where e.order_id=p_order_id
          and e.replacement_order_id=p_order_id and e.source_provider=p_provider_order_no))
    or (instruction.payment_method='card'$$);
    if position('EXCEPTION_UNKNOWN' in definition)=0 then raise exception 'Unexpected storefront renewal definition'; end if;
    execute definition;
  end if;
end $migration$;

create or replace function public.begin_storefront_exception_retry(p_order_id text,p_provider text,p_method text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare candidate jsonb;
begin
  perform 1 from public.orders where id=p_order_id for update;
  perform 1 from public.storefront_payment_followups where provider_order_no=p_provider for update;
  candidate:=public.storefront_exception_candidate(p_order_id);
  if candidate->>'provider' is distinct from p_provider or candidate->>'method' is distinct from p_method
    or coalesce((candidate->>'replacementRequired')::boolean,true) then
    raise exception '付款核對資料已更新，請重新讀取原訂單。' using errcode='55000';
  end if;
  insert into public.storefront_payment_exceptions(order_id,source_provider,replacement_order_id)
    values(p_order_id,p_provider,p_order_id);
  return public.begin_verified_order_payment_retry(p_order_id,p_provider,'EXCEPTION_UNKNOWN',true);
end;
$$;

create or replace function public.storefront_purchase_items(p_items jsonb)
returns jsonb language sql immutable set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(a) order by a.product,a.variant),'[]'::jsonb) from (
    select coalesce(line->>'product_id',line->>'id') as product,
      coalesce(line->>'variant_id',line->>'variantId','') as variant,sum((line->>'qty')::integer) as qty
    from jsonb_array_elements(p_items) line
    where coalesce(line->>'line_type','merchandise')<>'gift' group by 1,2
  ) a;
$$;

create or replace function public.link_storefront_payment_replacement(p_order_id text,p_replacement text,p_provider text,p_method text)
returns boolean language plpgsql security definer set search_path=public as $$
declare original public.orders%rowtype; replacement public.orders%rowtype; candidate jsonb; existing text;
begin
  if p_order_id=p_replacement then raise exception 'Invalid replacement order' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended('storefront-purchase:'||p_order_id,0));
  select * into original from public.orders where id=p_order_id for update;
  select * into replacement from public.orders where id=p_replacement for update;
  select replacement_order_id into existing from public.storefront_payment_exceptions where order_id=p_order_id;
  if existing=p_replacement and not exists(select 1 from public.order_payment_attempts a where a.order_id=p_order_id
    and (a.bank_paid_at is not null or a.payment_state='paid')) then return true; end if;
  candidate:=public.storefront_exception_candidate(p_order_id);
  if candidate->>'provider' is distinct from p_provider or candidate->>'method' is distinct from p_method
    or not coalesce((candidate->>'replacementRequired')::boolean,false)
    or replacement.order_source is distinct from 'online' or replacement.user_id is distinct from original.user_id
    or (original.user_id is null and (nullif(original.phone,'') is null
      or regexp_replace(original.phone,'[^0-9]','','g') is distinct from regexp_replace(replacement.phone,'[^0-9]','','g')
      or lower(original.email) is distinct from lower(replacement.email)))
    or not coalesce(replacement.status in ('unpaid','awaiting_confirm') and replacement.payment_due_at>clock_timestamp(),false)
    or coalesce(replacement.payment_amount,0)<=0 or public.storefront_purchase_items(original.items)='[]'::jsonb
    or public.storefront_purchase_items(original.items) is distinct from public.storefront_purchase_items(replacement.items)
    or exists(select 1 from public.order_payment_attempts where order_id=p_replacement)
    or exists(select 1 from public.storefront_payment_exceptions where order_id=p_replacement or replacement_order_id=p_replacement) then
    raise exception '原訂單或新訂單資料已更新，請重新查看付款核對。' using errcode='55000';
  end if;
  insert into public.storefront_payment_exceptions(order_id,source_provider,replacement_order_id)
    values(p_order_id,p_provider,p_replacement);
  return true;
end;
$$;

create or replace function public.assert_storefront_replacement_unpaid(p_order_id text)
returns void language plpgsql security definer set search_path=public as $$
declare original text;
begin
  select order_id into original from public.storefront_payment_exceptions
    where replacement_order_id=p_order_id and order_id<>p_order_id;
  if original is null then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('storefront-purchase:'||original,0));
  if exists(select 1 from public.order_payment_attempts where order_id=original
    and (bank_paid_at is not null or payment_state='paid')) then
    raise exception '原訂單已收到款項，請查看付款核對進度。' using errcode='55000';
  end if;
end;
$$;

do $migration$
declare signature text; definition text;
begin
  foreach signature in array array['public.claim_storefront_payment_attempt(text,text,text)',
    'public.write_storefront_payment_attempt(text,text,text,text,text,jsonb)',
    'public.begin_verified_order_payment_retry(text,text,text,boolean)'] loop
    definition:=pg_get_functiondef(signature::regprocedure);
    if position('assert_storefront_replacement_unpaid' in definition)=0 then
      if position(E'\nbegin\n' in definition)=0 then raise exception 'Unexpected storefront claim definition'; end if;
      definition:=replace(definition,E'\nbegin\n',E'\nbegin\n  perform public.assert_storefront_replacement_unpaid(p_order_id);\n');
      execute definition;
    end if;
  end loop;
end $migration$;

-- A late receipt on the closed order and a receipt on its replacement must
-- both see the other's committed result before classifying a second payment.
do $migration$
declare definition text;
begin
  definition:=pg_get_functiondef('public.settle_storefront_bank_receipt(text,text,bigint,text,text)'::regprocedure);
  if position('storefront-purchase:' in definition)=0 then
    definition:=replace(definition,$$  select * into target from public.orders where id=p_order_id for update;$$,
      $$  perform pg_advisory_xact_lock(hashtextextended('storefront-purchase:'||coalesce(
    (select order_id from public.storefront_payment_exceptions where replacement_order_id=p_order_id),p_order_id),0));
  select * into target from public.orders where id=p_order_id for update;$$);
    if position('storefront-purchase:' in definition)=0 then raise exception 'Unexpected storefront settlement definition'; end if;
    execute definition;
  end if;
end $migration$;

create or replace function public.sync_storefront_duplicate_refunds(p_order_id text)
returns void language plpgsql security definer set search_path=public as $$
declare related text; retained text;
begin
  select case when order_id=p_order_id then replacement_order_id else order_id end into related
    from public.storefront_payment_exceptions where order_id=p_order_id or replacement_order_id=p_order_id;
  select a.provider_order_no into retained from public.order_payment_attempts a
    where a.order_id in (p_order_id,related) and a.receipt_state in ('applied','observed')
      and a.bank_paid_at is not null and a.bank_amount_cents>0
    order by (a.receipt_state='applied') desc,a.bank_paid_at,a.provider_order_no limit 1;
  if retained is null then return; end if;

  insert into public.storefront_payment_followups(provider_order_no,order_id,state,next_check_at)
    select a.provider_order_no,a.order_id,'received',null from public.order_payment_attempts a
    where a.order_id in (p_order_id,related) and a.provider_order_no<>retained and a.receipt_state='review'
      and (a.receipt_issue='duplicate_payment' or (related<>p_order_id and a.receipt_issue='late_payment'))
      and a.bank_paid_at is not null and a.bank_amount_cents>0
    on conflict do nothing;
  insert into public.storefront_payment_refunds(provider_order_no,order_id,amount_cents,payment_method)
    select a.provider_order_no,a.order_id,a.bank_amount_cents,a.payment_method from public.order_payment_attempts a
    where a.order_id in (p_order_id,related) and a.provider_order_no<>retained and a.receipt_state='review'
      and (a.receipt_issue='duplicate_payment' or (related<>p_order_id and a.receipt_issue='late_payment'))
      and a.bank_paid_at is not null and a.bank_amount_cents>0
    on conflict do nothing;
end;
$$;

create or replace function public.queue_storefront_refund()
returns trigger language plpgsql security definer set search_path=public as $$
declare replacement text;
begin
  if new.bank_paid_at is null then return new; end if;
  select replacement_order_id into replacement from public.storefront_payment_exceptions
    where order_id=new.order_id and replacement_order_id<>order_id;
  if replacement is not null then
    update public.order_payment_instructions set payment_state='paid',updated_at=clock_timestamp()
      where order_id=replacement and payment_state<>'paid';
  end if;
  if new.receipt_state in ('applied','observed','review') then
    perform public.sync_storefront_duplicate_refunds(new.order_id);
  end if;
  return new;
end;
$$;
drop trigger if exists queue_storefront_refund on public.order_payment_attempts;
create trigger queue_storefront_refund after update of receipt_state,receipt_issue on public.order_payment_attempts
  for each row execute function public.queue_storefront_refund();

do $backfill$
declare candidate text;
begin
  for candidate in select distinct a.order_id from public.order_payment_attempts a
    join public.orders o on o.id=a.order_id and o.order_source='online'
    where a.receipt_issue in ('duplicate_payment','late_payment') and a.bank_paid_at is not null loop
    perform public.sync_storefront_duplicate_refunds(candidate);
  end loop;
end $backfill$;

drop function if exists public.get_admin_storefront_payment_followups();
create or replace function public.get_admin_storefront_payment_followups(p_order_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare related text;
begin
  if auth.uid() is null or public.has_backoffice_permission('orders.read') is distinct from true then
    raise exception 'Order read permission required' using errcode='42501';
  end if;
  select case when order_id=p_order_id then replacement_order_id else order_id end into related
    from public.storefront_payment_exceptions where order_id=p_order_id or replacement_order_id=p_order_id;
  return jsonb_build_object(
    'retained',(select to_jsonb(a) from (
      select order_id,provider_order_no,payment_method,bank_amount_cents as amount_cents
        from public.order_payment_attempts where order_id in (p_order_id,related) and receipt_state in ('applied','observed')
          and bank_paid_at is not null and bank_amount_cents>0
        order by (receipt_state='applied') desc,bank_paid_at,provider_order_no limit 1) a),
    'issues',coalesce((select jsonb_agg(to_jsonb(a)) from (
      select a.order_id,a.provider_order_no,a.receipt_issue as issue from public.order_payment_attempts a
        where a.order_id in (p_order_id,related) and a.bank_paid_at is not null and a.receipt_issue is not null
          and not exists (select 1 from public.storefront_payment_refunds r where r.provider_order_no=a.provider_order_no)
        order by a.bank_paid_at desc) a),'[]'::jsonb),
    'reviews',coalesce((select jsonb_agg(to_jsonb(r)) from (
      select f.order_id,f.provider_order_no,f.state,f.customer_report,f.checked_at,(f.stop_at<=now()) as review_ended
      from public.storefront_payment_followups f where f.order_id=p_order_id and f.review_at<=now()
        and (f.customer_report is not null or (f.stop_at<=now() and f.state in ('checking','missing','unavailable')))
        and f.state in ('checking','missing','unavailable','payable')
      order by f.review_at limit 50) r),'[]'::jsonb),
    'refunds',coalesce((select jsonb_agg(to_jsonb(r)) from (
      select provider_order_no,order_id,amount_cents,payment_method,state,refund_reference,bank_observation,updated_at
      from public.storefront_payment_refunds where order_id in (p_order_id,related)
      order by (state='complete'),updated_at desc) r),'[]'::jsonb));
end;
$$;

create or replace function public.record_storefront_payment_refund(p_provider text,p_state text,p_reference text)
returns boolean language plpgsql security definer set search_path=public as $$
declare refund public.storefront_payment_refunds%rowtype;
begin
  if auth.uid() is null or public.has_backoffice_permission('orders.write') is distinct from true
    or not exists(select 1 from public.admin_users where user_id=auth.uid() and active and role in ('admin','super_admin')) then
    raise exception 'Refund management permission required' using errcode='42501';
  end if;
  if not coalesce(p_state in ('submitted','complete','failed'),false)
    or not coalesce(btrim(p_reference) ~ '^[[:alnum:]_./-]{1,80}$',false) then
    raise exception '請填寫退款結果及退款參考編號。' using errcode='22023';
  end if;
  select * into refund from public.storefront_payment_refunds where provider_order_no=p_provider for update;
  if not found then raise exception '找不到退款案件。' using errcode='P0002'; end if;
  if refund.state=p_state and refund.refund_reference=btrim(p_reference) then return true; end if;
  if refund.state='complete' or (p_state='complete' and refund.state not in ('submitted','returning'))
    or (refund.state in ('submitted','returning') and (refund.refund_reference is distinct from btrim(p_reference)
      or (refund.state='returning' and p_state='submitted'))) then
    raise exception '退款紀錄已更新，請先核對原退款單號。' using errcode='55000';
  end if;
  update public.storefront_payment_refunds set state=p_state,refund_reference=btrim(p_reference),
    last_changed_by=auth.uid(),updated_at=clock_timestamp(),check_lease=null,bank_observation=null,
    next_check_at=case when p_state='submitted' then clock_timestamp() end,
    check_until=case when p_state='submitted' then clock_timestamp()+interval '7 days' end
    where provider_order_no=p_provider;
  insert into public.storefront_payment_refund_events(provider_order_no,state,refund_reference,changed_by)
    values(p_provider,p_state,btrim(p_reference),auth.uid());
  return true;
end;
$$;

create or replace function public.claim_storefront_refund_checks()
returns jsonb language sql security definer set search_path=public,extensions as $$
  with due as (
    select provider_order_no from public.storefront_payment_refunds
    where state in ('submitted','returning') and next_check_at<=clock_timestamp() and check_until>clock_timestamp()
    order by next_check_at limit 4 for update skip locked
  ), claimed as (
    update public.storefront_payment_refunds r set check_lease=gen_random_uuid(),next_check_at=clock_timestamp()+interval '10 minutes'
    from due where r.provider_order_no=due.provider_order_no
    returning r.provider_order_no,r.refund_reference,r.amount_cents,r.check_lease,r.payment_method
  ) select coalesce(jsonb_agg(to_jsonb(claimed)),'[]'::jsonb) from claimed;
$$;

drop function if exists public.finish_storefront_refund_check(text,uuid,text);
create or replace function public.finish_storefront_refund_check(p_provider text,p_lease uuid,p_state text,p_observation text default null)
returns boolean language plpgsql security definer set search_path=public as $$
declare refund public.storefront_payment_refunds%rowtype; next_state text; next_observation text;
begin
  if not coalesce(p_state in ('submitted','returning','complete','failed'),false) then raise exception 'Invalid refund status' using errcode='22023'; end if;
  if p_observation is not null and (p_state<>'submitted' or p_observation not in ('2A260','2A290')) then
    raise exception 'Invalid unresolved refund observation' using errcode='22023';
  end if;
  select * into refund from public.storefront_payment_refunds
    where provider_order_no=p_provider and check_lease=p_lease and state in ('submitted','returning') for update;
  if not found then return false; end if;
  next_state:=case when refund.state='returning' and p_state='submitted' then 'returning' else p_state end;
  -- A summary can warn staff, but does not identify which refund failed.
  next_observation:=case when p_state='submitted' then coalesce(p_observation,refund.bank_observation) end;
  update public.storefront_payment_refunds set state=next_state,check_lease=null,bank_observation=next_observation,
    next_check_at=case when next_state in ('submitted','returning') then clock_timestamp()+interval '6 hours' end,
    updated_at=case when next_state=refund.state and next_observation is not distinct from refund.bank_observation
      then updated_at else clock_timestamp() end
    where provider_order_no=p_provider;
  if next_state<>refund.state then
    insert into public.storefront_payment_refund_events(provider_order_no,state,refund_reference)
      values(p_provider,next_state,refund.refund_reference);
  end if;
  return true;
end;
$$;

revoke all on function public.storefront_exception_candidate(text),public.begin_storefront_exception_retry(text,text,text),
  public.storefront_purchase_items(jsonb),public.link_storefront_payment_replacement(text,text,text,text),
  public.assert_storefront_replacement_unpaid(text),
  public.claim_storefront_refund_checks(),public.finish_storefront_refund_check(text,uuid,text,text),
  public.sync_storefront_duplicate_refunds(text),public.queue_storefront_refund(),public.get_admin_storefront_payment_followups(text),
  public.record_storefront_payment_refund(text,text,text) from public,anon,authenticated;
grant execute on function public.storefront_exception_candidate(text), public.begin_storefront_exception_retry(text,text,text),
  public.link_storefront_payment_replacement(text,text,text,text),public.claim_storefront_refund_checks(),
  public.finish_storefront_refund_check(text,uuid,text,text) to service_role;
grant execute on function public.get_admin_storefront_payment_followups(text),public.record_storefront_payment_refund(text,text,text) to authenticated;

notify pgrst,'reload schema';
commit;
