-- After manual-processing, submit-fix, award-entry and distributor-contracts.
-- Set app.professional_renewal_hold_member_id to the verified member UUID in
-- the same session before first applying. A missing or invalid member aborts
-- the cutover before any annual application is reassigned.
begin;

create table if not exists public.professional_renewal_period_overrides (
  user_id uuid not null references public.profiles(id) on delete cascade,
  renewal_year integer not null check (renewal_year >= 2027),
  period_start date not null,
  period_end_exclusive date not null,
  manual_review boolean not null default false,
  paused_purchase_notice_segment_start date,
  merge_tail_days integer not null default 0 check (merge_tail_days in (0, 2)),
  primary key (user_id, renewal_year),
  check (period_start < period_end_exclusive),
  check (paused_purchase_notice_segment_start >= period_start and paused_purchase_notice_segment_start < period_end_exclusive),
  check (merge_tail_days = 0 or period_end_exclusive = (period_start + interval '12 months')::date + merge_tail_days)
);
alter table public.professional_renewal_period_overrides enable row level security;
revoke all on public.professional_renewal_period_overrides from public, anon, authenticated;

alter table public.professional_renewal_applications
  add column if not exists period_start date,
  add column if not exists period_end_exclusive date;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conrelid = 'public.professional_renewal_applications'::regclass
      and conname = 'professional_renewal_applications_period_bounds'
  ) then
    alter table public.professional_renewal_applications
      add constraint professional_renewal_applications_period_bounds check (
        (period_start is null and period_end_exclusive is null) or
        (period_start is not null and period_end_exclusive is not null and period_start < period_end_exclusive)
      );
  end if;
end;
$$;

create table if not exists public.professional_renewal_period_entry_windows (
  user_id uuid not null references public.profiles(id) on delete cascade,
  period_start date not null,
  period_end_exclusive date not null,
  opened_until timestamptz not null,
  reason text not null,
  created_by uuid not null references auth.users(id),
  primary key (user_id, period_start, period_end_exclusive)
);
alter table public.professional_renewal_period_entry_windows enable row level security;
revoke all on public.professional_renewal_period_entry_windows from public, anon, authenticated;

create index if not exists professional_award_evidence_member_completion_idx
  on public.professional_award_evidence (user_id, completed_on);

do $$
declare
  hold_member uuid := nullif(current_setting('app.professional_renewal_hold_member_id', true), '')::uuid;
begin
  if exists (select 1 from public.professional_renewal_period_overrides
    where renewal_year = 2027 and period_start = date '2025-12-27'
      and period_end_exclusive = date '2026-12-29' and manual_review) then
    if hold_member is not null and not exists (
      select 1 from public.professional_renewal_period_overrides
      where user_id = hold_member and renewal_year = 2027 and manual_review
        and period_start = date '2025-12-27' and period_end_exclusive = date '2026-12-29'
    ) then
      raise exception 'The supplied instructor differs from the existing 2027 hold';
    end if;
    return;
  end if;
  if hold_member is null or not exists (
    select 1 from public.profiles profile join public.professional_memberships membership on membership.user_id = profile.id
    where profile.id = hold_member and profile.role = 'instructor'
      and membership.role = 'instructor' and membership.started_on = date '2026-09-22' and membership.ended_on is null
  ) then
    raise exception 'Set app.professional_renewal_hold_member_id to the verified instructor before cutover';
  end if;
  lock table public.professional_renewal_applications, public.professional_renewal_nonapplications
    in share row exclusive mode;
  if exists (select 1 from public.professional_renewal_applications
      where renewal_year = 2027 and (status <> 'submitted' or finalized_at is not null or user_id = hold_member))
    or exists (select 1 from public.professional_renewal_nonapplications where renewal_year = 2027) then
    raise exception 'A 2027 application or decision needs manual reconciliation before cutover';
  end if;
  insert into public.professional_renewal_period_overrides
    (user_id, renewal_year, period_start, period_end_exclusive, manual_review, merge_tail_days, paused_purchase_notice_segment_start)
  values (hold_member, 2027, date '2025-12-27', date '2026-12-29', true, 2, date '2026-09-27');

  update public.professional_renewal_applications
  set period_start = date '2026-10-01', period_end_exclusive = date '2027-10-01'
  where renewal_year = 2027 and status = 'submitted' and period_start is null;
end;
$$;

create or replace function public.professional_renewal_today()
returns date language sql stable set search_path = ''
as $$ select (now() at time zone 'Asia/Taipei')::date $$;
revoke all on function public.professional_renewal_today() from public, anon, authenticated, service_role;

-- The year remains the roster key and legacy application key. Period bounds
-- drive all dates for the new cycle. The calendar assessment stays available
-- to the financial reports that use calendar months and quarters.
create or replace function public.professional_renewal_period(p_member_id uuid, p_renewal_year integer)
returns table (period_start date, period_end_exclusive date, application_open_on date, manual_review boolean, merge_tail_days integer,
  paused_purchase_notice_segment_start date)
language sql stable set search_path = ''
as $$
  select bounds.starts_on, bounds.ends_on, greatest(bounds.starts_on, (bounds.ends_on - interval '3 months')::date),
    coalesce(overrides.manual_review, false), coalesce(overrides.merge_tail_days, 0), overrides.paused_purchase_notice_segment_start
  from (select
    case when p_renewal_year >= 2027 then make_date(p_renewal_year - 1, 10, 1) else make_date(p_renewal_year - 1, 1, 1) end as starts_on,
    case when p_renewal_year >= 2027 then make_date(p_renewal_year, 10, 1) else make_date(p_renewal_year, 1, 1) end as ends_on
  ) defaults
  left join public.professional_renewal_period_overrides overrides
    on overrides.user_id = p_member_id and overrides.renewal_year = p_renewal_year
  cross join lateral (select
    coalesce(overrides.period_start, defaults.starts_on) as starts_on,
    coalesce(overrides.period_end_exclusive, defaults.ends_on) as ends_on
  ) bounds;
$$;

create or replace function public.professional_renewal_year_on(p_day date)
returns integer language sql immutable strict set search_path = ''
as $$
  select extract(year from p_day)::integer + case when extract(month from p_day) >= 10 then 1 else 0 end;
$$;

create or replace function public.professional_member_renewal_year(p_member_id uuid, p_today date)
returns integer language sql stable set search_path = ''
as $$
  select coalesce(
    (select overrides.renewal_year from public.professional_renewal_period_overrides overrides
      where overrides.user_id = p_member_id and overrides.manual_review
      order by overrides.renewal_year desc limit 1),
    (select min(application.renewal_year) from public.professional_renewal_applications application
      where application.user_id = p_member_id and application.period_start is not null
        and application.status in ('submitted', 'pending_review')),
    greatest(2027, public.professional_renewal_year_on(p_today))
  );
$$;

create or replace function public.professional_renewal_period_evidence(p_member_id uuid, p_start date, p_end date)
returns setof public.professional_award_evidence
language sql stable set search_path = ''
as $$
  select evidence.*
  from public.professional_award_evidence evidence
  where evidence.user_id = p_member_id
    and evidence.completed_on >= p_start and evidence.completed_on < p_end
    and evidence.status <> 'void';
$$;

create or replace function public.professional_renewal_segments(p_start date, p_end date, p_merge_tail_days integer)
returns table (segment_number integer, segment_start date, segment_end_exclusive date, threshold_end_exclusive date)
language sql immutable set search_path = ''
as $$
  with boundaries as (
    select
      i + 1 as segment_number,
      (p_start + make_interval(months => i * 3))::date as segment_start,
      (p_start + make_interval(months => (i + 1) * 3))::date as threshold_end_exclusive
    from generate_series(0, ((extract(year from p_end)::integer - extract(year from p_start)::integer) * 12
      + extract(month from p_end)::integer - extract(month from p_start)::integer) / 3) i
  )
  select segment_number, segment_start,
    case when threshold_end_exclusive = p_end - p_merge_tail_days then p_end
      else least(threshold_end_exclusive, p_end) end,
    threshold_end_exclusive
  from boundaries where segment_start < p_end - p_merge_tail_days
  order by segment_number;
$$;

create or replace function public.professional_purchase_notice_paused(p_member_id uuid, p_segment_start date)
returns boolean language sql stable set search_path = ''
as $$
  select exists (
    select 1
    from public.professional_renewal_period_overrides hold
    cross join lateral public.professional_renewal_segments(
      hold.period_start, hold.period_end_exclusive, hold.merge_tail_days) segment
    where hold.user_id = p_member_id and hold.manual_review
      and segment.segment_start = hold.paused_purchase_notice_segment_start
      -- Also match a legacy calendar notice whose start falls in this segment.
      and p_segment_start >= segment.segment_start and p_segment_start < segment.segment_end_exclusive
  );
$$;
revoke all on function public.professional_purchase_notice_paused(uuid,date) from public, anon, authenticated, service_role;

create or replace function public.get_professional_renewal_period_assessment(
  p_member_id uuid, p_start date, p_end date, p_manual_review boolean, p_as_of date default null,
  p_merge_tail_days integer default 0
)
returns jsonb language sql stable set search_path = ''
as $$
  with bounds as (
    select least(p_end, coalesce(p_as_of, public.professional_renewal_today()) + 1,
      public.professional_renewal_today() + 1) as cutoff
  ), segments as (
    select segment.*, least(segment.segment_end_exclusive, bounds.cutoff) as cutoff
    from public.professional_renewal_segments(p_start, p_end, p_merge_tail_days) segment cross join bounds
    where segment.segment_start < bounds.cutoff
  ), effective_ranges as (
    select period.*,
      least(period.cutoff, coalesce(membership.ended_on, 'infinity'::date)) as day_end,
      greatest(period.segment_start, membership.started_on) as day_start
    from segments period
    join public.professional_memberships membership
      on membership.user_id = p_member_id and membership.role in ('instructor', 'distributor')
      and membership.started_on < period.cutoff
      and coalesce(membership.ended_on, 'infinity'::date) > period.segment_start
    where not p_manual_review
    union all
    select segments.*, cutoff, segment_start from segments where p_manual_review
  ), days as (
    select distinct ranges.segment_start, value::date as effective_date
    from effective_ranges ranges
    cross join lateral generate_series(ranges.day_start::timestamp, (ranges.day_end - 1)::timestamp, interval '1 day') value
  ), quarter_activity as (
    select segment.segment_number, segment.segment_start, segment.segment_end_exclusive,
      min(days.effective_date) as period_start, max(days.effective_date) + 1 as period_end_exclusive,
      count(*)::integer as effective_days,
      count(*) filter (where days.effective_date < segment.threshold_end_exclusive)::integer as threshold_effective_days,
      segment.threshold_end_exclusive - segment.segment_start as quarter_days
    from days join segments segment using (segment_start)
    group by segment.segment_number, segment.segment_start, segment.segment_end_exclusive, segment.threshold_end_exclusive
  ), online as (
    select days.segment_start, count(*)::integer as order_count, sum(public.order_net_merchandise_amount(
      orders.subtotal, orders.discount, orders.total, orders.items, orders.pricing_snapshot)) as amount
    from days join public.orders orders on orders.user_id = p_member_id
      and orders.paid_at >= days.effective_date::timestamp at time zone 'Asia/Taipei'
      and orders.paid_at < (days.effective_date + 1)::timestamp at time zone 'Asia/Taipei'
      and orders.status in ('paid','preparing','ready_for_pickup','picked_up','shipped','delivered')
    group by days.segment_start
  ), offline as (
    -- The ledger retains its original calendar quarter and membership. A
    -- whole adjustment can enter only one date segment; ambiguous ones keep
    -- their source quarter and appear once as pending attribution.
    select assigned.segment_start, source.amount,
      source.starts_on >= assigned.segment_start and source.ends_on <= assigned.segment_end_exclusive as attributable
    from (
      select adjustment.amount, greatest(adjustment.quarter_start, membership.started_on) as starts_on,
        least((adjustment.quarter_start + interval '3 months')::date,
          coalesce(membership.ended_on, 'infinity'::date)) as ends_on
      from public.professional_sales_adjustments adjustment
      join public.professional_memberships membership on membership.id = adjustment.membership_id
      where membership.user_id = p_member_id and membership.role in ('instructor','distributor')
        and adjustment.quarter_start < p_end and (adjustment.quarter_start + interval '3 months')::date > p_start
    ) source
    cross join lateral (
      select segment_start, segment_end_exclusive
      from quarter_activity activity
      where greatest(source.starts_on, activity.segment_start) < least(source.ends_on, activity.segment_end_exclusive)
      order by activity.segment_start limit 1
    ) assigned
  ), quarter_sales as (
    select activity.*, activity.segment_start as quarter_start,
      extract(quarter from activity.segment_start)::integer as calendar_quarter,
      ceil(30000::numeric * threshold_effective_days / quarter_days) as threshold_amount,
      coalesce(online.amount, 0) as online_sales_amount, coalesce(online.order_count, 0) as order_count,
      coalesce((select sum(amount) from offline where offline.segment_start = activity.segment_start and attributable), 0) as offline_sales_amount,
      coalesce((select sum(amount) from offline where offline.segment_start = activity.segment_start and not attributable), 0) as unallocated_offline_amount
    from quarter_activity activity left join online using (segment_start)
  ), quarters as (
    select quarter_sales.*, online_sales_amount + offline_sales_amount as sales_amount from quarter_sales
  ), totals as (
    select coalesce(sum(effective_days), 0)::integer as effective_days, count(*)::integer as active_quarter_count,
      ceil(120000::numeric * coalesce(sum(threshold_effective_days), 0) / (p_end - p_start - p_merge_tail_days)) as annual_threshold,
      coalesce(sum(sales_amount), 0) as annual_sales_amount,
      coalesce(sum(unallocated_offline_amount), 0) as unallocated_offline_amount,
      coalesce(bool_and(sales_amount >= threshold_amount), false) as quarterly_route_qualified,
      coalesce(bool_and(sales_amount > 0), false) as has_no_zero_quarter,
      coalesce(jsonb_agg(to_jsonb(quarters) || jsonb_build_object(
        'has_zero_sales', sales_amount = 0, 'meets_quarter_threshold', sales_amount >= threshold_amount
      ) order by segment_start), '[]'::jsonb) as quarters
    from quarters
  ), evidence_counts as (
    select count(distinct lower(regexp_replace(btrim(student_name), '\s+', '', 'g')))
        filter (where status in ('pending','approved')) as student_provisional_count,
      count(distinct lower(regexp_replace(btrim(student_name), '\s+', '', 'g')))
        filter (where status = 'approved') as student_approved_count
    from public.professional_renewal_period_evidence(p_member_id, p_start, p_end)
  )
  select to_jsonb(totals) || to_jsonb(evidence_counts) || jsonb_build_object(
    'member_id', p_member_id, 'period_start', p_start, 'period_end_exclusive', p_end, 'year_days', p_end - p_start,
    'merge_tail_days', p_merge_tail_days,
    'annual_remaining_amount', greatest(annual_threshold - annual_sales_amount, 0),
    'annual_route_qualified', has_no_zero_quarter and annual_sales_amount >= annual_threshold,
    'a_qualified', quarterly_route_qualified or (has_no_zero_quarter and annual_sales_amount >= annual_threshold)
  )
  from totals cross join evidence_counts;
$$;

revoke all on function public.professional_renewal_period(uuid,integer),
  public.professional_renewal_year_on(date), public.professional_member_renewal_year(uuid,date),
  public.professional_renewal_period_evidence(uuid,date,date),
  public.professional_renewal_segments(date,date,integer),
  public.get_professional_renewal_period_assessment(uuid,date,date,boolean,date,integer)
from public, anon, authenticated, service_role;

create or replace function public.get_my_professional_renewal()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  member_id uuid := auth.uid();
  today date := public.professional_renewal_today();
  target_year integer;
  period record;
  application public.professional_renewal_applications%rowtype;
  assessment jsonb;
begin
  if member_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  target_year := public.professional_member_renewal_year(member_id, today);
  select * into period from public.professional_renewal_period(member_id, target_year);
  select * into application from public.professional_renewal_applications
  where user_id = member_id and renewal_year = target_year;
  assessment := public.get_professional_renewal_period_assessment(member_id, period.period_start, period.period_end_exclusive, period.manual_review, null, period.merge_tail_days);

  return jsonb_build_object(
    'current_year', extract(year from today)::integer,
    'period', to_jsonb(period),
    'application_window_open', not period.manual_review and today >= period.application_open_on and today < period.period_end_exclusive,
    'current_assessment', coalesce(application.assessment_snapshot, assessment)
      || jsonb_build_object('student_provisional_count', assessment->'student_provisional_count',
        'student_approved_count', assessment->'student_approved_count'),
    'current_application', case when application.id is not null then to_jsonb(application) end,
    'latest_application', (select to_jsonb(previous) from public.professional_renewal_applications previous
      where previous.user_id = member_id order by previous.renewal_year desc limit 1),
    'current_evidence', coalesce((select jsonb_agg(to_jsonb(evidence) order by evidence.completed_on desc, evidence.created_at desc)
      from public.professional_renewal_period_evidence(member_id, period.period_start, period.period_end_exclusive) evidence), '[]'::jsonb),
    'recent_notices', coalesce((select jsonb_agg(to_jsonb(notice) order by notice.quarter_start desc, notice.version desc)
      from (select * from public.professional_quarterly_notices where user_id = member_id
        order by quarter_start desc, version desc limit 8) notice), '[]'::jsonb)
  );
end;
$$;

create or replace function public.submit_professional_renewal_application()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  member_id uuid := auth.uid();
  today date := public.professional_renewal_today();
  target_year integer;
  period record;
  target_role text;
  target_membership uuid;
  application public.professional_renewal_applications%rowtype;
begin
  if member_id is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  select role into target_role from public.profiles where id = member_id for update;
  if not found or target_role not in ('instructor', 'distributor') then
    raise exception 'Active instructor or distributor membership required' using errcode = '42501';
  end if;
  target_year := public.professional_member_renewal_year(member_id, today);
  select * into period from public.professional_renewal_period(member_id, target_year);
  select * into application from public.professional_renewal_applications
  where user_id = member_id and renewal_year = target_year;
  if found then return to_jsonb(application); end if;
  if period.manual_review or today < period.application_open_on or today >= period.period_end_exclusive then
    raise exception 'Renewal applications are closed for this period' using errcode = '22023';
  end if;
  select membership.id into target_membership from public.professional_memberships membership
  where membership.user_id = member_id and membership.role = target_role
    and membership.started_on <= today and coalesce(membership.ended_on, 'infinity'::date) > today
  order by membership.started_on desc limit 1 for update;
  if not found then raise exception 'Active professional membership not found' using errcode = 'P0002'; end if;

  insert into public.professional_renewal_applications
    (user_id, membership_id, assessment_year, renewal_year, role, period_start, period_end_exclusive)
  values (member_id, target_membership, target_year - 1, target_year, target_role, period.period_start, period.period_end_exclusive)
  returning * into application;
  return to_jsonb(application);
end;
$$;

-- Preserve the historical roster and correction entry points internally.
do $$
begin
  if to_regprocedure('public.get_professional_sales_payload_calendar(uuid)') is null then
    alter function public.get_professional_sales_payload(uuid) rename to get_professional_sales_payload_calendar;
  end if;
  if to_regprocedure('public.get_admin_professional_renewal_roster_calendar(integer)') is null then
    alter function public.get_admin_professional_renewal_roster(integer) rename to get_admin_professional_renewal_roster_calendar;
  end if;
  if to_regprocedure('public.prepare_professional_quarterly_notices_calendar(date)') is null then
    alter function public.prepare_professional_quarterly_notices(date) rename to prepare_professional_quarterly_notices_calendar;
  end if;
  if to_regprocedure('public.create_professional_quarterly_notice_correction_calendar(uuid,date,text)') is null then
    alter function public.create_professional_quarterly_notice_correction(uuid,date,text) rename to create_professional_quarterly_notice_correction_calendar;
  end if;
end;
$$;
revoke all on function public.get_professional_sales_payload_calendar(uuid),
  public.get_admin_professional_renewal_roster_calendar(integer),
  public.prepare_professional_quarterly_notices_calendar(date),
  public.create_professional_quarterly_notice_correction_calendar(uuid,date,text)
from public, anon, authenticated, service_role;

-- Keep the calendar ledger intact for historical display and the existing
-- adjustment editor. The current purchase view shares the assessment used by
-- the member portal, roster and notices, including any finalized snapshot.
create or replace function public.get_professional_sales_payload(p_member_id uuid)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  payload jsonb;
  period record;
  target_year integer;
  today date := public.professional_renewal_today();
  frozen jsonb;
  professional_role text;
begin
  payload := public.get_professional_sales_payload_calendar(p_member_id);
  select role into professional_role from public.profiles where id = p_member_id;
  if not found or professional_role not in ('instructor', 'distributor') then return payload; end if;

  target_year := public.professional_member_renewal_year(p_member_id, today);
  select * into period from public.professional_renewal_period(p_member_id, target_year);
  select assessment_snapshot into frozen from public.professional_renewal_applications
    where user_id = p_member_id and renewal_year = target_year;
  return payload || jsonb_build_object('renewal_purchase',
    to_jsonb(period) || jsonb_build_object('role', professional_role, 'as_of', today,
      'segments', coalesce(frozen, public.get_professional_renewal_period_assessment(
        p_member_id, period.period_start, period.period_end_exclusive, period.manual_review, null, period.merge_tail_days)) -> 'quarters'
    )
  );
end;
$$;
revoke all on function public.get_professional_sales_payload(uuid) from public, anon, authenticated, service_role;

create or replace function public.get_admin_professional_renewal_roster(p_renewal_year integer)
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
declare
  today date := public.professional_renewal_today();
  result jsonb;
begin
  if not public.has_backoffice_permission('members.read') then
    raise exception 'Member read access required' using errcode = '42501';
  end if;
  if p_renewal_year is null or p_renewal_year not between 2021 and extract(year from today)::integer + 1 then
    raise exception 'Invalid renewal year' using errcode = '22023';
  end if;
  if p_renewal_year < 2027 then return public.get_admin_professional_renewal_roster_calendar(p_renewal_year); end if;

  with candidates as (
    select user_id from public.professional_memberships where role in ('instructor', 'distributor')
    union select user_id from public.professional_renewal_applications where renewal_year = p_renewal_year
    union select user_id from public.professional_renewal_nonapplications where renewal_year = p_renewal_year
    union select user_id from public.professional_renewal_period_overrides where renewal_year = p_renewal_year
  ), cohort as (
    select profile.id, profile.name, profile.email, profile.role as member_role,
      period.period_start, period.period_end_exclusive, period.manual_review, period.merge_tail_days,
      period.paused_purchase_notice_segment_start,
      coalesce(application.role, resolution.role, history.role, case when period.manual_review then 'instructor' end) as role,
      application.id as application_id, application.submitted_at, application.finalized_at,
      application.assessment_snapshot, coalesce(application.decision_reason, resolution.reason) as decision_reason,
      coalesce(application.reviewed_at, resolution.reviewed_at) as reviewed_at, resolution.effective_on,
      case when application.id is not null then application.status
        when resolution.id is not null then 'not_applied_downgraded'
        when eligible.id is null then 'qualification_changed'
        when period.manual_review then 'manual_review'
        when today >= period.period_end_exclusive then 'overdue'
        else 'not_applied' end as status
    from candidates join public.profiles profile on profile.id = candidates.user_id
    cross join lateral public.professional_renewal_period(profile.id, p_renewal_year) period
    left join public.professional_renewal_applications application
      on application.user_id = profile.id and application.renewal_year = p_renewal_year
    left join public.professional_renewal_nonapplications resolution
      on resolution.user_id = profile.id and resolution.renewal_year = p_renewal_year
    left join lateral (
      select membership.role from public.professional_memberships membership
      where membership.user_id = profile.id and membership.role in ('instructor', 'distributor')
        and membership.started_on <= today and membership.started_on < period.period_end_exclusive
        and coalesce(membership.ended_on, 'infinity'::date) > period.period_start
      order by membership.started_on desc limit 1
    ) history on true
    left join lateral (
      select membership.id from public.professional_memberships membership
      where membership.user_id = profile.id and membership.role = profile.role
        and membership.role in ('instructor', 'distributor') and membership.ended_on is null
        and membership.started_on <= today and membership.started_on < period.period_end_exclusive
      limit 1
    ) eligible on true
    where application.id is not null or resolution.id is not null or period.manual_review or (
      history.role is not null and not exists (
        select 1 from public.professional_renewal_period_overrides hold
        where hold.user_id = profile.id and hold.manual_review and hold.renewal_year < p_renewal_year
      )
    )
  ), entries as materialized (
    select cohort.*, calculated.assessment,
      calculated.assessment -> 'student_approved_count' as approved_count
    from cohort cross join lateral (select public.get_professional_renewal_period_assessment(
      cohort.id, cohort.period_start, cohort.period_end_exclusive, cohort.manual_review, null, cohort.merge_tail_days) as assessment) calculated
  ), rows as (
    select entry.*, jsonb_build_object(
      'id', coalesce(entry.application_id::text, p_renewal_year::text || ':' || entry.id::text),
      'user_id', entry.id, 'application_id', entry.application_id,
      'member_name', entry.name, 'member_email', entry.email, 'member_role', entry.member_role, 'role', entry.role,
      'assessment_year', p_renewal_year - 1, 'renewal_year', p_renewal_year,
      'period_start', entry.period_start, 'period_end_exclusive', entry.period_end_exclusive, 'manual_review', entry.manual_review,
      'paused_purchase_notice_segment_start', entry.paused_purchase_notice_segment_start,
      'status', entry.status, 'submitted_at', entry.submitted_at, 'finalized_at', entry.finalized_at,
      'assessment', coalesce(entry.assessment_snapshot, entry.assessment), 'b_approved_count', entry.approved_count,
      'decision_reason', entry.decision_reason, 'reviewed_at', entry.reviewed_at, 'effective_on', entry.effective_on,
      'can_finalize', entry.status = 'submitted' and not entry.manual_review and today >= entry.period_end_exclusive,
      'can_downgrade', entry.status = 'overdue' and not entry.manual_review,
      'evidence', coalesce((select jsonb_agg(to_jsonb(evidence) order by evidence.completed_on, evidence.created_at)
        from public.professional_renewal_period_evidence(entry.id, entry.period_start, entry.period_end_exclusive) evidence), '[]'::jsonb),
      'recent_notices', coalesce((select jsonb_agg(to_jsonb(notice) order by notice.quarter_start desc, notice.version desc)
        from (select * from public.professional_quarterly_notices where user_id = entry.id
          order by quarter_start desc, version desc limit 8) notice), '[]'::jsonb)
    ) as payload from entries entry
  )
  select jsonb_build_object('renewal_year', p_renewal_year,
    'period_start', standard.period_start, 'period_end_exclusive', standard.period_end_exclusive,
    'rows', coalesce((select jsonb_agg(payload order by name, id) from rows), '[]'::jsonb),
    'current_instructors', (select count(*) from public.profiles where role = 'instructor'),
    'current_distributors', (select count(*) from public.profiles where role = 'distributor'),
    'eligible_count', (select count(*) from rows),
    'submitted_count', (select count(*) from rows where application_id is not null),
    'not_submitted_count', (select count(*) from rows where application_id is null and not manual_review),
    'unprocessed_count', (select count(*) from rows where status in ('submitted','pending_review','not_applied','overdue','manual_review'))
  ) into result from public.professional_renewal_period(null, p_renewal_year) standard;
  return result;
end;
$$;

revoke all on function public.get_admin_professional_renewal_roster(integer) from public, anon;
grant execute on function public.get_admin_professional_renewal_roster(integer) to authenticated;


create or replace function public.finalize_professional_renewal_application(p_application_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  today date := public.professional_renewal_today();
  target public.professional_renewal_applications%rowtype;
  assessment jsonb;
  quarter_record jsonb;
begin
  if auth.uid() is null or not public.has_backoffice_permission('members.write') then
    raise exception 'Member write access required' using errcode = '42501';
  end if;
  select * into target from public.professional_renewal_applications application
  where application.id = p_application_id for update;
  if not found then raise exception 'Renewal application not found' using errcode = 'P0002'; end if;
  if target.status <> 'submitted' then
    return jsonb_build_object('id', target.id, 'changed', false, 'status', target.status);
  end if;
  if target.period_end_exclusive is null then
    if target.assessment_year <> extract(year from today)::integer - 1 then
      raise exception 'Only the previous assessment year can be settled' using errcode = '22023';
    end if;
    assessment := public.get_professional_renewal_assessment(target.user_id, target.assessment_year, make_date(target.assessment_year, 12, 31));
  else
    if today < target.period_end_exclusive or exists (
      select 1 from public.professional_renewal_period(target.user_id, target.renewal_year) where manual_review
    ) then
      raise exception 'Renewal period is not ready for settlement' using errcode = '22023';
    end if;
    assessment := public.get_professional_renewal_period_assessment(
      target.user_id, target.period_start, target.period_end_exclusive, false, target.period_end_exclusive - 1,
      (select merge_tail_days from public.professional_renewal_period(target.user_id, target.renewal_year)));
  end if;
  for quarter_record in select value from jsonb_array_elements(coalesce(assessment -> 'quarters', '[]'::jsonb)) loop
    insert into public.professional_renewal_quarter_snapshots (
      application_id, quarter_start, calendar_quarter, period_start, period_end_exclusive,
      effective_days, quarter_days, threshold_amount, online_sales_amount, offline_sales_amount,
      sales_amount, has_zero_sales, meets_quarter_threshold
    ) values (
      target.id, (quarter_record ->> 'quarter_start')::date, (quarter_record ->> 'calendar_quarter')::integer,
      (quarter_record ->> 'period_start')::date, (quarter_record ->> 'period_end_exclusive')::date,
      (quarter_record ->> 'effective_days')::integer, (quarter_record ->> 'quarter_days')::integer,
      (quarter_record ->> 'threshold_amount')::numeric, (quarter_record ->> 'online_sales_amount')::numeric,
      (quarter_record ->> 'offline_sales_amount')::numeric, (quarter_record ->> 'sales_amount')::numeric,
      (quarter_record ->> 'has_zero_sales')::boolean, (quarter_record ->> 'meets_quarter_threshold')::boolean
    );
  end loop;
  update public.professional_renewal_applications
  set status = 'pending_review', finalized_at = now(), assessment_snapshot = assessment,
      a_qualified = coalesce((assessment ->> 'a_qualified')::boolean, false),
      b_approved_count = coalesce((assessment ->> 'student_approved_count')::integer, 0)
  where id = target.id;
  perform public.record_professional_sales_audit(
    'professional_renewals.member_finalized', 'professional_renewal_applications', target.id::text,
    jsonb_build_object('status', target.status),
    jsonb_build_object('status', 'pending_review', 'assessment_year', target.assessment_year,
      'period_start', target.period_start, 'period_end_exclusive', target.period_end_exclusive)
  );
  return jsonb_build_object('id', target.id, 'changed', true, 'status', 'pending_review');
end;
$$;

create or replace function public.downgrade_professional_renewal_nonapplicant(
  p_member_id uuid, p_renewal_year integer, p_reason text
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  today date := public.professional_renewal_today();
  period record;
  target_profile public.profiles%rowtype;
  target_membership public.professional_memberships%rowtype;
  saved public.professional_renewal_nonapplications%rowtype;
begin
  if auth.uid() is null or not public.has_backoffice_permission('members.write') then
    raise exception 'Member write access required' using errcode = '42501';
  end if;
  if p_renewal_year is null or p_renewal_year not between 2021 and extract(year from today)::integer
    or (p_renewal_year < 2027 and p_renewal_year <> extract(year from today)::integer) then
    raise exception 'Invalid renewal period for downgrade' using errcode = '22023';
  end if;
  if char_length(btrim(coalesce(p_reason, ''))) not between 1 and 500 then
    raise exception 'A downgrade reason of 1 to 500 characters is required' using errcode = '22023';
  end if;
  select * into period from public.professional_renewal_period(p_member_id, p_renewal_year);
  if today < period.period_end_exclusive or exists (
    select 1 from public.professional_renewal_period_overrides
    where user_id = p_member_id and manual_review
  ) then
    raise exception 'Renewal period is not eligible for downgrade' using errcode = '22023';
  end if;
  -- Same member lock as normal backoffice role changes. Submit locks the
  -- membership too; recheck applications only after acquiring that lock.
  select * into target_profile from public.profiles where id = p_member_id for update;
  if not found then raise exception 'Member not found' using errcode = 'P0002'; end if;
  select * into saved from public.professional_renewal_nonapplications result
  where result.user_id = p_member_id and result.renewal_year = p_renewal_year;
  if found then return jsonb_build_object('id', saved.id, 'changed', false); end if;
  select * into target_membership from public.professional_memberships membership
  where membership.user_id = p_member_id and membership.role = target_profile.role
    and membership.role in ('instructor', 'distributor')
    and membership.started_on < period.period_end_exclusive and membership.ended_on is null
  order by membership.started_on desc limit 1 for update;
  if not found then raise exception 'Member qualification has changed; refresh the roster' using errcode = '22023'; end if;
  if exists (select 1 from public.professional_renewal_applications application
    where application.user_id = p_member_id and application.renewal_year = p_renewal_year) then
    raise exception 'Member has a renewal application; use application review instead' using errcode = '22023';
  end if;
  -- Benefits remain until the administrator acts.
  update public.professional_memberships set ended_on = today where id = target_membership.id;
  perform set_config('app.eclado_allow_profile_security_update', 'true', true);
  update public.profiles set role = 'pro' where id = p_member_id;
  perform set_config('app.eclado_allow_profile_security_update', 'false', true);
  insert into public.professional_renewal_nonapplications (
    user_id, membership_id, assessment_year, renewal_year, role, reason, reviewed_by, effective_on
  ) values (
    p_member_id, target_membership.id, p_renewal_year - 1, p_renewal_year,
    target_membership.role, btrim(p_reason), auth.uid(), today
  ) returning * into saved;
  perform public.record_professional_sales_audit(
    'professional_renewals.not_applied_downgraded', 'profiles', p_member_id::text,
    jsonb_build_object('role', target_membership.role, 'membership_id', target_membership.id),
    jsonb_build_object('role', 'pro', 'renewal_year', p_renewal_year, 'effective_on', today, 'reason', btrim(p_reason))
  );
  return jsonb_build_object('id', saved.id, 'changed', true, 'role', 'pro');
end;
$$;

create or replace function public.review_professional_renewal_application(
  p_application_id uuid,
  p_decision text,
  p_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  target public.professional_renewal_applications%rowtype;
  renewal_start date;
  active_membership public.professional_memberships%rowtype;
  approved_evidence_count integer;
  path text;
  existing_renewal_membership uuid;
begin
  if not public.has_backoffice_permission('members.write') then
    raise exception 'Member write access required' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'rejected') then
    raise exception 'Invalid renewal decision' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A review reason is required' using errcode = '22023';
  end if;

  select * into target
  from public.professional_renewal_applications application
  where application.id = p_application_id
  for update;
  if not found then
    raise exception 'Renewal application not found' using errcode = 'P0002';
  end if;
  if target.status <> 'pending_review' or target.finalized_at is null then
    raise exception 'Renewal application is not ready for review' using errcode = '22023';
  end if;

  renewal_start := coalesce(target.period_end_exclusive, make_date(target.renewal_year, 1, 1));
  if exists (select 1 from public.professional_renewal_period_overrides
    where user_id = target.user_id and manual_review) then
    raise exception 'This member is held for individual qualification review' using errcode = '22023';
  end if;
  if public.professional_renewal_today() < renewal_start then
    raise exception 'Renewal cannot be reviewed before the renewal year' using errcode = '22023';
  end if;

  perform 1 from public.profiles profile
  where profile.id = target.user_id and profile.role = target.role for update;
  if not found then
    raise exception 'Member qualification has changed; refresh and verify membership history' using errcode = '22023';
  end if;
  select membership.* into active_membership from public.professional_memberships membership
  where membership.user_id = target.user_id and membership.role = target.role
    and membership.started_on < renewal_start and membership.ended_on is null
    and (target.period_start is null or membership.id = target.membership_id) for update;
  if not found then
    raise exception 'Member qualification has changed; refresh and verify membership history' using errcode = '22023';
  end if;

  select count(distinct lower(regexp_replace(btrim(evidence.student_name), '\s+', '', 'g')))::integer
    into approved_evidence_count
  from public.professional_award_evidence evidence
  where evidence.user_id = target.user_id
    and (case when target.period_start is null then evidence.assessment_year = target.assessment_year
      else evidence.completed_on >= target.period_start and evidence.completed_on < target.period_end_exclusive end)
    and evidence.status = 'approved';

  if p_decision = 'approved' then
    if target.a_qualified is true then
      path := case
        when coalesce((target.assessment_snapshot ->> 'quarterly_route_qualified')::boolean, false)
          then 'a_quarterly'
        else 'a_annual'
      end;
    elsif approved_evidence_count >= 8 then
      path := 'b_manual';
    else
      raise exception 'Neither renewal condition A nor B has been confirmed' using errcode = '22023';
    end if;
  end if;

  perform set_config('app.eclado_allow_profile_security_update', 'true', true);
  if p_decision = 'approved' then
    update public.professional_memberships
    set ended_on = renewal_start
    where user_id = target.user_id
      and role in ('instructor', 'distributor')
      and started_on < renewal_start
      and (ended_on is null or ended_on > renewal_start);

    select membership.id into existing_renewal_membership
    from public.professional_memberships membership
    where membership.user_id = target.user_id
      and membership.started_on = renewal_start
      and membership.role = target.role
    limit 1;

    if existing_renewal_membership is null then
      insert into public.professional_memberships (
        user_id, role, started_on, change_reason, created_by, distributor_plan
      ) values (
        target.user_id, target.role, renewal_start,
        'annual_renewal_' || path, auth.uid(), active_membership.distributor_plan
      ) returning id into existing_renewal_membership;
    else
      update public.professional_memberships
      set ended_on = null,
          change_reason = 'annual_renewal_' || path,
          distributor_plan = coalesce(distributor_plan, active_membership.distributor_plan)
      where id = existing_renewal_membership;
    end if;

    update public.profiles set role = target.role where id = target.user_id;
  else
    update public.professional_memberships
    set ended_on = public.professional_renewal_today()
    where user_id = target.user_id
      and role in ('instructor', 'distributor')
      and started_on < renewal_start
      and (ended_on is null or ended_on > renewal_start);
    update public.profiles set role = 'pro' where id = target.user_id;
  end if;
  perform set_config('app.eclado_allow_profile_security_update', 'false', true);

  update public.professional_renewal_applications
  set status = p_decision,
      qualification_path = path,
      b_approved_count = approved_evidence_count,
      reviewed_by = auth.uid(),
      reviewed_at = now(),
      decision_reason = btrim(p_reason),
      result_notification_sent_at = null,
      result_notification_channel = null,
      result_notification_error = null
  where id = target.id;

  perform public.record_professional_sales_audit(
    'professional_renewals.reviewed',
    'professional_renewal_applications', target.id::text,
    jsonb_build_object('status', target.status, 'role', target.role),
    jsonb_build_object(
      'status', p_decision,
      'qualification_path', path,
      'b_approved_count', approved_evidence_count,
      'reason', btrim(p_reason)
    )
  );

  return jsonb_build_object(
    'id', target.id,
    'status', p_decision,
    'qualification_path', path,
    'b_approved_count', approved_evidence_count,
    'membership_id', existing_renewal_membership
  );
end;
$$;

create or replace function public.open_professional_period_evidence_window(
  p_member_id uuid, p_renewal_year integer, p_opened_until timestamptz, p_reason text
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  period record;
  saved public.professional_renewal_period_entry_windows%rowtype;
begin
  if auth.uid() is null or not public.has_backoffice_permission('members.write') then
    raise exception 'Member write access required' using errcode = '42501';
  end if;
  if p_opened_until is null or p_opened_until <= now() or nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A future deadline and reason are required' using errcode = '22023';
  end if;
  if p_renewal_year is null or p_renewal_year not between 2027 and extract(year from public.professional_renewal_today())::integer + 1 then
    raise exception 'Invalid renewal period' using errcode = '22023';
  end if;
  select * into period from public.professional_renewal_period(p_member_id, p_renewal_year);
  if not period.manual_review and not exists (
    select 1 from public.professional_renewal_applications
    where user_id = p_member_id and renewal_year = p_renewal_year and status in ('submitted','pending_review')
  ) then
    raise exception 'No open review for this renewal period' using errcode = '22023';
  end if;
  insert into public.professional_renewal_period_entry_windows
    (user_id, period_start, period_end_exclusive, opened_until, reason, created_by)
  values (p_member_id, period.period_start, period.period_end_exclusive, p_opened_until, btrim(p_reason), auth.uid())
  on conflict (user_id, period_start, period_end_exclusive) do update
    set opened_until = excluded.opened_until, reason = excluded.reason, created_by = excluded.created_by
  returning * into saved;
  perform public.record_professional_sales_audit('professional_award_evidence.entry_window_opened', 'profiles',
    p_member_id::text, null, to_jsonb(saved) - 'created_by');
  return to_jsonb(saved);
end;
$$;
revoke all on function public.open_professional_period_evidence_window(uuid,integer,timestamptz,text) from public, anon;
grant execute on function public.open_professional_period_evidence_window(uuid,integer,timestamptz,text) to authenticated;

create or replace function public.save_professional_award_evidence(
  p_evidence_id uuid,
  p_student_name text,
  p_completed_on date,
  p_award_number text,
  p_storage_path text,
  p_original_name text,
  p_mime_type text,
  p_file_size integer,
  p_consent_acknowledged boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_id uuid := auth.uid();
  today date := public.professional_renewal_today();
  evidence_id uuid := p_evidence_id;
  target_year integer := extract(year from p_completed_on)::integer;
  award_key text := nullif(lower(regexp_replace(p_award_number, '\s+', '', 'g')), '');
  award_number_to_save text := case when award_key is not null then btrim(p_award_number) end;
  target_membership public.professional_memberships%rowtype;
  existing public.professional_award_evidence%rowtype;
  saved public.professional_award_evidence%rowtype;
  late_window_valid boolean := false;
  hold_start date;
  hold_end date;
  renewal_start date;
  renewal_end date;
begin
  if member_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if nullif(btrim(coalesce(p_student_name, '')), '') is null or p_completed_on is null then
    raise exception 'Student name and completion date are required' using errcode = '22023';
  end if;
  if p_consent_acknowledged is not true then
    raise exception 'Privacy acknowledgement is required' using errcode = '22023';
  end if;
  -- A new upload already has its UUID in the Storage path. Null means create;
  -- a supplied p_evidence_id means edit an existing owned pending record.
  if evidence_id is null then
    if p_storage_path is null or p_storage_path !~ (
      '^' || member_id::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$'
    ) then
      raise exception 'Invalid award image path' using errcode = '22023';
    end if;
    evidence_id := split_part(p_storage_path, '/', 2)::uuid;
  end if;
  if p_storage_path !~ ('^' || member_id::text || '/' || evidence_id::text || '/[^/]+$')
    or p_mime_type not in ('image/jpeg', 'image/png', 'image/webp')
    or p_file_size is null or p_file_size not between 1 and 5242880
    or nullif(btrim(coalesce(p_original_name, '')), '') is null
    or not exists (
      select 1 from storage.objects object
      where object.bucket_id = 'professional-renewal-evidence'
        and object.name = p_storage_path
    )
  then
    raise exception 'Invalid award image metadata' using errcode = '22023';
  end if;

  select overrides.period_start, overrides.period_end_exclusive into hold_start, hold_end
  from public.professional_renewal_period_overrides overrides
  where overrides.user_id = member_id and overrides.manual_review
    and p_completed_on >= overrides.period_start and p_completed_on < overrides.period_end_exclusive;

  if hold_start is not null or p_completed_on >= date '2026-10-01' then
    select coalesce(hold_start, period.period_start), coalesce(hold_end, period.period_end_exclusive)
      into renewal_start, renewal_end
    from public.professional_renewal_period(member_id, public.professional_renewal_year_on(p_completed_on)) period;
    -- A hold can end in the middle of a normal cycle. Keep recording evidence
    -- after that cutoff under the normal range for subsequent handling.
    if hold_start is null and (p_completed_on < renewal_start or p_completed_on >= renewal_end) then
      select period_start, period_end_exclusive into renewal_start, renewal_end
      from public.professional_renewal_period(null, public.professional_renewal_year_on(p_completed_on));
    end if;
    if today >= renewal_end and not exists (
      select 1 from public.professional_renewal_period_entry_windows entry_window
      where entry_window.user_id = member_id and entry_window.period_start = renewal_start
        and entry_window.period_end_exclusive = renewal_end and entry_window.opened_until >= now()
    ) then
      raise exception 'Evidence entry for this renewal period is closed' using errcode = '22023';
    end if;
  else
    select exists (
      select 1 from public.professional_evidence_entry_windows entry_window
      where entry_window.user_id = member_id and entry_window.assessment_year = target_year and entry_window.opened_until >= now()
    ) into late_window_valid;
    if target_year < extract(year from today)::integer and not late_window_valid then
      raise exception 'Evidence entry for this year is closed' using errcode = '22023';
    end if;
  end if;

  select membership.* into target_membership
  from public.professional_memberships membership
  where membership.user_id = member_id and membership.role in ('instructor', 'distributor')
    and ((p_completed_on >= membership.started_on and p_completed_on < coalesce(membership.ended_on, 'infinity'::date))
      or (hold_start is not null and membership.ended_on is null and membership.role = 'instructor'
        and membership.started_on <= today
        and exists (select 1 from public.profiles profile where profile.id = member_id and profile.role = 'instructor')))
  order by membership.started_on desc limit 1;
  if not found then
    raise exception 'The completion date is outside the professional membership period' using errcode = '22023';
  end if;

  if p_evidence_id is not null then
    select * into existing
    from public.professional_award_evidence evidence
    where evidence.id = p_evidence_id
      and evidence.user_id = member_id
    for update;
    if not found then
      raise exception 'Award evidence not found' using errcode = 'P0002';
    end if;
    if existing.status <> 'pending' then
      raise exception 'Only pending evidence can be edited' using errcode = '42501';
    end if;
  end if;

  insert into public.professional_award_evidence as target_evidence (
    id, user_id, membership_id, assessment_year, student_name, completed_on,
    award_number, award_number_key, storage_path, original_name, mime_type,
    file_size, consent_acknowledged_at
  ) values (
    evidence_id, member_id, target_membership.id, target_year, btrim(p_student_name), p_completed_on,
    award_number_to_save, award_key, p_storage_path, left(btrim(p_original_name), 255), p_mime_type,
    p_file_size, now()
  )
  on conflict (id) do update set
    membership_id = excluded.membership_id,
    assessment_year = excluded.assessment_year,
    student_name = excluded.student_name,
    completed_on = excluded.completed_on,
    award_number = coalesce(excluded.award_number, target_evidence.award_number),
    award_number_key = coalesce(excluded.award_number_key, target_evidence.award_number_key),
    storage_path = excluded.storage_path,
    original_name = excluded.original_name,
    mime_type = excluded.mime_type,
    file_size = excluded.file_size,
    consent_acknowledged_at = excluded.consent_acknowledged_at
  where p_evidence_id is not null
    and target_evidence.user_id = member_id
    and target_evidence.status = 'pending'
  returning * into saved;

  if not found then
    raise exception 'Award evidence already exists or cannot be edited' using errcode = '23505';
  end if;

  return to_jsonb(saved);
end;
$$;

create or replace function public.prepare_due_professional_renewal_notices()
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  today date := public.professional_renewal_today();
  current_year integer := public.professional_renewal_year_on(today);
  inserted_count integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' and not public.has_backoffice_permission('members.write') then
    raise exception 'Member write access required' using errcode = '42501';
  end if;
  with candidates as (
    select distinct membership.user_id from public.professional_memberships membership
    where membership.role in ('instructor', 'distributor') and membership.started_on < today
      and coalesce(membership.ended_on, 'infinity'::date) > (today - interval '1 year')::date
    union
    select user_id from public.professional_renewal_period_overrides
    where manual_review and period_end_exclusive > (today - interval '3 months')::date
  ), member_periods as (
    select candidate.user_id, period.*
    from candidates candidate
    cross join lateral (
      select hold.renewal_year from public.professional_renewal_period_overrides hold
      where hold.user_id = candidate.user_id and hold.manual_review
      union
      select regular.year from unnest(array[current_year - 1, current_year]) regular(year)
      where regular.year >= 2027 and not exists (
        select 1 from public.professional_renewal_period_overrides hold where hold.user_id = candidate.user_id and hold.manual_review
      )
    ) selected
    cross join lateral public.professional_renewal_period(candidate.user_id, selected.renewal_year) period
  ), due as (
    -- Match the prior cadence's catch-up window: prepare only the latest
    -- completed segment per member, with retries kept in the existing outbox.
    select distinct on (period.user_id) period.*, segment.segment_start,
      segment.segment_end_exclusive - 1 as cutoff
    from member_periods period
    cross join lateral public.professional_renewal_segments(
      period.period_start, period.period_end_exclusive, period.merge_tail_days) segment
    where segment.segment_end_exclusive <= today and segment.segment_end_exclusive > date '2026-10-01'
      and segment.segment_end_exclusive > (today - interval '3 months')::date
      and (period.manual_review or exists (
        select 1 from public.professional_memberships membership
        where membership.user_id = period.user_id and membership.role in ('instructor', 'distributor')
          and greatest(membership.started_on, segment.segment_start)
            < least(coalesce(membership.ended_on, 'infinity'::date), segment.segment_end_exclusive)
      ))
    order by period.user_id, segment.segment_end_exclusive desc, segment.segment_start desc
  ), assessments as materialized (
    select due.*, public.get_professional_renewal_period_assessment(user_id, period_start, period_end_exclusive,
      manual_review, cutoff, merge_tail_days) as value
    from due
    where not public.professional_purchase_notice_paused(due.user_id, due.segment_start)
      and not exists (select 1 from public.professional_quarterly_notices existing
      where existing.user_id = due.user_id and existing.quarter_start = due.segment_start and existing.version = 1)
  )
  insert into public.professional_quarterly_notices (user_id, quarter_start, version, snapshot)
  select assessment.user_id, assessment.segment_start, 1, assessment.value || jsonb_build_object(
    'notice_quarter', segment.value, 'data_cutoff', assessment.cutoff,
    'generated_at', now(), 'manual_review', assessment.manual_review
  )
  from assessments assessment cross join lateral jsonb_array_elements(assessment.value -> 'quarters') segment
  where (segment.value ->> 'segment_start')::date = assessment.segment_start
  on conflict (user_id, quarter_start, version) do nothing;
  get diagnostics inserted_count = row_count;
  return jsonb_build_object('inserted_count', inserted_count);
end;
$$;

create or replace function public.prepare_professional_quarterly_notices(p_quarter_start date)
returns jsonb language plpgsql security definer set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' and not public.has_backoffice_permission('members.write') then
    raise exception 'Member write access required' using errcode = '42501';
  end if;
  if p_quarter_start is null or date_trunc('quarter', p_quarter_start::timestamp)::date <> p_quarter_start
    or (p_quarter_start + interval '3 months')::date > public.professional_renewal_today() then
    raise exception 'Only completed calendar quarters can be prepared' using errcode = '22023';
  end if;
  if p_quarter_start < date '2026-10-01' then
    return public.prepare_professional_quarterly_notices_calendar(p_quarter_start);
  end if;
  return public.prepare_due_professional_renewal_notices() || jsonb_build_object('quarter_start', p_quarter_start);
end;
$$;

revoke all on function public.prepare_professional_quarterly_notices(date),
  public.prepare_due_professional_renewal_notices() from public, anon;
grant execute on function public.prepare_professional_quarterly_notices(date),
  public.prepare_due_professional_renewal_notices() to authenticated, service_role;

create or replace function public.claim_professional_quarterly_notices(p_limit integer default 100)
returns setof public.professional_quarterly_notices
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'Service role required' using errcode = '42501';
  end if;

  return query
  with candidates as (
    select notice.id
    from public.professional_quarterly_notices notice
    where (
      notice.status in ('pending', 'failed')
      or (notice.status = 'sending' and notice.updated_at < now() - interval '15 minutes')
    )
      and not public.professional_purchase_notice_paused(notice.user_id, notice.quarter_start)
      and not exists (
        select 1
        from public.professional_quarterly_notices newer
        where newer.user_id = notice.user_id
          and newer.quarter_start = notice.quarter_start
          and newer.version > notice.version
      )
    order by notice.created_at
    limit greatest(1, least(coalesce(p_limit, 100), 100))
    for update skip locked
  )
  update public.professional_quarterly_notices notice
  set status = 'sending',
      attempt_count = notice.attempt_count + 1,
      last_error = null
  from candidates
  where notice.id = candidates.id
  returning notice.*;
end;
$$;

revoke all on function public.claim_professional_quarterly_notices(integer) from public, anon, authenticated;
grant execute on function public.claim_professional_quarterly_notices(integer) to service_role;

create or replace function public.create_professional_quarterly_notice_correction(
  p_member_id uuid, p_quarter_start date, p_reason text
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  latest public.professional_quarterly_notices%rowtype;
  created public.professional_quarterly_notices%rowtype;
  assessment jsonb;
  notice_quarter jsonb;
  cutoff date;
begin
  if not public.has_backoffice_permission('members.write') then
    raise exception 'Member write access required' using errcode = '42501';
  end if;
  if public.professional_purchase_notice_paused(p_member_id, p_quarter_start) then
    raise exception '此會員的自動採購通知已暫停' using errcode = '22023';
  end if;
  if nullif(btrim(coalesce(p_reason, '')), '') is null then
    raise exception 'A correction reason is required' using errcode = '22023';
  end if;
  perform 1 from public.profiles where id = p_member_id for update;
  select * into latest from public.professional_quarterly_notices
  where user_id = p_member_id and quarter_start = p_quarter_start order by version desc limit 1 for update;
  if not found then raise exception 'Original quarterly notice not found' using errcode = 'P0002'; end if;
  if latest.snapshot ->> 'period_start' is null then
    return public.create_professional_quarterly_notice_correction_calendar(p_member_id, p_quarter_start, p_reason);
  end if;
  cutoff := (latest.snapshot ->> 'data_cutoff')::date;
  assessment := public.get_professional_renewal_period_assessment(p_member_id, (latest.snapshot ->> 'period_start')::date,
    (latest.snapshot ->> 'period_end_exclusive')::date, coalesce((latest.snapshot ->> 'manual_review')::boolean, false), cutoff,
    coalesce((latest.snapshot ->> 'merge_tail_days')::integer, 0));
  select value into notice_quarter from jsonb_array_elements(assessment -> 'quarters')
  where (value ->> 'quarter_start')::date = p_quarter_start limit 1;
  if not found then raise exception 'Quarter assessment not found' using errcode = 'P0002'; end if;

  insert into public.professional_quarterly_notices (user_id, quarter_start, version, supersedes_id, correction_reason, snapshot)
  values (p_member_id, p_quarter_start, latest.version + 1, latest.id, btrim(p_reason), assessment || jsonb_build_object(
    'notice_quarter', notice_quarter, 'data_cutoff', cutoff, 'generated_at', now(), 'manual_review', latest.snapshot -> 'manual_review'
  )) returning * into created;
  perform public.record_professional_sales_audit('professional_quarterly_notices.correction_created',
    'professional_quarterly_notices', created.id::text,
    jsonb_build_object('supersedes_id', latest.id, 'version', latest.version),
    jsonb_build_object('version', created.version, 'reason', btrim(p_reason)));
  return to_jsonb(created);
end;
$$;
revoke all on function public.create_professional_quarterly_notice_correction(uuid,date,text) from public, anon;
grant execute on function public.create_professional_quarterly_notice_correction(uuid,date,text) to authenticated;

notify pgrst, 'reload schema';
commit;
