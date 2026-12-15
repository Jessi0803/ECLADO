-- Apply after supabase-storefront-payment-recovery.sql.
begin;

alter table public.order_payment_attempts
  add column if not exists superseded_at timestamptz,
  add column if not exists bank_paid_at timestamptz,
  add column if not exists bank_proof_kind text,
  add column if not exists bank_amount_cents bigint,
  add column if not exists receipt_state text check (receipt_state in ('pending','applied','observed','review')),
  add column if not exists receipt_issue text;

create unique index if not exists order_payment_one_applied_receipt
  on public.order_payment_attempts(order_id) where receipt_state='applied';
create index if not exists order_payment_pending_receipts
  on public.order_payment_attempts(bank_paid_at) where receipt_state='pending';
create index if not exists order_payment_receipt_issues
  on public.order_payment_attempts(bank_paid_at desc) where receipt_issue is not null;

-- The active instruction is still replaced by the installed retry. Keep its
-- legacy eligibility and reservation hooks without persisting a synthetic bank failure.
do $migration$
declare definition text;
begin
  definition:=pg_get_functiondef('public.begin_verified_order_payment_retry(text,text,text,boolean)'::regprocedure);
  if position('set superseded_at=' in definition)=0 then
    if position($old$  update public.order_payment_attempts set payment_state='failed',updated_at=now()
    where provider_order_no=p_provider_order_no and payment_state<>'paid';

  result:=public.begin_order_payment_retry(p_order_id);$old$ in definition)=0 then
      raise exception 'Installed storefront retry definition is unexpected';
    end if;
    definition:=replace(definition,$old$  update public.order_payment_attempts set payment_state='failed',updated_at=now()
    where provider_order_no=p_provider_order_no and payment_state<>'paid';

  result:=public.begin_order_payment_retry(p_order_id);$old$,
    $new$  if not storefront then
    update public.order_payment_attempts set payment_state='failed',updated_at=now()
      where provider_order_no=p_provider_order_no and payment_state<>'paid';
  end if;
  result:=public.begin_order_payment_retry(p_order_id);
  if storefront then
    insert into public.order_payment_attempts as history(order_id,provider_order_no,attempt_no,payment_method,
      payment_state,provider_transaction_no,provider_status,provider_description,payment_url,superseded_at,updated_at)
    values(p_order_id,p_provider_order_no,instruction.attempt_no,instruction.payment_method,
      instruction.payment_state,instruction.provider_transaction_no,instruction.provider_status,
      instruction.provider_description,instruction.payment_url,clock_timestamp(),clock_timestamp())
    on conflict (provider_order_no) do update
      set superseded_at=coalesce(history.superseded_at,excluded.superseded_at),updated_at=excluded.updated_at
      where history.order_id=p_order_id;
  end if;$new$);
    definition:=replace(definition,
      $$or (instruction.payment_method in ('card','apple','google') and p_bank_pay_status='NOT_CREATED'$$,
      $$or ((instruction.payment_method in ('card','apple','google') or (storefront and instruction.payment_method='atm'))
      and p_bank_pay_status='NOT_CREATED'$$);
    execute definition;
  end if;
end $migration$;

-- Claim and register the first attempt before any network request to the bank.
create or replace function public.claim_storefront_payment_attempt(
  p_order_id text, p_payment_token text, p_method text
)
returns jsonb language plpgsql security definer set search_path=public,extensions as $$
declare claim jsonb;
begin
  perform 1 from public.orders where id=p_order_id and order_source='online' for update;
  if not found then raise exception 'Storefront order not found' using errcode='P0002'; end if;
  claim:=public.claim_order_payment(p_order_id,p_payment_token);
  perform public.write_storefront_payment_attempt(p_order_id,
    coalesce(claim->>'provider_order_no',p_order_id),p_payment_token,p_method,'preparing','{}'::jsonb);
  return claim;
end;
$$;

create or replace function public.settle_storefront_bank_receipt(
  p_order_id text, p_provider_order_no text, p_amount_cents bigint,
  p_proof_kind text, p_provider_status text
)
returns jsonb language plpgsql security definer set search_path=public,extensions as $$
declare
  target public.orders%rowtype;
  attempt public.order_payment_attempts%rowtype;
  issue text;
  outcome text;
  reward_result jsonb;
  first_application boolean:=false;
begin
  select * into target from public.orders where id=p_order_id for update;
  if not found or target.order_source is distinct from 'online' then
    raise exception 'Storefront order not found' using errcode='P0002';
  end if;
  if p_proof_kind is null or p_proof_kind not in ('order_query','pay_query')
    or p_amount_cents is null or p_amount_cents<1
    or p_amount_cents is distinct from round(target.payment_amount*100)::bigint then
    raise exception 'Verified bank amount mismatch' using errcode='23514';
  end if;
  select * into attempt from public.order_payment_attempts
    where order_id=p_order_id and provider_order_no=p_provider_order_no for update;
  if not found then
    -- Established legacy instruction with an exact provider reference.
    insert into public.order_payment_attempts(order_id,provider_order_no,attempt_no,payment_method,payment_state)
      select order_id,p_provider_order_no,attempt_no,payment_method,payment_state
      from public.order_payment_instructions where order_id=p_order_id
        and coalesce(provider_order_no,order_id)=p_provider_order_no returning * into attempt;
    if not found then raise exception 'Payment attempt does not belong to order' using errcode='22023'; end if;
  end if;
  if attempt.receipt_state in ('applied','observed','review') then
    return jsonb_build_object('outcome',attempt.receipt_state,'order_status',target.status);
  end if;

  update public.order_payment_attempts set payment_state='paid',
    bank_paid_at=coalesce(bank_paid_at,clock_timestamp()),bank_amount_cents=p_amount_cents,
    bank_proof_kind=p_proof_kind,receipt_state='pending',
    provider_status=coalesce(nullif(p_provider_status,''),provider_status),updated_at=clock_timestamp()
    where order_id=p_order_id and provider_order_no=p_provider_order_no;
  -- Any verified money blocks issuing or restoring instructions for this order,
  -- including when the receipt belongs to a superseded attempt.
  update public.order_payment_instructions set payment_state='paid',updated_at=clock_timestamp()
    where order_id=p_order_id;

  if exists(select 1 from public.order_payment_attempts prior where prior.order_id=p_order_id
    and prior.provider_order_no<>p_provider_order_no and prior.receipt_state='applied') then
    outcome:='review'; issue:='duplicate_payment';
  elsif target.status in ('paid','preparing','ready_for_pickup','picked_up','shipped','delivered') then
    if exists(select 1 from public.order_payment_attempts prior where prior.order_id=p_order_id
      and prior.provider_order_no<>p_provider_order_no
      and (prior.bank_paid_at is not null or prior.payment_state='paid')) then
      outcome:='review'; issue:='duplicate_payment';
    elsif attempt.superseded_at is not null then
      outcome:='review'; issue:='superseded_payment';
    else
      outcome:='observed';
    end if;
  elsif target.status not in ('unpaid','awaiting_confirm')
    or target.payment_due_at is null or target.payment_due_at<=coalesce(attempt.bank_paid_at,clock_timestamp()) then
    outcome:='review'; issue:='late_payment';
  else
    -- The evidence survives a transient write error. Retrying this receipt
    -- cannot allocate, spend wallet funds, or notify twice.
    begin
      if to_regprocedure('public.record_verified_reward_wallet_payment(text,text,text,numeric)') is not null then
        reward_result:=public.record_verified_reward_wallet_payment(p_order_id,p_provider_order_no,p_proof_kind,p_amount_cents::numeric);
      elsif coalesce((to_jsonb(target)->>'reward_credit_amount')::numeric,0)>0 then
        raise exception 'Reward receipt settlement is unavailable' using errcode='23514';
      end if;
      if coalesce((reward_result->>'payment_blocked')::boolean,false) then
        outcome:='review'; issue:='settlement_blocked';
      else
        update public.orders set status='paid' where id=p_order_id returning status into target.status;
        outcome:='applied'; first_application:=true;
        if attempt.superseded_at is not null then issue:='superseded_payment'; end if;
      end if;
    exception when check_violation or foreign_key_violation or raise_exception then
      outcome:='review'; issue:='settlement_blocked';
    when others then
      raise warning 'Storefront payment settlement deferred (SQLSTATE %)', sqlstate;
      outcome:='pending';
    end;
  end if;
  update public.order_payment_attempts set receipt_state=outcome,receipt_issue=issue,updated_at=clock_timestamp()
    where order_id=p_order_id and provider_order_no=p_provider_order_no;
  return jsonb_build_object('outcome',outcome,'order_status',target.status,'first_application',first_application);
end;
$$;

create or replace function public.keep_received_storefront_orders()
returns trigger language plpgsql security definer set search_path='' as $$
begin
  if (nullif(current_setting('request.headers',true),'')::jsonb->>'x-eclado-audit-source')
      in ('cancel-expired-orders','vultr-expire-overdue')
    and exists(select 1 from public.order_payment_attempts where order_id=old.id and bank_paid_at is not null) then
    return null;
  end if;
  return new;
end;
$$;
revoke all on function public.keep_received_storefront_orders() from public,anon,authenticated;
drop trigger if exists keep_received_storefront_orders on public.orders;
create trigger keep_received_storefront_orders before update of status on public.orders
  for each row when (old.order_source='online' and old.status in ('unpaid','awaiting_confirm') and new.status='cancelled')
  execute function public.keep_received_storefront_orders();

create or replace function public.get_admin_storefront_payment_issues()
returns table(order_id text, provider_order_no text, issue text, bank_paid_at timestamptz)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or public.has_backoffice_permission('orders.read') is distinct from true then
    raise exception 'Order read permission required' using errcode='42501';
  end if;
  return query select a.order_id,a.provider_order_no,a.receipt_issue,a.bank_paid_at
    from public.order_payment_attempts a where a.receipt_issue is not null
    order by a.bank_paid_at desc limit 20;
end;
$$;

revoke all on function public.claim_storefront_payment_attempt(text,text,text),
  public.settle_storefront_bank_receipt(text,text,bigint,text,text) from public,anon,authenticated;
grant execute on function public.claim_storefront_payment_attempt(text,text,text),
  public.settle_storefront_bank_receipt(text,text,bigint,text,text) to service_role;
revoke all on function public.get_admin_storefront_payment_issues() from public,anon;
grant execute on function public.get_admin_storefront_payment_issues() to authenticated;
notify pgrst,'reload schema';
commit;
