-- Apply after the product description image and catalog audience migrations.
-- Move existing files with scripts/migrate-product-description-images.mjs.
begin;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-description-images', 'product-description-images', false, 5242880,
  array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create index if not exists products_description_image_storage_path
  on public.products ((description_image ->> 'storage_path'))
  where description_image is not null;

create or replace function public.can_read_product_description_image(p_storage_path text)
returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1
    from public.products product
    where product.description_image is not null
      and product.description_image ->> 'storage_path' = p_storage_path
      and (product.publication_status = 'event_only' or (product.publication_status = 'active' and product.active))
      and public.event_product_allows_member(product, auth.uid())
      and (product.is_pro_only is not true or exists (
        select 1
        from public.profiles profile
        where profile.id = auth.uid() and profile.role in ('pro', 'instructor', 'distributor', 'staff')
      ))
  );
$$;

revoke all on function public.can_read_product_description_image(text) from public;
grant execute on function public.can_read_product_description_image(text) to anon, authenticated;

drop policy if exists "product_description_images_read" on storage.objects;
drop policy if exists "product_description_images_admin_read" on storage.objects;
drop policy if exists "product_description_images_admin_insert" on storage.objects;
drop policy if exists "product_description_images_admin_delete" on storage.objects;

create policy "product_description_images_read"
  on storage.objects for select to anon, authenticated
  using (bucket_id = 'product-description-images' and public.can_read_product_description_image(name));

create policy "product_description_images_admin_read"
  on storage.objects for select to authenticated
  using (bucket_id = 'product-description-images' and public.has_backoffice_permission('catalog.read'));

create policy "product_description_images_admin_insert"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'product-description-images'
    and name ~ '^products/[0-9a-f-]{36}/[0-9a-f-]{36}\.(jpg|png|webp)$'
    and public.has_backoffice_permission('catalog.write')
  );

create policy "product_description_images_admin_delete"
  on storage.objects for delete to authenticated
  using (bucket_id = 'product-description-images' and public.has_backoffice_permission('catalog.write'));

-- Keep existing image references intact during the move and require a private
-- object whenever a new reference is saved.
create or replace function public.require_private_product_description_image()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.description_image is null then return new; end if;
  if tg_op = 'UPDATE' and new.description_image is not distinct from old.description_image then
    return new;
  end if;
  if not exists (
    select 1 from storage.objects object
    where object.bucket_id = 'product-description-images'
      and object.name = new.description_image ->> 'storage_path'
  ) then
    raise exception '商品介紹長圖尚未上傳至指定儲存空間' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.require_private_product_description_image() from public, anon, authenticated;
drop trigger if exists require_private_product_description_image on public.products;
create trigger require_private_product_description_image
  before insert or update of description_image on public.products
  for each row execute function public.require_private_product_description_image();

-- Preserve the installed catalog wrappers and their pricing and audience logic.
do $catalog$
declare
  catalog_name text;
  definition text;
  product_price constant text := '''pro_price'', case when can_view_professional_price then product.pro_price else null end,';
  variant_price constant text := '''pro_price'', case when can_view_professional_price then variant.pro_price else null end,';
begin
  foreach catalog_name in array array['get_storefront_catalog', 'get_event_catalog'] loop
    definition := pg_get_functiondef(format('public.%I()', catalog_name)::regprocedure);
    if strpos(definition, format('public.%I()', catalog_name || '_before_member_pricing')) > 0 then
      definition := pg_get_functiondef(format('public.%I()', catalog_name || '_before_member_pricing')::regprocedure);
    end if;
    if strpos(definition, 'public.can_read_product_description_image(') > 0 then continue; end if;
    if length(definition) - length(replace(definition, product_price, '')) <> length(product_price)
      or length(definition) - length(replace(definition, variant_price, '')) <> length(variant_price) then
      raise exception '% differs from the expected catalog definition', catalog_name;
    end if;
    definition := replace(definition, product_price, product_price || $product$
          'price', case when product.is_pro_only and can_view_professional_price is not true then null else product.price end,
          'description_image', case when product.description_image is not null
            and public.can_read_product_description_image(product.description_image ->> 'storage_path')
            then product.description_image end,$product$);
    definition := replace(definition, variant_price, variant_price || $variant$
          'price', case when product.is_pro_only and can_view_professional_price is not true then null else variant.price end,$variant$);
    execute definition;
  end loop;
end;
$catalog$;

notify pgrst, 'reload schema';
commit;
