-- Apply after course-participant-full-name, course-invitation-records and course-coupon-enrollment.
begin;

create or replace function public.create_course_registration(p_course_id uuid, p_request_id uuid, p_self boolean,
  p_participants jsonb, p_expected_price integer)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  course public.courses%rowtype;
  member public.profiles%rowtype;
  saved public.course_orders%rowtype;
  entry jsonb;
  people jsonb := '[]';
  student_id uuid;
  full_name text;
  family_name text;
  given_name text;
  paid_count integer;
  benefit_free boolean;
  submitted jsonb := jsonb_build_array(p_self, p_participants, p_expected_price);
  deadline timestamptz;
begin
  if actor is null then raise exception '請先登入' using errcode = '42501'; end if;
  if p_request_id is null or p_self is null or jsonb_typeof(p_participants) is distinct from 'array' then
    raise exception '報名資料格式有誤' using errcode = '22023';
  end if;
  if jsonb_array_length(p_participants) > 30 then
    raise exception '每筆最多代報 30 位參加者' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(actor::text || ':' || p_request_id::text, 0));
  select * into saved from public.course_orders where payer_id = actor and request_id = p_request_id;
  if found then
    if saved.course_id is distinct from p_course_id or saved.request_payload is distinct from submitted then
      raise exception '報名內容已變更，請重新確認' using errcode = '22023';
    end if;
    return public.course_order_summary(saved);
  end if;

  select * into course from public.courses where id = p_course_id for update;
  if not found or not (course.published and (course.publish_at is null or course.publish_at <= clock_timestamp())) or course.starts_at <= clock_timestamp() or (course.registration_opens_at is not null and course.registration_opens_at > clock_timestamp()) then
    raise exception '課程已停止報名' using errcode = '22023';
  end if;
  select * into member from public.profiles where id = actor for share;
  if member.role is null or member.role not in ('pro','instructor','distributor') then
    raise exception '此會員身分無法報名' using errcode = '42501';
  end if;
  if p_expected_price is distinct from course.price_twd then
    raise exception '課程費用已更新，請重新載入確認' using errcode = '22023';
  end if;
  paid_count := jsonb_array_length(p_participants);
  if (member.role = 'pro' and (not p_self or paid_count <> 0)) or
    (not p_self and paid_count = 0) then
    raise exception '請選擇有效的報名方式' using errcode = '22023';
  end if;
  if member.role = 'pro' then paid_count := 1; end if;

  -- Unpaid/overdue enrollments remain registered; only staff can cancel on request.
  if p_self and exists (select 1 from public.course_registrations r where r.course_id = course.id
    and r.member_id = actor and r.status in ('pending','active')) then
    raise exception '您已報名此課程，請查看既有報名' using errcode = '23505';
  end if;
  if member.role <> 'pro' then paid_count := 0; end if;
  for entry in select value from jsonb_array_elements(p_participants) loop
    student_id := null;
    if jsonb_typeof(entry) is distinct from 'object' then
      raise exception '參加者資料格式有誤' using errcode = '22023';
    end if;
    if entry ? 'benefit_free' and jsonb_typeof(entry->'benefit_free') is distinct from 'boolean' then
      raise exception '免費報名選項格式有誤' using errcode = '22023';
    end if;
    benefit_free := coalesce((entry->>'benefit_free')::boolean, false);
    if benefit_free and (member.role <> 'instructor' or not (entry ? 'binding_id')) then
      raise exception '僅可為自己的綁定學生使用師資權益' using errcode = '42501';
    end if;
    if entry ? 'binding_id' then
      if member.role <> 'instructor' then
        raise exception '僅師資可從綁定學生名單選擇參加者' using errcode = '42501';
      end if;
      select s.id, btrim(s.name) into student_id, full_name
      from public.instructor_student_bindings b join public.profiles s on s.id = b.student_id
      where b.id::text = entry->>'binding_id' and b.instructor_id = actor and b.ended_at is null
      for share of b, s;
      if student_id is null or student_id = actor then
        raise exception '學生已解除綁定或無法選取' using errcode = '22023';
      end if;
      if exists (select 1 from public.course_registrations r where r.course_id = course.id
        and r.member_id = student_id and r.status in ('pending','active')) or
        people @> jsonb_build_array(jsonb_build_object('member_id', student_id)) then
        raise exception '選取的學生已在此課程名單中' using errcode = '23505';
      end if;
    else
      if entry ? 'full_name' then
        if jsonb_typeof(entry->'full_name') is distinct from 'string' then
          raise exception '請填寫每位參加者的上課姓名' using errcode = '22023';
        end if;
        full_name := btrim(entry->>'full_name');
      else
        family_name := btrim(coalesce(entry->>'family_name',''));
        given_name := btrim(coalesce(entry->>'given_name',''));
        if jsonb_typeof(entry->'family_name') is distinct from 'string'
          or jsonb_typeof(entry->'given_name') is distinct from 'string'
          or char_length(family_name) not between 1 and 60 or char_length(given_name) not between 1 and 60 then
          raise exception '請填寫每位參加者的姓與名' using errcode = '22023';
        end if;
        full_name := family_name || case when family_name ~ '[A-Za-z]$' and given_name ~ '^[A-Za-z]' then ' ' else '' end || given_name;
      end if;
    end if;
    if coalesce(char_length(full_name), 0) not between 1 and 121 then
      raise exception '參加者姓名不完整，請手動輸入' using errcode = '22023';
    end if;
    people := people || jsonb_build_array(jsonb_build_object('member_id', student_id, 'name', full_name, 'benefit_free', benefit_free));
    if not benefit_free then paid_count := paid_count + 1; end if;
  end loop;

  full_name := nullif(btrim(member.name), '');
  if full_name is null then raise exception '請先在會員資料填寫姓名' using errcode = '22023'; end if;
  if paid_count > 0 and (course.price_twd = 0 or course.price_twd * paid_count > 9999999) then
    raise exception '課程付款金額超出可受理範圍，請聯繫客服' using errcode = '22023';
  end if;
  deadline := public.course_payment_deadline(course.starts_at);
  if paid_count > 0 and deadline < clock_timestamp() + interval '1 minute' then
    raise exception '已達付款截止時間（開課前 30 分鐘）或剩餘付款時間不足，無法新增付費報名' using errcode = '22023';
  end if;
  insert into public.course_orders (course_id, payer_id, payer_name, payer_role, request_id, request_payload,
    course_name, unit_price_twd, paid_seats, total_twd, status, payment_due_at)
  values (course.id, actor, full_name, member.role, p_request_id, submitted, course.name,
    course.price_twd, paid_count, course.price_twd * paid_count,
    case when paid_count = 0 then 'free' else 'pending' end, deadline)
  returning * into saved;
  if p_self then
    -- Keep the existing free-self seat kind for discount and refund rules.
    -- The order keeps the payer's actual role for permissions and display.
    insert into public.course_registrations (course_id, order_id, member_id, participant_name, kind, status, confirmed_at)
    values (course.id, saved.id, actor, full_name, case when member.role = 'pro' then 'pro_self' else 'instructor_self' end,
      case when member.role = 'pro' then 'pending' else 'active' end, case when member.role <> 'pro' then now() end);
  end if;
  insert into public.course_registrations (course_id, order_id, member_id, participant_name, kind, status, benefit_free, confirmed_at)
  select course.id, saved.id, (item->>'member_id')::uuid, item->>'name', 'delegated',
    case when (item->>'benefit_free')::boolean then 'active' else 'pending' end,
    (item->>'benefit_free')::boolean,
    case when (item->>'benefit_free')::boolean then now() end
    from jsonb_array_elements(people) item;
  return public.course_order_summary(saved);
end;
$$;

create or replace function public.quote_course_coupon(p_course_id uuid,p_paid_seats integer,p_coupon_code text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare member_role text;
begin
 select role into member_role from public.profiles where id=auth.uid();
 if member_role not in('pro','instructor','distributor') or member_role is null or (member_role='pro' and p_paid_seats<>1) then
  raise exception '此會員身分無法報名' using errcode='42501';end if;
 if not exists(select 1 from public.courses where id=p_course_id and published and (publish_at is null or publish_at<=now())
  and (registration_opens_at is null or registration_opens_at<=now()) and public.course_payment_deadline(starts_at)>now()+interval '1 minute') then
  raise exception '課程目前無法使用優惠碼' using errcode='22023';end if;
 return public.calculate_course_discount(p_course_id,p_paid_seats,p_coupon_code,auth.uid(),null);
end;$$;

create or replace function public.course_order_summary(p_order public.course_orders) returns jsonb
language sql stable set search_path='' as $$
 select public.course_order_summary_before_coupons(p_order)||public.course_order_discount_details(p_order.id)||
 jsonb_build_object('payer_role',p_order.payer_role,'registrations',coalesce((select jsonb_agg(item||jsonb_build_object(
  'net_amount_twd',r.net_amount_twd,'full_discount',p_order.coupon_snapshot is not null and r.net_amount_twd=0 and r.kind<>'instructor_self' and not r.benefit_free))
 from jsonb_array_elements(public.course_order_summary_before_coupons(p_order)->'registrations') item
 join public.course_registrations r on r.id=(item->>'id')::uuid),'[]'));
$$;

create or replace function public.get_admin_course_roster(p_course_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare result jsonb;
begin
 result:=public.get_admin_course_roster_before_coupons(p_course_id);
 return result||jsonb_build_object('registrations',coalesce((select jsonb_agg(item||public.course_order_discount_details(r.order_id)||
  jsonb_build_object('payer_role',o.payer_role,'net_amount_twd',r.net_amount_twd,'full_discount',o.coupon_snapshot is not null and r.net_amount_twd=0 and r.kind<>'instructor_self' and not r.benefit_free))
 from jsonb_array_elements(result->'registrations') item join public.course_registrations r on r.id=(item->>'id')::uuid
 join public.course_orders o on o.id=r.order_id),'[]'));
end;$$;

create or replace view public.course_notice_recipients as
select r.id as registration_id,r.course_id,o.payer_id,r.kind='delegated' as delegated
from public.course_registrations r join public.course_orders o on o.id=r.order_id
where r.status='active' and ((r.kind='instructor_self' and o.payer_role in ('instructor','distributor'))
 or (r.benefit_free and o.payer_role='instructor') or o.status='paid'
 or (o.status='free' and o.total_twd=0 and o.coupon_snapshot is not null));

create or replace view public.pending_course_shopping_credit as
select r.id as registration_id,r.course_id,r.order_id,o.payer_id,coalesce(r.net_amount_twd,o.unit_price_twd) as credit_amount,
 case when r.kind in('pro_self','invited_self') then 'course_pro_grant' else 'course_delegated_grant' end as reason_code
from public.course_registrations r join public.course_orders o on o.id=r.order_id and o.course_id=r.course_id
join public.profiles p on p.id=o.payer_id left join public.shopping_credit_accounts a on a.user_id=o.payer_id
where r.status='active' and not r.benefit_free and coalesce(r.net_amount_twd,o.unit_price_twd)>0
 and ((r.kind='delegated' and o.payer_role in ('instructor','distributor')) or (r.kind='pro_self' and o.payer_role='pro' and r.member_id=o.payer_id)
 or (r.kind='invited_self' and o.invitation_id is not null and r.member_id=o.payer_id))
 and o.status='paid' and o.paid_at is not null and (a.user_id is null or a.status='active')
 and not exists(select 1 from public.shopping_credit_ledger l where l.event_type='grant'
  and l.reason_code in('course_delegated_grant','course_pro_grant') and l.metadata->>'course_registration_id'=r.id::text);

alter table public.course_invitations drop constraint course_invitations_inviter_role_check;
alter table public.course_invitations add constraint course_invitations_inviter_role_check
  check (inviter_role in ('instructor', 'staff', 'distributor'));

create or replace function public.get_or_create_course_invitation(p_course_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.profiles%rowtype;i public.course_invitations%rowtype;
begin
 select * into p from public.profiles where id=auth.uid() for share;
 if p.role is null or p.role not in('instructor','staff','distributor') then raise exception '此會員身分無法取得邀請連結' using errcode='42501';end if;
 perform 1 from public.courses where id=p_course_id and published and (publish_at is null or publish_at<=now()) and starts_at>now() for share;
 if not found then raise exception '課程尚未上架或已停止報名' using errcode='22023';end if;
 insert into public.course_invitations as existing (course_id,inviter_id,inviter_name,inviter_role)
 values(p_course_id,p.id,coalesce(nullif(btrim(p.name),''),'ECLADO'),p.role)
 on conflict(course_id,inviter_id) do update set inviter_role=excluded.inviter_role
 where existing.enabled and existing.inviter_role is distinct from excluded.inviter_role;
 select * into i from public.course_invitations where course_id=p_course_id and inviter_id=p.id;
 if not i.enabled then raise exception '此邀請連結已停用，請聯繫管理員' using errcode='22023';end if;
 return jsonb_build_object('code',i.code,'course_id',i.course_id);
end;$$;

create or replace function public.get_my_course_invitation_records(p_course_id uuid,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); result jsonb; total_count bigint;
begin
 if actor is null or not exists(select 1 from public.profiles where id=actor and role in('instructor','staff','distributor')) then
  raise exception '此會員身分無法查看邀請報名紀錄' using errcode='42501';
 end if;
 if p_offset is null or p_offset<0 then raise exception 'Invalid offset' using errcode='22023';end if;
 select count(*) into total_count from public.course_invitations i
 join public.course_orders o on o.invitation_id=i.id and o.course_id=i.course_id
 join public.course_registrations r on r.order_id=o.id and r.course_id=o.course_id and r.kind='invited_self'
 where i.inviter_id=actor and i.course_id=p_course_id;
 select coalesce(jsonb_agg(jsonb_build_object('name',s.participant_name,'registered_at',s.created_at,'payment_status',s.payment_status) order by s.created_at desc,s.id desc),'[]'::jsonb) into result
 from (
  select r.id,r.participant_name,r.created_at,
   case when o.status='pending' and least(o.payment_due_at,public.course_payment_deadline(c.starts_at))<=now() then 'expired' else o.status end as payment_status
  from public.course_invitations i
  join public.course_orders o on o.invitation_id=i.id and o.course_id=i.course_id
  join public.course_registrations r on r.order_id=o.id and r.course_id=o.course_id and r.kind='invited_self'
  join public.courses c on c.id=o.course_id
  where i.inviter_id=actor and i.course_id=p_course_id
  order by r.created_at desc,r.id desc limit 50 offset p_offset
 ) s;
 return jsonb_build_object('rows',result,'total',total_count);
end;$$;

notify pgrst, 'reload schema';
commit;
