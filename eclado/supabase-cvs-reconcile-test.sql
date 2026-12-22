-- Apply only to the isolated CVS test database, after supabase-cvs-pickup-test.sql.
begin;

create table if not exists public.cvs_reconcile_monitor (
  singleton boolean primary key default true check (singleton),
  enabled_at timestamptz not null default now(),
  lease uuid,
  lease_until timestamptz,
  last_finished_at timestamptz,
  last_checked integer not null default 0,
  last_errors integer not null default 0,
  failures integer not null default 0,
  alert_opened_at timestamptz,
  check ((lease is null) = (lease_until is null))
);
alter table public.cvs_reconcile_monitor enable row level security;
revoke all on public.cvs_reconcile_monitor from public,anon,authenticated,service_role;

create or replace function public.cvs_claim_reconcile()
returns uuid language plpgsql security definer set search_path='' as $$
declare claimed uuid;
begin
  insert into public.cvs_reconcile_monitor(singleton) values(true) on conflict do nothing;
  update public.cvs_reconcile_monitor set lease=gen_random_uuid(),lease_until=clock_timestamp()+interval '2 minutes'
    where singleton and (lease_until is null or lease_until<=clock_timestamp())
    returning lease into claimed;
  return claimed;
end $$;

create or replace function public.cvs_finish_reconcile(p_lease uuid,p_checked integer,p_errors integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare previous public.cvs_reconcile_monitor%rowtype; failed_runs integer; opened timestamptz;
begin
  if p_checked is null or p_errors is null or p_checked not between 0 and 30
    or p_errors not between 0 and greatest(1,p_checked) then
    raise exception 'Invalid CVS reconciliation summary' using errcode='22023';
  end if;
  select * into previous from public.cvs_reconcile_monitor where singleton and lease=p_lease for update;
  if not found then return null; end if;
  failed_runs:=case when p_errors>0 then previous.failures+1
    when p_checked>0 then 0 else previous.failures end;
  opened:=case when failed_runs>=3 then coalesce(previous.alert_opened_at,clock_timestamp()) end;
  update public.cvs_reconcile_monitor set lease=null,lease_until=null,last_finished_at=clock_timestamp(),
    last_checked=p_checked,last_errors=p_errors,failures=failed_runs,alert_opened_at=opened where singleton;
  return jsonb_build_object('failures',failed_runs,'opened',opened is not null and previous.alert_opened_at is null,
    'resolved',opened is null and previous.alert_opened_at is not null);
end $$;

create or replace function public.cvs_reconcile_health()
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if auth.uid() is null or not public.is_eclado_admin() or not public.has_backoffice_permission('orders.read') then
    raise exception '沒有訂單操作權限' using errcode='42501';
  end if;
  select jsonb_build_object('lastFinishedAt',last_finished_at,'checked',last_checked,'errors',last_errors,
    'failures',failures,'alertOpenedAt',alert_opened_at,
    'stalled',coalesce(last_finished_at,enabled_at)<=now()-interval '10 minutes')
    into result from public.cvs_reconcile_monitor where singleton;
  return result;
end $$;

revoke all on function public.cvs_claim_reconcile(),public.cvs_finish_reconcile(uuid,integer,integer),
  public.cvs_reconcile_health() from public,anon,authenticated,service_role;
grant execute on function public.cvs_claim_reconcile(),public.cvs_finish_reconcile(uuid,integer,integer) to service_role;
grant execute on function public.cvs_reconcile_health() to authenticated;

commit;
