-- Apply after the catalog, student pricing, and promotion migrations.
begin;

alter table public.products add column if not exists event_allowed_roles text[];

alter table public.products drop constraint if exists products_event_allowed_roles_check;
alter table public.products add constraint products_event_allowed_roles_check check (
  event_allowed_roles is null or (
    cardinality(event_allowed_roles) between 1 and 5
    and event_allowed_roles <@ array['consumer', 'pro', 'instructor', 'distributor', 'staff']::text[]
  )
);

comment on column public.products.event_allowed_roles is
  'Only applies to event_only products. NULL preserves the existing open event audience.';

create or replace function public.event_product_allows_member(product public.products, member_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select case
    when product.publication_status <> 'event_only' or product.event_allowed_roles is null then true
    else exists (
      select 1
      from public.profiles profile
      join public.membership_tiers tier on tier.role = profile.role and tier.active
      where profile.id = member_id and profile.role = any(product.event_allowed_roles)
    )
  end;
$$;

revoke all on function public.event_product_allows_member(public.products, uuid) from public, anon, authenticated;

-- Keep the other changes already installed in the save, pricing, and promotion RPCs.
create or replace function pg_temp.replace_event_audience_anchor(source text, anchor text, replacement text)
returns text language plpgsql as $$
begin
  if length(source) - length(replace(source, anchor, '')) <> length(anchor) then
    raise exception 'Event audience migration source mismatch at: %', anchor;
  end if;
  return replace(source, anchor, replacement);
end;
$$;

do $migration$
declare
  definition text := pg_get_functiondef('public.save_product_with_variants(jsonb,jsonb)'::regprocedure);
begin
  if strpos(definition, 'requested_event_roles text[]') > 0 then return; end if;
  definition := pg_temp.replace_event_audience_anchor(definition, 'normalized_publication_status text;',
    'normalized_publication_status text; requested_event_roles text[];');
  definition := pg_temp.replace_event_audience_anchor(definition, '  if requested_product_id is null then', $patch$
  if p_product ? 'event_allowed_roles' and p_product -> 'event_allowed_roles' <> 'null'::jsonb then
    if jsonb_typeof(p_product -> 'event_allowed_roles') <> 'array' then
      raise exception '活動商品適用身分格式錯誤' using errcode = '22023';
    end if;
    select array(select distinct value from jsonb_array_elements_text(p_product -> 'event_allowed_roles') value order by value)
    into requested_event_roles;
    if cardinality(requested_event_roles) = 0 or array_position(requested_event_roles, null) is not null
      or not (requested_event_roles <@ array['consumer', 'pro', 'instructor', 'distributor', 'staff']::text[]) then
      raise exception '請選擇有效的活動商品適用身分' using errcode = '22023';
    end if;
  end if;

  if requested_product_id is null then$patch$);
  definition := pg_temp.replace_event_audience_anchor(definition, 'publication_status, active,',
    'publication_status, active, event_allowed_roles,');
  definition := pg_temp.replace_event_audience_anchor(definition, 'coalesce(normalized_publication_status, ''draft'') = ''active'',',
    'coalesce(normalized_publication_status, ''draft'') = ''active'', case when normalized_publication_status = ''event_only'' then requested_event_roles end,');
  definition := pg_temp.replace_event_audience_anchor(definition, E'    update public.products\n    set\n      name =', $patch$
    if normalized_publication_status = 'event_only' and p_product ? 'expected_event_allowed_roles'
      and coalesce(to_jsonb(existing_product.event_allowed_roles), 'null'::jsonb)
        is distinct from p_product -> 'expected_event_allowed_roles' then
      raise exception '活動商品適用身分已變更，請重新整理後再儲存。' using errcode = '40001';
    end if;

    update public.products
    set
      name =$patch$);
  definition := pg_temp.replace_event_audience_anchor(definition, 'publication_status = normalized_publication_status,', $patch$
      event_allowed_roles = case
        when normalized_publication_status = 'event_only' and p_product ? 'event_allowed_roles' then requested_event_roles
        else event_allowed_roles
      end,
      publication_status = normalized_publication_status,$patch$);
  execute definition;
end;
$migration$;

do $migration$
declare
  definition text;
  catalog_name text;
  event_predicate text := 'product[.]publication_status[[:space:]]*=[[:space:]]*''event_only''';
begin
  foreach catalog_name in array array['get_admin_catalog', 'get_storefront_catalog', 'get_event_catalog'] loop
    definition := pg_get_functiondef(format('public.%I()', catalog_name)::regprocedure);
    if strpos(definition, format('public.%I()', catalog_name || '_before_member_pricing')) > 0 then
      definition := pg_get_functiondef(format('public.%I()', catalog_name || '_before_member_pricing')::regprocedure);
    end if;
    if catalog_name = 'get_admin_catalog' then
      if strpos(definition, 'event_audience_supported') > 0 then continue; end if;
      definition := pg_temp.replace_event_audience_anchor(definition, 'select jsonb_build_object(',
        'select jsonb_build_object(''event_audience_supported'', true,');
    else
      if strpos(definition, '''event_allowed_roles''') > 0 then continue; end if;
      definition := pg_temp.replace_event_audience_anchor(definition, 'to_jsonb(product) - array[',
        'to_jsonb(product) - array[''event_allowed_roles'',');
    end if;
    if catalog_name = 'get_event_catalog' then
      if (select count(*) from regexp_matches(definition, event_predicate, 'g')) <> 3 then
        raise exception 'Event catalog source differs from the expected version';
      end if;
      definition := regexp_replace(definition, event_predicate,
        'product.publication_status = ''event_only'' and public.event_product_allows_member(product, auth.uid())', 'g');
    end if;
    execute definition;
  end loop;

  definition := pg_get_functiondef('public.get_my_student_product_prices()'::regprocedure);
  if strpos(definition, 'event_product_allows_member') = 0 then
    definition := pg_temp.replace_event_audience_anchor(definition,
      'where p.publication_status in(''active'',''event_only'') and v.active;',
      'where p.publication_status in(''active'',''event_only'') and v.active and public.event_product_allows_member(p, auth.uid());');
    execute definition;
  end if;

  if to_regprocedure('public.get_storefront_promotion_gifts()') is not null then
    definition := pg_get_functiondef('public.get_storefront_promotion_gifts()'::regprocedure);
    if strpos(definition, 'event_product_allows_member') = 0 then
      definition := pg_temp.replace_event_audience_anchor(definition,
        'and product.publication_status in (''active'', ''event_only'', ''gift_only'')',
        'and product.publication_status in (''active'', ''event_only'', ''gift_only'') and public.event_product_allows_member(product, viewer.id)');
      execute definition;
    end if;
  end if;
end;
$migration$;

do $migration$
declare
  base_signature regprocedure := 'public.quote_order_pricing_internal_20260916(jsonb,text)'::regprocedure;
  allocation_signature regprocedure := to_regprocedure('public.quote_order_pricing_allocation_base(jsonb,text)');
  base_hash text := md5(pg_get_functiondef(base_signature));
  target regprocedure;
  definition text;
begin
  if allocation_signature is not null then
    if (select base_source_hash from public.automatic_price_allocation_settings where singleton) is distinct from base_hash then
      raise exception 'Automatic allocation base source mismatch before adding event audience';
    end if;
  end if;

  foreach target in array array[base_signature, allocation_signature] loop
    if target is null then continue; end if;
    definition := pg_get_functiondef(target);
    if strpos(definition, 'event_product_allows_member') > 0 then continue; end if;
    definition := pg_temp.replace_event_audience_anchor(definition,
      '    if product_row.is_pro_only and not tier.can_buy_pro_products then', $patch$
    if not public.event_product_allows_member(product_row, current_user_id) then
      raise exception '購物車含有目前會員身分無法購買的活動商品，請更新購物車後再試。' using errcode = '42501';
    end if;

    if product_row.is_pro_only and not tier.can_buy_pro_products then$patch$);
    execute definition;
  end loop;

  if allocation_signature is not null then
    update public.automatic_price_allocation_settings
    set base_source_hash = md5(pg_get_functiondef(base_signature))
    where singleton and base_source_hash = base_hash
      and base_source_hash <> md5(pg_get_functiondef(base_signature));
  end if;
end;
$migration$;

do $migration$
declare
  signature text;
  member_id text;
  definition text;
  predicate constant text := 'and product.publication_status in (''active'', ''event_only'', ''gift_only'')';
begin
  foreach signature in array array[
    'public.quote_order_pricing(jsonb,text,text,text)',
    'public.assisted_gift_quote(jsonb,text,text,text,uuid,boolean)'
  ] loop
    definition := pg_get_functiondef(signature::regprocedure);
    if strpos(definition, 'event_product_allows_member') > 0 then continue; end if;
    member_id := case when signature like 'public.assisted%' then 'p_customer_id' else 'auth.uid()' end;
    definition := pg_temp.replace_event_audience_anchor(definition, predicate,
      predicate || format(' and public.event_product_allows_member(product, %s)', member_id));
    execute definition;
  end loop;
end;
$migration$;

notify pgrst, 'reload schema';
commit;
