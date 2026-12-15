-- Run after supabase-storefront-payment-settlement.sql.
begin;

create table if not exists public.storefront_payment_followups (
  provider_order_no text primary key references public.order_payment_attempts(provider_order_no) on delete cascade,
  order_id text not null references public.orders(id) on delete cascade,
  state text not null default 'checking' check (state in ('checking','unavailable','missing','payable','terminal','received')),
  customer_report text check (customer_report in ('unpaid','charged','unsure')),
  review_at timestamptz not null default (now()+interval '15 minutes'),
  stop_at timestamptz not null default (now()+interval '3 days'),
  next_check_at timestamptz default (now()+interval '2 minutes'),
  checked_at timestamptz,
  check_count integer not null default 0,
  check_lease uuid,
  lease_until timestamptz
);
create index if not exists storefront_payment_followups_due on public.storefront_payment_followups(next_check_at)
  where next_check_at is not null;
create index if not exists storefront_payment_followups_order on public.storefront_payment_followups(order_id);

create table if not exists public.storefront_payment_notices (
  provider_order_no text not null references public.storefront_payment_followups(provider_order_no) on delete cascade,
  -- Historical review and refund notices are retained for audit.
  kind text not null check (kind in ('review','resume','refund_complete')),
  next_send_at timestamptz not null default now(),
  first_attempt_at timestamptz,
  lease uuid,
  sent_at timestamptz,
  primary key (provider_order_no,kind)
);
alter table public.storefront_payment_notices add column if not exists first_attempt_at timestamptz;

alter table public.storefront_payment_followups enable row level security;
alter table public.storefront_payment_notices enable row level security;
revoke all on public.storefront_payment_followups,public.storefront_payment_notices from public,anon,authenticated;
grant all on public.storefront_payment_followups,public.storefront_payment_notices to service_role;

create or replace function public.queue_storefront_payment_followup()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if new.bank_paid_at is not null then
    update public.storefront_payment_followups set state='received',next_check_at=null,check_lease=null,lease_until=null
      where provider_order_no=new.provider_order_no;
  elsif (new.superseded_at is not null or new.payment_url is not null)
    and exists(select 1 from public.orders where id=new.order_id and order_source='online') then
    insert into public.storefront_payment_followups(provider_order_no,order_id)
    values(new.provider_order_no,new.order_id) on conflict do nothing;
  end if;
  return new;
end;
$$;
drop trigger if exists queue_storefront_payment_followup on public.order_payment_attempts;
create trigger queue_storefront_payment_followup after insert or update of superseded_at,payment_url,bank_paid_at
  on public.order_payment_attempts for each row execute function public.queue_storefront_payment_followup();

-- Backfill only current, recently payable storefront instructions. Older attempts
-- can be enrolled explicitly when their owner requests a review.
insert into public.storefront_payment_followups(provider_order_no,order_id)
select a.provider_order_no,a.order_id from public.order_payment_attempts a
join public.order_payment_instructions i on i.order_id=a.order_id and i.provider_order_no=a.provider_order_no
join public.orders o on o.id=a.order_id
where o.order_source='online' and o.status in ('unpaid','awaiting_confirm')
  and i.delivery_state='released' and a.bank_paid_at is null and a.payment_state<>'paid'
on conflict do nothing;

create or replace function public.storefront_payment_review(p_order_id text,p_report text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  target public.orders%rowtype;
  instruction public.order_payment_instructions%rowtype;
  followup public.storefront_payment_followups%rowtype;
begin
  select * into target from public.orders where id=p_order_id and order_source='online' for update;
  if not found then return null; end if;
  select * into instruction from public.order_payment_instructions where order_id=p_order_id;
  if not found or instruction.delivery_state in ('preparing','retryable') then return null; end if;
  if p_report is not null then
    if p_report not in ('unpaid','charged','unsure') then raise exception 'Invalid payment report' using errcode='22023'; end if;
    insert into public.storefront_payment_followups as current(provider_order_no,order_id,customer_report,next_check_at)
      select provider_order_no,order_id,p_report,clock_timestamp() from public.order_payment_attempts
      where order_id=p_order_id and provider_order_no=coalesce(instruction.provider_order_no,p_order_id)
      on conflict (provider_order_no) do update set customer_report=case
        when current.customer_report in ('charged','unsure') and excluded.customer_report='unpaid' then current.customer_report
        else excluded.customer_report end,
        next_check_at=case when current.customer_report is null and current.state not in ('terminal','received')
          and current.stop_at>clock_timestamp() then least(current.next_check_at,clock_timestamp()) else current.next_check_at end;
  end if;
  select * into followup from public.storefront_payment_followups
    where provider_order_no=coalesce(instruction.provider_order_no,p_order_id);
  if not found then
    if not exists(select 1 from public.order_payment_attempts where order_id=p_order_id
      and provider_order_no=coalesce(instruction.provider_order_no,p_order_id)) then return null; end if;
    return jsonb_build_object('state',case when instruction.payment_state='paid' then 'received' else 'checking' end,
      'reviewDue',false,'active',false,'attemptNo',instruction.attempt_no,'method',instruction.payment_method);
  end if;
  return jsonb_build_object('state',case when instruction.payment_state='paid' then 'received' else followup.state end,
    'reported',followup.customer_report,'reviewDue',followup.review_at<=clock_timestamp(),
    'active',followup.next_check_at is not null and followup.stop_at>clock_timestamp(),
    'canResume',followup.state='terminal' and instruction.payment_state<>'paid'
      and target.payment_due_at>clock_timestamp() and target.status in ('unpaid','awaiting_confirm'),
    'attemptNo',instruction.attempt_no,'method',instruction.payment_method);
end;
$$;

create or replace function public.claim_storefront_payment_checks()
returns jsonb language sql security definer set search_path=public,extensions as $$
  with due as (
    select f.provider_order_no from public.storefront_payment_followups f join public.order_payment_attempts a using(provider_order_no)
    where f.next_check_at<=clock_timestamp() and f.stop_at>clock_timestamp()
      and (f.lease_until is null or f.lease_until<=clock_timestamp()) and a.bank_paid_at is null
    order by f.next_check_at limit 8 for update of f skip locked
  ), claimed as (
    update public.storefront_payment_followups f set check_lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '2 minutes'
    from due where f.provider_order_no=due.provider_order_no
    returning f.provider_order_no,f.order_id,f.check_lease
  )
  select coalesce(jsonb_agg(to_jsonb(claimed)||jsonb_build_object('payment_method',a.payment_method)),'[]'::jsonb)
    from claimed join public.order_payment_attempts a using(provider_order_no);
$$;

create or replace function public.finish_storefront_payment_check(p_provider text,p_lease uuid,p_state text)
returns boolean language plpgsql security definer set search_path=public as $$
declare row public.storefront_payment_followups%rowtype;
begin
  if p_state not in ('unavailable','missing','payable','terminal') then raise exception 'Invalid bank state' using errcode='22023'; end if;
  update public.storefront_payment_followups f set state=p_state,checked_at=clock_timestamp(),check_count=f.check_count+1,
    next_check_at=case when p_state='terminal' then null
      else least(f.stop_at,clock_timestamp()+case when f.check_count<3 then interval '2 minutes'
        when f.check_count<6 then interval '15 minutes' else interval '6 hours' end,
        (select o.payment_due_at-interval '5 minutes' from public.orders o where o.id=f.order_id
          and o.payment_due_at>clock_timestamp()+interval '5 minutes')) end,
    check_lease=null,lease_until=null
    where f.provider_order_no=p_provider and f.check_lease=p_lease and f.state<>'received'
    returning * into row;
  if not found then return false; end if;
  if p_state='terminal' and row.customer_report is not null and exists(select 1 from public.order_payment_instructions i
    join public.orders o on o.id=i.order_id
    where i.order_id=row.order_id and i.provider_order_no=row.provider_order_no and i.payment_state<>'paid'
      and o.status in ('unpaid','awaiting_confirm') and o.payment_due_at>clock_timestamp()) then
    insert into public.storefront_payment_notices(provider_order_no,kind) values(p_provider,'resume') on conflict do nothing;
  end if;
  return true;
end;
$$;

create or replace function public.claim_storefront_payment_notices()
returns jsonb language sql security definer set search_path=public,extensions as $$
  with due as (
    select n.provider_order_no,n.kind from public.storefront_payment_notices n
    join public.storefront_payment_followups f using(provider_order_no)
    join public.orders o on o.id=f.order_id
    where n.sent_at is null and n.next_send_at<=clock_timestamp()
      and (n.first_attempt_at is null or n.first_attempt_at>clock_timestamp()-interval '23 hours')
      and n.kind='resume' and f.state='terminal'
      and not exists(select 1 from public.order_payment_attempts a where a.order_id=o.id and a.bank_paid_at is not null)
      and exists(select 1 from public.order_payment_instructions i where i.order_id=o.id and i.provider_order_no=f.provider_order_no)
      and o.status in ('unpaid','awaiting_confirm') and o.payment_due_at>clock_timestamp()
    order by n.next_send_at limit 8 for update of n skip locked
  ), claimed as (
    update public.storefront_payment_notices n set lease=gen_random_uuid(),next_send_at=clock_timestamp()+interval '5 minutes',
      first_attempt_at=coalesce(n.first_attempt_at,clock_timestamp())
    from due where n.provider_order_no=due.provider_order_no and n.kind=due.kind returning n.provider_order_no,n.kind,n.lease
  )
  select coalesce(jsonb_agg(to_jsonb(claimed)||jsonb_build_object('order_id',f.order_id)),'[]'::jsonb)
    from claimed join public.storefront_payment_followups f using(provider_order_no);
$$;

create or replace function public.finish_storefront_payment_notice(p_provider text,p_kind text,p_lease uuid,p_sent boolean)
returns void language sql security definer set search_path=public as $$
  update public.storefront_payment_notices set sent_at=case when p_sent then clock_timestamp() end,
    next_send_at=clock_timestamp()+interval '15 minutes',lease=null
  where provider_order_no=p_provider and kind=p_kind and lease=p_lease and sent_at is null;
$$;

revoke all on function public.queue_storefront_payment_followup(),
  public.storefront_payment_review(text,text),public.claim_storefront_payment_checks(),
  public.finish_storefront_payment_check(text,uuid,text),public.claim_storefront_payment_notices(),
  public.finish_storefront_payment_notice(text,text,uuid,boolean) from public,anon,authenticated;
grant execute on function public.storefront_payment_review(text,text),public.claim_storefront_payment_checks(),
  public.finish_storefront_payment_check(text,uuid,text),public.claim_storefront_payment_notices(),
  public.finish_storefront_payment_notice(text,text,uuid,boolean) to service_role;

notify pgrst,'reload schema';
commit;
