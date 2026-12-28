begin;

alter table public.homepage_notice add column if not exists slides jsonb;

-- Preserve the display order, shared copy and publication version of existing notices.
update public.homepage_notice as notice
set slides = case
  when cardinality(notice.image_paths) > 0 then (
    select jsonb_agg(jsonb_build_object(
      'image_path', path, 'title', notice.title, 'content', notice.content, 'button_text', notice.button_text
    ) order by position)
    from unnest(notice.image_paths) with ordinality as images(path, position)
  )
  when notice.title <> '' or notice.content <> '' or notice.button_text <> '' then
    jsonb_build_array(jsonb_build_object(
      'image_path', null, 'title', notice.title, 'content', notice.content, 'button_text', notice.button_text
    ))
  else '[]'::jsonb
end
where notice.slides is null;

alter table public.homepage_notice
  alter column slides set default '[]'::jsonb,
  alter column slides set not null;
alter table public.homepage_notice drop constraint if exists homepage_notice_slides_count;
alter table public.homepage_notice add constraint homepage_notice_slides_count check (
  case when jsonb_typeof(slides) = 'array'
    then jsonb_array_length(slides) between (case when enabled then 1 else 0 end) and 5
    else false
  end
);

drop function if exists public.save_homepage_notice(boolean, text, text, text, text[], integer);

create or replace function public.save_homepage_notice_slides(
  p_enabled boolean, p_slides jsonb, p_expected_version integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  saved public.homepage_notice%rowtype;
  slide jsonb;
  clean_slides jsonb := '[]'::jsonb;
  paths text[] := '{}';
  clean_title text;
  clean_content text;
  clean_button text;
  image_path text;
begin
  if auth.uid() is null or not coalesce(public.has_backoffice_permission('notifications.send'), false) then
    raise exception '需要通知設定權限' using errcode = '42501';
  end if;
  if p_enabled is null or jsonb_typeof(p_slides) is distinct from 'array' then
    raise exception '通知組別格式錯誤' using errcode = '22023';
  end if;
  if jsonb_array_length(p_slides) > 5 or (p_enabled and jsonb_array_length(p_slides) = 0) then
    raise exception '啟用時請設定 1 至 5 組通知' using errcode = '22023';
  end if;

  for slide in select value from jsonb_array_elements(p_slides) loop
    if jsonb_typeof(slide) is distinct from 'object'
      or jsonb_typeof(slide->'title') is distinct from 'string'
      or jsonb_typeof(slide->'content') is distinct from 'string'
      or jsonb_typeof(slide->'button_text') is distinct from 'string'
      or coalesce(jsonb_typeof(slide->'image_path'), 'missing') not in ('null', 'string') then
      raise exception '通知組別格式錯誤' using errcode = '22023';
    end if;

    clean_title := regexp_replace(slide->>'title', '^[[:space:]]+|[[:space:]]+$', '', 'g');
    clean_content := regexp_replace(slide->>'content', '^[[:space:]]+|[[:space:]]+$', '', 'g');
    clean_button := regexp_replace(slide->>'button_text', '^[[:space:]]+|[[:space:]]+$', '', 'g');
    image_path := slide->>'image_path';
    if char_length(clean_title) > 80 or char_length(clean_content) > 500 or char_length(clean_button) > 30
      or (image_path is null and clean_title = '' and clean_content = '' and clean_button = '') then
      raise exception '每組至少要有一張圖片或一項文案，請確認字數上限' using errcode = '22023';
    end if;
    if image_path is not null then
      paths := array_append(paths, image_path);
    end if;
    clean_slides := clean_slides || jsonb_build_array(jsonb_build_object(
      'image_path', image_path, 'title', clean_title, 'content', clean_content, 'button_text', clean_button
    ));
  end loop;

  select * into strict saved from public.homepage_notice where id for update;
  if (saved.enabled, saved.slides) = (p_enabled, clean_slides) then
    return jsonb_build_object('enabled', saved.enabled, 'slides', saved.slides, 'version', saved.version);
  end if;
  if saved.version is distinct from p_expected_version then
    raise exception '設定已被其他管理員修改，請重新整理後確認' using errcode = '40001';
  end if;

  if exists (
    select from unnest(paths) as images(path)
    where path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](webp|jpg)$'
      or (not (path = any(saved.image_paths)) and split_part(path, '/', 1) <> auth.uid()::text)
      or not exists (
        select from storage.objects o where o.bucket_id = 'homepage-notice-images' and o.name = path
      )
  ) then
    raise exception '通知圖片無效或尚未上傳完成' using errcode = '22023';
  end if;

  update public.homepage_notice
  set enabled = p_enabled, slides = clean_slides, version = saved.version + 1,
    -- Older storefront bundles still select these columns during rollout.
    title = coalesce(clean_slides->0->>'title', ''),
    content = coalesce(clean_slides->0->>'content', ''),
    button_text = coalesce(clean_slides->0->>'button_text', ''),
    image_paths = paths
  where id returning * into saved;
  return jsonb_build_object('enabled', saved.enabled, 'slides', saved.slides, 'version', saved.version);
end;
$$;

revoke all on function public.save_homepage_notice_slides(boolean, jsonb, integer) from public, anon, authenticated;
grant execute on function public.save_homepage_notice_slides(boolean, jsonb, integer) to authenticated;
notify pgrst, 'reload schema';
commit;
