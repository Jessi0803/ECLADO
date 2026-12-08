-- Apply after supabase-event-product-audience.sql.
begin;

alter table public.products add column if not exists member_allowed_roles text[];

do $constraint$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.products'::regclass and conname = 'products_member_allowed_roles_check'
  ) then
    alter table public.products add constraint products_member_allowed_roles_check check (
      member_allowed_roles is null or (
        cardinality(member_allowed_roles) between 1 and 5
        and member_allowed_roles <@ array['consumer','pro','instructor','distributor','staff']::text[]
      )
    );
  end if;
end;
$constraint$;

-- Live event rules migrate. An old, dormant event rule stays dormant for
-- regular merchandise that already switched to a different publication status.
update public.products
set member_allowed_roles = event_allowed_roles
where publication_status = 'event_only'
  and member_allowed_roles is null and event_allowed_roles is not null;

comment on column public.products.member_allowed_roles is
  'Optional allowlist for product discovery and purchase, independent of publication status.';

create or replace function public.product_allows_member(product public.products, member_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select case when audience.roles is null then true else exists (
    select 1
    from public.profiles profile
    join public.membership_tiers tier on tier.role = profile.role and tier.active
    where profile.id = member_id and profile.role = any(audience.roles)
      and (product.is_pro_only is not true or tier.can_buy_pro_products)
  ) end
  from (select coalesce(product.member_allowed_roles,
    case when product.publication_status = 'event_only' then product.event_allowed_roles end) as roles) audience;
$$;

-- Both merchandise pricing engines and the gift/price projections already
-- call this function. Keep their existing grants and use the common rule.
create or replace function public.event_product_allows_member(product public.products, member_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select public.product_allows_member(product, member_id);
$$;

revoke all on function public.product_allows_member(public.products,uuid),
  public.event_product_allows_member(public.products,uuid) from public, anon, authenticated;

create or replace function pg_temp.replace_member_audience_anchor(source text, anchor text, replacement text)
returns text language plpgsql as $$
begin
  if length(source) - length(replace(source, anchor, '')) <> length(anchor) then
    raise exception 'Member audience migration source mismatch at: %', anchor;
  end if;
  return replace(source, anchor, replacement);
end;
$$;

do $save$
declare
  definition text := pg_get_functiondef('public.save_product_with_variants(jsonb,jsonb)'::regprocedure);
begin
  if strpos(definition, 'expected_member_allowed_roles') > 0 then return; end if;
  definition := pg_temp.replace_member_audience_anchor(definition, '  if p_product ? ''event_allowed_roles'' and', $patch$
  -- Accept both storefront generations through the same role validation.
  if p_product ? 'member_allowed_roles' then
    p_product := p_product || jsonb_build_object('event_allowed_roles', p_product -> 'member_allowed_roles');
  end if;
  if p_product ? 'event_allowed_roles' and$patch$);
  definition := replace(definition, '活動商品適用身分格式錯誤', '商品適用會員身分格式錯誤');
  definition := replace(definition, '請選擇有效的活動商品適用身分', '請選擇有效的商品適用會員身分');
  definition := pg_temp.replace_member_audience_anchor(definition, 'publication_status, active, event_allowed_roles,',
    'publication_status, active, event_allowed_roles, member_allowed_roles,');
  definition := pg_temp.replace_member_audience_anchor(definition,
    'case when normalized_publication_status = ''event_only'' then requested_event_roles end,', $patch$
      case when p_product ? 'member_allowed_roles' or normalized_publication_status = 'event_only' then requested_event_roles end,
      case when p_product ? 'member_allowed_roles' or normalized_publication_status = 'event_only' then requested_event_roles end,$patch$);
  definition := pg_temp.replace_member_audience_anchor(definition,
    '    if normalized_publication_status = ''event_only'' and p_product ? ''expected_event_allowed_roles''', $patch$
    if p_product ? 'expected_member_allowed_roles' and coalesce(to_jsonb(coalesce(existing_product.member_allowed_roles,
        case when existing_product.publication_status = 'event_only' then existing_product.event_allowed_roles end)), 'null'::jsonb)
        is distinct from p_product -> 'expected_member_allowed_roles' then
      raise exception '商品適用會員身分已變更，請重新整理後再儲存。' using errcode = '40001';
    end if;

    if normalized_publication_status = 'event_only' and p_product ? 'expected_event_allowed_roles'$patch$);
  definition := pg_temp.replace_member_audience_anchor(definition, $previous$
      event_allowed_roles = case
        when normalized_publication_status = 'event_only' and p_product ? 'event_allowed_roles' then requested_event_roles
        else event_allowed_roles
      end,$previous$, $patch$
      member_allowed_roles = case
        when p_product ? 'member_allowed_roles'
          or (normalized_publication_status = 'event_only' and p_product ? 'event_allowed_roles') then requested_event_roles
        when normalized_publication_status = 'event_only' then coalesce(member_allowed_roles, event_allowed_roles)
        else member_allowed_roles
      end,
      event_allowed_roles = case
        when p_product ? 'member_allowed_roles'
          or (normalized_publication_status = 'event_only' and p_product ? 'event_allowed_roles') then requested_event_roles
        when normalized_publication_status = 'event_only' then coalesce(member_allowed_roles, event_allowed_roles)
        else event_allowed_roles
      end,$patch$);
  execute definition;
end;
$save$;

do $catalog$
declare
  definition text;
  catalog_name text;
  active_product text := 'product[.]publication_status[[:space:]]*=[[:space:]]*''active''';
begin
  foreach catalog_name in array array['get_admin_catalog','get_storefront_catalog','get_event_catalog'] loop
    definition := pg_get_functiondef(format('public.%I()', catalog_name)::regprocedure);
    if strpos(definition, format('public.%I()', catalog_name || '_before_member_pricing')) > 0 then
      definition := pg_get_functiondef(format('public.%I()', catalog_name || '_before_member_pricing')::regprocedure);
    end if;
    if catalog_name = 'get_admin_catalog' then
      if strpos(definition, 'member_audience_supported') > 0 then continue; end if;
      definition := pg_temp.replace_member_audience_anchor(definition, '''event_audience_supported'', true,',
        '''event_audience_supported'', true, ''member_audience_supported'', true,');
    else
      if strpos(definition, '''member_allowed_roles''') > 0 then continue; end if;
      if catalog_name = 'get_storefront_catalog' then
        if (select count(*) from regexp_matches(definition, active_product, 'g')) <> 3 then
          raise exception 'Storefront catalog source differs from the expected version';
        end if;
        definition := regexp_replace(definition, active_product,
          'product.publication_status = ''active'' and public.product_allows_member(product, auth.uid())', 'g');
        definition := pg_temp.replace_member_audience_anchor(definition, '(to_jsonb(product) - array[',
          '((to_jsonb(product) || jsonb_build_object(''member_only'', product.member_allowed_roles is not null)) - array[');
      end if;
      definition := pg_temp.replace_member_audience_anchor(definition, ' - array[''event_allowed_roles'',',
        ' - array[''event_allowed_roles'', ''member_allowed_roles'',');
    end if;
    execute definition;
  end loop;
end;
$catalog$;

do $gifts$
declare
  target regprocedure := to_regprocedure('public.get_storefront_promotion_gifts()');
  definition text;
  anchor text := 'and public.event_product_allows_member(product, viewer.id)';
begin
  if target is null then return; end if;
  definition := pg_get_functiondef(target);
  if strpos(definition, 'or product.member_allowed_roles is null') > 0 then return; end if;
  -- Keep active member-only merchandise in its storefront section.
  execute pg_temp.replace_member_audience_anchor(definition, anchor, anchor ||
    ' and (product.publication_status <> ''active'' or product.member_allowed_roles is null)');
end;
$gifts$;

do $pricing$
declare
  base_quote regprocedure := 'public.quote_order_pricing_internal_20260916(jsonb,text)'::regprocedure;
  allocation_quote regprocedure := to_regprocedure('public.quote_order_pricing_allocation_base(jsonb,text)');
  original_hash text := md5(pg_get_functiondef(base_quote));
  target regprocedure;
  definition text;
  error_new constant text := '購物車含有目前會員身分無法購買的限定商品，請更新購物車後再試。';
begin
  if allocation_quote is not null then
    if (select base_source_hash from public.automatic_price_allocation_settings where singleton) is distinct from original_hash then
      raise exception 'Automatic allocation base source mismatch before extending member audience';
    end if;
  end if;
  foreach target in array array[base_quote, allocation_quote] loop
    if target is null then continue; end if;
    definition := pg_get_functiondef(target);
    if strpos(definition, error_new) > 0 then continue; end if;
    execute pg_temp.replace_member_audience_anchor(definition,
      '購物車含有目前會員身分無法購買的活動商品，請更新購物車後再試。', error_new);
  end loop;
  if allocation_quote is not null then
    update public.automatic_price_allocation_settings
    set base_source_hash = md5(pg_get_functiondef(base_quote))
    where singleton and base_source_hash = original_hash and base_source_hash <> md5(pg_get_functiondef(base_quote));
  end if;
end;
$pricing$;

do $assisted$
declare
  definition text := pg_get_functiondef('public.quote_assisted_order(jsonb)'::regprocedure);
  anchor text := '    all_custom:=all_custom and coalesce(variant.is_custom_order,false);';
begin
  if strpos(definition, 'public.product_allows_member(') > 0 then return; end if;
  definition := pg_temp.replace_member_audience_anchor(definition, anchor, $patch$
    if not public.product_allows_member(product, customer_id) then
      raise exception '此商品限指定會員身分購買。' using errcode = '42501';
    end if;
$patch$ || anchor);
  execute definition;
end;
$assisted$;

notify pgrst, 'reload schema';
commit;
