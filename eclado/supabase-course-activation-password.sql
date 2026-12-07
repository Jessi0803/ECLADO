-- After supabase-course-invitations.sql. TEST first.
-- Only server-created course accounts without a password or LINE binding enter first-password setup.
-- Keep that state even if a prior activation verified email but password setup was abandoned.
begin;
create or replace function public.claim_course_activation() returns jsonb language plpgsql security definer set search_path='' as $$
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
revoke all on function public.claim_course_activation() from public,anon,authenticated;
grant execute on function public.claim_course_activation() to service_role;
notify pgrst,'reload schema';
commit;

-- Server-authoritative first-password state, including already verified but unfinished setup.
create or replace function public.get_my_course_password_setup() returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select u.raw_app_meta_data->>'course_invitation_signup'='true'
   and coalesce(u.encrypted_password,'')=''
   and not exists(select 1 from public.profiles p where p.id=u.id and p.line_user_id is not null)
 from auth.users u where u.id=auth.uid()),false);
$$;
revoke all on function public.get_my_course_password_setup() from public,anon;
grant execute on function public.get_my_course_password_setup() to authenticated;
notify pgrst,'reload schema';
