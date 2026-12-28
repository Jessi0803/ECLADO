begin;

create table if not exists public.homepage_notice (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  title text not null default '' check (char_length(title) <= 80),
  content text not null default '' check (char_length(content) <= 500),
  button_text text not null default '' check (char_length(button_text) <= 30),
  image_paths text[] not null default '{}' check (cardinality(image_paths) <= 5),
  version integer not null default 0,
  check (not enabled or title <> '' or content <> '' or button_text <> '' or cardinality(image_paths) > 0)
);
insert into public.homepage_notice (id) values (true) on conflict do nothing;

alter table public.homepage_notice enable row level security;
revoke all on table public.homepage_notice from public, anon, authenticated;
grant select on table public.homepage_notice to anon, authenticated;
drop policy if exists homepage_notice_published on public.homepage_notice;
create policy homepage_notice_published on public.homepage_notice
  for select to anon, authenticated using (enabled);
drop policy if exists homepage_notice_admin_read on public.homepage_notice;
create policy homepage_notice_admin_read on public.homepage_notice
  for select to authenticated using (public.has_backoffice_permission('notifications.send'));

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('homepage-notice-images', 'homepage-notice-images', true, 2000000, array['image/webp', 'image/jpeg'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists homepage_notice_images_upload on storage.objects;
create policy homepage_notice_images_upload on storage.objects
  for insert to authenticated with check (
    bucket_id = 'homepage-notice-images'
    and public.has_backoffice_permission('notifications.send')
    and split_part(name, '/', 1) = auth.uid()::text
    and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](webp|jpg)$'
  );

create or replace function public.save_homepage_notice(
  p_enabled boolean, p_title text, p_content text, p_button_text text,
  p_image_paths text[], p_expected_version integer
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  saved public.homepage_notice%rowtype;
  clean_title text := regexp_replace(p_title, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  clean_content text := regexp_replace(p_content, '^[[:space:]]+|[[:space:]]+$', '', 'g');
  clean_button text := regexp_replace(p_button_text, '^[[:space:]]+|[[:space:]]+$', '', 'g');
begin
  if auth.uid() is null or not coalesce(public.has_backoffice_permission('notifications.send'), false) then
    raise exception '需要通知設定權限' using errcode = '42501';
  end if;

  if p_enabled is null or clean_title is null or clean_content is null or clean_button is null
    or char_length(clean_title) > 80 or char_length(clean_content) > 500 or char_length(clean_button) > 30
    or p_image_paths is null or cardinality(p_image_paths) > 5 or array_ndims(p_image_paths) > 1
    or (p_enabled and clean_title = '' and clean_content = '' and clean_button = '' and cardinality(p_image_paths) = 0) then
    raise exception '請確認彈窗內容、字數及圖片數量' using errcode = '22023';
  end if;

  select * into strict saved from public.homepage_notice where id for update;
  -- A retry of a save that already committed returns the same publication version.
  if (saved.enabled, saved.title, saved.content, saved.button_text, saved.image_paths)
    = (p_enabled, clean_title, clean_content, clean_button, p_image_paths) then
    return to_jsonb(saved) - 'id';
  end if;
  if saved.version is distinct from p_expected_version then
    raise exception '設定已被其他管理員修改，請重新整理後確認' using errcode = '40001';
  end if;

  if (select count(distinct path) from unnest(p_image_paths) as images(path)) <> cardinality(p_image_paths)
    or exists (
      select from unnest(p_image_paths) as images(path)
      where path !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}[.](webp|jpg)$'
        or (not (path = any(saved.image_paths)) and split_part(path, '/', 1) <> auth.uid()::text)
        or not exists (
          select from storage.objects o where o.bucket_id = 'homepage-notice-images' and o.name = path
        )
    ) then
    raise exception '通知圖片無效或尚未上傳完成' using errcode = '22023';
  end if;

  update public.homepage_notice
  set enabled = p_enabled, title = clean_title, content = clean_content,
    button_text = clean_button, image_paths = p_image_paths, version = saved.version + 1
  where id returning * into saved;
  return to_jsonb(saved) - 'id';
end;
$$;

revoke all on function public.save_homepage_notice(boolean, text, text, text, text[], integer)
  from public, anon, authenticated;
grant execute on function public.save_homepage_notice(boolean, text, text, text, text[], integer)
  to authenticated;
notify pgrst, 'reload schema';
commit;
