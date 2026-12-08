-- After course-coupon-enrollment. Full discount confirms enrollment directly; no new email-verification step.
begin;
alter table public.course_guest_payment_drafts drop constraint course_guest_payment_drafts_total_twd_check;
alter table public.course_guest_payment_drafts add constraint course_guest_discount_total
 check(total_twd between 0 and 9999999 and (original_twd is null or original_twd=total_twd+discount_twd));
alter table public.course_guest_payment_drafts drop constraint course_guest_payment_drafts_status_check;
alter table public.course_guest_payment_drafts add constraint course_guest_discount_status
 check(status in('pending','paid','completed','review','closed','zero_confirmed'));

alter function public.course_guest_draft_summary(uuid) rename to course_guest_draft_summary_before_coupons;
create function public.course_guest_draft_summary(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select public.course_guest_draft_summary_before_coupons(p_id)||jsonb_build_object(
 'original_twd',coalesce(d.original_twd,d.total_twd),'discount_twd',d.discount_twd,'coupon',d.coupon_snapshot->'coupon',
 'adjustments',coalesce(d.coupon_snapshot->'adjustments','[]'::jsonb),'full_discount',d.coupon_snapshot is not null and d.total_twd=0,
 'status',case when d.status='zero_confirmed' then 'processing' when d.status='completed' and d.total_twd=0 then 'free'
  else public.course_guest_draft_summary_before_coupons(p_id)->>'status' end)
 from public.course_guest_payment_drafts d where id=p_id;
$$;

create function public.prepare_course_guest_payment_with_coupon(p_code text,p_name text,p_email text,p_session_hash text,
 p_member_id uuid,p_coupon_code text,p_expected_total integer) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;d public.course_guest_payment_drafts%rowtype;q jsonb;
begin
 result:=public.prepare_course_guest_payment(p_code,p_name,p_email,p_session_hash,p_member_id);
 if result->'draft' is null then return result;end if;
 select * into strict d from public.course_guest_payment_drafts where id=(result->'draft'->>'id')::uuid for update;
 if d.coupon_snapshot is not null or d.status<>'pending' or exists(select 1 from public.course_guest_payment_attempts where draft_id=d.id) then
  return result||jsonb_build_object('pricing_locked',true);
 end if;
 q:=public.calculate_course_discount(d.course_id,1,p_coupon_code,p_member_id,d.email,true);
 if p_expected_total is distinct from (q->>'total_twd')::integer then raise exception '課程優惠已更新，請重新套用確認' using errcode='22023';end if;
 update public.course_guest_payment_drafts set original_twd=total_twd,total_twd=(q->>'total_twd')::integer,
  discount_twd=(q->>'discount_twd')::integer,coupon_snapshot=q,
  status=case when (q->>'total_twd')::integer=0 then 'zero_confirmed' else status end,
  fulfillment_state=case when (q->>'total_twd')::integer=0 then 'pending' else fulfillment_state end,
  fulfillment_next_at=case when (q->>'total_twd')::integer=0 then now() else fulfillment_next_at end
 where id=d.id;
 insert into public.course_coupon_redemptions(coupon_id,draft_id,member_id,identity_key,state,expires_at,redeemed_at)
 values((q->'coupon'->>'id')::uuid,d.id,p_member_id,public.course_coupon_identity(p_member_id,d.email),
  case when (q->>'total_twd')::integer=0 then 'redeemed' else 'reserved' end,d.payment_due_at,
  case when (q->>'total_twd')::integer=0 then now() end);
 return jsonb_build_object('draft',public.course_guest_draft_summary(d.id));
end;$$;

-- Preserve gross course price in the order promoted from a discounted draft.
create function public.snapshot_course_guest_discount() returns trigger
language plpgsql security definer set search_path='' as $$
declare d public.course_guest_payment_drafts%rowtype;
begin
 if new.request_payload ? 'guest_draft' then
  select * into d from public.course_guest_payment_drafts where id=(new.request_payload->>'guest_draft')::uuid;
  if d.coupon_snapshot is not null then
   new.unit_price_twd:=d.original_twd;new.discount_twd:=d.discount_twd;new.coupon_snapshot:=d.coupon_snapshot;
   if d.total_twd=0 then new.status:='free';new.paid_at:=null;end if;
  end if;
 end if;
 return new;
end;$$;
create trigger course_guest_discount_snapshot before insert on public.course_orders for each row execute function public.snapshot_course_guest_discount();
create function public.snapshot_course_guest_seat_discount() returns trigger
language plpgsql security definer set search_path='' as $$
declare o public.course_orders%rowtype;
begin
 select * into o from public.course_orders where id=new.order_id;
 if new.kind='invited_self' and o.request_payload ? 'guest_draft' and o.coupon_snapshot is not null then
  new.net_amount_twd:=o.total_twd;
  if o.total_twd=0 then new.confirmed_at:=now();end if;
 end if;
 return new;
end;$$;
create trigger course_guest_seat_discount_snapshot before insert on public.course_registrations for each row execute function public.snapshot_course_guest_seat_discount();

create function public.settle_guest_course_coupon() returns trigger
language plpgsql security definer set search_path='' as $$
begin
 if new.status in('paid','zero_confirmed','completed') then
  update public.course_coupon_redemptions set state='redeemed',redeemed_at=coalesce(redeemed_at,now()),
   order_id=coalesce(new.order_id,order_id) where draft_id=new.id and state<>'released';
 elsif new.status='closed' then update public.course_coupon_redemptions set state='released' where draft_id=new.id and state='reserved';
 end if;
 return new;
end;$$;
create trigger course_guest_coupon_state after update of status,order_id on public.course_guest_payment_drafts for each row execute function public.settle_guest_course_coupon();

-- Keep the tested fulfillment/retry implementation, extending only its allowed zero-cash source.
do $migration$
declare signature text;definition text;original text;
begin
 foreach signature in array array[
  'public.claim_course_guest_fulfillment(uuid)','public.fail_course_guest_fulfillment(uuid,uuid)',
  'public.complete_course_guest_fulfillment(uuid,uuid,uuid)','public.retry_course_guest_fulfillment(uuid)'
 ] loop
  original:=pg_get_functiondef(signature::regprocedure);definition:=original;
  definition:=replace(definition,$s$status='paid'$s$,$s$status in('paid','zero_confirmed')$s$);
  definition:=replace(definition,$s$d.status<>'paid'$s$,$s$d.status not in('paid','zero_confirmed')$s$);
  if definition=original then raise exception 'Unexpected fulfillment function %, review before migration',signature;end if;
  execute definition;
 end loop;
 original:=pg_get_functiondef('public.claim_course_activation()'::regprocedure);
 if position($s$o.status='paid'$s$ in original)=0 then raise exception 'Unexpected activation function';end if;
 execute replace(original,$s$o.status='paid'$s$,$s$(o.status='paid' or (o.status='free' and o.coupon_snapshot is not null))$s$);
 original:=pg_get_functiondef('public.requeue_failed_course_activation(uuid,text)'::regprocedure);
 execute replace(original,$s$o.status='paid'$s$,$s$(o.status='paid' or (o.status='free' and o.coupon_snapshot is not null))$s$);
 foreach signature in array array['public.get_admin_course_guest_payment_issues(uuid)','public.claim_course_guest_admin_alert()'] loop
  original:=pg_get_functiondef(signature::regprocedure);
  execute replace(original,$s$d.paid_at is not null$s$,$s$(d.paid_at is not null or (d.total_twd=0 and d.coupon_snapshot is not null))$s$);
 end loop;
end;
$migration$;

revoke all on function public.course_guest_draft_summary_before_coupons(uuid),public.course_guest_draft_summary(uuid),
 public.prepare_course_guest_payment_with_coupon(text,text,text,text,uuid,text,integer),public.snapshot_course_guest_discount(),
 public.snapshot_course_guest_seat_discount(),public.settle_guest_course_coupon() from public,anon,authenticated;
grant execute on function public.prepare_course_guest_payment_with_coupon(text,text,text,text,uuid,text,integer) to service_role;
grant execute on function public.course_guest_draft_summary(uuid) to service_role;

create function public.release_expired_course_coupon_redemptions() returns integer
language plpgsql security definer set search_path='' as $$
declare n integer;
begin
 update public.course_coupon_redemptions r set state='released' where r.state='reserved' and r.expires_at<=now()
  and not exists(select 1 from public.course_orders o where o.id=r.order_id and o.status='paid')
  and not exists(select 1 from public.course_guest_payment_drafts d where d.id=r.draft_id and d.status in('paid','zero_confirmed','completed'));
 get diagnostics n=row_count;return n;
end;$$;
revoke all on function public.release_expired_course_coupon_redemptions() from public,anon,authenticated;
grant execute on function public.release_expired_course_coupon_redemptions() to service_role;
notify pgrst,'reload schema';
commit;
