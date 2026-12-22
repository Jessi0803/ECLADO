-- Apply after the administrator audit-log migration and before deploying the dashboard.
begin;

create or replace function public.get_admin_beautician_orders(
  p_period text default 'all',
  p_bucket integer default null,
  p_page integer default 1
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set timezone = 'Asia/Taipei'
as $$
declare
  today date := current_date;
  month_start date := date_trunc('month', current_date::timestamp)::date;
  page_size constant integer := 25;
  never_ordered constant integer := -1;
  previously_ordered constant integer := -2;
  result jsonb;
begin
  if auth.uid() is null or not public.is_eclado_admin()
    or not public.has_backoffice_permission('orders.read')
    or not public.has_backoffice_permission('members.read') then
    raise exception 'Orders and members read access required' using errcode = '42501';
  end if;

  if p_period is null or p_period not in ('all', '30days')
    or (p_bucket is not null and p_bucket not in (0, 1, 2, 6, never_ordered, previously_ordered))
    or (p_bucket in (never_ordered, previously_ordered) and p_period <> '30days')
    or p_page is null or p_page < 1 then
    raise exception 'Invalid beautician orders filters' using errcode = '22023';
  end if;

  with role_changes as (
    select profile.id as user_id, profile.role as profile_role,
      audit.created_at::date as changed_on,
      audit.after_data ->> 'role' as new_role,
      lead(audit.created_at::date) over history as next_change_on,
      lead(audit.before_data ->> 'role') over history as next_previous_role
    from public.audit_logs audit
    join public.profiles profile on profile.id::text = audit.entity_id
    where audit.entity_type = 'profiles'
      and audit.action in ('profiles.insert', 'profiles.update')
      and (audit.before_data ->> 'role' = 'pro' or audit.after_data ->> 'role' = 'pro')
      and (audit.before_data ->> 'role') is distinct from (audit.after_data ->> 'role')
      and audit.created_at::date <= today
    window history as (partition by profile.id order by audit.created_at, audit.id)
  ), periods as materialized (
    -- An open period must agree with the current role. A closed period needs
    -- a recorded exit from pro. Never infer a date from a mutable profile.
    select user_id, changed_on as started_on, next_change_on as ended_on
    from role_changes
    where new_role = 'pro'
      and ((next_change_on is null and profile_role = 'pro')
        or (next_previous_role = 'pro' and next_change_on > changed_on))
  ), current_periods as (
    select user_id, started_on from periods where ended_on is null
  ), dated_orders as (
    select o.user_id,
      case
        when btrim(coalesce(nullif(o.date, ''), o.created_at::text)) ~ '^\d{4}-\d{2}-\d{2}$'
          then case when pg_input_is_valid(btrim(o.date), 'date') then btrim(o.date)::date end
        when pg_input_is_valid(btrim(coalesce(nullif(o.date, ''), o.created_at::text)), 'timestamp with time zone')
          then btrim(coalesce(nullif(o.date, ''), o.created_at::text))::timestamptz::date
      end as ordered_on
    from public.orders o
    where o.status in ('paid', 'preparing', 'ready_for_pickup', 'picked_up', 'shipped', 'delivered')
      and o.order_source is distinct from 'historical_manual'
      and exists (
        select 1 from periods p
        where p.user_id = o.user_id and (p_bucket is null or p.ended_on is null)
      )
  ), qualifying_orders as materialized (
    select o.user_id, o.ordered_on
    from dated_orders o
    join periods p on p.user_id = o.user_id and o.ordered_on >= p.started_on
      and (p.ended_on is null or o.ordered_on < p.ended_on)
    where o.ordered_on <= today
      and (p_bucket is null or p.ended_on is null)
  ), member_counts as (
    select p.user_id, p.started_on,
      count(o.ordered_on) as total_orders,
      count(o.ordered_on) filter (where o.ordered_on >= today - 29) as recent_orders,
      max(o.ordered_on) as last_order_on
    from current_periods p
    left join qualifying_orders o on o.user_id = p.user_id and o.ordered_on >= p.started_on
    group by p.user_id, p.started_on
  ), member_buckets as (
    select *,
      case when total_orders < 2 then total_orders when total_orders < 6 then 2 else 6 end as all_bucket,
      case when recent_orders < 2 then recent_orders when recent_orders < 6 then 2 else 6 end as recent_bucket
    from member_counts
  ), months as (
    select (month_start - make_interval(months => n))::date as starts_on,
      least(today + 1, (month_start - make_interval(months => n - 1))::date) as ends_before
    from generate_series(0, 5) n
  ), monthly as (
    select m.starts_on, count(distinct p.user_id) as eligible_members,
      count(distinct o.user_id) as ordering_members
    from months m
    left join periods p on p.started_on < m.ends_before
      and (p.ended_on is null or p.ended_on > m.starts_on)
    left join qualifying_orders o on o.user_id = p.user_id
      and o.ordered_on >= greatest(m.starts_on, p.started_on)
      and o.ordered_on < least(m.ends_before, coalesce(p.ended_on, m.ends_before))
    group by m.starts_on
  ), selected_members as (
    select user_id, started_on, last_order_on,
      case when p_period = 'all' then total_orders else recent_orders end as order_count
    from member_buckets
    where case
      when p_bucket = never_ordered then total_orders = 0
      when p_bucket = previously_ordered then recent_orders = 0 and total_orders > 0
      when p_period = 'all' then all_bucket = p_bucket
      else recent_bucket = p_bucket
    end
  ), member_page as (
    select m.user_id, coalesce(nullif(btrim(p.name), ''), '未命名') as name,
      m.started_on, m.order_count, m.last_order_on
    from selected_members m
    join public.profiles p on p.id = m.user_id
    order by m.order_count desc, name, m.user_id
    limit page_size offset ((p_page::bigint - 1) * page_size)
  )
  select case when p_bucket is null then jsonb_build_object(
    'asOf', today,
    'recentStartsOn', today - 29,
    'totalMembers', (select count(*) from member_buckets),
    'unknownStartMembers', (select count(*) from public.profiles p
      where p.role = 'pro' and not exists (select 1 from current_periods q where q.user_id = p.id)),
    'groups', (select jsonb_agg(jsonb_build_object(
      'bucket', bucket,
      'all', (select count(*) from member_buckets where all_bucket = bucket),
      'recent', (select count(*) from member_buckets where recent_bucket = bucket)
    ) order by bucket) from (values (0),(1),(2),(6)) ranges(bucket)),
    'recentZeroGroups', (select jsonb_build_object(
      'neverOrdered', count(*) filter (where total_orders = 0),
      'previouslyOrdered', count(*) filter (where recent_orders = 0 and total_orders > 0)
    ) from member_buckets),
    'months', (select jsonb_agg(jsonb_build_object(
      'month', to_char(m.starts_on, 'YYYY-MM'),
      'eligibleMembers', m.eligible_members,
      'orderingMembers', m.ordering_members
    ) order by m.starts_on) from monthly m)
  ) else jsonb_build_object(
    'total', (select count(*) from selected_members),
    'pageSize', page_size,
    'members', coalesce((select jsonb_agg(jsonb_build_object(
      'id', user_id, 'name', name, 'startedOn', started_on, 'orderCount', order_count, 'lastOrderOn', last_order_on
    ) order by order_count desc, name, user_id) from member_page), '[]'::jsonb)
  ) end into result;
  return result;
end;
$$;

revoke all on function public.get_admin_beautician_orders(text, integer, integer) from public, anon;
grant execute on function public.get_admin_beautician_orders(text, integer, integer) to authenticated;

commit;
