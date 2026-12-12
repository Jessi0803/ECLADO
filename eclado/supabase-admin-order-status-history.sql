-- Apply after the administrator and system audit migrations, before deploying the UI.
begin;

create table if not exists public.order_status_history (
  id bigint generated always as identity primary key,
  order_id text not null references public.orders(id) on delete cascade,
  from_status text not null,
  to_status text not null,
  changed_at timestamptz not null default clock_timestamp(),
  transaction_at timestamptz not null default transaction_timestamp(),
  check (from_status <> to_status)
);

create index if not exists idx_order_status_history_order
  on public.order_status_history (order_id, transaction_at);

alter table public.order_status_history enable row level security;
revoke all on public.order_status_history from public, anon, authenticated, service_role;

create or replace function public.capture_order_status_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.order_status_history (order_id, from_status, to_status)
  values (new.id, old.status, new.status);
  return new;
end;
$$;

revoke all on function public.capture_order_status_change() from public, anon, authenticated, service_role;
drop trigger if exists trg_capture_order_status_change on public.orders;
create trigger trg_capture_order_status_change
  after update on public.orders for each row
  when (old.status is distinct from new.status)
  execute function public.capture_order_status_change();

create or replace function public.get_admin_order_status_history(p_order_id text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  order_created_at timestamptz;
begin
  if auth.uid() is null or not public.is_eclado_admin() or not public.has_backoffice_permission('orders.read') then
    raise exception 'Orders read access required' using errcode = '42501';
  end if;
  if p_order_id is null or char_length(p_order_id) not between 1 and 200 then
    raise exception 'Invalid order ID' using errcode = '22023';
  end if;
  select created_at into order_created_at from public.orders where id = p_order_id;
  if not found then
    raise exception 'Order not found' using errcode = 'P0002';
  end if;

  return (
    select coalesce(jsonb_agg(jsonb_build_object(
      'from_status', events.from_status, 'to_status', events.to_status, 'changed_at', events.changed_at
    ) order by events.changed_at, events.source_priority, events.id), '[]'::jsonb)
    from (
      select h.id, h.from_status, h.to_status, h.changed_at, 1 as source_priority
      from public.order_status_history h
      where h.order_id = p_order_id
      union all
      select a.id, a.before_data ->> 'status', a.after_data ->> 'status', a.created_at, 0
      from public.audit_logs a
      where a.entity_type = 'orders' and a.entity_id = p_order_id
        and a.created_at >= order_created_at
        and a.before_data ->> 'status' <> a.after_data ->> 'status'
        -- Audit inserts use transaction time. Prefer the new record's actual write time
        -- when both triggers report the same transition in the same transaction.
        and not exists (
          select 1 from public.order_status_history h
          where h.order_id = p_order_id and h.transaction_at = a.created_at
            and h.from_status = a.before_data ->> 'status' and h.to_status = a.after_data ->> 'status'
        )
    ) events
  );
end;
$$;

revoke all on function public.get_admin_order_status_history(text) from public, anon, authenticated, service_role;
grant execute on function public.get_admin_order_status_history(text) to authenticated;
notify pgrst, 'reload schema';
commit;
