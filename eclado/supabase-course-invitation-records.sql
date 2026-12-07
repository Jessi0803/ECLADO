-- Apply after supabase-course-invitations.sql. TEST first.
begin;
create or replace function public.get_my_course_invitation_records(p_course_id uuid,p_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare actor uuid:=auth.uid(); result jsonb; total_count bigint;
begin
 if actor is null or not exists(select 1 from public.profiles where id=actor and role in('instructor','staff')) then
  raise exception '僅師資與內部人員可查看自己的邀請報名紀錄' using errcode='42501';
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
revoke all on function public.get_my_course_invitation_records(uuid,integer) from public,anon,authenticated;
grant execute on function public.get_my_course_invitation_records(uuid,integer) to authenticated;
commit;
