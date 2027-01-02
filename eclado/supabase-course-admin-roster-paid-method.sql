-- Apply after the course guest payment drafts and distributor registration migrations.
begin;

create or replace function public.get_admin_course_roster(p_course_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  result jsonb;
begin
  result := public.get_admin_course_roster_before_coupons(p_course_id);

  return result || jsonb_build_object('registrations', coalesce((
    select jsonb_agg(item || public.course_order_discount_details(o.id) || jsonb_build_object(
      'payer_role', o.payer_role,
      'net_amount_twd', r.net_amount_twd,
      'full_discount', o.coupon_snapshot is not null and r.net_amount_twd = 0
        and r.kind <> 'instructor_self' and not r.benefit_free,
      'paid_payment_method', payment.method
    ) order by position)
    from jsonb_array_elements(result->'registrations') with ordinality as roster(item, position)
    join public.course_registrations r on r.id = (item->>'id')::uuid
    join public.course_orders o on o.id = r.order_id
    left join public.course_guest_payment_drafts d on d.order_id = o.id
    left join lateral (
      select min(a.payment_method) as method
      from public.course_payment_attempts a
      where a.order_id = o.id and a.state = 'paid' and a.provider_transaction_no is not null
        and item->>'payment_status' = 'paid'
        and (o.coupon_snapshot is null or r.net_amount_twd is distinct from 0)
        -- Guest fulfillment records the bank transaction that established the order.
        and (d.id is null or a.provider_order_no = d.confirmed_provider_no)
      having count(*) = 1
    ) payment on true
  ), '[]'::jsonb));
end;
$$;

commit;
