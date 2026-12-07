begin;
do $$
declare o jsonb; cid uuid:='4bb58890-bb9b-4352-acb6-130efbe51c63';
begin
 perform set_config('request.jwt.claim.sub','33b21413-26b0-40c5-889e-d6bb6f2edd6f',true);
 o:=public.create_course_registration(cid,gen_random_uuid(),false,'[{"full_name":"王小美"},{"full_name":"Alex Chen"},{"family_name":"陳","given_name":"同學"}]'::jsonb,1200);
 if (select count(*) from public.course_registrations where order_id=(o->>'id')::uuid and participant_name in('王小美','Alex Chen','陳同學'))<>3 then raise exception 'Name preservation failed';end if;
 begin
  perform public.create_course_registration(cid,gen_random_uuid(),false,'[{"full_name":"   "}]'::jsonb,1200);
  raise exception 'Blank name accepted';
 exception when invalid_parameter_value then null;end;
end;$$;
select 'PASS: Chinese and spaced English names preserved; legacy names compatible; blank rejected' as result;
rollback;