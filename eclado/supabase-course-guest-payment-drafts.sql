-- After course invitations + activation retries. TEST first. No historical rows are rewritten.
begin;

create table public.course_guest_payment_drafts (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id),
  invitation_id uuid not null references public.course_invitations(id),
  email text check (email = lower(btrim(email)) and length(email) between 3 and 254),
  participant_name text not null check (length(btrim(participant_name)) between 1 and 50),
  course_name text not null, total_twd integer not null check (total_twd between 1 and 9999999),
  payment_due_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending','paid','completed','review','closed')),
  paid_at timestamptz, confirmed_provider_no text, order_id uuid unique references public.course_orders(id),
  fulfillment_state text not null default 'waiting' check (fulfillment_state in ('waiting','pending','processing','done','failed','review')),
  fulfillment_lease uuid, fulfillment_at timestamptz, fulfillment_next_at timestamptz,
  fulfillment_attempts integer not null default 0, fulfillment_result text, fulfillment_retry_history jsonb not null default '[]'::jsonb,
  bank_check_lease uuid, bank_check_at timestamptz, last_bank_check_at timestamptz,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique(course_id,email), unique(id,course_id)
);
create table public.course_guest_payment_attempts (
  id uuid primary key default gen_random_uuid(), draft_id uuid not null references public.course_guest_payment_drafts(id),
  attempt_no integer not null, provider_order_no text not null unique check (provider_order_no ~ '^CRS[a-f0-9]{32}$'),
  payment_method text not null check (payment_method in ('card','atm','apple','google')),
  state text not null default 'creating' check (state in ('creating','pending','failed','expired','paid')),
  payment_url text, provider_transaction_no text, atm_account text, link_expires_at timestamptz not null,
  bank_final_status text, created_at timestamptz not null default now(), unique(draft_id,attempt_no)
);
create table public.course_guest_payment_sessions (
  secret_hash text primary key check (secret_hash ~ '^[a-f0-9]{64}$'),
  draft_id uuid references public.course_guest_payment_drafts(id), order_id uuid references public.course_orders(id),
  verified_email boolean not null default false, created_at timestamptz not null default now(),
  expires_at timestamptz not null default (now()+interval '1 day'),
  check ((draft_id is null) <> (order_id is null))
);
create table public.course_guest_resume_mail (
  id uuid primary key default gen_random_uuid(), nonce uuid not null default gen_random_uuid(),
  draft_id uuid references public.course_guest_payment_drafts(id), order_id uuid references public.course_orders(id),
  invitation_id uuid not null references public.course_invitations(id), email text not null,
  token_hash text unique check (token_hash ~ '^[a-f0-9]{64}$'),
  expires_at timestamptz not null default (now()+interval '30 minutes'), used_at timestamptz,
  state text not null default 'pending' check (state in ('pending','sending','sent','failed','unknown')),
  lease uuid, claimed_at timestamptz, attempts integer not null default 0, next_at timestamptz not null default now(),
  result text, created_at timestamptz not null default now(),
  check ((draft_id is null) <> (order_id is null))
);
create table public.course_guest_payment_issues (
  id uuid primary key default gen_random_uuid(), draft_id uuid not null references public.course_guest_payment_drafts(id),
  reason text not null check (reason in ('late_payment','duplicate_payment','already_registered','fulfillment_failed','identity_mismatch')),
  provider_order_no text not null default '', created_at timestamptz not null default now(),
  resolved_at timestamptz, resolution text, resolved_by uuid,
  alert_state text not null default 'pending' check (alert_state in ('pending','sending','sent','failed')),
  alert_lease uuid, alert_at timestamptz, alert_attempts integer not null default 0,
  alert_next_at timestamptz not null default now(),
  unique(draft_id,reason,provider_order_no)
);
create index course_guest_fulfillment_due on public.course_guest_payment_drafts(fulfillment_next_at,paid_at)
  where status='paid';
create index course_guest_resume_due on public.course_guest_resume_mail(next_at) where state in ('pending','failed');
create index course_guest_sessions_draft on public.course_guest_payment_sessions(draft_id);

alter table public.course_guest_payment_drafts enable row level security;
alter table public.course_guest_payment_attempts enable row level security;
alter table public.course_guest_payment_sessions enable row level security;
alter table public.course_guest_resume_mail enable row level security;
alter table public.course_guest_payment_issues enable row level security;
revoke all on public.course_guest_payment_drafts,public.course_guest_payment_attempts,
 public.course_guest_payment_sessions,public.course_guest_resume_mail,public.course_guest_payment_issues
 from public,anon,authenticated,service_role;

create function public.course_guest_draft_summary(p_id uuid) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',d.id,'course_id',d.course_id,'course_name',d.course_name,'total_twd',d.total_twd,
  'flow','guest_draft','status',case when d.status='pending' and least(d.payment_due_at,public.course_payment_deadline(c.starts_at))<=now()
    then 'expired' when d.status='paid' then 'processing' when d.status='completed' then 'paid' else d.status end,
    'payment_due_at',least(d.payment_due_at,public.course_payment_deadline(c.starts_at)),
  'payment_method',a.payment_method,'payment_link_expires_at',a.link_expires_at,
  'atm_account',case when d.status='pending' and a.state='pending' and c.published
    and least(a.link_expires_at,d.payment_due_at,public.course_payment_deadline(c.starts_at))>now() then a.atm_account end,
  'atm_due_at',case when a.payment_method='atm' then a.link_expires_at end,'order_id',d.order_id)
 from public.course_guest_payment_drafts d join public.courses c on c.id=d.course_id
 left join lateral (select * from public.course_guest_payment_attempts where draft_id=d.id order by attempt_no desc limit 1) a on true
 where d.id=p_id;
$$;

-- Caller is trusted server. Never return the target, email, or account existence to an anonymous requester.
create function public.queue_course_guest_resume(p_invitation_id uuid,p_draft_id uuid,p_order_id uuid,p_email text)
returns void language plpgsql security definer set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('course-resume:'||p_email,0));
 if (select count(*) from public.course_guest_resume_mail where email=p_email and created_at>now()-interval '1 hour')>=6
 or exists(select 1 from public.course_guest_resume_mail where email=p_email and created_at>now()-interval '60 seconds') then return;end if;
 insert into public.course_guest_resume_mail(invitation_id,draft_id,order_id,email)
 values(p_invitation_id,p_draft_id,p_order_id,p_email);
end;$$;

create function public.prepare_course_guest_payment(p_code text,p_name text,p_email text,p_session_hash text,p_member_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare i public.course_invitations%rowtype;c public.courses%rowtype;d public.course_guest_payment_drafts%rowtype;
 o public.course_orders%rowtype;normalized text:=lower(btrim(p_email));verified boolean:=false;
begin
 if p_session_hash !~ '^[a-f0-9]{64}$' or p_session_hash is null or length(btrim(coalesce(p_name,''))) not between 1 and 50
 or normalized is null or length(normalized)>254 or normalized !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then
  raise exception '請確認姓名與 Email' using errcode='22023';end if;
 select * into i from public.course_invitations where code=p_code;
 if not found then raise exception '邀請連結已失效' using errcode='22023';end if;
 select * into c from public.courses where id=i.course_id for share;
 perform pg_advisory_xact_lock(hashtextextended(c.id::text||':'||normalized,0));
 if p_member_id is not null then
  verified:=exists(select 1 from auth.users where id=p_member_id and lower(email)=normalized and email_confirmed_at is not null);
  if not verified then raise exception '請使用報名信箱所屬帳號' using errcode='42501';end if;
 end if;
 select * into d from public.course_guest_payment_drafts where course_id=c.id and email=normalized for update;
 if found then
  if verified or exists(select 1 from public.course_guest_payment_sessions s where s.draft_id=d.id
    and s.secret_hash=p_session_hash and s.expires_at>now()) then
   insert into public.course_guest_payment_sessions(secret_hash,draft_id,verified_email) values(p_session_hash,d.id,verified)
    on conflict(secret_hash) do nothing;
   return jsonb_build_object('draft',public.course_guest_draft_summary(d.id));
  end if;
  perform public.queue_course_guest_resume(d.invitation_id,d.id,null,normalized);
  return jsonb_build_object('recovery_required',true);
 end if;
 -- Preserve old registrations (including accounts created by the earlier guest flow) without making another bank order.
 select o0.* into o from public.course_orders o0 join auth.users u on u.id=o0.payer_id
 where o0.course_id=c.id and lower(u.email)=normalized and exists(select 1 from public.course_registrations r
   where r.order_id=o0.id and r.status in('pending','active')) order by o0.created_at limit 1;
 if found then
  if verified then return jsonb_build_object('existing_order',true);end if;
  perform public.queue_course_guest_resume(coalesce(o.invitation_id,i.id),null,o.id,normalized);
  return jsonb_build_object('recovery_required',true);
 end if;
 if verified then return jsonb_build_object('no_draft',true);end if;
 if not i.enabled or not exists(select 1 from public.profiles where id=i.inviter_id and role=i.inviter_role)
 or not c.published or (c.publish_at is not null and c.publish_at>now())
 or (c.registration_opens_at is not null and c.registration_opens_at>now())
 or public.course_payment_deadline(c.starts_at)<clock_timestamp()+interval '1 minute' or c.price_twd<=0 then
  raise exception '課程尚未開放報名或已超過付款截止時間' using errcode='22023';end if;
 insert into public.course_guest_payment_drafts(course_id,invitation_id,email,participant_name,course_name,total_twd,payment_due_at)
 values(c.id,i.id,normalized,btrim(p_name),c.name,c.price_twd,public.course_payment_deadline(c.starts_at)) returning * into d;
 insert into public.course_guest_payment_sessions(secret_hash,draft_id) values(p_session_hash,d.id);
 return jsonb_build_object('draft',public.course_guest_draft_summary(d.id));
end;$$;

create function public.request_course_guest_resume(p_code text,p_email text) returns void
language plpgsql security definer set search_path='' as $$
declare i public.course_invitations%rowtype;d public.course_guest_payment_drafts%rowtype;o public.course_orders%rowtype;
 normalized text:=lower(btrim(p_email));
begin
 select * into i from public.course_invitations where code=p_code;if not found then return;end if;
 select * into d from public.course_guest_payment_drafts where course_id=i.course_id and email=normalized;
 if found then perform public.queue_course_guest_resume(d.invitation_id,d.id,null,normalized);return;end if;
 select o0.* into o from public.course_orders o0 join auth.users u on u.id=o0.payer_id
 where o0.course_id=i.course_id and lower(u.email)=normalized and exists(select 1 from public.course_registrations r
 where r.order_id=o0.id and r.status in('pending','active')) order by o0.created_at limit 1;
 if found then perform public.queue_course_guest_resume(coalesce(o.invitation_id,i.id),null,o.id,normalized);end if;
end;$$;

create function public.get_course_guest_draft(p_id uuid,p_session_hash text) returns jsonb
language sql stable security definer set search_path='' as $$
 select public.course_guest_draft_summary(d.id) from public.course_guest_payment_drafts d
 where d.id=p_id and exists(select 1 from public.course_guest_payment_sessions s where s.draft_id=d.id
   and s.secret_hash=p_session_hash and s.expires_at>now());
$$;

create function public.claim_course_guest_payment(p_id uuid,p_session_hash text,p_create boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare d public.course_guest_payment_drafts%rowtype;c public.courses%rowtype;a public.course_guest_payment_attempts%rowtype;
begin
 if public.get_course_guest_draft(p_id,p_session_hash) is null then return null;end if;
 select * into d from public.course_guest_payment_drafts where id=p_id for update;
 select * into c from public.courses where id=d.course_id;
 select * into a from public.course_guest_payment_attempts where draft_id=d.id order by attempt_no desc limit 1;
 return jsonb_build_object('summary',public.course_guest_draft_summary(d.id),'provider_order_no',a.provider_order_no,
 'payment_method',a.payment_method,'attempt_state',a.state,'created_at',a.created_at,'link_expires_at',a.link_expires_at,
 'payment_url',case when d.status='pending' and a.state='pending' and c.published
   and least(a.link_expires_at,d.payment_due_at,public.course_payment_deadline(c.starts_at))>now() then a.payment_url end,
 'eligible',d.status='pending' and c.published and least(d.payment_due_at,public.course_payment_deadline(c.starts_at))>now()+interval '1 minute');
end;$$;

create function public.create_course_guest_payment_attempt(p_id uuid,p_session_hash text,p_method text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d public.course_guest_payment_drafts%rowtype;c public.courses%rowtype;a public.course_guest_payment_attempts%rowtype;
 deadline timestamptz;minutes integer;next_no integer;first_method text;
begin
 if public.get_course_guest_draft(p_id,p_session_hash) is null then return null;end if;
 select * into d from public.course_guest_payment_drafts where id=p_id;
 select * into c from public.courses where id=d.course_id for share;
 select * into d from public.course_guest_payment_drafts where id=p_id for update;
 deadline:=least(d.payment_due_at,public.course_payment_deadline(c.starts_at));
 if d.status<>'pending' or not c.published or (c.publish_at is not null and c.publish_at>now()) or deadline<now()+interval '1 minute'
 or not exists(select 1 from public.course_invitations i join public.profiles p on p.id=i.inviter_id and p.role=i.inviter_role
   where i.id=d.invitation_id and i.enabled) then return jsonb_build_object('blocked',true);end if;
 if p_method not in('card','atm','apple','google') or p_method is null then raise exception 'Invalid payment method';end if;
 select * into a from public.course_guest_payment_attempts where draft_id=d.id order by attempt_no desc limit 1;
 if found and (a.state<>'expired' or a.link_expires_at>now()) then return jsonb_build_object('blocked',true);end if;
 select payment_method into first_method from public.course_guest_payment_attempts where draft_id=d.id order by attempt_no limit 1;
 p_method:=coalesce(first_method,p_method);
 if p_method='atm' and d.total_twd>30000 then return jsonb_build_object('method_unavailable',true);end if;
 minutes:=least(10,floor(extract(epoch from(deadline-clock_timestamp()))/60)::integer);next_no:=coalesce(a.attempt_no,0)+1;
 insert into public.course_guest_payment_attempts(draft_id,attempt_no,provider_order_no,payment_method,link_expires_at)
 values(d.id,next_no,'CRS'||replace(gen_random_uuid()::text,'-',''),p_method,
 case when p_method='atm' then date_trunc('minute',least(deadline,now()+interval '29 days')) else now()+make_interval(mins=>minutes) end) returning * into a;
 return jsonb_build_object('create_attempt',true,'summary',public.course_guest_draft_summary(d.id),'provider_order_no',a.provider_order_no,
 'payment_method',a.payment_method,'link_expires_at',a.link_expires_at,'minutes',minutes);
end;$$;

create function public.store_course_guest_payment_link(p_provider text,p_url text,p_transaction text,p_atm text default null)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_url !~ '^https://' or p_url is null or length(p_url)>4096 or nullif(p_transaction,'') is null then raise exception 'Invalid bank response';end if;
 update public.course_guest_payment_attempts set state=case when state='creating' then 'pending' else state end,
 payment_url=p_url,provider_transaction_no=p_transaction,atm_account=p_atm
 where provider_order_no=p_provider and state in('creating','paid') and (provider_transaction_no is null or provider_transaction_no=p_transaction);return found;
end;$$;

create function public.get_course_guest_payment_target(p_provider text) returns jsonb
language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',d.id,'course_id',d.course_id,'total',d.total_twd,'guest_draft',true,
 'provider_transaction_no',a.provider_transaction_no,'payment_method',a.payment_method,'invitation_code',i.code)
 from public.course_guest_payment_attempts a join public.course_guest_payment_drafts d on d.id=a.draft_id
 join public.course_invitations i on i.id=d.invitation_id where a.provider_order_no=p_provider;
$$;

create function public.close_course_guest_payment_attempt(p_provider text,p_bank_status text) returns boolean
language plpgsql security definer set search_path='' as $$
declare a public.course_guest_payment_attempts%rowtype;d public.course_guest_payment_drafts%rowtype;
begin
 select * into a from public.course_guest_payment_attempts where provider_order_no=p_provider;
 if not found then return false;end if;
 select * into d from public.course_guest_payment_drafts where id=a.draft_id for update;
 select * into a from public.course_guest_payment_attempts where provider_order_no=p_provider for update;
 if d.status<>'pending' or a.state='paid' or a.link_expires_at>clock_timestamp() then return false;end if;
 if not ((a.payment_method='atm' and p_bank_status='1A250') or (a.payment_method='card' and p_bank_status in('1C250','1C350','1C351'))
 or (a.payment_method in('apple','google') and p_bank_status in('1M250','1M350','1M351'))
 or (a.state='creating' and p_bank_status='NOT_CREATED')) then return false;end if;
 update public.course_guest_payment_attempts set state='expired',bank_final_status=p_bank_status where id=a.id;
 return true;
end;$$;

create function public.confirm_course_guest_payment(p_provider text,p_amount_cents bigint,p_transaction text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare a public.course_guest_payment_attempts%rowtype;d public.course_guest_payment_drafts%rowtype;c public.courses%rowtype;reason text;
begin
 select * into a from public.course_guest_payment_attempts where provider_order_no=p_provider;
 if not found then raise exception 'Unknown payment';end if;
 select * into d from public.course_guest_payment_drafts where id=a.draft_id;
 select * into c from public.courses where id=d.course_id for share;
 select * into d from public.course_guest_payment_drafts where id=a.draft_id for update;
 if p_amount_cents is distinct from d.total_twd::bigint*100 or nullif(p_transaction,'') is null
 or (a.provider_transaction_no is not null and a.provider_transaction_no<>p_transaction) then raise exception 'Payment evidence mismatch';end if;
 if d.confirmed_provider_no=p_provider then return public.course_guest_draft_summary(d.id);end if;
 if d.confirmed_provider_no is not null then reason:='duplicate_payment';
 elsif least(d.payment_due_at,public.course_payment_deadline(c.starts_at),a.link_expires_at)<=clock_timestamp() or not c.published then reason:='late_payment';end if;
 update public.course_guest_payment_attempts set state='paid',provider_transaction_no=p_transaction where id=a.id;
 if reason is not null then
  insert into public.course_guest_payment_issues(draft_id,reason,provider_order_no) values(d.id,reason,p_provider) on conflict do nothing;
  update public.course_guest_payment_drafts set status='review',paid_at=coalesce(paid_at,now()),confirmed_provider_no=coalesce(confirmed_provider_no,p_provider),
    fulfillment_state='review',fulfillment_result=reason,updated_at=now() where id=d.id;
 else
  update public.course_guest_payment_drafts set status='paid',paid_at=now(),confirmed_provider_no=p_provider,
    fulfillment_state='pending',fulfillment_next_at=now(),updated_at=now() where id=d.id;
 end if;
 return public.course_guest_draft_summary(d.id);
end;$$;

create function public.claim_course_guest_fulfillment(p_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d public.course_guest_payment_drafts%rowtype;token uuid;
begin
 -- Creating auth is retried by looking up the same email; a stale lease cannot make another registration.
 with abandoned as (
  update public.course_guest_payment_drafts set fulfillment_state='failed',fulfillment_result='lease_expired',
   fulfillment_next_at=now(),fulfillment_lease=null
  where status='paid' and fulfillment_state='processing' and fulfillment_at<now()-interval '2 minutes' returning id
 ) insert into public.course_guest_payment_issues(draft_id,reason)
   select id,'fulfillment_failed' from abandoned on conflict do nothing;
 select * into d from public.course_guest_payment_drafts where status='paid' and (p_id is null or id=p_id)
 and fulfillment_state in('pending','failed') and fulfillment_attempts<5 and fulfillment_next_at<=now()
 order by paid_at for update skip locked limit 1;
 if not found then return null;end if;
 token:=gen_random_uuid();
 update public.course_guest_payment_drafts set fulfillment_state='processing',fulfillment_lease=token,fulfillment_at=now(),
 fulfillment_attempts=fulfillment_attempts+1 where id=d.id;
 return jsonb_build_object('id',d.id,'lease',token,'email',d.email,'name',d.participant_name,'course_id',d.course_id);
end;$$;

create function public.fail_course_guest_fulfillment(p_id uuid,p_lease uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 update public.course_guest_payment_drafts set fulfillment_state='failed',fulfillment_result='retry_required',fulfillment_lease=null,
 fulfillment_next_at=now()+case fulfillment_attempts when 1 then interval '1 minute' when 2 then interval '5 minutes'
 when 3 then interval '15 minutes' else interval '1 hour' end
 where id=p_id and status='paid' and fulfillment_state='processing' and fulfillment_lease=p_lease;
 if not found then return false;end if;
 insert into public.course_guest_payment_issues(draft_id,reason) values(p_id,'fulfillment_failed') on conflict do nothing;
 return true;
end;$$;

create function public.complete_course_guest_fulfillment(p_id uuid,p_lease uuid,p_member_id uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare d public.course_guest_payment_drafts%rowtype;p public.profiles%rowtype;o public.course_orders%rowtype;reason text;cap text;
begin
 select * into d from public.course_guest_payment_drafts where id=p_id;
 perform 1 from public.courses where id=d.course_id for update;
 select * into d from public.course_guest_payment_drafts where id=p_id for update;
 if d.status='completed' then return jsonb_build_object('order_id',d.order_id);end if;
 if d.status<>'paid' or d.fulfillment_state<>'processing' or d.fulfillment_lease is distinct from p_lease then raise exception 'Stale fulfillment lease';end if;
 -- Same lock order as ordinary enrollment: serialize all registrations for this class.
 select * into p from public.profiles where id=p_member_id for share;
 if not exists(select 1 from auth.users where id=p_member_id and lower(email)=d.email)
 or p.id is null or p.role not in('consumer','pending','pro','instructor','staff','distributor') then reason:='identity_mismatch';
 elsif exists(select 1 from public.course_registrations where course_id=d.course_id and member_id=p_member_id and status in('pending','active')) then reason:='already_registered';end if;
 if reason is not null then
  update public.course_guest_payment_drafts set status='review',fulfillment_state='review',fulfillment_result=reason,fulfillment_lease=null where id=d.id;
  insert into public.course_guest_payment_issues(draft_id,reason) values(d.id,reason) on conflict do nothing;
  return jsonb_build_object('review',true);
 end if;
 insert into public.course_orders(course_id,payer_id,payer_name,payer_role,request_id,request_payload,course_name,unit_price_twd,
  paid_seats,total_twd,status,payment_due_at,paid_at,invitation_id)
 values(d.course_id,p.id,d.participant_name,p.role,d.id,jsonb_build_object('guest_draft',d.id),d.course_name,d.total_twd,
  1,d.total_twd,'paid',d.payment_due_at,d.paid_at,d.invitation_id) returning * into o;
 insert into public.course_registrations(course_id,order_id,member_id,participant_name,kind,status,confirmed_at)
 values(d.course_id,o.id,p.id,d.participant_name,'invited_self','active',d.paid_at);
 -- Keep every verified bank reference in the ordinary payment audit after promotion.
 insert into public.course_payment_attempts(order_id,attempt_no,provider_order_no,state,created_at,provider_transaction_no,
   payment_url,payment_method,atm_account,link_expires_at)
 select o.id,a.attempt_no,a.provider_order_no,case when a.state='expired' then 'failed' else a.state end,a.created_at,
   a.provider_transaction_no,a.payment_url,a.payment_method,a.atm_account,a.link_expires_at
 from public.course_guest_payment_attempts a where a.draft_id=d.id;
 -- Activation delivery needs a guest-signup row, never an unexpired browser session. Do not extend a draft capability into member-order access.
 cap:=replace(gen_random_uuid()::text,'-','')||replace(gen_random_uuid()::text,'-','');
 insert into public.course_guest_signups(order_id,secret_hash,activation_state) values(o.id,cap,'pending');
 update public.course_guest_payment_drafts set status='completed',order_id=o.id,fulfillment_state='done',fulfillment_lease=null,
 fulfillment_result='completed',updated_at=now() where id=d.id;
 update public.course_guest_payment_issues x set resolved_at=now(),resolution='自動完成報名' where x.draft_id=d.id and x.reason='fulfillment_failed' and x.resolved_at is null;
 return jsonb_build_object('order_id',o.id);
end;$$;

create function public.claim_course_guest_resume_mail() returns jsonb
language plpgsql security definer set search_path='' as $$
declare m public.course_guest_resume_mail%rowtype;token uuid;
begin
 update public.course_guest_resume_mail set state='failed',result='link_expired' where state in('pending','sending','failed') and expires_at<=now();
 update public.course_guest_resume_mail set state='pending',lease=null where state='sending' and claimed_at<now()-interval '1 minute'
 and expires_at>now() and attempts<5;
 select * into m from public.course_guest_resume_mail where state in('pending','failed') and expires_at>now()+interval '15 seconds'
 and next_at<=now() and attempts<5 and result is distinct from 'permanent' order by created_at for update skip locked limit 1;
 if not found then return null;end if;
 token:=gen_random_uuid();
 update public.course_guest_resume_mail set state='sending',lease=token,claimed_at=now(),attempts=attempts+1 where id=m.id;
 return jsonb_build_object('id',m.id,'nonce',m.nonce,'lease',token,'email',m.email,'expires_at',m.expires_at,
 'code',(select code from public.course_invitations where id=m.invitation_id),
 'course',(select jsonb_build_object('course_id',c.id,'name',c.name,'inviter_name',i.inviter_name,
   'starts_at',c.starts_at,'ends_at',c.ends_at,'price_twd',c.price_twd,'payment_due_at',public.course_payment_deadline(c.starts_at))
  from public.course_invitations i join public.courses c on c.id=i.course_id where i.id=m.invitation_id));
end;$$;

create function public.store_course_guest_resume_token(p_id uuid,p_lease uuid,p_hash text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if p_hash is null or p_hash !~ '^[a-f0-9]{64}$' then raise exception 'Invalid token';end if;
 update public.course_guest_resume_mail set token_hash=p_hash where id=p_id and lease=p_lease and state='sending'
 and (token_hash is null or token_hash=p_hash);return found;
end;$$;

create function public.complete_course_guest_resume_mail(p_id uuid,p_lease uuid,p_result text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if p_result not in('accepted','retry','permanent','unknown') or p_result is null then raise exception 'Invalid mail result';end if;
 update public.course_guest_resume_mail set state=case p_result when 'accepted' then 'sent' when 'unknown' then 'unknown' else 'failed' end,
 result=p_result,lease=null,next_at=now()+case attempts when 1 then interval '1 minute' when 2 then interval '5 minutes' else interval '15 minutes' end
 where id=p_id and lease=p_lease and state='sending';return found;
end;$$;

create function public.exchange_course_guest_resume(p_token_hash text,p_session_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare m public.course_guest_resume_mail%rowtype;
begin
 if p_token_hash !~ '^[a-f0-9]{64}$' or p_session_hash !~ '^[a-f0-9]{64}$' or p_token_hash is null or p_session_hash is null then return null;end if;
 select * into m from public.course_guest_resume_mail where token_hash=p_token_hash and expires_at>now() and used_at is null
 and state in('sending','sent','unknown') for update;
 if not found then return null;end if;
 update public.course_guest_resume_mail set used_at=now() where id=m.id;
 insert into public.course_guest_payment_sessions(secret_hash,draft_id,order_id,verified_email)
 values(p_session_hash,m.draft_id,m.order_id,true);
 return jsonb_build_object('kind',case when m.draft_id is null then 'order' else 'draft' end,
 'target',case when m.draft_id is null then (select public.course_order_summary(o) from public.course_orders o where o.id=m.order_id)
   else public.course_guest_draft_summary(m.draft_id) end,
 'code',(select code from public.course_invitations where id=m.invitation_id),
 'course',(select jsonb_build_object('course_id',c.id,'name',c.name,'inviter_name',i.inviter_name,
   'starts_at',c.starts_at,'ends_at',c.ends_at,'price_twd',c.price_twd,'payment_due_at',public.course_payment_deadline(c.starts_at))
  from public.course_invitations i join public.courses c on c.id=i.course_id where i.id=m.invitation_id));
end;$$;

-- Legacy email-only orders can also be recovered after proving mailbox access.
create or replace function public.get_course_guest_payer(p_order_id uuid,p_secret_hash text) returns uuid
language sql stable security definer set search_path='' as $$
 select o.payer_id from public.course_orders o where o.id=p_order_id and (
 exists(select 1 from public.course_guest_signups g where g.order_id=o.id and g.secret_hash=p_secret_hash)
 or exists(select 1 from public.course_guest_payment_sessions s where s.order_id=o.id and s.secret_hash=p_secret_hash
   and s.verified_email and s.expires_at>now()));
$$;

create function public.claim_course_guest_bank_check() returns jsonb
language plpgsql security definer set search_path='' as $$
declare d public.course_guest_payment_drafts%rowtype;a public.course_guest_payment_attempts%rowtype;token uuid;
begin
 select d0.* into d from public.course_guest_payment_drafts d0 where d0.status='pending'
 and (d0.bank_check_lease is null or d0.bank_check_at<now()-interval '1 minute')
 and (d0.last_bank_check_at is null or d0.last_bank_check_at<now()-interval '5 minutes')
 and exists(select 1 from public.course_guest_payment_attempts where draft_id=d0.id and state in('creating','pending') and created_at<now()-interval '1 minute')
 order by d0.last_bank_check_at nulls first,d0.created_at for update skip locked limit 1;
 if not found then return null;end if;
 select * into a from public.course_guest_payment_attempts where draft_id=d.id and state in('creating','pending') order by attempt_no desc limit 1;
 token:=gen_random_uuid();update public.course_guest_payment_drafts set bank_check_lease=token,bank_check_at=now() where id=d.id;
 return jsonb_build_object('id',d.id,'provider_order_no',a.provider_order_no,'lease',token,
 'payment_method',a.payment_method,'link_expires_at',a.link_expires_at,'attempt_state',a.state);
end;$$;
create function public.complete_course_guest_bank_check(p_id uuid,p_lease uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 update public.course_guest_payment_drafts set bank_check_lease=null,last_bank_check_at=now()
 where id=p_id and bank_check_lease=p_lease;return found;
end;$$;

create function public.get_admin_course_guest_payment_issues(p_course_id uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.has_backoffice_permission('courses.manage') then raise exception '課程管理權限不足' using errcode='42501';end if;
 return coalesce((select jsonb_agg(jsonb_build_object('id',x.id,'draft_id',x.draft_id,'course_id',d.course_id,'course_name',d.course_name,
  'name',d.participant_name,'email',d.email,'amount_twd',d.total_twd,'paid_at',d.paid_at,'reason',x.reason,
  'fulfillment_state',d.fulfillment_state,'attempts',d.fulfillment_attempts,'created_at',x.created_at,
  'provider_order_no',coalesce(nullif(x.provider_order_no,''),d.confirmed_provider_no)) order by x.created_at desc)
 from public.course_guest_payment_issues x join public.course_guest_payment_drafts d on d.id=x.draft_id
 where x.resolved_at is null and d.paid_at is not null and (p_course_id is null or d.course_id=p_course_id)), '[]'::jsonb);
end;$$;

create function public.claim_course_guest_admin_alert() returns jsonb
language plpgsql security definer set search_path='' as $$
declare x public.course_guest_payment_issues%rowtype;token uuid;
begin
 update public.course_guest_payment_issues set alert_state='pending',alert_lease=null where alert_state='sending'
 and alert_at<now()-interval '1 minute' and alert_attempts<5;
 select * into x from public.course_guest_payment_issues where resolved_at is null and alert_state in('pending','failed')
 and alert_next_at<=now() and alert_attempts<5 and created_at>now()-interval '23 hours'
 order by created_at for update skip locked limit 1;
 if not found then return null;end if;
 token:=gen_random_uuid();update public.course_guest_payment_issues set alert_state='sending',alert_lease=token,
 alert_at=now(),alert_attempts=alert_attempts+1 where id=x.id;
 return (select jsonb_build_object('id',x.id,'lease',token,'draft_id',d.id,'course_name',d.course_name,'amount_twd',d.total_twd,'reason',x.reason)
 from public.course_guest_payment_drafts d where d.id=x.draft_id and d.paid_at is not null);
end;$$;
create function public.complete_course_guest_admin_alert(p_id uuid,p_lease uuid,p_result text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if p_result not in('accepted','retry','permanent') or p_result is null then raise exception 'Invalid alert result';end if;
 update public.course_guest_payment_issues set alert_state=case when p_result='accepted' then 'sent' else 'failed' end,
 alert_attempts=case when p_result='permanent' then 5 else alert_attempts end,alert_lease=null,
 alert_next_at=now()+case alert_attempts when 1 then interval '1 minute' when 2 then interval '5 minutes' else interval '15 minutes' end
 where id=p_id and alert_lease=p_lease and alert_state='sending';return found;
end;$$;

create function public.retry_course_guest_fulfillment(p_id uuid) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.has_backoffice_permission('courses.manage') then raise exception '課程管理權限不足' using errcode='42501';end if;
 update public.course_guest_payment_drafts set fulfillment_retry_history=fulfillment_retry_history||jsonb_build_array(jsonb_build_object(
   'at',now(),'by',auth.uid(),'previous_attempts',fulfillment_attempts,'previous_result',fulfillment_result)),
 fulfillment_state='pending',fulfillment_attempts=0,fulfillment_next_at=now(),fulfillment_result='operator_retry'
 where id=p_id and status='paid' and fulfillment_state='failed';return found;
end;$$;

create function public.resolve_course_guest_payment_issue(p_id uuid,p_resolution text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if auth.uid() is null or not public.has_backoffice_permission('courses.manage') then raise exception '課程管理權限不足' using errcode='42501';end if;
 if length(btrim(coalesce(p_resolution,''))) not between 1 and 500 then raise exception '請填寫人工確認結果';end if;
 update public.course_guest_payment_issues set resolved_at=now(),resolved_by=auth.uid(),resolution=btrim(p_resolution)
 where id=p_id and resolved_at is null;return found;
end;$$;

-- Only confirmed-unpaid, closed-course drafts can lose contact details. Never remove payment references or paid/unknown cases.
create function public.cleanup_course_guest_payment_drafts() returns integer
language plpgsql security definer set search_path='' as $$
declare affected integer;
begin
 delete from public.course_guest_payment_sessions where expires_at<now()-interval '7 days';
 delete from public.course_guest_resume_mail where expires_at<now()-interval '7 days';
 update public.course_guest_payment_drafts d set email=null,participant_name='已清理的未付款申請',status='closed',updated_at=now()
 where d.status='pending' and d.created_at<now()-interval '30 days'
 and exists(select 1 from public.courses c where c.id=d.course_id and c.ends_at<now())
 and not exists(select 1 from public.course_guest_payment_attempts a where a.draft_id=d.id and a.state<>'expired');
 get diagnostics affected=row_count;return affected;
end;$$;

-- Restrict every new implementation helper to trusted server calls; admin RPCs have their own permission checks.
do $permissions$
declare f record;
begin
 for f in select p.oid::regprocedure as signature from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'
 and p.proname in ('course_guest_draft_summary','queue_course_guest_resume','prepare_course_guest_payment','request_course_guest_resume',
 'get_course_guest_draft','claim_course_guest_payment','create_course_guest_payment_attempt','store_course_guest_payment_link',
 'get_course_guest_payment_target','close_course_guest_payment_attempt','confirm_course_guest_payment','claim_course_guest_fulfillment',
 'fail_course_guest_fulfillment','complete_course_guest_fulfillment','claim_course_guest_resume_mail','store_course_guest_resume_token',
 'complete_course_guest_resume_mail','exchange_course_guest_resume','claim_course_guest_bank_check','complete_course_guest_bank_check',
 'cleanup_course_guest_payment_drafts','claim_course_guest_admin_alert','complete_course_guest_admin_alert') loop
  execute format('revoke all on function %s from public,anon,authenticated',f.signature);
  execute format('grant execute on function %s to service_role',f.signature);
 end loop;
end;$permissions$;
revoke all on function public.get_admin_course_guest_payment_issues(uuid),public.retry_course_guest_fulfillment(uuid),
 public.resolve_course_guest_payment_issue(uuid,text) from public,anon;
grant execute on function public.get_admin_course_guest_payment_issues(uuid),public.retry_course_guest_fulfillment(uuid),
 public.resolve_course_guest_payment_issue(uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;
