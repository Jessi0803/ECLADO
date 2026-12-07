-- After supabase-course-activation-password.sql. TEST first.
begin;
alter table public.course_guest_signups add column if not exists activation_retryable boolean not null default false;
alter table public.course_guest_signups add column if not exists activation_next_at timestamptz;
alter table public.course_guest_signups add column if not exists activation_retry_history jsonb not null default '[]'::jsonb;
create index if not exists course_activation_due on public.course_guest_signups(activation_next_at,created_at) where activation_state in('pending','failed');
create or replace function public.claim_course_activation() returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.course_guest_signups%rowtype;token uuid;
begin
 update public.course_guest_signups set activation_state='unknown',activation_result='lease_expired',activation_retryable=false,activation_next_at=null
 where activation_state='sending' and activation_at<now()-interval '5 minutes';
 update public.course_guest_signups waiting_g set activation_state='pending' from public.course_orders o
 where o.id=waiting_g.order_id and o.status='paid' and waiting_g.activation_state='waiting';
 select g0.* into g from public.course_guest_signups g0 join public.course_orders o on o.id=g0.order_id
 where o.status='paid' and g0.activation_attempts<5 and
 (g0.activation_state='pending' or (g0.activation_state='failed' and g0.activation_retryable and g0.activation_next_at<=now()))
 order by coalesce(g0.activation_next_at,g0.created_at),g0.order_id for update of g0 skip locked limit 1;
 if not found then return null;end if;
 token:=gen_random_uuid();
 update public.course_guest_signups set activation_state='sending',activation_lease=token,activation_at=now(),activation_attempts=activation_attempts+1,
 activation_retryable=false,activation_next_at=null where order_id=g.order_id;
 return (select jsonb_build_object('order_id',o.id,'course_id',o.course_id,'course_name',o.course_name,'email',u.email,'lease',token,
 'existing_member',(coalesce(u.raw_app_meta_data->>'course_invitation_signup','')<>'true' or coalesce(u.encrypted_password,'')<>''
 or exists(select 1 from public.profiles p where p.id=u.id and p.line_user_id is not null)))
 from public.course_orders o join auth.users u on u.id=o.payer_id where o.id=g.order_id and o.status='paid');
end;$$;
create or replace function public.complete_course_activation_attempt(p_order_id uuid,p_lease uuid,p_result text,p_retryable boolean default false,p_reason text default null)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if p_result not in('sent','failed','unknown') or p_retryable is null or (p_retryable and p_result<>'failed')
 or (p_reason is not null and p_reason not in('accepted','rate_limited','rejected','configuration','network_unconfirmed','provider_unconfirmed')) then
 raise exception 'Invalid activation result';end if;
 update public.course_guest_signups set activation_state=p_result,activation_result=coalesce(p_reason,p_result),activation_lease=null,
 activation_retryable=p_retryable and activation_attempts<5,
 activation_next_at=case when p_retryable and activation_attempts<5 then now()+case activation_attempts
 when 1 then interval '1 minute' when 2 then interval '5 minutes' when 3 then interval '15 minutes' else interval '1 hour' end else null end
 where order_id=p_order_id and activation_state='sending' and activation_lease=p_lease;
 return found;
end;$$;
revoke all on function public.claim_course_activation(),public.complete_course_activation_attempt(uuid,uuid,text,boolean,text) from public,anon,authenticated;
grant execute on function public.claim_course_activation(),public.complete_course_activation_attempt(uuid,uuid,text,boolean,text) to service_role;
-- Explicit operator review only; sent/unknown/sending jobs must not be reset.
create or replace function public.requeue_failed_course_activation(p_order_id uuid,p_reason text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
 if p_reason is null or p_reason not in('configuration_fixed','recipient_corrected','retry_limit_reviewed') then raise exception 'Review reason required';end if;
 update public.course_guest_signups g set activation_retry_history=g.activation_retry_history||jsonb_build_array(jsonb_build_object(
 'at',now(),'reason',p_reason,'previous_attempts',g.activation_attempts,'previous_result',g.activation_result)),
 activation_state='pending',activation_attempts=0,activation_retryable=false,activation_next_at=null,activation_lease=null
 where g.order_id=p_order_id and g.activation_state='failed' and not g.activation_retryable
 and exists(select 1 from public.course_orders o where o.id=g.order_id and o.status='paid');
 return found;
end;$$;
revoke all on function public.requeue_failed_course_activation(uuid,text) from public,anon,authenticated;
grant execute on function public.requeue_failed_course_activation(uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
