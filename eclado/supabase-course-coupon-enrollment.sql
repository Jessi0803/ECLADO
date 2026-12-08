-- After supabase-course-coupons.sql. TEST first; historical prices are not recomputed.
begin;
alter table public.course_orders add column discount_twd integer not null default 0 check(discount_twd>=0),
 add column coupon_snapshot jsonb;
alter table public.course_registrations add column net_amount_twd integer check(net_amount_twd between 0 and 9999999);
alter table public.course_guest_payment_drafts add column original_twd integer,
 add column discount_twd integer not null default 0 check(discount_twd>=0),add column coupon_snapshot jsonb;

do $$declare x record;begin
 for x in select conname from pg_constraint where conrelid='public.course_orders'::regclass and contype='c'
   and pg_get_constraintdef(oid) like '%total_twd%paid_seats%' loop
  execute format('alter table public.course_orders drop constraint %I',x.conname);
 end loop;
end;$$;
alter table public.course_orders add constraint course_order_discount_total
 check(total_twd between 0 and 9999999 and total_twd=unit_price_twd*paid_seats-discount_twd);

create function public.course_order_discount_details(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('original_twd',o.unit_price_twd*o.paid_seats,'discount_twd',o.discount_twd,
 'coupon',o.coupon_snapshot->'coupon','adjustments',coalesce(o.coupon_snapshot->'adjustments','[]'::jsonb),
 'full_discount',o.coupon_snapshot is not null and o.total_twd=0 and o.paid_seats>0)
 from public.course_orders o where o.id=p_id;
$$;

create function public.apply_course_order_discount(p_order_id uuid,p_quote jsonb) returns void
language plpgsql security definer set search_path='' as $$
declare o public.course_orders%rowtype;who text;fee integer;remaining integer;
begin
 select * into strict o from public.course_orders where id=p_order_id for update;
 if o.coupon_snapshot is not null or o.status<>'pending' or exists(select 1 from public.course_payment_attempts where order_id=o.id) then
  raise exception '既有付款金額不可重新套用優惠' using errcode='22023';end if;
 if (p_quote->>'original_twd')::integer<>o.unit_price_twd*o.paid_seats then raise exception '課程金額已變更' using errcode='22023';end if;
 fee:=(p_quote->>'total_twd')::integer;remaining:=fee%o.paid_seats;
 update public.course_orders set discount_twd=(p_quote->>'discount_twd')::integer,total_twd=fee,coupon_snapshot=p_quote,
  status=case when fee=0 then 'free' else 'pending' end where id=o.id;
 with ranked as (
  select id,row_number() over(order by created_at,id) n from public.course_registrations
  where order_id=o.id and kind<>'instructor_self' and not benefit_free
 ) update public.course_registrations r set net_amount_twd=fee/o.paid_seats+case when ranked.n<=remaining then 1 else 0 end,
  status=case when fee=0 then 'active' else r.status end,confirmed_at=case when fee=0 then now() else r.confirmed_at end
 from ranked where r.id=ranked.id;
 update public.course_registrations set net_amount_twd=0 where order_id=o.id and (kind='instructor_self' or benefit_free);
 who:=public.course_coupon_identity(o.payer_id,null);
 insert into public.course_coupon_redemptions(coupon_id,order_id,member_id,identity_key,state,expires_at,redeemed_at)
 values((p_quote->'coupon'->>'id')::uuid,o.id,o.payer_id,who,case when fee=0 then 'redeemed' else 'reserved' end,
  o.payment_due_at,case when fee=0 then now() end);
end;$$;

create function public.create_course_registration_with_coupon(p_course_id uuid,p_request_id uuid,p_self boolean,p_participants jsonb,
 p_expected_price integer,p_coupon_code text,p_expected_total integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;o public.course_orders%rowtype;q jsonb;existing boolean;
begin
 if auth.uid() is null then raise exception '請先登入會員' using errcode='42501';end if;
 perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||':'||p_request_id::text,0));
 select exists(select 1 from public.course_orders where payer_id=auth.uid() and request_id=p_request_id) into existing;
 result:=public.create_course_registration(p_course_id,p_request_id,p_self,p_participants,p_expected_price);
 select * into strict o from public.course_orders where id=(result->>'id')::uuid;
 if existing then
  if upper(btrim(coalesce(p_coupon_code,'')))<>coalesce(o.coupon_snapshot->'coupon'->>'code','') then
   raise exception '優惠碼與原報名不同，請查看原訂單' using errcode='22023';end if;
  return public.course_order_summary(o);
 end if;
 if nullif(btrim(p_coupon_code),'') is not null then
  q:=public.calculate_course_discount(o.course_id,o.paid_seats,p_coupon_code,o.payer_id,null,true);
  if p_expected_total is distinct from (q->>'total_twd')::integer then raise exception '課程優惠已更新，請重新套用確認' using errcode='22023';end if;
  perform public.apply_course_order_discount(o.id,q);
 end if;
 select * into o from public.course_orders where id=o.id;
 return public.course_order_summary(o);
end;$$;

create function public.create_invited_course_registration_with_coupon(p_code text,p_member_id uuid,p_name text,p_request_id uuid,
 p_secret_hash text,p_coupon_code text,p_expected_total integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;o public.course_orders%rowtype;q jsonb;existing boolean;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_member_id::text||':'||p_request_id::text,0));
 select exists(select 1 from public.course_orders where payer_id=p_member_id and request_id=p_request_id) into existing;
 result:=public.create_invited_course_registration(p_code,p_member_id,p_name,p_request_id,p_secret_hash);
 select * into strict o from public.course_orders where id=(result->>'id')::uuid;
 if existing then
  if upper(btrim(coalesce(p_coupon_code,'')))<>coalesce(o.coupon_snapshot->'coupon'->>'code','') then raise exception '請查看原報名優惠' using errcode='22023';end if;
 else
  q:=public.calculate_course_discount(o.course_id,o.paid_seats,p_coupon_code,o.payer_id,null,true);
  if p_expected_total is distinct from (q->>'total_twd')::integer then raise exception '課程優惠已更新，請重新套用確認' using errcode='22023';end if;
  perform public.apply_course_order_discount(o.id,q);
 end if;
 select * into o from public.course_orders where id=o.id;
 return public.course_order_summary(o);
end;$$;

create function public.quote_invited_course_coupon(p_code text,p_coupon_code text,p_member_id uuid default null,p_email text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare invitation jsonb;
begin
 invitation:=public.get_course_invitation(p_code);
 if invitation is null or (invitation->>'payment_due_at')::timestamptz<=now()+interval '1 minute'
 or (invitation->>'registration_opens_at')::timestamptz>now() then raise exception '課程目前無法使用優惠碼' using errcode='22023';end if;
 if p_member_id is null and (p_email is null or length(p_email)>254 or p_email!~'^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$') then
  raise exception '請先填寫有效的 Email' using errcode='22023';end if;
 return public.calculate_course_discount((invitation->>'course_id')::uuid,1,p_coupon_code,p_member_id,p_email);
end;$$;

-- Only decorate the authorized results of the original RPCs. Original role and ownership checks remain in force.
alter function public.course_order_summary(public.course_orders) rename to course_order_summary_before_coupons;
create function public.course_order_summary(p_order public.course_orders) returns jsonb
language sql stable set search_path='' as $$
 select public.course_order_summary_before_coupons(p_order)||public.course_order_discount_details(p_order.id)||
 jsonb_build_object('registrations',coalesce((select jsonb_agg(item||jsonb_build_object(
  'net_amount_twd',r.net_amount_twd,'full_discount',p_order.coupon_snapshot is not null and r.net_amount_twd=0 and r.kind<>'instructor_self' and not r.benefit_free))
 from jsonb_array_elements(public.course_order_summary_before_coupons(p_order)->'registrations') item
 join public.course_registrations r on r.id=(item->>'id')::uuid),'[]'));
$$;
alter function public.get_my_course_orders(uuid) rename to get_my_course_orders_before_coupons;
create function public.get_my_course_orders(p_course_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;c jsonb;updated jsonb:='[]';
begin
 result:=public.get_my_course_orders_before_coupons(p_course_id);
 if p_course_id is not null then return result;end if;
 for c in select value from jsonb_array_elements(coalesce(result->'courses','[]')) loop
  updated:=updated||jsonb_build_array(c||jsonb_build_object('orders',coalesce((select jsonb_agg(item||public.course_order_discount_details((item->>'id')::uuid))
    from jsonb_array_elements(c->'orders') item),'[]')));
 end loop;
 return result||jsonb_build_object('courses',updated);
end;$$;
alter function public.get_admin_course_roster(uuid) rename to get_admin_course_roster_before_coupons;
create function public.get_admin_course_roster(p_course_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 result:=public.get_admin_course_roster_before_coupons(p_course_id);
 return result||jsonb_build_object('registrations',coalesce((select jsonb_agg(item||public.course_order_discount_details(r.order_id)||
  jsonb_build_object('net_amount_twd',r.net_amount_twd,'full_discount',o.coupon_snapshot is not null and r.net_amount_twd=0 and r.kind<>'instructor_self' and not r.benefit_free))
 from jsonb_array_elements(result->'registrations') item join public.course_registrations r on r.id=(item->>'id')::uuid
 join public.course_orders o on o.id=r.order_id),'[]'));
end;$$;

create or replace view public.pending_course_shopping_credit as
select r.id as registration_id,r.course_id,r.order_id,o.payer_id,coalesce(r.net_amount_twd,o.unit_price_twd) as credit_amount,
 case when r.kind in('pro_self','invited_self') then 'course_pro_grant' else 'course_delegated_grant' end as reason_code
from public.course_registrations r join public.course_orders o on o.id=r.order_id and o.course_id=r.course_id
join public.profiles p on p.id=o.payer_id left join public.shopping_credit_accounts a on a.user_id=o.payer_id
where r.status='active' and not r.benefit_free and coalesce(r.net_amount_twd,o.unit_price_twd)>0
 and ((r.kind='delegated' and o.payer_role='instructor') or (r.kind='pro_self' and o.payer_role='pro' and r.member_id=o.payer_id)
 or (r.kind='invited_self' and o.invitation_id is not null and r.member_id=o.payer_id))
 and o.status='paid' and o.paid_at is not null and (a.user_id is null or a.status='active')
 and not exists(select 1 from public.shopping_credit_ledger l where l.event_type='grant'
  and l.reason_code in('course_delegated_grant','course_pro_grant') and l.metadata->>'course_registration_id'=r.id::text);
revoke all on public.pending_course_shopping_credit from public,anon,authenticated,service_role;

-- A coupon-confirmed zero-cash seat has the same class access and notices as
-- other confirmed seats, while remaining excluded from cash and credit totals.
create or replace view public.course_notice_recipients as
select r.id as registration_id,r.course_id,o.payer_id,r.kind='delegated' as delegated
from public.course_registrations r join public.course_orders o on o.id=r.order_id
where r.status='active' and ((r.kind='instructor_self' and o.payer_role='instructor')
 or (r.benefit_free and o.payer_role='instructor') or o.status='paid'
 or (o.status='free' and o.total_twd=0 and o.coupon_snapshot is not null));
revoke all on public.course_notice_recipients from public,anon,authenticated,service_role;

create function public.check_course_discount_refund() returns trigger language plpgsql security definer set search_path='' as $$
declare cap integer;refunded bigint;
begin
 if new.refund_twd>0 and new.registration_id is not null then
  select coalesce(r.net_amount_twd,o.unit_price_twd) into cap from public.course_registrations r join public.course_orders o on o.id=r.order_id where r.id=new.registration_id;
  select coalesce(sum(refund_twd),0) into refunded from public.course_manual_cases where registration_id=new.registration_id and id<>new.id;
  if new.refund_twd+refunded>cap then raise exception '退款不可超過該名額實付金額' using errcode='22023';end if;
 end if;
 return new;
end;$$;
create trigger course_discount_refund before insert or update of refund_twd on public.course_manual_cases
 for each row execute function public.check_course_discount_refund();

create function public.settle_course_coupon_redemption() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status in('paid','free') then
  update public.course_coupon_redemptions set state='redeemed',redeemed_at=coalesce(redeemed_at,now()) where order_id=new.id and state='reserved';
 elsif new.status in('cancelled','expired') then
  update public.course_coupon_redemptions set state='released' where order_id=new.id and state='reserved';
 end if;
 return new;
end;$$;
create trigger course_coupon_order_state after update of status on public.course_orders for each row execute function public.settle_course_coupon_redemption();

revoke all on function public.course_order_discount_details(uuid),public.apply_course_order_discount(uuid,jsonb),
 public.course_order_summary_before_coupons(public.course_orders),public.course_order_summary(public.course_orders),
 public.get_my_course_orders_before_coupons(uuid),public.get_admin_course_roster_before_coupons(uuid),
 public.create_invited_course_registration_with_coupon(text,uuid,text,uuid,text,text,integer),
 public.quote_invited_course_coupon(text,text,uuid,text),public.check_course_discount_refund(),public.settle_course_coupon_redemption()
 from public,anon,authenticated;
revoke all on function public.create_course_registration_with_coupon(uuid,uuid,boolean,jsonb,integer,text,integer),
 public.get_my_course_orders(uuid),public.get_admin_course_roster(uuid) from public,anon,authenticated;
grant execute on function public.create_course_registration_with_coupon(uuid,uuid,boolean,jsonb,integer,text,integer),
 public.get_my_course_orders(uuid),public.get_admin_course_roster(uuid) to authenticated;
grant execute on function public.create_invited_course_registration_with_coupon(text,uuid,text,uuid,text,text,integer),
 public.quote_invited_course_coupon(text,text,uuid,text) to service_role;
commit;
