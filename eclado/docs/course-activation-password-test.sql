-- TEST only. Run before setting the disposable demo account's password; all writes roll back.
begin;
do $$
declare fixture public.course_orders%rowtype;job jsonb;
begin
 select * into fixture from public.course_orders where payer_name='TEST 新會員密碼啟用' and status='paid' order by created_at desc limit 1;
 if fixture.id is null then raise exception 'Paid TEST activation fixture required';end if;
 if not exists(select 1 from auth.users where id=fixture.payer_id and coalesce(encrypted_password,'')='' and raw_app_meta_data->>'course_invitation_signup'='true') then raise exception 'Disposable passwordless fixture required';end if;
 update public.course_guest_signups set activation_state='waiting' where activation_state='pending';
 update public.course_guest_signups set activation_state='pending' where order_id=fixture.id;
 job:=public.claim_course_activation();
 if job->>'order_id'<>fixture.id::text or (job->>'existing_member')::boolean is distinct from false then raise exception 'New guest must set first password';end if;
 -- Email verification without password completion must not bypass the setup step.
 update auth.users set email_confirmed_at=now() where id=fixture.payer_id;
 update public.course_guest_signups set activation_state='pending' where order_id=fixture.id;
 job:=public.claim_course_activation();
 if (job->>'existing_member')::boolean is distinct from false then raise exception 'Interrupted setup bypassed';end if;
 -- Older members without the server marker must keep their existing login flow.
 update auth.users set raw_app_meta_data=raw_app_meta_data-'course_invitation_signup' where id=fixture.payer_id;
 update public.course_guest_signups set activation_state='pending' where order_id=fixture.id;
 job:=public.claim_course_activation();
 if (job->>'existing_member')::boolean is distinct from true then raise exception 'Existing member was forced to set password';end if;
 -- A LINE binding always preserves LINE login, even on a course-created account.
 update auth.users set raw_app_meta_data=raw_app_meta_data||'{"course_invitation_signup":true}'::jsonb where id=fixture.payer_id;
 update public.profiles set line_user_id='U_TEST_ACTIVATION_ROLLBACK_ONLY' where id=fixture.payer_id;
 update public.course_guest_signups set activation_state='pending' where order_id=fixture.id;
 job:=public.claim_course_activation();
 if (job->>'existing_member')::boolean is distinct from true then raise exception 'LINE login was forced to set password';end if;
 if has_function_privilege('anon','public.claim_course_activation()','EXECUTE') or has_function_privilege('authenticated','public.claim_course_activation()','EXECUTE') then raise exception 'Activation job exposed to browser';end if;
end;$$;
select 'PASS: new guest and interrupted setup require password; existing and LINE keep flow; server-only permissions preserved' as result;
rollback;
