-- Apply after supabase-internal-staff-order-minimum.sql on existing installations.
-- Update the installed definitions so pricing and assisted-order fixes stay in place.
begin;

do $migration$
declare
  signature text;
  target regprocedure;
  definition text;
  role_pattern text := $pattern$(member_role in \('pro',[[:space:]]*'instructor',[[:space:]]*'distributor')$pattern$;
  minimum_pattern text := $pattern$(\)[[:space:]]+and[[:space:]]+(effective_merchandise_amount|subtotal_amount)([[:space:]]*-[[:space:]]*(benefit_discount|total_discount))?[[:space:]]*<[[:space:]]*5000\M)$pattern$;
  staff_guard text := role_pattern || $pattern$,[[:space:]]*'staff'$pattern$ || minimum_pattern;
begin
  foreach signature in array array[
    'public.quote_order_pricing_discount_v2(jsonb,text,text,text)',
    'public.create_assisted_order(uuid,jsonb)',
    'public.create_assisted_order_base_v1(uuid,jsonb)'
  ] loop
    target := to_regprocedure(signature);
    if target is null then
      raise exception 'Required function missing: %', signature;
    end if;

    definition := pg_get_functiondef(target);
    if definition ~ staff_guard then
      execute regexp_replace(definition, staff_guard, $replacement$\1\2$replacement$, 'g');
    elsif definition !~ (role_pattern || minimum_pattern) then
      raise exception 'Minimum guard differs: %; migration rolled back', signature;
    end if;
  end loop;
end;
$migration$;

commit;
