-- TEST ONLY. All fixtures, orders, jobs and credits roll back; no emails or bank calls.
begin;
create temp table invitation_acceptance(result text);
do $$
declare teacher uuid;staff uuid;student uuid;admin_id uuid;candidate record;cid uuid:=gen_random_uuid();cid2 uuid:=gen_random_uuid();
 i jsonb;i2 jsonb;o jsonb;j jsonb;a jsonb;before_bindings bigint;before_name text;before_role text;
begin
 select id into teacher from public.profiles where role='instructor' limit 1;
 select id into student from public.profiles where role='consumer' limit 1;
 if student is null then select id into student from public.profiles where role='pro' limit 1;end if;
 select id into staff from public.profiles where id not in(teacher,student) and role='pro' limit 1;
 if teacher is null or student is null or staff is null then raise exception 'TEST fixtures missing';end if;
 update public.profiles set role='staff' where id=staff;
 insert into public.courses(id,name,description,image_path,starts_at,ends_at,price_twd,published)
 select id,'TEST｜邀請報名驗收（回滾）','TEST',id::text||'.webp',now()+interval '3 days',now()+interval '3 days 2 hours',1200,true from unnest(array[cid,cid2]) id;
 perform set_config('request.jwt.claim.sub',teacher::text,true);
 i:=public.get_or_create_course_invitation(cid);
 if public.get_or_create_course_invitation(cid)->>'code'<>i->>'code' then raise exception 'Link is not reusable';end if;
 if public.get_course_invitation(i->>'code')->>'course_id'<>cid::text then raise exception 'Public invitation lookup';end if;
 perform set_config('request.jwt.claim.sub',staff::text,true);i2:=public.get_or_create_course_invitation(cid);
 if i2->>'code'=i->>'code' then raise exception 'Different inviters share attribution';end if;
 perform set_config('request.jwt.claim.sub',student::text,true);
 begin perform public.get_or_create_course_invitation(cid);raise exception 'Unqualified member generated code';exception when insufficient_privilege then null;end;
 select count(*) into before_bindings from public.instructor_student_bindings;
 select name,role into before_name,before_role from public.profiles where id=student;
 o:=public.create_invited_course_registration(i->>'code',student,'測試上課姓名',gen_random_uuid(),repeat('a',64));
 if o->>'total_twd'<>'1200' or o->>'status'<>'pending' then raise exception 'Wrong server price/status';end if;
 if (select count(*) from public.instructor_student_bindings)<>before_bindings or (select name from public.profiles where id=student) is distinct from before_name or (select role from public.profiles where id=student)<>before_role then raise exception 'Existing member altered';end if;
 if public.get_course_guest_payer((o->>'id')::uuid,repeat('b',64)) is not null then raise exception 'Guest token bypass';end if;
 if public.get_course_guest_payer((o->>'id')::uuid,repeat('a',64))<>student then raise exception 'Guest token scope';end if;
 if public.claim_course_activation() is not null then raise exception 'Activation before payment';end if;
 begin perform public.create_invited_course_registration(i2->>'code',student,'測試',gen_random_uuid(),repeat('c',64));raise exception 'Duplicate allowed';exception when unique_violation then null;end;
 insert into invitation_acceptance values('Teacher/staff reusable, attributed links; existing member/profile/binding unchanged; guest token scoped; duplicate and early activation blocked');
 a:=public.claim_course_payment((o->>'id')::uuid,student,true,'card');
 perform public.store_course_payment_link(a->>'provider_order_no','https://sandbox.example.test/pay','invite-test-txn',null);
 perform public.confirm_course_payment(a->>'provider_order_no',120000,'invite-test-txn');
 j:=public.claim_course_activation();
 if j->>'order_id'<>o->>'id' then raise exception 'Paid activation not queued';end if;
 if not public.complete_course_activation((o->>'id')::uuid,(j->>'lease')::uuid,'sent') then raise exception 'Completion failed';end if;
 perform public.confirm_course_payment(a->>'provider_order_no',120000,'invite-test-txn');
 if public.claim_course_activation() is not null then raise exception 'Duplicate activation';end if;
 if not exists(select 1 from public.pending_course_shopping_credit where order_id=(o->>'id')::uuid and payer_id=student and credit_amount=1200 and reason_code='course_pro_grant') then raise exception 'Credit not assigned to student';end if;
 update public.course_invitations set enabled=false where code=i->>'code';
 if public.get_course_invitation(i->>'code') is not null then raise exception 'Disabled link still valid';end if;
 if (select status from public.course_orders where id=(o->>'id')::uuid)<>'paid' then raise exception 'Disabling link affected enrollment';end if;
 insert into invitation_acceptance values('Bank confirmation queues one activation; callback replay does not resend; credit goes to student; disabling link preserves paid enrollment');
 if has_function_privilege('anon','public.create_invited_course_registration(text,uuid,text,uuid,text)','EXECUTE')
 or has_function_privilege('authenticated','public.find_course_invitee(text)','EXECUTE')
 or has_function_privilege('authenticated','public.get_course_guest_payer(uuid,text)','EXECUTE') then raise exception 'Private server RPC exposed';end if;
 insert into invitation_acceptance values('Anonymous/authenticated clients cannot create trusted orders, enumerate email identity or inspect guest capabilities');
end;$$;
select * from invitation_acceptance;
rollback;
