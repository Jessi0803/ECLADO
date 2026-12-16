-- Apply after the shipping-group and assisted-order migrations and their later patches.
-- Keep the installed function bodies and update only their shipping thresholds.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $migration$
declare
  old_threshold constant text := '15000';
  new_threshold constant text := '10000';
  base_quote regprocedure := 'public.quote_order_pricing_internal_20260916(jsonb,text)'::regprocedure;
  allocation_quote regprocedure := to_regprocedure('public.quote_order_pricing_allocation_base(jsonb,text)');
  prior_base_hash text := md5(pg_get_functiondef(base_quote));
  updated_base_hash text;
  rule record;
  target regprocedure;
  definition text;
  updated_definition text;
begin
  if allocation_quote is not null and (
    select base_source_hash from public.automatic_price_allocation_settings where singleton
  ) is distinct from prior_base_hash then
    raise exception 'Installed automatic allocation authority is out of sync';
  end if;

  for rule in
    select * from (values
      ('public.quote_order_pricing_internal_20260916(jsonb,text)',
        $rx$subtotal_amount\s*-\s*discount_amount\s*>=\s*|'professional_free_shipping_threshold',\s*$rx$, 2, true),
      ('public.quote_order_pricing_allocation_base(jsonb,text)',
        $rx$subtotal_amount\s*-\s*discount_amount\s*>=\s*|'professional_free_shipping_threshold',\s*$rx$, 2, false),
      ('public.quote_order_pricing_discount_v2(jsonb,text,text,text)',
        $rx$(?:effective_merchandise_amount|subtotal_amount\s*-\s*total_discount)\s*>=\s*$rx$, 1, true),
      ('public.assisted_discount_quote(jsonb,text,text,text,uuid,boolean)',
        $rx$(?:effective_merchandise_amount|subtotal_amount\s*-\s*total_discount)\s*>=\s*$rx$, 1, true),
      ('public.create_assisted_order(uuid,jsonb)',
        $rx$subtotal_amount\s*-\s*benefit_discount\s*>=\s*$rx$, 1, true),
      ('public.create_assisted_order_base_v1(uuid,jsonb)',
        $rx$subtotal_amount\s*>=\s*$rx$, 1, true),
      ('public.get_my_appendable_shipping_group()', $rx$'free_shipping',\s*effective_total\s*>=\s*$rx$, 1, true),
      ('public.refund_shipping_group_fee(uuid)', $rx$if effective_total\s*<\s*$rx$, 1, true),
      ('public.get_admin_shipping_groups()', $rx$group_totals\.effective_total\s*(?:>=|<)\s*$rx$, 2, true),
      ('public.get_admin_order_detail(text)', $rx$t\.effective_total\s*(?:>=|<)\s*$rx$, 2, false)
    ) as rules(signature, shipping_expression, expected_matches, required)
  loop
    target := to_regprocedure(rule.signature);
    if target is null then
      if rule.required then raise exception 'Missing shipping function %', rule.signature; end if;
      continue;
    end if;

    definition := pg_get_functiondef(target);
    updated_definition := regexp_replace(definition,
      '(' || rule.shipping_expression || ')' || old_threshold || $rx$\M$rx$,
      $rx$\1$rx$ || new_threshold, 'g');

    if regexp_count(updated_definition,
      '(?:' || rule.shipping_expression || ')' || new_threshold || $rx$\M$rx$) <> rule.expected_matches then
      raise exception 'Unexpected shipping threshold in %', rule.signature;
    end if;
    if updated_definition <> definition then execute updated_definition; end if;
  end loop;

  updated_base_hash := md5(pg_get_functiondef(base_quote));
  if allocation_quote is not null and updated_base_hash <> prior_base_hash then
    update public.automatic_price_allocation_settings
    set base_source_hash = updated_base_hash
    where singleton and base_source_hash = prior_base_hash;
    if not found then raise exception 'Automatic allocation authority changed during migration'; end if;
  end if;
end $migration$;

comment on function public.refund_shipping_group_fee(uuid) is
  'Credits the original shipping fee once after paid valid group merchandise reaches NT$10,000.';

commit;
