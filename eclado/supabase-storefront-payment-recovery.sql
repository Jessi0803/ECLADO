-- Apply after payment-link renewal and the installed wallet/payment guards.
-- New storefront attempts record exposure before the API can return payment details.
-- Older API workers keep the existing retry behavior until the new API is started.
begin;

alter table public.order_payment_instructions
  add column if not exists delivery_state text
  check (delivery_state in ('preparing','retryable','released'));

-- Keep the original checkout credential valid for the same order after
-- rotating the bank claim. Only the current token can still claim a bank call.
alter table public.order_payment_authorizations
  add column if not exists checkout_token_hash text;

create or replace function public.authorize_order_payment_access(p_order_id text, p_payment_token text)
returns boolean language sql stable security definer set search_path=public,extensions as $$
  select exists (
    select 1 from public.order_payment_authorizations
    where order_id=p_order_id
      and encode(digest(p_payment_token,'sha256'),'hex') in (token_hash,checkout_token_hash)
  );
$$;

create or replace function public.write_storefront_payment_attempt(
  p_order_id text, p_provider_order_no text, p_payment_token text,
  p_method text, p_delivery_state text, p_details jsonb
)
returns integer language plpgsql security definer set search_path=public,extensions as $$
declare
  target public.orders%rowtype;
  instruction public.order_payment_instructions%rowtype;
  payment_auth public.order_payment_authorizations%rowtype;
  next_state text;
begin
  select * into target from public.orders where id=p_order_id for update;
  if not found or target.order_source is distinct from 'online'
    or target.status not in ('unpaid','awaiting_confirm') or target.payment_due_at<=clock_timestamp()
    or not coalesce(p_method in ('atm','card','apple','google'),false)
    or not coalesce(p_delivery_state in ('preparing','retryable','released'),false) then
    raise exception 'Order payment is unavailable' using errcode='55000';
  end if;
  select * into instruction from public.order_payment_instructions where order_id=p_order_id for update;
  select * into payment_auth from public.order_payment_authorizations where order_id=p_order_id for update;
  if not found or coalesce(payment_auth.provider_order_no,p_order_id) is distinct from p_provider_order_no
    or payment_auth.token_hash is distinct from encode(digest(p_payment_token,'sha256'),'hex')
    or payment_auth.claimed_at is null or payment_auth.gateway_created_at is not null
    or (instruction.order_id is not null and (
      instruction.provider_order_no is distinct from p_provider_order_no
      or instruction.payment_method is distinct from p_method
      or instruction.delivery_state is distinct from 'preparing'
    )) or (p_delivery_state<>'preparing' and instruction.order_id is null)
    or exists (select 1 from public.order_payment_attempts where order_id=p_order_id and payment_state='paid') then
    raise exception 'Payment attempt changed or was already released' using errcode='55000';
  end if;

  if p_delivery_state='released' then
    if nullif(p_details->>'payment_url','') is null
      or nullif(p_details->>'provider_transaction_no','') is null
      or (p_method='atm' and not coalesce(p_details->>'atm_account' ~ '^[0-9]{14}$',false)) then
      raise exception 'Payment instructions are incomplete' using errcode='22023';
    end if;
    next_state := 'pending';
    perform public.complete_order_payment_claim(p_order_id,p_payment_token,true);
  elsif p_delivery_state='retryable' and p_details->>'provider_status'='F' then
    next_state := 'failed';
    perform public.complete_order_payment_claim(p_order_id,p_payment_token,false);
    if to_regprocedure('public.record_reward_credit_payment_failure(text,text)') is not null then
      perform public.record_reward_credit_payment_failure(p_order_id,p_provider_order_no);
    end if;
  else
    next_state := 'initiated';
  end if;

  update public.order_payment_authorizations
    set checkout_token_hash=coalesce(checkout_token_hash,token_hash) where order_id=p_order_id;
  insert into public.order_payment_instructions as current_instruction (
    order_id,provider_order_no,attempt_no,payment_method,payment_state,delivery_state,
    provider_transaction_no,provider_status,provider_description,atm_bank_code,atm_account,payment_url,
    payment_due_at,link_expires_at,gateway_created_at,updated_at
  ) values (
    p_order_id,p_provider_order_no,payment_auth.attempt_no,p_method,next_state,p_delivery_state,
    case when next_state='pending' then p_details->>'provider_transaction_no' end,
    p_details->>'provider_status',p_details->>'provider_description',
    case when next_state='pending' and p_method='atm' then '807' end,
    case when next_state='pending' and p_method='atm' then p_details->>'atm_account' end,
    case when next_state='pending' then p_details->>'payment_url' end,
    target.payment_due_at,case when next_state='pending' and p_method<>'atm'
      then least((p_details->>'link_expires_at')::timestamptz,target.payment_due_at) end,
    clock_timestamp(),clock_timestamp()
  ) on conflict (order_id) do update set
    payment_state=excluded.payment_state,delivery_state=excluded.delivery_state,
    provider_transaction_no=excluded.provider_transaction_no,provider_status=excluded.provider_status,
    provider_description=excluded.provider_description,atm_bank_code=excluded.atm_bank_code,
    atm_account=excluded.atm_account,payment_url=excluded.payment_url,link_expires_at=excluded.link_expires_at,
    gateway_created_at=case when excluded.delivery_state='preparing' then excluded.gateway_created_at
      else current_instruction.gateway_created_at end,
    updated_at=excluded.updated_at;

  insert into public.order_payment_attempts (
    order_id,provider_order_no,attempt_no,payment_method,payment_state,
    provider_transaction_no,provider_status,provider_description,payment_url,updated_at
  ) select order_id,provider_order_no,attempt_no,payment_method,payment_state,
    provider_transaction_no,provider_status,provider_description,payment_url,updated_at
  from public.order_payment_instructions where order_id=p_order_id
  on conflict (provider_order_no) do update set
    payment_state=excluded.payment_state,provider_transaction_no=excluded.provider_transaction_no,
    provider_status=excluded.provider_status,provider_description=excluded.provider_description,
    payment_url=excluded.payment_url,updated_at=excluded.updated_at;
  return payment_auth.attempt_no;
end;
$$;
revoke all on function public.write_storefront_payment_attempt(text,text,text,text,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.write_storefront_payment_attempt(text,text,text,text,text,jsonb) to service_role;

-- Extend just the two eligibility checks in the installed retry. Retain the
-- existing consent, reward reservations and provider-reference rotation.
do $migration$
declare definition text;
begin
  definition:=pg_get_functiondef('public.begin_order_payment_retry(text)'::regprocedure);
  if position('instruction.delivery_state' in definition)=0 then
    if position($$target_order.status <> 'unpaid'$$ in definition)=0
      or position($$instruction.payment_method not in ('card', 'apple', 'google')$$ in definition)=0 then
      raise exception 'Installed retry eligibility has an unexpected definition';
    end if;
    definition:=replace(definition,$$target_order.status <> 'unpaid'$$,
      $$target_order.status <> 'unpaid' and not (coalesce(target_order.order_source,'')='online'
        and target_order.status='awaiting_confirm' and exists (
          select 1 from public.order_payment_instructions old_instruction
          where old_instruction.order_id=p_order_id and old_instruction.delivery_state='retryable'))$$);
    definition:=replace(definition,$$instruction.payment_method not in ('card', 'apple', 'google')$$,
      $$instruction.payment_method not in ('card', 'apple', 'google')
      and not (instruction.payment_method='atm' and coalesce(target_order.order_source,'')='online'
        and instruction.delivery_state is not distinct from 'retryable')$$);
    execute definition;
  end if;
end $migration$;

create or replace function public.begin_verified_order_payment_retry(
  p_order_id text, p_provider_order_no text, p_bank_pay_status text, p_storefront_handoff boolean
)
returns jsonb language plpgsql security definer set search_path=public,extensions as $$
declare
  target public.orders%rowtype;
  instruction public.order_payment_instructions%rowtype;
  payment_auth public.order_payment_authorizations%rowtype;
  result jsonb;
  storefront boolean;
begin
  select * into target from public.orders where id=p_order_id for update;
  if not found then raise exception 'Order not found' using errcode='P0002'; end if;
  storefront:=p_storefront_handoff is true and target.order_source is not distinct from 'online';
  select * into instruction from public.order_payment_instructions where order_id=p_order_id for update;
  if not found or coalesce(instruction.provider_order_no,instruction.order_id) is distinct from p_provider_order_no
    or instruction.payment_state not in ('pending','failed','expired','initiated')
    or (instruction.delivery_state is not null and not storefront) then
    raise exception '付款資訊已更新，請重新讀取原訂單。' using errcode='55000';
  end if;
  if not coalesce((
    (p_bank_pay_status='NOT_DELIVERED' and storefront
      and instruction.payment_method in ('atm','card','apple','google')
      and (instruction.delivery_state='retryable' or (instruction.delivery_state='preparing'
        and instruction.gateway_created_at<=clock_timestamp()-interval '30 seconds')))
    or (instruction.payment_method='card' and p_bank_pay_status in ('1C250','1C350','1C351'))
    or (instruction.payment_method in ('apple','google') and p_bank_pay_status in ('1M250','1M350','1M351'))
    or (storefront and instruction.payment_method='atm' and p_bank_pay_status='1A250')
    or (instruction.payment_method in ('card','apple','google') and p_bank_pay_status='NOT_CREATED'
      and instruction.payment_state='failed' and instruction.provider_status='F')
  ),false) then
    raise exception '正在確認付款狀態，請稍後再試。' using errcode='55000';
  end if;
  select * into payment_auth from public.order_payment_authorizations where order_id=p_order_id for update;
  if not found or coalesce(payment_auth.provider_order_no,p_order_id) is distinct from p_provider_order_no then
    raise exception '付款資訊已更新，請重新讀取原訂單。' using errcode='55000';
  end if;
  if p_bank_pay_status='NOT_CREATED' and (payment_auth.claimed_at is not null or payment_auth.gateway_created_at is not null) then
    raise exception '正在確認付款狀態，請稍後再試。' using errcode='55000';
  end if;
  if exists (select 1 from public.order_payment_attempts where order_id=p_order_id and payment_state='paid') then
    raise exception '已收到付款，請重新整理訂單查看。' using errcode='55000';
  end if;

  update public.order_payment_authorizations
    set claimed_at=null,gateway_created_at=coalesce(gateway_created_at,now()),
      checkout_token_hash=case when storefront then coalesce(checkout_token_hash,token_hash) else checkout_token_hash end
    where order_id=p_order_id;
  update public.order_payment_instructions
    set payment_state='failed',delivery_state=case when storefront then 'retryable' else delivery_state end
    where order_id=p_order_id;
  update public.order_payment_attempts set payment_state='failed',updated_at=now()
    where provider_order_no=p_provider_order_no and payment_state<>'paid';

  result:=public.begin_order_payment_retry(p_order_id);
  update public.order_payment_instructions
    set provider_order_no=result->>'provider_order_no',attempt_no=(result->>'attempt_no')::integer,
      payment_state='initiated',delivery_state=case when storefront then 'preparing' end,
      payment_url=null,link_expires_at=null,atm_account=null,atm_bank_code=null,
      provider_status=null,provider_description=null,provider_transaction_no=null,
      gateway_created_at=clock_timestamp(),updated_at=clock_timestamp()
    where order_id=p_order_id;
  return result;
end;
$$;

create or replace function public.begin_verified_order_payment_retry(
  p_order_id text, p_provider_order_no text, p_bank_pay_status text
)
returns jsonb language sql security definer set search_path=public,extensions as $$
  select public.begin_verified_order_payment_retry(p_order_id,p_provider_order_no,p_bank_pay_status,false);
$$;

revoke all on function public.authorize_order_payment_access(text,text),
  public.begin_verified_order_payment_retry(text,text,text),
  public.begin_verified_order_payment_retry(text,text,text,boolean) from public,anon,authenticated;
grant execute on function public.authorize_order_payment_access(text,text),
  public.begin_verified_order_payment_retry(text,text,text),
  public.begin_verified_order_payment_retry(text,text,text,boolean) to service_role;
notify pgrst,'reload schema';
commit;
