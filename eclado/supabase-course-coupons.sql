-- Apply to TEST first, after course guest-payment drafts and existing coupon management.
-- Course discounts are isolated from merchandise promotions, inventory and coupon quotas.
begin;

create table public.course_discount_activities (
 id uuid primary key default gen_random_uuid(),
 name text not null check(length(btrim(name)) between 1 and 120),
 description text,
 benefit_type text not null check(benefit_type in('percentage_discount','fixed_discount')),
 discount_rate numeric not null default 1 check(discount_rate between 0 and 1),
 discount_amount integer not null default 0 check(discount_amount between 0 and 9999999),
 course_ids uuid[] not null check(cardinality(course_ids)>0),
 start_at timestamptz, end_at timestamptz,
 active boolean not null default true, archived_at timestamptz,
 created_by uuid, updated_by uuid,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 check(start_at is null or end_at is null or start_at<end_at),
 check((benefit_type='percentage_discount' and discount_rate<1 and discount_amount=0)
    or (benefit_type='fixed_discount' and discount_rate=1 and discount_amount>0))
);
create table public.course_discount_coupons (
 id uuid primary key default gen_random_uuid(),
 name text not null check(length(btrim(name)) between 1 and 120), description text,
 code text not null check(code=upper(btrim(code)) and code ~ '^[A-Z0-9_-]{1,64}$'),
 promotion_ids uuid[] not null check(cardinality(promotion_ids)>0),
 audience_mode text not null default 'roles' check(audience_mode in('roles','members')),
 audience_roles text[] not null default array['consumer','pro','instructor','distributor','staff']::text[],
 allow_guest boolean not null default true, member_ids uuid[] not null default '{}',
 total_usage_limit integer check(total_usage_limit>0), per_member_limit integer check(per_member_limit>0),
 start_at timestamptz, end_at timestamptz,
 active boolean not null default true, archived_at timestamptz,
 created_by uuid, updated_by uuid,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 unique(code), check(start_at is null or end_at is null or start_at<end_at),
 check(audience_roles <@ array['consumer','pending','pro','instructor','distributor','staff']::text[]),
 check((audience_mode='members' and cardinality(member_ids)>0 and not allow_guest and cardinality(audience_roles)=0)
    or (audience_mode='roles' and cardinality(audience_roles)>0 and cardinality(member_ids)=0))
);
create table public.course_coupon_redemptions (
 id uuid primary key default gen_random_uuid(),
 coupon_id uuid not null references public.course_discount_coupons(id),
 order_id uuid references public.course_orders(id),
 draft_id uuid references public.course_guest_payment_drafts(id),
 member_id uuid, identity_key text not null,
 state text not null check(state in('reserved','redeemed','released')),
 expires_at timestamptz not null, created_at timestamptz not null default now(), redeemed_at timestamptz,
 check(order_id is not null or draft_id is not null),
 check((state='redeemed')=(redeemed_at is not null)),
 unique(order_id), unique(draft_id)
);
create index course_coupon_usage on public.course_coupon_redemptions(coupon_id,state,expires_at);
create index course_coupon_identity_usage on public.course_coupon_redemptions(coupon_id,identity_key,state);

alter table public.course_discount_activities enable row level security;
alter table public.course_discount_coupons enable row level security;
alter table public.course_coupon_redemptions enable row level security;
revoke all on public.course_discount_activities,public.course_discount_coupons,public.course_coupon_redemptions from public,anon,authenticated;
grant select,update on public.course_discount_activities,public.course_discount_coupons to authenticated;
grant all on public.course_discount_activities,public.course_discount_coupons,public.course_coupon_redemptions to service_role;
create policy course_activities_manage on public.course_discount_activities for all to authenticated
 using(public.has_backoffice_permission('promotions.manage')) with check(public.has_backoffice_permission('promotions.manage'));
create policy course_coupons_manage on public.course_discount_coupons for all to authenticated
 using(public.has_backoffice_permission('promotions.manage')) with check(public.has_backoffice_permission('promotions.manage'));

create function public.stamp_course_discount() returns trigger language plpgsql set search_path='' as $$
begin new.updated_by:=auth.uid();new.updated_at:=clock_timestamp();return new;end;$$;
create trigger course_activity_stamp before update on public.course_discount_activities for each row execute function public.stamp_course_discount();
create trigger course_coupon_stamp before update on public.course_discount_coupons for each row execute function public.stamp_course_discount();

create function public.get_admin_course_discounts() returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 if not public.has_backoffice_permission('promotions.manage') then raise exception '活動管理權限不足' using errcode='42501';end if;
 return jsonb_build_object(
  'activities',coalesce((select jsonb_agg(to_jsonb(a)||'{"activation_type":"coupon_only","domain":"course"}'::jsonb order by a.created_at desc) from public.course_discount_activities a),'[]'),
  'coupons',coalesce((select jsonb_agg(to_jsonb(c)||'{"domain":"course","stacking_policy":"coupon_only"}'::jsonb order by c.created_at desc) from public.course_discount_coupons c),'[]'),
  'courses',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'starts_at',starts_at,'published',published) order by starts_at desc) from public.courses),'[]'));
end;$$;

create function public.get_course_discount_members(p_coupon_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 if not public.has_backoffice_permission('promotions.manage') then raise exception '活動管理權限不足' using errcode='42501';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('user_id',p.id,'name',p.name,'email',u.email,'role',p.role,
  'phone',to_jsonb(p)->>'phone','contact_name',to_jsonb(p)->>'contact_name'))
  from public.course_discount_coupons c join public.profiles p on p.id=any(c.member_ids) left join auth.users u on u.id=p.id where c.id=p_coupon_id),'[]');
end;$$;

create function public.save_course_discount_activity(p_payload jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare target uuid:=nullif(p_payload->>'id','')::uuid; ids uuid[];
begin
 if not public.has_backoffice_permission('promotions.manage') then raise exception '活動管理權限不足' using errcode='42501';end if;
 select array_agg(distinct x::uuid) into ids from jsonb_array_elements_text(p_payload->'course_ids') x;
 if coalesce(cardinality(ids),0)=0 or exists(select 1 from unnest(ids) x where not exists(select 1 from public.courses c where c.id=x)) then
  raise exception '請選擇有效的適用課程' using errcode='22023';end if;
 if target is not null then
  perform 1 from public.course_discount_activities where id=target and archived_at is null for update;
  if not found then raise exception '活動不存在或已封存' using errcode='22023';end if;
 else target:=gen_random_uuid();end if;
 insert into public.course_discount_activities(id,name,description,benefit_type,discount_rate,discount_amount,course_ids,start_at,end_at,active,created_by,updated_by)
 values(target,btrim(p_payload->>'name'),nullif(btrim(p_payload->>'description'),''),p_payload->>'benefit_type',
  coalesce((p_payload->>'discount_rate')::numeric,1),coalesce((p_payload->>'discount_amount')::integer,0),ids,
  nullif(p_payload->>'start_at','')::timestamptz,nullif(p_payload->>'end_at','')::timestamptz,coalesce((p_payload->>'active')::boolean,true),auth.uid(),auth.uid())
 on conflict(id) do update set name=excluded.name,description=excluded.description,benefit_type=excluded.benefit_type,
  discount_rate=excluded.discount_rate,discount_amount=excluded.discount_amount,course_ids=excluded.course_ids,
  start_at=excluded.start_at,end_at=excluded.end_at,active=excluded.active;
 return target;
end;$$;

create function public.save_course_discount_coupon(p_payload jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare target uuid:=nullif(p_payload->>'id','')::uuid; ids uuid[]; members uuid[]; roles text[]; mode text:=coalesce(p_payload->>'audience_mode','roles');
begin
 if not public.has_backoffice_permission('promotions.manage') then raise exception '活動管理權限不足' using errcode='42501';end if;
 select array_agg(x::uuid order by n) into ids from jsonb_array_elements_text(p_payload->'promotion_ids') with ordinality x(x,n);
 if coalesce(cardinality(ids),0)=0 or cardinality(ids)<>(select count(distinct x) from unnest(ids) x)
 or exists(select 1 from unnest(ids) x where not exists(select 1 from public.course_discount_activities a where a.id=x and a.archived_at is null)) then
  raise exception '請選擇有效且不重複的課程優惠活動' using errcode='22023';end if;
 select coalesce(array_agg(distinct x::uuid),'{}') into members from jsonb_array_elements_text(coalesce(p_payload->'member_ids','[]')) x;
 select coalesce(array_agg(distinct x),'{}') into roles from jsonb_array_elements_text(coalesce(p_payload->'audience_roles','[]')) x;
 if mode='members' and exists(select 1 from unnest(members) x where not exists(select 1 from public.profiles where id=x)) then
  raise exception '指定會員不存在' using errcode='22023';end if;
 if target is not null then
  perform 1 from public.course_discount_coupons where id=target and archived_at is null for update;
  if not found then raise exception '優惠券不存在或已封存' using errcode='22023';end if;
 else target:=gen_random_uuid();end if;
 insert into public.course_discount_coupons(id,name,description,code,promotion_ids,audience_mode,audience_roles,allow_guest,member_ids,
  total_usage_limit,per_member_limit,start_at,end_at,active,created_by,updated_by)
 values(target,btrim(p_payload->>'name'),nullif(btrim(p_payload->>'description'),''),upper(btrim(p_payload->>'code')),ids,mode,
  case when mode='members' then '{}' else roles end,case when mode='members' then false else coalesce((p_payload->>'allow_guest')::boolean,true) end,
  case when mode='members' then members else '{}' end,nullif(p_payload->>'total_usage_limit','')::integer,nullif(p_payload->>'per_member_limit','')::integer,
  nullif(p_payload->>'start_at','')::timestamptz,nullif(p_payload->>'end_at','')::timestamptz,coalesce((p_payload->>'active')::boolean,true),auth.uid(),auth.uid())
 on conflict(id) do update set name=excluded.name,description=excluded.description,code=excluded.code,promotion_ids=excluded.promotion_ids,
  audience_mode=excluded.audience_mode,audience_roles=excluded.audience_roles,allow_guest=excluded.allow_guest,member_ids=excluded.member_ids,
  total_usage_limit=excluded.total_usage_limit,per_member_limit=excluded.per_member_limit,start_at=excluded.start_at,end_at=excluded.end_at,active=excluded.active;
 return target;
end;$$;

-- Identity is server-owned for members; guests never gain member-only coupon rights by typing an email.
create function public.course_coupon_identity(p_member uuid,p_email text) returns text
language sql stable security definer set search_path='' as $$
 select case when normalized is null then 'member:'||p_member::text else 'email:'||encode(sha256(convert_to(normalized,'UTF8')),'hex') end
 from (select nullif(lower(btrim(case when p_member is null then p_email else (select email from auth.users where id=p_member) end)),'') normalized) i;
$$;

create function public.calculate_course_discount(p_course uuid,p_seats integer,p_code text,p_member uuid,p_email text,p_lock boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c public.courses%rowtype;q public.course_discount_coupons%rowtype;a public.course_discount_activities%rowtype;
 gross integer;net integer;delta integer;role_name text;who_key text;steps jsonb:='[]';
begin
 if p_seats is null or p_seats not between 0 and 30 then raise exception '報名人數有誤' using errcode='22023';end if;
 select * into strict c from public.courses where id=p_course;
 gross:=c.price_twd*p_seats;net:=gross;
 if nullif(btrim(p_code),'') is null then return jsonb_build_object('original_twd',gross,'discount_twd',0,'total_twd',net,'adjustments',steps);end if;
 if p_seats=0 or gross=0 then raise exception '免費名額不需使用優惠碼' using errcode='22023';end if;
 if p_lock then perform 1 from public.course_discount_coupons where code=upper(btrim(p_code)) for update;end if;
 select * into q from public.course_discount_coupons where code=upper(btrim(p_code)) and active and archived_at is null
  and (start_at is null or start_at<=now()) and (end_at is null or end_at>now());
 if not found then raise exception '優惠碼無效或目前無法使用' using errcode='22023';end if;
 if p_member is not null then select role into role_name from public.profiles where id=p_member;else role_name:='consumer';end if;
 if (q.audience_mode='members' and (p_member is null or not(p_member=any(q.member_ids))))
 or (q.audience_mode='roles' and (not coalesce(role_name=any(q.audience_roles),false) or (p_member is null and not q.allow_guest))) then
  raise exception '此身分無法使用優惠碼，請登入符合資格的會員' using errcode='22023';end if;
 who_key:=public.course_coupon_identity(p_member,p_email);
 if who_key is null then raise exception '請先填寫可收信的 Email' using errcode='22023';end if;
 if (q.total_usage_limit is not null and (select count(*) from public.course_coupon_redemptions r where r.coupon_id=q.id
     and (r.state='redeemed' or (r.state='reserved' and r.expires_at>now())))>=q.total_usage_limit)
 or (q.per_member_limit is not null and (select count(*) from public.course_coupon_redemptions r where r.coupon_id=q.id and r.identity_key=who_key
     and (r.state='redeemed' or (r.state='reserved' and r.expires_at>now())))>=q.per_member_limit) then
  raise exception '優惠碼已達使用上限' using errcode='22023';end if;
 for a in select t.* from unnest(q.promotion_ids) with ordinality x(id,n)
  join public.course_discount_activities t on t.id=x.id where c.id=any(t.course_ids) and t.active and t.archived_at is null
   and (t.start_at is null or t.start_at<=now()) and (t.end_at is null or t.end_at>now()) order by x.n loop
  delta:=case when a.benefit_type='percentage_discount' then net-round(net*a.discount_rate)::integer else least(net,a.discount_amount) end;
  if delta>0 then steps:=steps||jsonb_build_array(jsonb_build_object('activity_id',a.id,'name',a.name,'discount_twd',delta));net:=net-delta;end if;
 end loop;
 if net=gross then raise exception '優惠碼不適用此課程' using errcode='22023';end if;
 return jsonb_build_object('original_twd',gross,'discount_twd',gross-net,'total_twd',net,'adjustments',steps,
  'coupon',jsonb_build_object('id',q.id,'name',q.name,'code',q.code));
end;$$;

create function public.quote_course_coupon(p_course_id uuid,p_paid_seats integer,p_coupon_code text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare member_role text;
begin
 select role into member_role from public.profiles where id=auth.uid();
 if member_role not in('pro','instructor') or member_role is null or (member_role='pro' and p_paid_seats<>1) then
  raise exception '此會員身分無法報名' using errcode='42501';end if;
 if not exists(select 1 from public.courses where id=p_course_id and published and (publish_at is null or publish_at<=now())
  and (registration_opens_at is null or registration_opens_at<=now()) and public.course_payment_deadline(starts_at)>now()+interval '1 minute') then
  raise exception '課程目前無法使用優惠碼' using errcode='22023';end if;
 return public.calculate_course_discount(p_course_id,p_paid_seats,p_coupon_code,auth.uid(),null);
end;$$;

revoke all on function public.stamp_course_discount(),public.course_coupon_identity(uuid,text),public.calculate_course_discount(uuid,integer,text,uuid,text,boolean) from public,anon,authenticated;
revoke all on function public.get_admin_course_discounts(),public.save_course_discount_activity(jsonb),public.save_course_discount_coupon(jsonb),public.quote_course_coupon(uuid,integer,text) from public,anon,authenticated;
grant execute on function public.get_admin_course_discounts(),public.save_course_discount_activity(jsonb),public.save_course_discount_coupon(jsonb),public.quote_course_coupon(uuid,integer,text) to authenticated;
revoke all on function public.get_course_discount_members(uuid) from public,anon,authenticated;
grant execute on function public.get_course_discount_members(uuid) to authenticated;
commit;
