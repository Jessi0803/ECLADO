-- Apply after the catalog save RPC and product-images bucket are installed.
begin;

alter table public.products
  add column if not exists description_image jsonb;

alter table public.products
  drop constraint if exists products_description_image_format,
  add constraint products_description_image_format check (
    description_image is null or coalesce(
      jsonb_typeof(description_image) = 'object'
      and (description_image ->> 'storage_path') ~
        ('^products/' || asset_key::text || '/[0-9a-f-]{36}\.(jpg|png|webp)$')
      and jsonb_typeof(description_image -> 'width') = 'number'
      and jsonb_typeof(description_image -> 'height') = 'number'
      and (description_image ->> 'width') ~ '^[1-9][0-9]{0,8}$'
      and (description_image ->> 'height') ~ '^[1-9][0-9]{0,8}$',
      false
    )
  );

-- Keep the installed permissions, variant, stock, and pricing logic intact.
do $migration$
declare
  definition text := pg_get_functiondef('public.save_product_with_variants(jsonb,jsonb)'::regprocedure);
  marker text := 'variants = response_variants,';
begin
  if strpos(definition, 'description_image = case') > 0 then return; end if;
  if (length(definition) - length(replace(definition, marker, ''))) <> length(marker) then
    raise exception 'Catalog save definition differs from the expected version';
  end if;
  execute replace(definition, marker, marker || $assignment$
    description_image = case
      when p_product ? 'description_image' then nullif(p_product -> 'description_image', 'null'::jsonb)
      else description_image
    end,$assignment$);
end;
$migration$;

commit;
