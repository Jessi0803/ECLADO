-- TEST only. The existing verified carrier callback writes the outbox in the same transaction.
begin;
set local lock_timeout='5s';

create table if not exists public.cvs_shipment_notices_test (
  order_id text not null,
  box integer not null,
  message_key uuid not null default gen_random_uuid(),
  payload jsonb not null,
  line_target text,
  email_target text,
  channel text not null check(channel in ('line','email')),
  state text not null default 'pending' check(state in ('pending','sending','sent','simulated','failed','unknown')),
  attempts integer not null default 0,
  next_run_at timestamptz not null default now(),
  lease_token uuid,
  lease_until timestamptz,
  started_at timestamptz,
  finished_at timestamptz,
  last_result text,
  line_result text,
  primary key (order_id,box),
  unique (message_key),
  foreign key (order_id,box) references public.cvs_ecpay_label_test(order_id,box) on delete cascade
);
alter table public.cvs_shipment_notices_test enable row level security;
revoke all on public.cvs_shipment_notices_test from public,anon,authenticated,service_role;
create index if not exists cvs_shipment_notices_test_ready on public.cvs_shipment_notices_test(next_run_at)
  where state in ('pending','sending');

create or replace function public.cvs_queue_shipment_notice_test()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  insert into public.cvs_shipment_notices_test(order_id,box,payload,line_target,email_target,channel)
  select o.id,new.box,jsonb_build_object('kind','cvs_shipment','orderId',o.id,'box',new.box,
      'boxCount',coalesce(o.cvs_box_count,1),'carrier',o.cvs_store->>'carrier','store',o.cvs_store->>'name',
      'tracking',b.tracking,'guest',o.user_id is null),
    nullif(trim(p.line_user_id),''),nullif(trim(o.email),''),
    case when nullif(trim(p.line_user_id),'') is not null then 'line' else 'email' end
  from public.orders o
    join public.order_shipment_boxes b on b.order_id=o.id and b.box_no=new.box
    left join public.profiles p on p.id=o.user_id
  where o.id=new.order_id and o.fulfillment_method='cvs_pickup'
    and o.cvs_store->>'provider'='ecpay' and o.status in ('paid','preparing','shipped')
    and ((new.provider_status_code=2068 and o.cvs_store->>'carrier'='7eleven')
      or (new.provider_status_code=3032 and o.cvs_store->>'carrier'='family'))
  on conflict (order_id,box) do nothing;
  return new;
end $$;
revoke all on function public.cvs_queue_shipment_notice_test() from public,anon,authenticated,service_role;
drop trigger if exists cvs_queue_first_shipment_notice_test on public.cvs_ecpay_label_test;
create trigger cvs_queue_first_shipment_notice_test
  after update of handed_off_at on public.cvs_ecpay_label_test for each row
  when (old.handed_off_at is null and new.handed_off_at is not null and new.progress='shipped')
  execute function public.cvs_queue_shipment_notice_test();

create or replace function public.cvs_claim_shipment_notice_test()
returns jsonb language plpgsql security definer set search_path='' as $$
declare n public.cvs_shipment_notices_test%rowtype;
begin
  -- Close abandoned jobs before their provider's retry-key window expires.
  update public.cvs_shipment_notices_test set state='unknown',last_result='retry_window_expired',
    lease_token=null,lease_until=null,finished_at=now(),line_target=null,email_target=null
    where state in ('pending','sending') and started_at<now()-interval '20 hours'
      and coalesce(lease_until,now())<=now();

  update public.cvs_shipment_notices_test notice set state='sending',
    attempts=notice.attempts+1,started_at=coalesce(notice.started_at,now()),
    lease_token=gen_random_uuid(),lease_until=now()+interval '1 minute'
  where (notice.order_id,notice.box)=(
    select q.order_id,q.box from public.cvs_shipment_notices_test q
    where q.state in ('pending','sending') and q.next_run_at<=now()
      and coalesce(q.lease_until,now())<=now()
    order by q.next_run_at,q.order_id,q.box for update skip locked limit 1
  ) returning * into n;
  if not found then return null; end if;
  return jsonb_build_object('key',n.message_key,'lease',n.lease_token,'channel',n.channel,'payload',n.payload,
    'target',case when n.channel='line' then n.line_target else n.email_target end);
end $$;

create or replace function public.cvs_finish_shipment_notice_test(p_key uuid,p_lease uuid,p_result text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  n public.cvs_shipment_notices_test%rowtype;
  next_state text;
begin
  select * into n from public.cvs_shipment_notices_test where message_key=p_key and lease_token=p_lease
    and state='sending' for update;
  if not found then return false; end if;

  if n.channel='line' and p_result in ('line_unavailable','line_rate_limited','line_rejected') and n.email_target is not null then
    update public.cvs_shipment_notices_test set channel='email',state='pending',attempts=0,started_at=null,
      line_result=p_result,next_run_at=now(),lease_token=null,lease_until=null
      where order_id=n.order_id and box=n.box;
    return true;
  end if;
  next_state:=case
    when p_result='accepted' then 'sent'
    when p_result='simulated' then 'simulated'
    when p_result in ('ambiguous','line_server_error') and n.attempts>=4 then 'unknown'
    when p_result='transient' and n.attempts>=4 then 'failed'
    when p_result in ('ambiguous','line_server_error','transient') then 'pending'
    else 'failed'
  end;
  update public.cvs_shipment_notices_test set state=next_state,last_result=p_result,
    next_run_at=now()+interval '1 minute'*n.attempts,lease_token=null,lease_until=null,
    finished_at=case when next_state<>'pending' then now() end,
    line_target=case when next_state='pending' then line_target end,
    email_target=case when next_state='pending' then email_target end
    where order_id=n.order_id and box=n.box;
  return true;
end $$;
revoke all on function public.cvs_claim_shipment_notice_test() from public,anon,authenticated,service_role;
revoke all on function public.cvs_finish_shipment_notice_test(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.cvs_claim_shipment_notice_test() to service_role;
grant execute on function public.cvs_finish_shipment_notice_test(uuid,uuid,text) to service_role;

notify pgrst,'reload schema';
commit;
