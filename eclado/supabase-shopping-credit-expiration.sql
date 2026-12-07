-- Apply after shopping credit foundation/checkout and the installed storefront
-- and assisted quotes. Keep the account/ledger contract for existing writers.
begin;

lock table public.shopping_credit_accounts, public.shopping_credit_order_reservations,
  public.shopping_credit_ledger in share row exclusive mode nowait;

create table public.shopping_credit_lots (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.shopping_credit_accounts(user_id),
  grant_entry_id bigint unique references public.shopping_credit_ledger(id),
  issued_at timestamptz not null,
  expires_on date check (expires_on is null or isfinite(expires_on)),
  remaining bigint not null check (remaining >= 0),
  unique (id, user_id)
);

create unique index shopping_credit_legacy_lot_idx
  on public.shopping_credit_lots (user_id) where grant_entry_id is null;
create index shopping_credit_lots_available_idx
  on public.shopping_credit_lots (user_id, expires_on, issued_at, id) where remaining > 0;
create index shopping_credit_lots_expiry_idx
  on public.shopping_credit_lots (expires_on, user_id) where remaining > 0 and expires_on is not null;

create table public.shopping_credit_order_allocations (
  order_id text not null references public.shopping_credit_order_reservations(order_id),
  user_id uuid not null,
  lot_id bigint not null,
  amount bigint not null check (amount > 0),
  primary key (order_id, lot_id),
  foreign key (lot_id, user_id) references public.shopping_credit_lots(id, user_id)
);

alter table public.shopping_credit_lots enable row level security;
alter table public.shopping_credit_order_allocations enable row level security;
revoke all on public.shopping_credit_lots, public.shopping_credit_order_allocations
  from public, anon, authenticated, service_role;

-- Previously issued credit and refundable historical reservations were
-- perpetual. Preserve their original totals and leave the ledger untouched.
insert into public.shopping_credit_lots (user_id, issued_at, remaining)
select a.user_id, a.created_at, a.available_balance
from public.shopping_credit_accounts a
where a.available_balance > 0 or exists (
  select 1 from public.shopping_credit_order_reservations r
  where r.user_id = a.user_id and r.status in ('reserved', 'consumed')
);

insert into public.shopping_credit_order_allocations (order_id, user_id, lot_id, amount)
select r.order_id, r.user_id, l.id, r.amount
from public.shopping_credit_order_reservations r
join public.shopping_credit_lots l on l.user_id = r.user_id and l.grant_entry_id is null
where r.status in ('reserved', 'consumed');

do $migration$
declare old_check name;
begin
  if exists (
    select 1 from public.shopping_credit_order_reservations r
    where r.status in ('reserved', 'consumed') and not exists (
      select 1 from public.shopping_credit_order_allocations a where a.order_id = r.order_id
    )
  ) then
    raise exception 'Shopping credit migration found a reservation with no account';
  end if;

  select conname into strict old_check
  from pg_constraint
  where conrelid = 'public.shopping_credit_ledger'::regclass and contype = 'c'
    and pg_get_constraintdef(oid) like '%available_delta%'
    and pg_get_constraintdef(oid) like '%reserved_delta%';
  execute format('alter table public.shopping_credit_ledger drop constraint %I', old_check);
end;
$migration$;

-- A release/refund keeps the original order amount for audit. Its available
-- delta is only the part that is still valid on the day it is returned.
alter table public.shopping_credit_ledger add constraint shopping_credit_ledger_event_deltas check (
     (event_type = 'grant' and available_delta = amount and reserved_delta = 0)
  or (event_type = 'debit' and available_delta = -amount and reserved_delta = 0)
  or (event_type = 'reserve' and available_delta = -amount and reserved_delta = amount)
  or (event_type = 'consume' and available_delta = 0 and reserved_delta = -amount)
  or (event_type = 'release' and available_delta between 0 and amount and reserved_delta = -amount)
  or (event_type = 'refund' and available_delta between 0 and amount and reserved_delta = 0)
);

create function public.shopping_credit_taipei_date(p_at timestamptz)
returns date language sql immutable strict set search_path = '' as $$
  select (p_at at time zone 'Asia/Taipei')::date;
$$;

create function public.available_shopping_credit(p_user_id uuid)
returns bigint language sql stable security definer set search_path = '' as $$
  select coalesce(sum(l.remaining), 0)::bigint
  from public.shopping_credit_lots l
  join public.shopping_credit_accounts a on a.user_id = l.user_id and a.status = 'active'
  where l.user_id = p_user_id and l.remaining > 0
    and (l.expires_on is null or l.expires_on >= public.shopping_credit_taipei_date(statement_timestamp()));
$$;

create function public.get_shopping_credit_lots(p_user_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', l.id, 'remaining', l.remaining, 'expires_on', l.expires_on,
    'reason_code', g.reason_code
  ) order by l.expires_on nulls last, l.issued_at, l.id), '[]'::jsonb)
  from public.shopping_credit_lots l
  join public.shopping_credit_accounts a on a.user_id = l.user_id and a.status = 'active'
  left join public.shopping_credit_ledger g on g.id = l.grant_entry_id
  where l.user_id = p_user_id and l.remaining > 0
    and (l.expires_on is null or l.expires_on >= public.shopping_credit_taipei_date(statement_timestamp()));
$$;

-- Financial writers already hold the account row lock before inserting a
-- ledger event. Use the same transaction for allocating and recording lots.
create function public.project_shopping_credit_lots()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  lot record;
  needed bigint := new.amount;
  taken bigint;
  taipei_today date := public.shopping_credit_taipei_date(clock_timestamp());
begin
  if new.event_type = 'grant' then
    insert into public.shopping_credit_lots (user_id, grant_entry_id, issued_at, remaining)
    values (new.user_id, new.id, new.created_at, new.amount);
  elsif new.event_type = 'reserve' or (new.event_type = 'debit' and new.reason_code <> 'credit_expired') then
    for lot in
      select l.id, l.remaining
      from public.shopping_credit_lots l
      where l.user_id = new.user_id and l.remaining > 0
        and (l.expires_on is null or l.expires_on >= taipei_today)
      order by l.expires_on nulls last, l.issued_at, l.id
    loop
      taken := least(lot.remaining, needed);
      update public.shopping_credit_lots set remaining = remaining - taken where id = lot.id;
      if new.event_type = 'reserve' then
        insert into public.shopping_credit_order_allocations (order_id, user_id, lot_id, amount)
        values (new.order_id, new.user_id, lot.id, taken);
      end if;
      needed := needed - taken;
      exit when needed = 0;
    end loop;
    if needed <> 0 then
      raise exception 'Insufficient available shopping credit' using errcode = '22003';
    end if;
  end if;
  return new;
end;
$$;

create trigger trg_project_shopping_credit_lots
  after insert on public.shopping_credit_ledger
  for each row execute function public.project_shopping_credit_lots();

create function public.restore_shopping_credit_lots(p_order_id text, p_user_id uuid, p_amount bigint)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  taipei_today date := public.shopping_credit_taipei_date(clock_timestamp());
  restored bigint;
begin
  if p_amount is distinct from (
    select sum(a.amount) from public.shopping_credit_order_allocations a
    where a.order_id = p_order_id and a.user_id = p_user_id
  ) then
    raise exception 'Shopping credit allocations are inconsistent' using errcode = '23514';
  end if;

  with restored_lots as (
    update public.shopping_credit_lots l
    set remaining = l.remaining + a.amount
    from public.shopping_credit_order_allocations a
    where a.order_id = p_order_id and a.user_id = p_user_id and a.lot_id = l.id
      and (l.expires_on is null or l.expires_on >= taipei_today)
    returning a.amount
  )
  select coalesce(sum(amount), 0) into restored from restored_lots;
  return restored;
end;
$$;

-- Reads and checkout enforce the deadline even if the accounting worker is
-- stopped. The worker posts the expiration of unused amounts to the ledger.
create function public.expire_member_shopping_credit(p_user_id uuid)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  account public.shopping_credit_accounts%rowtype;
  taipei_today date;
  expired bigint;
  expired_lots jsonb;
begin
  select * into account from public.shopping_credit_accounts where user_id = p_user_id for update;
  if not found then return 0; end if;
  taipei_today := public.shopping_credit_taipei_date(clock_timestamp());
  select coalesce(sum(remaining), 0), jsonb_agg(jsonb_build_object(
    'lot_id', id, 'expires_on', expires_on, 'amount', remaining
  ) order by expires_on, id)
  into expired, expired_lots
  from public.shopping_credit_lots
  where user_id = p_user_id and remaining > 0 and expires_on < taipei_today;

  if expired = 0 then return 0; end if;
  update public.shopping_credit_lots set remaining = 0
  where user_id = p_user_id and remaining > 0 and expires_on < taipei_today;
  update public.shopping_credit_accounts
  set available_balance = available_balance - expired, version = version + 1, updated_at = clock_timestamp()
  where user_id = p_user_id
  returning * into account;

  insert into public.shopping_credit_ledger (
    user_id, event_type, amount, available_delta, reserved_delta, available_balance_after,
    reserved_balance_after, reason_code, metadata
  ) values (
    p_user_id, 'debit', expired, -expired, 0, account.available_balance,
    account.reserved_balance, 'credit_expired', jsonb_build_object('lots', expired_lots)
  );
  return expired;
end;
$$;

create function public.expire_shopping_credit()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  member_id uuid;
  amount bigint := 0;
  posted integer := 0;
  expired bigint;
begin
  -- Match the ordered account locks used by the course grant batch. Workers
  -- skip in-flight checkouts and revisit them on a later tick.
  for member_id in
    select a.user_id
    from public.shopping_credit_accounts a
    where exists (
      select 1 from public.shopping_credit_lots l
      where l.user_id = a.user_id and l.remaining > 0
        and l.expires_on < public.shopping_credit_taipei_date(statement_timestamp())
    )
    order by a.user_id limit 100
    for update of a skip locked
  loop
    expired := public.expire_member_shopping_credit(member_id);
    if expired > 0 then
      posted := posted + 1;
      amount := amount + expired;
    end if;
  end loop;
  return jsonb_build_object('members', posted, 'amount', amount);
end;
$$;

revoke all on function public.shopping_credit_taipei_date(timestamptz), public.available_shopping_credit(uuid),
  public.get_shopping_credit_lots(uuid), public.project_shopping_credit_lots(),
  public.restore_shopping_credit_lots(text,uuid,bigint), public.expire_member_shopping_credit(uuid),
  public.expire_shopping_credit() from public, anon, authenticated, service_role;
grant execute on function public.expire_shopping_credit() to service_role;

-- Retain the installed RPCs, privileges and lifecycle checks. Match expected
-- source before patching so a differently structured deployment fails closed.
create function public.patch_shopping_credit_expiration(p_signature regprocedure, p_old text, p_new text)
returns void language plpgsql set search_path = '' as $$
declare definition text := pg_get_functiondef(p_signature);
begin
  if definition is null or cardinality(string_to_array(definition, p_old)) <> 2 then
    raise exception 'Unexpected shopping credit function definition: %', p_signature;
  end if;
  execute replace(definition, p_old, p_new);
end;
$$;
revoke all on function public.patch_shopping_credit_expiration(regprocedure,text,text)
  from public, anon, authenticated, service_role;

do $migration$
declare
  signature regprocedure;
begin
  signature := 'public.release_order_shopping_credit(text,text)'::regprocedure;
  perform public.patch_shopping_credit_expiration(signature,
    'next_available := target_account.available_balance + reservation.amount;',
    'next_available := target_account.available_balance + public.restore_shopping_credit_lots(normalized_order_id, reservation.user_id, reservation.amount);');
  perform public.patch_shopping_credit_expiration(signature,
    '''release'', reservation.amount, reservation.amount, -reservation.amount,',
    '''release'', reservation.amount, next_available - target_account.available_balance, -reservation.amount,');

  signature := 'public.refund_order_shopping_credit(text)'::regprocedure;
  perform public.patch_shopping_credit_expiration(signature,
    'next_available := target_account.available_balance + reservation.amount;',
    'next_available := target_account.available_balance + public.restore_shopping_credit_lots(normalized_order_id, reservation.user_id, reservation.amount);');
  perform public.patch_shopping_credit_expiration(signature,
    '''refund'', reservation.amount, reservation.amount, 0,',
    '''refund'', reservation.amount, next_available - target_account.available_balance, 0,');

  signature := 'public.prepare_member_shopping_credit_deletion(uuid)'::regprocedure;
  perform public.patch_shopping_credit_expiration(signature,
    'select account.* into target_account',
    'perform public.expire_member_shopping_credit(p_user_id); select account.* into target_account');

  signature := 'public.get_my_shopping_credit()'::regprocedure;
  perform public.patch_shopping_credit_expiration(signature,
    $old$coalesce((
      select account.available_balance
      from public.shopping_credit_accounts account
      where account.user_id = auth.uid() and account.status = 'active'
    ), 0)$old$,
    $new$public.available_shopping_credit(auth.uid()), 'lots', public.get_shopping_credit_lots(auth.uid())$new$);

  signature := 'public.get_member_shopping_credit(uuid)'::regprocedure;
  perform public.patch_shopping_credit_expiration(signature,
    $old$coalesce((
      select account.available_balance from public.shopping_credit_accounts account
      where account.user_id = p_user_id
    ), 0)$old$,
    $new$public.available_shopping_credit(p_user_id), 'lots', public.get_shopping_credit_lots(p_user_id)$new$);

  foreach signature in array array[
    'public.get_my_shopping_credit()'::regprocedure, 'public.get_member_shopping_credit(uuid)'::regprocedure
  ] loop
    perform public.patch_shopping_credit_expiration(signature,
      'entry.available_balance_after,', $new$entry.available_balance_after,
          (select expires_on from public.shopping_credit_lots where grant_entry_id = entry.id) as expires_on,
          case when entry.event_type in ('release', 'refund')
            then entry.amount - entry.available_delta else 0 end as expired_on_return,$new$);
  end loop;

  signature := 'public.reconcile_member_shopping_credit(uuid)'::regprocedure;
  perform public.patch_shopping_credit_expiration(signature,
    'ledger_reserved bigint := 0;', 'ledger_reserved bigint := 0; lot_available bigint; allocation_reserved bigint;');
  perform public.patch_shopping_credit_expiration(signature,
    'return jsonb_build_object(', $new$
    select coalesce(sum(l.remaining), 0) into lot_available
    from public.shopping_credit_lots l where l.user_id = p_user_id;
    select coalesce(sum(a.amount), 0) into allocation_reserved
    from public.shopping_credit_order_allocations a
    join public.shopping_credit_order_reservations r on r.order_id = a.order_id
    where a.user_id = p_user_id and r.status = 'reserved';
    return jsonb_build_object($new$);
  perform public.patch_shopping_credit_expiration(signature,
    '''matches'', account_available = ledger_available and account_reserved = ledger_reserved',
    $new$'lot_available', lot_available, 'allocation_reserved', allocation_reserved,
    'matches', account_available = ledger_available and account_reserved = ledger_reserved
      and account_available = lot_available and account_reserved = allocation_reserved$new$);

  signature := to_regprocedure('public.quote_assisted_order(jsonb)');
  if signature is not null then
    perform public.patch_shopping_credit_expiration(signature,
      'select coalesce(available_balance,0) into available from public.shopping_credit_accounts where user_id=customer_id and status=''active'';',
      'available:=public.available_shopping_credit(customer_id);');
  end if;
  signature := to_regprocedure('public.quote_order_with_wallets(jsonb,text,text,text,bigint,bigint)');
  if signature is not null then
    perform public.patch_shopping_credit_expiration(signature,
      'not exists(select 1 from public.shopping_credit_accounts where user_id=auth.uid() and status=''active'' and available_balance>=sc)',
      'public.available_shopping_credit(auth.uid())<sc');
  end if;
end;
$migration$;
drop function public.patch_shopping_credit_expiration(regprocedure,text,text);

-- Keep the original six-argument RPC for older clients. Their grants remain
-- perpetual. Both APIs use the existing permission and idempotency checks.
create function public.adjust_member_shopping_credit(
  p_user_id uuid, p_direction text, p_amount bigint, p_reason_code text,
  p_internal_note text, p_request_id uuid, p_expires_on date
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
  lot_expiry date;
  entry_id bigint;
begin
  if p_expires_on is not null and (not isfinite(p_expires_on) or lower(btrim(p_direction)) is distinct from 'grant') then
    raise exception '購物金效期只能設定於發放' using errcode = '22023';
  end if;
  result := public.adjust_member_shopping_credit(
    p_user_id, p_direction, p_amount, p_reason_code, p_internal_note, p_request_id
  );
  entry_id := (result->>'entry_id')::bigint;
  if (result->>'already_processed')::boolean then
    select expires_on into lot_expiry from public.shopping_credit_lots where grant_entry_id = entry_id;
    if lot_expiry is distinct from p_expires_on then
      raise exception 'Shopping credit request ID was reused with different data' using errcode = '22023';
    end if;
  elsif p_expires_on is not null then
    if p_expires_on < public.shopping_credit_taipei_date(clock_timestamp()) then
      raise exception '購物金效期不可早於今天（台灣時間）' using errcode = '22023';
    end if;
    update public.shopping_credit_lots set expires_on = p_expires_on where grant_entry_id = entry_id;
  end if;
  return result || jsonb_build_object('available_balance', public.available_shopping_credit(p_user_id));
end;
$$;
revoke all on function public.adjust_member_shopping_credit(uuid,text,bigint,text,text,uuid,date)
  from public, anon, authenticated, service_role;
grant execute on function public.adjust_member_shopping_credit(uuid,text,bigint,text,text,uuid,date)
  to authenticated;

notify pgrst, 'reload schema';
commit;
