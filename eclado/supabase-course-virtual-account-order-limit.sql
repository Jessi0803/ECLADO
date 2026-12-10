-- Apply after the course payment cutoff and guest payment draft migrations.
-- Transfer limits imposed by the payer's bank are separate from order creation.
-- Remove only the amount guards from the installed functions, retaining their other rules and grants.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

do $migration$
declare
  member_claim text := pg_get_functiondef('public.claim_course_payment(uuid,uuid,boolean,text)'::regprocedure);
  guest_attempt text := pg_get_functiondef('public.create_course_guest_payment_attempt(uuid,text,text)'::regprocedure);
  updated_member_claim text;
  updated_guest_attempt text;
begin
  updated_member_claim := regexp_replace(
    member_claim,
    $pattern$[[:space:]]+or[[:space:]]+\(p_method[[:space:]]*=[[:space:]]*'atm'[[:space:]]+and[[:space:]]+target\.total_twd[[:space:]]*>[[:space:]]*30000\)$pattern$,
    '',
    'i'
  );
  updated_guest_attempt := regexp_replace(
    guest_attempt,
    $pattern$[[:space:]]+if[[:space:]]+p_method[[:space:]]*=[[:space:]]*'atm'[[:space:]]+and[[:space:]]+d\.total_twd[[:space:]]*>[[:space:]]*30000[[:space:]]+then[[:space:]]+return[[:space:]]+jsonb_build_object\('method_unavailable',[[:space:]]*true\);[[:space:]]*end[[:space:]]+if;$pattern$,
    '',
    'i'
  );

  if updated_member_claim ~ '\m30000\M' or updated_guest_attempt ~ '\m30000\M' then
    raise exception 'Unrecognized course virtual-account limit. Inspect the installed function definitions.';
  end if;
  if updated_member_claim <> member_claim then
    execute updated_member_claim;
  end if;
  if updated_guest_attempt <> guest_attempt then
    execute updated_guest_attempt;
  end if;
end $migration$;

notify pgrst, 'reload schema';
commit;
