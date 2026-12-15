begin;

-- Deploy the notification worker's after-class template before applying this migration.
alter table public.course_notifications
  add column after_class boolean not null default false,
  add column title text,
  add column full_message boolean not null default false check (not full_message or kind = 'manual'),
  add column include_unpaid boolean not null default false check (not include_unpaid or kind = 'manual'),
  add constraint course_notifications_after_class_check
    check (not after_class or (kind = 'manual' and message is not null and message ~ '[^[:space:]]'));

create view public.course_manual_notice_recipients as
select registration_id, course_id, payer_id, delegated, false as unpaid
from public.course_notice_recipients
union all
select r.id, r.course_id, o.payer_id, r.kind = 'delegated', true
from public.course_registrations r
join public.course_orders o on o.id = r.order_id and o.course_id = r.course_id
where r.status = 'pending' and o.status in ('pending','failed','hold');
revoke all on public.course_manual_notice_recipients from public,anon,authenticated,service_role;

drop function public.queue_manual_course_notification(uuid,uuid,uuid[],text);
create function public.queue_manual_course_notification(
  p_course_id uuid, p_request_id uuid, p_registration_ids uuid[], p_message text,
  p_title text default null, p_after_class boolean default null, p_full_message boolean default false,
  p_include_unpaid boolean default false
) returns integer language plpgsql security definer set search_path = '' as $$
declare queued integer;
  course_ends_at timestamptz;
  after_class boolean;
  notice_title text := nullif(btrim(p_title),'');
  body_limit integer := case when p_full_message then 2300 else 1000 end;
begin
  if auth.uid() is null or not public.has_backoffice_permission('courses.manage')
    or not public.has_backoffice_permission('notifications.send') then
    raise exception '課程通知權限不足' using errcode = '42501';
  end if;
  if p_request_id is null or coalesce(cardinality(p_registration_ids),0) not between 1 and 1000 then
    raise exception '請選取報名者' using errcode = '22023';
  end if;
  if length(btrim(coalesce(p_message,''))) > body_limit then
    raise exception '通知內容最多 % 字', body_limit using errcode = '22023';
  end if;
  if length(notice_title) > 160 or notice_title ~ '[[:cntrl:]]' then
    raise exception '通知標題最多 160 字，且須為單行' using errcode = '22023';
  end if;
  select ends_at into course_ends_at from public.courses where id = p_course_id for share;
  if not found then raise exception '此課程不存在' using errcode = '22023'; end if;

  perform pg_advisory_xact_lock(hashtextextended(p_course_id::text || ':' || p_request_id::text, 0));
  select count(*)::integer into queued from public.course_notifications
    where course_id = p_course_id and kind = 'manual' and request_id = p_request_id;
  if queued > 0 then return queued; end if;

  after_class := course_ends_at <= clock_timestamp();
  if p_after_class is not null and p_after_class <> after_class then
    raise exception '課程狀態已變更，請重新預覽通知' using errcode = '22023';
  end if;
  if after_class and not (coalesce(p_message,'') ~ '[^[:space:]]') then
    raise exception '請填寫課後通知內容' using errcode = '22023';
  end if;

  insert into public.course_notifications(course_id,payer_id,kind,request_id,registration_ids,message,created_by,after_class,title,full_message,include_unpaid)
  select p_course_id, r.payer_id, 'manual', p_request_id, array_agg(r.registration_id order by r.registration_id),
    nullif(btrim(p_message),''), auth.uid(), after_class, notice_title, coalesce(p_full_message,false), coalesce(p_include_unpaid,false)
  from public.course_manual_notice_recipients r
  where r.course_id = p_course_id and r.registration_id = any(p_registration_ids)
    and (not r.unpaid or p_include_unpaid)
  group by r.payer_id;
  get diagnostics queued = row_count;
  return queued;
end;
$$;

revoke all on function public.queue_manual_course_notification(uuid,uuid,uuid[],text,text,boolean,boolean,boolean) from public,anon,authenticated,service_role;
grant execute on function public.queue_manual_course_notification(uuid,uuid,uuid[],text,text,boolean,boolean,boolean) to authenticated;

create or replace function public.claim_class_course_notification(p_line_available boolean, p_email_from text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  notice public.course_notifications%rowtype;
  course public.courses%rowtype;
  token uuid;
  route text;
  target text;
  line_target text;
  email_target text;
  meeting_url text;
  has_delegate boolean;
  eligible_count integer;
  payload jsonb;
  fingerprint text;
begin
  -- A payer with multiple seats receives one reminder for the current start.
  insert into public.course_notifications(course_id,payer_id,kind,scheduled_start)
  select c.id, r.payer_id, 'automatic', c.starts_at
  from public.courses c join public.course_notice_recipients r on r.course_id = c.id
  where c.starts_at > now() and c.starts_at <= now() + interval '24 hours'
    and not exists (select 1 from public.course_notifications n
      where n.course_id = c.id and n.payer_id = r.payer_id and n.kind = 'automatic' and n.scheduled_start = c.starts_at)
  group by c.id, r.payer_id, c.starts_at
  order by c.starts_at, c.id, r.payer_id limit 250
  on conflict (course_id, scheduled_start, payer_id) where kind = 'automatic' do nothing;

  for notice in select * from public.course_notifications
    where kind in ('automatic','manual') and status in ('pending','retry','sending') and next_attempt_at <= now()
    order by next_attempt_at, id limit 25 for update skip locked
  loop
    select * into course from public.courses where id = notice.course_id;
    select count(*), coalesce(bool_or(r.delegated),false) into eligible_count, has_delegate
    from public.course_manual_notice_recipients r
    where r.course_id = notice.course_id and r.payer_id = notice.payer_id
      and (not r.unpaid or notice.include_unpaid)
      and (notice.kind = 'automatic' or r.registration_id = any(notice.registration_ids));

    if eligible_count = 0 or (not notice.after_class and course.ends_at <= clock_timestamp()) or
      (notice.kind = 'automatic' and (notice.scheduled_start <> course.starts_at or course.starts_at <= clock_timestamp())) then
      update public.course_notifications set status = case when notice.attempts > 0 then 'unknown' else 'skipped' end,
        result = 'no_longer_eligible', lease_token = null where id = notice.id;
      continue;
    end if;

    select nullif(btrim(p.line_user_id), ''),
      case when p.email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then p.email end
    into line_target, email_target from public.profiles p where p.id = notice.payer_id;
    route := coalesce(notice.channel, case when p_line_available and line_target is not null then 'line' else 'email' end);
    target := case when route = 'line' then line_target else email_target end;
    if target is null or (route = 'line' and not coalesce(p_line_available, false))
      or (route = 'email' and nullif(btrim(p_email_from),'') is null) then
      update public.course_notifications set status = case when notice.attempts > 0 then 'unknown' else 'failed' end,
        result = 'no_channel', lease_token = null where id = notice.id;
      continue;
    end if;

    if notice.after_class or notice.full_message or notice.include_unpaid then
      payload := jsonb_build_object('kind','course','name',course.name,'message',notice.message,
        'delegated',has_delegate,'after_class',notice.after_class);
    else
      -- Preserve the payload and fingerprint of existing deliveries.
      select zoom_url into meeting_url from public.course_meeting_details where course_id = course.id;
      payload := jsonb_build_object('kind','course','name',course.name,'starts_at',course.starts_at,
        'ends_at',course.ends_at,'zoom_url',meeting_url,'message',notice.message,
        'delegated',has_delegate,'automatic',notice.kind = 'automatic');
    end if;
    if notice.full_message then
      payload := payload || jsonb_build_object('full_message',true);
    end if;
    if notice.include_unpaid then
      payload := payload || jsonb_build_object('without_zoom',true);
    end if;
    if notice.title is not null then
      payload := payload || jsonb_build_object('title',notice.title);
    end if;
    fingerprint := md5(jsonb_build_array(route,target,case when route = 'email' then p_email_from end,payload)::text);
    if notice.attempts >= 3 or (notice.snapshot_hash is not null and fingerprint <> notice.snapshot_hash) then
      update public.course_notifications set status = 'unknown', result = 'delivery_unconfirmed', lease_token = null where id = notice.id;
      continue;
    end if;

    token := gen_random_uuid();
    update public.course_notifications set status = 'sending', channel = route, attempts = attempts + 1,
      snapshot_hash = fingerprint, lease_token = token, next_attempt_at = now() + interval '2 minutes'
      where id = notice.id;
    return jsonb_build_object('id',notice.id,'lease_token',token,'channel',route,
      'target',target,'key',notice.id,'from',p_email_from,'payload',payload);
  end loop;
  return null;
end;
$$;

create or replace function public.get_admin_course_notifications(p_course_id uuid, p_offset integer default 0, p_only_exceptions boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.has_backoffice_permission('courses.manage') then
    raise exception '課程管理權限不足' using errcode = '42501';
  end if;
  return coalesce((select jsonb_agg(to_jsonb(n) order by n.created_at desc, n.id) from (
    select notice.id, notice.kind, notice.after_class, notice.title, notice.status, notice.channel, notice.result, notice.created_at, notice.sent_at,
      coalesce(nullif(p.name,''), '會員') as payer_name
    from public.course_notifications notice left join public.profiles p on p.id = notice.payer_id
    where notice.course_id = p_course_id
      and (not coalesce(p_only_exceptions, false) or notice.status in ('failed', 'unknown'))
    order by notice.created_at desc, notice.id
    limit 30 offset greatest(coalesce(p_offset,0),0)
  ) n), '[]'::jsonb);
end;
$$;

notify pgrst,'reload schema';
commit;
