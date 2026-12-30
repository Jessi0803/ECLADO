-- Apply after supabase-professional-renewal-periods.sql.
begin;

alter table public.professional_renewal_period_overrides
  add column if not exists exception_approved_at timestamptz,
  add column if not exists exception_approved_by uuid references auth.users(id) on delete set null,
  add column if not exists exception_reason text,
  add column if not exists exception_assessment jsonb,
  add column if not exists custom_cycle_anchor boolean not null default false;

-- Internal cycle numbers are sequential even when a member changes dates.
-- After the entered period, its end anchors the next twelve-month cycles.
create or replace function public.professional_renewal_cycle_year(p_member_id uuid, p_day date)
returns integer language sql stable set search_path = ''
as $$
  select coalesce((
    select anchor.renewal_year + greatest(0, elapsed.years +
      case when p_day >= (anchor.period_end_exclusive + make_interval(years => elapsed.years))::date then 1 else 0 end)
    from public.professional_renewal_period_overrides anchor
    cross join lateral (select extract(year from p_day)::integer - extract(year from anchor.period_end_exclusive)::integer as years) elapsed
    where anchor.user_id = p_member_id and anchor.custom_cycle_anchor
    order by anchor.renewal_year desc limit 1
  ), greatest(2027, public.professional_renewal_year_on(p_day)));
$$;
revoke all on function public.professional_renewal_cycle_year(uuid,date) from public, anon, authenticated, service_role;

create or replace function public.professional_renewal_period(p_member_id uuid, p_renewal_year integer)
returns table (period_start date, period_end_exclusive date, application_open_on date, manual_review boolean, merge_tail_days integer,
  paused_purchase_notice_segment_start date)
language sql stable set search_path = ''
as $$
  select bounds.starts_on, bounds.ends_on, greatest(bounds.starts_on, (bounds.ends_on - interval '3 months')::date),
    coalesce(overrides.manual_review, false), coalesce(overrides.merge_tail_days, 0), overrides.paused_purchase_notice_segment_start
  from (select
    case when p_renewal_year >= 2027 then coalesce((anchor.period_end_exclusive + make_interval(years => p_renewal_year - anchor.renewal_year - 1))::date, make_date(p_renewal_year - 1, 10, 1)) else make_date(p_renewal_year - 1, 1, 1) end as starts_on,
    case when p_renewal_year >= 2027 then coalesce((anchor.period_end_exclusive + make_interval(years => p_renewal_year - anchor.renewal_year))::date, make_date(p_renewal_year, 10, 1)) else make_date(p_renewal_year, 1, 1) end as ends_on
    from (values (1)) as seed(dummy)
    left join lateral (
      select prior.renewal_year, prior.period_end_exclusive
      from public.professional_renewal_period_overrides prior
      where prior.user_id = p_member_id and prior.custom_cycle_anchor and prior.renewal_year < p_renewal_year
      order by prior.renewal_year desc limit 1
    ) anchor on true
  ) defaults
  left join public.professional_renewal_period_overrides overrides
    on overrides.user_id = p_member_id and overrides.renewal_year = p_renewal_year
  cross join lateral (select
    coalesce(overrides.period_start, defaults.starts_on) as starts_on,
    coalesce(overrides.period_end_exclusive, defaults.ends_on) as ends_on
  ) bounds;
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
    public.professional_renewal_cycle_year(p_member_id, p_today)
  );
$$;

create or replace function public.professional_purchase_notice_paused(p_member_id uuid, p_segment_start date)
returns boolean language sql stable set search_path = ''
as $$
  select exists (
    select 1
    from public.professional_renewal_period_overrides hold
    cross join lateral public.professional_renewal_segments(
      hold.period_start, hold.period_end_exclusive, hold.merge_tail_days) segment
    where hold.user_id = p_member_id
      and segment.segment_start = hold.paused_purchase_notice_segment_start
      -- Also match a legacy calendar notice whose start falls in this segment.
      and p_segment_start >= segment.segment_start and p_segment_start < segment.segment_end_exclusive
  );
$$;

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
  if p_renewal_year is null or p_renewal_year < 2021
    or (p_renewal_year > extract(year from today)::integer + 1 and not exists (
      select 1 from public.professional_renewal_period_overrides next_cycle
      where next_cycle.renewal_year = p_renewal_year and next_cycle.custom_cycle_anchor
    )) then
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
      period.paused_purchase_notice_segment_start, exception.exception_approved_at,
      exception.exception_assessment, next_cycle.renewal_year as next_renewal_year,
      next_cycle.period_start as next_period_start, next_cycle.period_end_exclusive as next_period_end_exclusive,
      coalesce(application.role, resolution.role, history.role, case when period.manual_review or exception.exception_approved_at is not null then 'instructor' end) as role,
      application.id as application_id, application.submitted_at, application.finalized_at,
      application.assessment_snapshot, coalesce(application.decision_reason, resolution.reason, exception.exception_reason) as decision_reason,
      coalesce(application.reviewed_at, resolution.reviewed_at, exception.exception_approved_at) as reviewed_at, resolution.effective_on,
      case when application.id is not null then application.status
        when resolution.id is not null then 'not_applied_downgraded'
        when exception.exception_approved_at is not null then 'exception_approved'
        when eligible.id is null then 'qualification_changed'
        when period.manual_review then 'manual_review'
        when today >= period.period_end_exclusive then 'overdue'
        else 'not_applied' end as status
    from candidates join public.profiles profile on profile.id = candidates.user_id
    cross join lateral public.professional_renewal_period(profile.id, p_renewal_year) period
    left join public.professional_renewal_period_overrides exception
      on exception.user_id = profile.id and exception.renewal_year = p_renewal_year
    left join public.professional_renewal_period_overrides next_cycle
      on next_cycle.user_id = profile.id and next_cycle.renewal_year = p_renewal_year + 1
      and next_cycle.custom_cycle_anchor and exception.exception_approved_at is not null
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
    where application.id is not null or resolution.id is not null or period.manual_review
      or exception.exception_approved_at is not null or (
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
      'status', entry.status,
      'can_approve_exception', entry.status = 'manual_review' and today >= entry.period_end_exclusive,
      'next_period', case when entry.next_renewal_year is not null then jsonb_build_object(
        'renewal_year', entry.next_renewal_year, 'period_start', entry.next_period_start,
        'period_end_exclusive', entry.next_period_end_exclusive) end,
      'submitted_at', entry.submitted_at, 'finalized_at', entry.finalized_at,
      'assessment', coalesce(entry.exception_assessment, entry.assessment_snapshot, entry.assessment),
      'b_approved_count', coalesce(entry.exception_assessment->'student_approved_count', entry.approved_count),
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
    'not_submitted_count', (select count(*) from rows where application_id is null and not manual_review and status <> 'exception_approved'),
    'unprocessed_count', (select count(*) from rows where status in ('submitted','pending_review','not_applied','overdue','manual_review'))
  ) into result from public.professional_renewal_period(null, p_renewal_year) standard;
  return result;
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

  if hold_start is null and exists (
    select 1 from public.professional_renewal_period_overrides prior
    where prior.user_id = member_id and prior.exception_approved_at is not null
      and p_completed_on >= prior.period_start and p_completed_on < prior.period_end_exclusive
  ) then
    raise exception '該期例外續約已完成審核' using errcode = '22023';
  end if;

  if hold_start is not null or p_completed_on >= date '2026-10-01' then
    select coalesce(hold_start, period.period_start), coalesce(hold_end, period.period_end_exclusive)
      into renewal_start, renewal_end
    from public.professional_renewal_period(member_id, public.professional_renewal_cycle_year(member_id, p_completed_on)) period;
    -- A hold can end in the middle of a normal cycle. Keep recording evidence
    -- after that cutoff under the normal range for subsequent handling.
    if hold_start is null and (p_completed_on < renewal_start or p_completed_on >= renewal_end) then
      if exists (
        select 1 from public.professional_renewal_period_overrides
        where user_id = member_id and custom_cycle_anchor
      ) then
        raise exception '結業日期不在下一輪採計期間' using errcode = '22023';
      end if;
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
      select current_cycle.year - span.offset_year
      from (select public.professional_renewal_cycle_year(candidate.user_id, today) as year) current_cycle
      cross join (values (0), (1)) span(offset_year)
      where current_cycle.year - span.offset_year >= 2027 and not exists (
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

create or replace function public.approve_professional_renewal_exception(
  p_member_id uuid, p_renewal_year integer, p_reason text, p_next_started_on date, p_next_ended_on date
)
returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  held public.professional_renewal_period_overrides%rowtype;
  next_period public.professional_renewal_period_overrides%rowtype;
  reason text := btrim(coalesce(p_reason, ''));
  assessment jsonb;
  approved_at timestamptz;
begin
  if auth.uid() is null or not coalesce(public.has_backoffice_permission('members.write'), false) then
    raise exception '需要會員寫入權限' using errcode = '42501';
  end if;
  if char_length(reason) not between 1 and 500 then
    raise exception '請填寫 1 至 500 字的例外核准理由' using errcode = '22023';
  end if;
  if p_next_started_on is null or p_next_ended_on is null
    or not isfinite(p_next_started_on) or not isfinite(p_next_ended_on)
    or p_next_ended_on < p_next_started_on then
    raise exception '請填寫有效的下一輪起迄日，截止日須等於或晚於起始日' using errcode = '22023';
  end if;

  -- Serialize with the ordinary member-role and renewal-application workflows.
  perform 1 from public.profiles where id = p_member_id and role = 'instructor' for update;
  if not found then
    raise exception '會員的師資資格已變更，請重新核對' using errcode = '22023';
  end if;
  select * into held from public.professional_renewal_period_overrides
    where user_id = p_member_id and renewal_year = p_renewal_year for update;
  if not found then
    raise exception '找不到待人工判定的採計期' using errcode = '22023';
  end if;
  if held.exception_approved_at is not null then
    select * into strict next_period from public.professional_renewal_period_overrides
      where user_id = p_member_id and renewal_year = p_renewal_year + 1 and custom_cycle_anchor;
    if next_period.period_start = p_next_started_on and next_period.period_end_exclusive = p_next_ended_on + 1
      and held.exception_reason = reason then
      return jsonb_build_object('changed', false, 'status', 'exception_approved');
    end if;
    raise exception '此期已核准，請重新載入確認已記錄的理由與日期' using errcode = '22023';
  end if;
  if not held.manual_review or public.professional_renewal_today() < held.period_end_exclusive then
    raise exception '只可例外核准已到期且待人工判定的採計期' using errcode = '22023';
  end if;
  if p_next_started_on < held.period_end_exclusive then
    raise exception '下一輪起始日須在本期結束之後' using errcode = '22023';
  end if;
  perform 1 from public.professional_memberships membership
    where membership.user_id = p_member_id and membership.role = 'instructor'
      and membership.ended_on is null and membership.started_on <= public.professional_renewal_today() for update;
  if not found then
    raise exception '找不到目前有效的師資資格' using errcode = '22023';
  end if;
  if exists (select 1 from public.professional_renewal_applications
      where user_id = p_member_id and renewal_year >= p_renewal_year)
    or exists (select 1 from public.professional_renewal_nonapplications
      where user_id = p_member_id and renewal_year >= p_renewal_year)
    or exists (select 1 from public.professional_renewal_period_overrides
      where user_id = p_member_id and renewal_year > p_renewal_year) then
    raise exception '此會員已有續約紀錄或下一輪採計期，請先核對' using errcode = '22023';
  end if;

  assessment := public.get_professional_renewal_period_assessment(
    p_member_id, held.period_start, held.period_end_exclusive, true, held.period_end_exclusive - 1, held.merge_tail_days);
  approved_at := now();
  insert into public.professional_renewal_period_overrides (
    user_id, renewal_year, period_start, period_end_exclusive, custom_cycle_anchor
  ) values (p_member_id, p_renewal_year + 1, p_next_started_on, p_next_ended_on + 1, true);
  update public.professional_renewal_period_overrides
    set manual_review = false, exception_approved_at = approved_at, exception_approved_by = auth.uid(),
      exception_reason = reason, exception_assessment = assessment
    where user_id = p_member_id and renewal_year = p_renewal_year;

  perform public.record_professional_sales_audit('professional_renewals.exception_approved',
    'profiles', p_member_id::text,
    jsonb_build_object('status', 'manual_review', 'period_start', held.period_start, 'period_end_exclusive', held.period_end_exclusive),
    jsonb_build_object('status', 'exception_approved', 'reason', reason, 'renewal_year', p_renewal_year,
      'next_period_start', p_next_started_on, 'next_period_end_exclusive', p_next_ended_on + 1));
  return jsonb_build_object('changed', true, 'status', 'exception_approved');
end;
$$;
revoke all on function public.approve_professional_renewal_exception(uuid,integer,text,date,date) from public, anon;
grant execute on function public.approve_professional_renewal_exception(uuid,integer,text,date,date) to authenticated;

notify pgrst, 'reload schema';
commit;
