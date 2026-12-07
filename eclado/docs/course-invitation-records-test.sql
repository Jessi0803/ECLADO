begin;
do $$
declare cid uuid:='4bb58890-bb9b-4352-acb6-130efbe51c63'; teacher uuid:='33b21413-26b0-40c5-889e-d6bb6f2edd6f'; staff uuid:='0521fbb8-ed66-47aa-a847-a47c3baebe1c'; member uuid; invitation text; d jsonb; teacher_total integer; o jsonb; item jsonb;
begin
 perform set_config('request.jwt.claim.sub',teacher::text,true);
 d:=public.get_my_course_invitation_records(cid,0); teacher_total:=(d->>'total')::integer;
 if teacher_total<>1 or d->'rows'->0->>'payment_status'<>'paid' then raise exception 'Original paid student missing';end if;
 for item in select value from jsonb_array_elements(d->'rows') loop
  if (select count(*) from jsonb_object_keys(item))<>3 or not(item ?& array['name','registered_at','payment_status']) then raise exception 'Unexpected private fields';end if;
 end loop;
 perform set_config('request.jwt.claim.sub',staff::text,true);
 d:=public.get_my_course_invitation_records(cid,0);
 if (d->>'total')::integer<>0 then raise exception 'Staff can read teacher registrations';end if;
 invitation:=public.get_or_create_course_invitation(cid)->>'code';
 member:=(public.find_course_invitee('student.stage@eclado.test')->>'id')::uuid;
 o:=public.create_invited_course_registration(invitation,member,'TEST 內部邀請學生',gen_random_uuid(),null);
 d:=public.get_my_course_invitation_records(cid,0);
 if (d->>'total')::integer<>1 or d->'rows'->0->>'name'<>'TEST 內部邀請學生' or d->'rows'->0->>'payment_status'<>'pending' then raise exception 'Staff own record missing';end if;
 d:=public.get_my_course_invitation_records(cid,50);
 if jsonb_array_length(d->'rows')<>0 or (d->>'total')::integer<>1 then raise exception 'Pagination failed';end if;
 perform set_config('request.jwt.claim.sub',teacher::text,true);
 d:=public.get_my_course_invitation_records(cid,0);
 if (d->>'total')::integer<>teacher_total or exists(select 1 from jsonb_array_elements(d->'rows') a where a->>'name'='TEST 內部邀請學生') then raise exception 'Teacher can read staff registrations';end if;
 perform set_config('request.jwt.claim.sub',member::text,true);
 begin perform public.get_my_course_invitation_records(cid,0);raise exception 'Unqualified member read records';exception when insufficient_privilege then null;end;
 perform set_config('request.jwt.claim.sub','',true);
 begin perform public.get_my_course_invitation_records(cid,0);raise exception 'Anonymous read records';exception when insufficient_privilege then null;end;
 if has_function_privilege('anon','public.get_my_course_invitation_records(uuid,integer)','EXECUTE') then raise exception 'Anonymous privilege exposed';end if;
end;$$;
select 'PASS: teacher/staff see only own source; paid/pending correct; only name/time/status returned; pagination and role restrictions verified' as result;
rollback;