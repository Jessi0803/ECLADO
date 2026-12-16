-- Apply after course-notifications and course-enrollment-retention.
begin;

create or replace function public.get_admin_courses()
returns jsonb language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not coalesce(public.has_backoffice_permission('courses.manage'), false) then
    raise exception 'Course management permission required' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(to_jsonb(c) || jsonb_build_object(
      'zoom_url', m.zoom_url,
      'registration_count', enrollment.registration_count,
      'pending_payment_count', enrollment.pending_payment_count,
      'open_case_count', (select count(*) from public.course_manual_cases mc
        join public.course_orders o on o.id = mc.order_id
        where o.course_id = c.id and mc.resolved_at is null),
      'notification_exception_count', (select count(*) from public.course_notifications n
        where n.course_id = c.id and n.status in ('failed', 'unknown'))
    ) order by c.starts_at, c.id)
    from public.courses c
    left join public.course_meeting_details m on m.course_id = c.id
    cross join lateral (
      select count(*) as registration_count,
        -- Expired payments are displayed as overdue in the roster but still have a pending order.
        count(*) filter (where r.status = 'pending' and o.status in ('pending', 'hold')) as pending_payment_count
      from public.course_registrations r join public.course_orders o on o.id = r.order_id
      where r.course_id = c.id and r.status in ('active', 'pending')
    ) enrollment
  ), '[]'::jsonb);
end;
$$;

commit;
