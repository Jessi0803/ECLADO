-- Apply after shopping-credit expiration and course slugs.
begin;

alter table public.courses add column shopping_credit_expires_on date
  check (shopping_credit_expires_on is null or isfinite(shopping_credit_expires_on));

create function public.validate_course_shopping_credit_expiration()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- The legacy course save edits the schedule first. Validate the final row
  -- after the new save overload has applied the expiry in the same transaction.
  if exists (
    select 1 from public.courses c where c.id = new.id
      and c.shopping_credit_expires_on < (c.ends_at at time zone 'Asia/Taipei')::date
  ) then
    raise exception '購物金使用期限須為課程結束當天或之後' using errcode = '22023';
  end if;
  return null;
end;
$$;

create constraint trigger trg_validate_course_shopping_credit_expiration
  after insert or update on public.courses
  deferrable initially deferred
  for each row execute function public.validate_course_shopping_credit_expiration();

create function public.protect_issued_course_shopping_credit_expiration()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (
    select 1 from public.shopping_credit_ledger
    where event_type = 'grant' and reason_code in ('course_pro_grant', 'course_delegated_grant')
      and metadata->>'course_id' = old.id::text
  ) then
    raise exception '此課程已發放購物金，無法更改效期' using errcode = '55000';
  end if;
  return new;
end;
$$;

create index shopping_credit_course_grant_idx
  on public.shopping_credit_ledger ((metadata->>'course_id'))
  where event_type = 'grant' and reason_code in ('course_pro_grant', 'course_delegated_grant');

create trigger trg_protect_issued_course_shopping_credit_expiration
  before update of shopping_credit_expires_on on public.courses
  for each row when (old.shopping_credit_expires_on is distinct from new.shopping_credit_expires_on)
  execute function public.protect_issued_course_shopping_credit_expiration();

create function public.snapshot_course_shopping_credit_expiration()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  expiry date;
begin
  -- The course grant worker already locks the course before the payer account.
  select c.shopping_credit_expires_on into strict expiry
  from public.courses c where c.id = (new.metadata->>'course_id')::uuid;
  if expiry is not null then
    update public.shopping_credit_lots set expires_on = expiry where grant_entry_id = new.id;
    if not found then
      raise exception 'Course shopping credit grant has no lot' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

-- PostgreSQL runs same-kind triggers alphabetically. The projection creates
-- the lot before this trigger snapshots the course policy.
create trigger trg_snapshot_course_shopping_credit_expiration
  after insert on public.shopping_credit_ledger
  for each row when (new.event_type = 'grant' and new.reason_code in ('course_pro_grant', 'course_delegated_grant'))
  execute function public.snapshot_course_shopping_credit_expiration();

revoke all on function public.validate_course_shopping_credit_expiration(),
  public.protect_issued_course_shopping_credit_expiration(), public.snapshot_course_shopping_credit_expiration()
  from public, anon, authenticated, service_role;

drop function public.get_published_courses(uuid);
create function public.get_published_courses(p_id uuid default null)
returns table (
  id uuid, name text, description text, image_path text,
  starts_at timestamptz, ends_at timestamptz, price_twd integer,
  instructor_name text, overview text, publish_at timestamptz, registration_opens_at timestamptz,
  slug text, shopping_credit_expires_on date
)
language sql stable security definer set search_path = '' as $$
  select c.id, c.name, case when p_id is not null then c.description end,
    c.image_path, c.starts_at, c.ends_at, c.price_twd, c.instructor_name, c.overview,
    c.publish_at, c.registration_opens_at, c.slug, c.shopping_credit_expires_on
  from public.courses c
  where c.published and (c.publish_at is null or c.publish_at <= now())
    and (p_id is null or c.id = p_id)
  order by c.starts_at, c.id;
$$;
revoke all on function public.get_published_courses(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_published_courses(uuid) to anon, authenticated;

create function public.save_course_with_slug(
  p_id uuid, p_version integer, p_name text, p_description text, p_image_path text,
  p_starts_at timestamptz, p_ends_at timestamptz, p_price_twd integer,
  p_published boolean, p_zoom_url text, p_instructor_name text, p_overview text,
  p_publish_at timestamptz, p_registration_opens_at timestamptz, p_slug text,
  p_shopping_credit_expires_on date
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  saved jsonb;
begin
  saved := public.save_course_with_slug(p_id, p_version, p_name, p_description, p_image_path,
    p_starts_at, p_ends_at, p_price_twd, p_published, p_zoom_url, p_instructor_name, p_overview,
    p_publish_at, p_registration_opens_at, p_slug);
  update public.courses set shopping_credit_expires_on = p_shopping_credit_expires_on
    where id = (saved->>'id')::uuid and shopping_credit_expires_on is distinct from p_shopping_credit_expires_on;
  return saved || jsonb_build_object('shopping_credit_expires_on', p_shopping_credit_expires_on);
end;
$$;
revoke all on function public.save_course_with_slug(
  uuid,integer,text,text,text,timestamptz,timestamptz,integer,boolean,text,text,text,timestamptz,timestamptz,text,date
) from public, anon, authenticated, service_role;
grant execute on function public.save_course_with_slug(
  uuid,integer,text,text,text,timestamptz,timestamptz,integer,boolean,text,text,text,timestamptz,timestamptz,text,date
) to authenticated;

-- This ID was verified against the public course listing. An empty test
-- database has no matching row. A previously issued grant requires review.
do $migration$
declare
  target_id constant uuid := '006110e8-f670-43fb-9886-b5b1410c00f4';
  target public.courses%rowtype;
begin
  select * into target from public.courses where id = target_id for update;
  if not found then return; end if;
  if (target.starts_at at time zone 'Asia/Taipei')::date <> date '2026-12-16' then
    raise exception 'The 12/16 course date differs from the verified listing';
  end if;
  update public.courses
  set shopping_credit_expires_on = date '2027-04-30', version = version + 1, updated_at = now()
  where id = target_id;
end;
$migration$;

notify pgrst, 'reload schema';
commit;
