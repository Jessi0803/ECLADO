-- After supabase-course-enrollment-indicators.sql. TEST first; do not expose service functions to clients.
begin;
create table public.course_invitations(
 id uuid primary key default gen_random_uuid(),course_id uuid not null references public.courses(id),
 inviter_id uuid not null,inviter_name text not null,inviter_role text not null check(inviter_role in('instructor','staff')),
 code text not null unique default replace(gen_random_uuid()::text,'-',''),enabled boolean not null default true,
 created_at timestamptz not null default now(),unique(course_id,inviter_id)
);
alter table public.course_invitations enable row level security;
revoke all on public.course_invitations from public,anon,authenticated;
grant select,insert,update on public.course_invitations to service_role;
alter table public.course_orders add column invitation_id uuid references public.course_invitations(id);
alter table public.course_orders drop constraint course_orders_payer_role_check;
alter table public.course_orders add constraint course_orders_payer_role_check check(payer_role in('pro','instructor','consumer','pending','staff','distributor'));
alter table public.course_registrations drop constraint course_registrations_kind_check;
alter table public.course_registrations add constraint course_registrations_kind_check check(kind in('pro_self','instructor_self','delegated','invited_self'));
create table public.course_guest_signups(
 order_id uuid primary key references public.course_orders(id),secret_hash text not null check(secret_hash ~ '^[a-f0-9]{64}$'),
 activation_state text not null default 'waiting' check(activation_state in('waiting','pending','sending','sent','failed','unknown')),
 activation_lease uuid,activation_attempts integer not null default 0,activation_at timestamptz,
 created_at timestamptz not null default now(),activation_result text
);
alter table public.course_guest_signups enable row level security;
revoke all on public.course_guest_signups from public,anon,authenticated;
grant select,insert,update on public.course_guest_signups to service_role;

create function public.get_or_create_course_invitation(p_course_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare p public.profiles%rowtype;i public.course_invitations%rowtype;
begin
 select * into p from public.profiles where id=auth.uid();
 if p.role is null or p.role not in('instructor','staff') then raise exception '僅師資與內部人員可取得邀請連結' using errcode='42501';end if;
 perform 1 from public.courses where id=p_course_id and published and (publish_at is null or publish_at<=now()) and starts_at>now() for share;
 if not found then raise exception '課程尚未上架或已停止報名' using errcode='22023';end if;
 insert into public.course_invitations(course_id,inviter_id,inviter_name,inviter_role)
 values(p_course_id,p.id,coalesce(nullif(btrim(p.name),''),'ECLADO'),p.role) on conflict(course_id,inviter_id) do nothing;
 select * into i from public.course_invitations where course_id=p_course_id and inviter_id=p.id;
 if not i.enabled then raise exception '此邀請連結已停用，請聯繫管理員' using errcode='22023';end if;
 return jsonb_build_object('code',i.code,'course_id',i.course_id);
end;$$;
create function public.get_course_invitation(p_code text) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('code',i.code,'inviter_name',i.inviter_name,'course_id',c.id,'name',c.name,
 'starts_at',c.starts_at,'ends_at',c.ends_at,'price_twd',c.price_twd,'registration_opens_at',c.registration_opens_at,
 'payment_due_at',public.course_payment_deadline(c.starts_at))
 from public.course_invitations i join public.courses c on c.id=i.course_id
 join public.profiles p on p.id=i.inviter_id and p.role=i.inviter_role
 where i.code=p_code and i.enabled and c.published and (c.publish_at is null or c.publish_at<=now());
$$;
-- Server-only identity lookup: never return account existence or profile data to the guest.
create function public.find_course_invitee(p_email text) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',u.id,'role',coalesce(p.role,'consumer'),'confirmed',u.email_confirmed_at is not null)
 from auth.users u left join public.profiles p on p.id=u.id where lower(u.email)=lower(btrim(p_email)) limit 1;
$$;
create function public.create_invited_course_registration(p_code text,p_member_id uuid,p_name text,p_request_id uuid,p_secret_hash text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare i public.course_invitations%rowtype;c public.courses%rowtype;p public.profiles%rowtype;o public.course_orders%rowtype;payload jsonb;
begin
 if p_request_id is null or p_member_id is null or length(btrim(coalesce(p_name,''))) not between 1 and 50
 or (p_secret_hash is not null and p_secret_hash !~ '^[a-f0-9]{64}$') then raise exception '報名資料格式有誤' using errcode='22023';end if;
 select * into i from public.course_invitations where code=p_code for share;
 if not found or not i.enabled or not exists(select 1 from public.profiles where id=i.inviter_id and role=i.inviter_role) then raise exception '邀請連結已失效' using errcode='22023';end if;
 payload:=jsonb_build_object('invitation',i.id,'name',btrim(p_name),'secret_hash',p_secret_hash);
 perform pg_advisory_xact_lock(hashtextextended(p_member_id::text||':'||p_request_id::text,0));
 select * into o from public.course_orders where payer_id=p_member_id and request_id=p_request_id;
 if found then
  if o.request_payload is distinct from payload then raise exception '報名內容已變更' using errcode='22023';end if;
  return public.course_order_summary(o);
 end if;
 select * into c from public.courses where id=i.course_id for update;
 if not c.published or (c.publish_at is not null and c.publish_at>clock_timestamp())
 or (c.registration_opens_at is not null and c.registration_opens_at>clock_timestamp())
 or public.course_payment_deadline(c.starts_at)<clock_timestamp()+interval '1 minute' or c.price_twd<=0 then
 raise exception '課程尚未開放報名或已超過付款截止時間' using errcode='22023';end if;
 select * into p from public.profiles where id=p_member_id for share;
 if p.id is null or p.role not in('pro','instructor','consumer','pending','staff','distributor') then raise exception '會員資料尚未就緒' using errcode='22023';end if;
 if exists(select 1 from public.course_registrations where course_id=c.id and member_id=p.id and status in('pending','active')) then
 raise exception '此信箱的報名需登入後確認，請勿重複報名' using errcode='23505';end if;
 insert into public.course_orders(course_id,payer_id,payer_name,payer_role,request_id,request_payload,course_name,unit_price_twd,paid_seats,total_twd,status,payment_due_at,invitation_id)
 values(c.id,p.id,btrim(p_name),p.role,p_request_id,payload,c.name,c.price_twd,1,c.price_twd,'pending',public.course_payment_deadline(c.starts_at),i.id) returning * into o;
 insert into public.course_registrations(course_id,order_id,member_id,participant_name,kind,status)
 values(c.id,o.id,p.id,btrim(p_name),'invited_self','pending');
 if p_secret_hash is not null then insert into public.course_guest_signups(order_id,secret_hash) values(o.id,p_secret_hash);end if;
 return public.course_order_summary(o);
end;$$;
create function public.get_course_guest_payer(p_order_id uuid,p_secret_hash text) returns uuid language sql stable security definer set search_path='' as $$
 select o.payer_id from public.course_orders o join public.course_guest_signups g on g.order_id=o.id
 where o.id=p_order_id and g.secret_hash=p_secret_hash;
$$;
create function public.queue_course_activation() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status='paid' and old.status is distinct from 'paid' then
 update public.course_guest_signups set activation_state='pending' where order_id=new.id and activation_state='waiting';end if;
 return new;
end;$$;
create trigger course_activation_after_payment after update of status on public.course_orders for each row execute function public.queue_course_activation();
create function public.claim_course_activation() returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.course_guest_signups%rowtype;token uuid;
begin
 -- Never blindly resend an activation whose mail result was ambiguous.
 update public.course_guest_signups set activation_state='unknown',activation_result='lease_expired' where activation_state='sending' and activation_at<now()-interval '5 minutes';
 select * into g from public.course_guest_signups where activation_state='pending' order by created_at for update skip locked limit 1;
 if not found then return null;end if;
 token:=gen_random_uuid();
 update public.course_guest_signups set activation_state='sending',activation_lease=token,activation_at=now(),activation_attempts=activation_attempts+1 where order_id=g.order_id;
 return (select jsonb_build_object('order_id',o.id,'course_id',o.course_id,'course_name',o.course_name,'email',u.email,'lease',token,
 'existing_member',(coalesce(u.raw_app_meta_data->>'course_invitation_signup','')<>'true' or coalesce(u.encrypted_password,'')<>''
   or exists(select 1 from public.profiles p where p.id=u.id and p.line_user_id is not null)))
 from public.course_orders o join auth.users u on u.id=o.payer_id where o.id=g.order_id and o.status='paid');
end;$$;
create function public.complete_course_activation(p_order_id uuid,p_lease uuid,p_result text) returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_result not in('sent','failed','unknown') then raise exception 'Invalid activation result';end if;
 update public.course_guest_signups set activation_state=p_result,activation_result=p_result,activation_lease=null
 where order_id=p_order_id and activation_state='sending' and activation_lease=p_lease;return found;
end;$$;
-- All guest creation/payment ownership operations are trusted-server only.
revoke all on function public.find_course_invitee(text),public.create_invited_course_registration(text,uuid,text,uuid,text),
 public.get_course_guest_payer(uuid,text),public.claim_course_activation(),public.complete_course_activation(uuid,uuid,text),public.queue_course_activation()
 from public,anon,authenticated;
grant execute on function public.find_course_invitee(text),public.create_invited_course_registration(text,uuid,text,uuid,text),
 public.get_course_guest_payer(uuid,text),public.claim_course_activation(),public.complete_course_activation(uuid,uuid,text) to service_role;
revoke all on function public.get_or_create_course_invitation(uuid),public.get_course_invitation(text) from public,anon,authenticated;
grant execute on function public.get_or_create_course_invitation(uuid) to authenticated;
grant execute on function public.get_course_invitation(text) to anon,authenticated,service_role;

create or replace view public.pending_course_shopping_credit as
select r.id as registration_id, r.course_id, r.order_id, o.payer_id,
  o.unit_price_twd as credit_amount,
  case when r.kind in ('pro_self','invited_self') then 'course_pro_grant' else 'course_delegated_grant' end as reason_code
from public.course_registrations r
join public.course_orders o on o.id = r.order_id and o.course_id = r.course_id
join public.profiles p on p.id = o.payer_id
left join public.shopping_credit_accounts a on a.user_id = o.payer_id
where r.status = 'active' and not r.benefit_free
  and ((r.kind = 'delegated' and o.payer_role = 'instructor')
    or (r.kind = 'pro_self' and o.payer_role = 'pro' and r.member_id = o.payer_id)
    or (r.kind='invited_self' and o.invitation_id is not null and r.member_id=o.payer_id))
  and o.status = 'paid' and o.paid_at is not null and o.unit_price_twd > 0
  and (a.user_id is null or a.status = 'active')
  and not exists (
    select 1 from public.shopping_credit_ledger l
    where l.event_type = 'grant' and l.reason_code in ('course_delegated_grant', 'course_pro_grant')
      and l.metadata->>'course_registration_id' = r.id::text
  );
revoke all on public.pending_course_shopping_credit from public, anon, authenticated, service_role;



create or replace function public.get_course_payment_target(p_provider_order_no text)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', o.id, 'course_id', o.course_id, 'total', o.total_twd,
    'provider_transaction_no', a.provider_transaction_no, 'payment_method', a.payment_method,
    'invitation_code',(select code from public.course_invitations where id=o.invitation_id))
  from public.course_payment_attempts a join public.course_orders o on o.id = a.order_id
  where a.provider_order_no = p_provider_order_no;
$$;

create or replace function public.get_admin_course_roster(p_course_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if auth.uid() is null or not public.has_backoffice_permission('courses.manage') then
    raise exception '課程管理權限不足' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'registrations', coalesce((select jsonb_agg(jsonb_build_object(
      'id', r.id, 'name', r.participant_name, 'kind', r.kind, 'status', r.status, 'benefit_free', r.benefit_free,
      'created_at', r.created_at, 'cancelled_at', r.cancelled_at, 'cancel_reason', r.cancel_reason,
      'inviter_name',(select inviter_name from public.course_invitations where id=o.invitation_id),'invitation_id',o.invitation_id,
      'payer_name', o.payer_name, 'order_id', o.id, 'order_total_twd', o.total_twd,
      'payment_status', case when r.kind = 'instructor_self' or r.benefit_free then 'free'
        when o.status = 'pending' and least(o.payment_due_at,public.course_payment_deadline(c.starts_at)) <= now() then 'expired' else o.status end)
      order by r.created_at, r.id)
      from public.course_registrations r join public.course_orders o on o.id = r.order_id join public.courses c on c.id=o.course_id
      where r.course_id = p_course_id), '[]'::jsonb),
    'cases', coalesce((select jsonb_agg(to_jsonb(m) order by m.created_at desc)
      from public.course_manual_cases m join public.course_orders o on o.id = m.order_id
      where o.course_id = p_course_id), '[]'::jsonb));
end;
$$;

create function public.ensure_course_invitee_profile(p_member_id uuid) returns void language sql security definer set search_path='' as $$
 insert into public.profiles(id,email,name,role)
 select u.id,u.email,left(coalesce(nullif(btrim(u.raw_user_meta_data->>'name'),''),'課程學員'),50),'consumer'
 from auth.users u where u.id=p_member_id on conflict(id) do nothing;
$$;
revoke all on function public.ensure_course_invitee_profile(uuid) from public,anon,authenticated;
grant execute on function public.ensure_course_invitee_profile(uuid) to service_role;
notify pgrst,'reload schema';
commit;
