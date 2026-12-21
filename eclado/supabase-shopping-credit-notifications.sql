begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table public.shopping_credit_notifications (
  id uuid primary key default gen_random_uuid(),
  ledger_id bigint not null unique references public.shopping_credit_ledger (id),
  status text not null default 'pending' check (status in ('pending','sending','retry','sent','failed','unknown')),
  channel text check (channel in ('line','email')),
  attempts integer not null default 0 check (attempts between 0 and 3),
  first_attempt_at timestamptz,
  next_attempt_at timestamptz not null default clock_timestamp(),
  lease_token uuid,
  target_fingerprint text,
  payload jsonb,
  result text,
  sent_at timestamptz
);
create index shopping_credit_notifications_due_idx
  on public.shopping_credit_notifications (next_attempt_at, id) where status in ('pending','sending','retry');
alter table public.shopping_credit_notifications enable row level security;
revoke all on public.shopping_credit_notifications from public, anon, authenticated, service_role;

-- Record only a ledger reference. The worker sees it after commit, including
-- any lot expiry that the issuing function sets after the ledger INSERT.
create function public.queue_shopping_credit_notification()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.shopping_credit_notifications (ledger_id) values (new.id);
  return new;
end;
$$;
revoke all on function public.queue_shopping_credit_notification() from public, anon, authenticated, service_role;

create trigger trg_queue_shopping_credit_notification
  after insert on public.shopping_credit_ledger for each row
  when (new.event_type = 'grant' and (new.actor_user_id is not null
    or new.reason_code in ('course_pro_grant','course_delegated_grant','shipping_refund')))
  execute function public.queue_shopping_credit_notification();

create function public.claim_shopping_credit_notification(p_line_available boolean, p_email_from text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  notice public.shopping_credit_notifications%rowtype;
  entry public.shopping_credit_ledger%rowtype;
  line_target text;
  email_target text;
  route text;
  target text;
  fingerprint text;
  token uuid;
  message_payload jsonb;
  course_name text;
  expiry date;
  claimed_at timestamptz := clock_timestamp();
begin
  for notice in select * from public.shopping_credit_notifications
    where status in ('pending','sending','retry') and next_attempt_at <= claimed_at
    order by next_attempt_at, id limit 25 for update skip locked
  loop
    select * into strict entry from public.shopping_credit_ledger where id = notice.ledger_id;
    select nullif(btrim(p.line_user_id), ''),
      case when btrim(p.email) ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
        and lower(btrim(p.email)) not like 'line.%@ecladotaiwan.com' then btrim(p.email) end
      into line_target, email_target from public.profiles p where p.id = entry.user_id;

    route := coalesce(notice.channel, case when p_line_available and line_target is not null then 'line' else 'email' end);
    target := case when route = 'line' and p_line_available then line_target
      when route = 'email' and nullif(btrim(p_email_from), '') is not null then email_target end;
    fingerprint := md5(jsonb_build_array(route, target, case when route = 'email' then p_email_from end)::text);
    if notice.attempts >= 3 or notice.first_attempt_at < claimed_at - interval '1 hour'
      or (notice.target_fingerprint is not null and fingerprint <> notice.target_fingerprint) then
      update public.shopping_credit_notifications set status = 'unknown', result = 'delivery_unconfirmed',
        lease_token = null where id = notice.id;
      continue;
    end if;
    if target is null then
      update public.shopping_credit_notifications set status = 'failed', result = 'no_channel',
        lease_token = null where id = notice.id;
      continue;
    end if;

    message_payload := notice.payload;
    if message_payload is null then
      select lot.expires_on into expiry from public.shopping_credit_lots lot where lot.grant_entry_id = entry.id;
      if entry.reason_code in ('course_pro_grant','course_delegated_grant') then
        select o.course_name into course_name from public.course_orders o
        where o.id = (entry.metadata->>'course_order_id')::uuid;
      end if;
      message_payload := jsonb_build_object('kind','shopping_credit', 'template_version',1,
        'source', case entry.reason_code when 'course_pro_grant' then 'course'
          when 'course_delegated_grant' then 'course_delegated' when 'shipping_refund' then 'shipping' else 'manual' end,
        'amount', entry.amount, 'available_balance', public.available_shopping_credit(entry.user_id),
        'expires_on', expiry, 'course_name', course_name,
        'order_id', case when entry.reason_code = 'shipping_refund' then entry.order_id end);
    end if;

    token := gen_random_uuid();
    update public.shopping_credit_notifications set status = 'sending', channel = route, attempts = attempts + 1,
      first_attempt_at = coalesce(first_attempt_at, claimed_at), next_attempt_at = claimed_at + interval '2 minutes',
      target_fingerprint = fingerprint, payload = message_payload, lease_token = token where id = notice.id;
    return jsonb_build_object('id',notice.id,'lease_token',token,'channel',route,'target',target,
      'key',notice.id,'from',p_email_from,'payload',message_payload);
  end loop;
  return null;
end;
$$;

create function public.complete_shopping_credit_notification(p_id uuid, p_token uuid, p_result text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  notice public.shopping_credit_notifications%rowtype;
  completed_at timestamptz := clock_timestamp();
  fallback boolean;
  next_status text;
begin
  if p_result is null or p_result not in ('accepted','line_rejected','line_unavailable','line_server_error',
    'line_rate_limited','transient','ambiguous','permanent','configuration') then
    raise exception 'Invalid shopping credit notice result' using errcode = '22023';
  end if;
  select * into notice from public.shopping_credit_notifications where id = p_id for update;
  if not found or notice.status <> 'sending' or notice.lease_token is distinct from p_token
    or notice.next_attempt_at <= completed_at then return false; end if;

  -- An uncertain LINE response can already represent an accepted push. Keep
  -- the same provider key on a retry and only fall back on a definitive miss.
  fallback := notice.channel = 'line' and notice.attempts = 1 and p_result in ('line_rejected','line_unavailable');
  next_status := case when p_result = 'accepted' then 'sent'
    when fallback then 'retry'
    when p_result in ('permanent','configuration') then 'failed'
    when notice.attempts >= 3 and p_result in ('transient','line_rate_limited') then 'failed'
    when notice.attempts >= 3 then 'unknown' else 'retry' end;
  update public.shopping_credit_notifications set status = next_status, result = p_result, lease_token = null,
    sent_at = case when next_status = 'sent' then completed_at end,
    channel = case when fallback then 'email' else channel end,
    attempts = case when fallback then 0 else attempts end,
    first_attempt_at = case when fallback then null else first_attempt_at end,
    target_fingerprint = case when fallback then null else target_fingerprint end,
    next_attempt_at = completed_at + interval '1 minute' where id = p_id;
  return true;
end;
$$;

revoke all on function public.claim_shopping_credit_notification(boolean,text),
  public.complete_shopping_credit_notification(uuid,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.claim_shopping_credit_notification(boolean,text),
  public.complete_shopping_credit_notification(uuid,uuid,text) to service_role;

notify pgrst, 'reload schema';
commit;
