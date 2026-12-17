-- Apply after supabase-product-description-image-access.sql and before the multi-image app.
begin;

create or replace function public.product_description_image_list(p_images jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select case jsonb_typeof(p_images)
    when 'array' then p_images
    when 'object' then jsonb_build_array(p_images)
    else '[]'::jsonb
  end;
$$;

create or replace function public.valid_product_description_images(p_images jsonb, p_asset_key uuid)
returns boolean language sql immutable set search_path = '' as $$
  select p_images is null or (
    jsonb_array_length(public.product_description_image_list(p_images)) > 0
    and not exists (
      select 1 from jsonb_array_elements(public.product_description_image_list(p_images)) as images(image)
      where not coalesce(
        jsonb_typeof(image) = 'object'
        and (image ->> 'storage_path') ~ ('^products/' || p_asset_key::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$')
        and jsonb_typeof(image -> 'width') = 'number'
        and jsonb_typeof(image -> 'height') = 'number'
        and (image ->> 'width') ~ '^[1-9][0-9]{0,8}$'
        and (image ->> 'height') ~ '^[1-9][0-9]{0,8}$', false
      )
    )
    and not exists (
      select 1 from jsonb_array_elements(public.product_description_image_list(p_images)) as images(image)
      group by image ->> 'storage_path' having count(*) > 1
    )
  );
$$;

alter table public.products
  drop constraint if exists products_description_image_format,
  add constraint products_description_image_format check (public.valid_product_description_images(description_image, asset_key));

drop index if exists public.products_description_image_storage_path;
create index if not exists products_description_image_slice_paths
  on public.products using gin (public.product_description_image_list(description_image) jsonb_path_ops)
  where description_image is not null;

create or replace function public.can_read_product_description_image(p_storage_path text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.products product
    where product.description_image is not null
      and public.product_description_image_list(product.description_image)
        @> jsonb_build_array(jsonb_build_object('storage_path', p_storage_path))
      and (product.publication_status = 'event_only' or (product.publication_status = 'active' and product.active))
      and public.event_product_allows_member(product, auth.uid())
      and (product.is_pro_only is not true or exists (
        select 1
        from public.profiles profile
        where profile.id = auth.uid() and profile.role in ('pro', 'instructor', 'distributor', 'staff')
      ))
  );
$$;

create or replace function public.require_private_product_description_image()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.description_image is null then return new; end if;
  if tg_op = 'UPDATE' and new.description_image is not distinct from old.description_image then
    return new;
  end if;
  if exists (
    select 1 from jsonb_array_elements(public.product_description_image_list(new.description_image)) as images(image)
    where not exists (
      select 1 from storage.objects object
      where object.bucket_id = 'product-description-images'
        and object.name = image ->> 'storage_path'
    )
  ) then
    raise exception '商品介紹圖片尚未上傳至指定儲存空間' using errcode = '23514';
  end if;
  return new;
end;
$$;

-- Each path belongs to this product. Check its audience once before returning the stack.
do $catalog$
declare
  catalog_name text;
  definition text;
  old_guard constant text := 'public.can_read_product_description_image(product.description_image ->> ''storage_path'')';
  new_guard constant text := 'public.can_read_product_description_image(public.product_description_image_list(product.description_image) -> 0 ->> ''storage_path'')';
begin
  foreach catalog_name in array array['get_storefront_catalog', 'get_event_catalog'] loop
    definition := pg_get_functiondef(format('public.%I()', catalog_name)::regprocedure);
    if strpos(definition, format('public.%I()', catalog_name || '_before_member_pricing')) > 0 then
      definition := pg_get_functiondef(format('public.%I()', catalog_name || '_before_member_pricing')::regprocedure);
    end if;
    if strpos(definition, new_guard) > 0 then continue; end if;
    if length(definition) - length(replace(definition, old_guard, '')) <> length(old_guard) then
      raise exception '% is missing the expected product description image access check', catalog_name;
    end if;
    execute replace(definition, old_guard, new_guard);
  end loop;
end;
$catalog$;

notify pgrst, 'reload schema';
commit;
