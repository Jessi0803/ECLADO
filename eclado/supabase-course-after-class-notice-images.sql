begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('course-notice-images', 'course-notice-images', false, 1000000, array['image/jpeg'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy course_notice_images_upload on storage.objects for insert to authenticated
with check (
  bucket_id = 'course-notice-images'
  and auth.uid() is not null
  and public.has_backoffice_permission('courses.manage')
  and public.has_backoffice_permission('notifications.send')
  and split_part(name, '/', 1) = auth.uid()::text
  and name ~ '^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/){2}[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$'
);

alter table public.course_notifications add column image_paths text[]
  check (image_paths is null or (after_class and cardinality(image_paths) between 1 and 4));

create function public.queue_manual_course_notification_with_images(
  p_course_id uuid, p_request_id uuid, p_registration_ids uuid[], p_message text,
  p_title text, p_include_unpaid boolean, p_image_paths text[]
) returns integer language plpgsql security definer set search_path = '' as $$
declare
  queued integer;
  existing_paths text[];
  owner_prefix text := auth.uid()::text || '/' || p_course_id::text || '/';
begin
  if auth.uid() is null or not coalesce(public.has_backoffice_permission('courses.manage'), false)
    or not coalesce(public.has_backoffice_permission('notifications.send'), false) then
    raise exception '課程通知權限不足' using errcode = '42501';
  end if;
  if p_course_id is null or p_request_id is null
    or coalesce(cardinality(p_image_paths), 0) not between 1 and 4 or array_ndims(p_image_paths) <> 1 then
    raise exception '課後通知可選 1 至 4 張圖片' using errcode = '22023';
  end if;

  -- Share the existing queue's request lock. Attach the images before its rows become visible to the worker.
  perform pg_advisory_xact_lock(hashtextextended(p_course_id::text || ':' || p_request_id::text, 0));
  select n.image_paths into existing_paths from public.course_notifications n
  where n.course_id = p_course_id and n.request_id = p_request_id and n.kind = 'manual' limit 1;
  if found then
    if existing_paths is distinct from p_image_paths then
      raise exception '此通知已排入，無法變更圖片' using errcode = '22023';
    end if;
    return public.queue_manual_course_notification(
      p_course_id, p_request_id, p_registration_ids, p_message, p_title, true, true, p_include_unpaid
    );
  end if;

  if (select count(distinct path) from unnest(p_image_paths) as images(path)) <> cardinality(p_image_paths)
    or exists (
      select from unnest(p_image_paths) as images(path)
      where not starts_with(path, owner_prefix)
        or substring(path from length(owner_prefix) + 1) !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$'
        or not exists (select from storage.objects o where o.bucket_id = 'course-notice-images' and o.name = path)
    ) then
    raise exception '通知圖片無效或尚未上傳完成' using errcode = '22023';
  end if;

  queued := public.queue_manual_course_notification(
    p_course_id, p_request_id, p_registration_ids, p_message, p_title, true, true, p_include_unpaid
  );
  update public.course_notifications set image_paths = p_image_paths
  where course_id = p_course_id and request_id = p_request_id and kind = 'manual';
  return queued;
end;
$$;

create or replace function public.claim_course_notification(p_line_available boolean, p_email_from text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  job jsonb;
  paths text[];
begin
  job := public.claim_class_course_notification(p_line_available, p_email_from);
  if job is null then return null; end if;
  select image_paths into paths from public.course_notifications where id = (job->>'id')::uuid;
  if paths is null then return job; end if;
  -- Paths are fixed in the queue transaction and the stored JPEGs cannot be overwritten by uploaders.
  return jsonb_set(job, '{payload,image_paths}', to_jsonb(paths));
end;
$$;

revoke all on function public.queue_manual_course_notification_with_images(uuid,uuid,uuid[],text,text,boolean,text[])
  from public, anon, authenticated, service_role;
grant execute on function public.queue_manual_course_notification_with_images(uuid,uuid,uuid[],text,text,boolean,text[])
  to authenticated;
notify pgrst, 'reload schema';
commit;
