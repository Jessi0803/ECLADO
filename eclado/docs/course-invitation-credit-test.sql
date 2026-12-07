-- TEST only: all changes are rolled back, no mail or bank calls.
begin;
set local statement_timeout='20s';
create temp table credit_acceptance(check_name text, result text);
do $$
declare
 oid uuid:='cf7af899-c005-4705-a99a-28152a930c01';
 cid uuid; student uuid; inviter uuid; rid uuid; expected_credit integer;
 before_balance bigint; after_balance bigint; final_balance bigint;
 first_run jsonb; second_run jsonb; third_run jsonb; n integer;
begin
 select o.course_id,o.payer_id,i.inviter_id,r.id,o.unit_price_twd into strict cid,student,inviter,rid,expected_credit
 from public.course_orders o join public.course_invitations i on i.id=o.invitation_id
 join public.course_registrations r on r.order_id=o.id and r.member_id=o.payer_id
 where o.id=oid and o.status='paid' and o.paid_at is not null and r.kind='invited_self' and r.status='active';
 if student=inviter or expected_credit<>1200 then raise exception 'Unexpected TEST order';end if;
 if (select ends_at from public.courses where id=cid)<=now() then raise exception 'TEST course already ended';end if;
 if exists(select 1 from public.shopping_credit_ledger where metadata->>'course_registration_id'=rid::text) then raise exception 'TEST registration already granted';end if;
 select coalesce((select available_balance from public.shopping_credit_accounts where user_id=student),0) into before_balance;
 perform public.grant_finished_course_shopping_credit();
 if exists(select 1 from public.shopping_credit_ledger where metadata->>'course_registration_id'=rid::text) then raise exception 'Credit granted before class end';end if;
 insert into credit_acceptance values('Before course ends','PASS: no grant for this registration');
 select coalesce((select available_balance from public.shopping_credit_accounts where user_id=student),0) into before_balance;
 -- Make this course the earliest eligible course, only inside this rollback transaction.
 update public.courses set publish_at=null,registration_opens_at=null,starts_at='2000-01-01 01:00:00+00',ends_at='2000-01-01 03:00:00+00' where id=cid;
 first_run:=public.grant_finished_course_shopping_credit();
 select available_balance into after_balance from public.shopping_credit_accounts where user_id=student;
 if after_balance-before_balance<>expected_credit then raise exception 'Wrong student balance delta: %',after_balance-before_balance;end if;
 select count(*) into n from public.shopping_credit_ledger where metadata->>'course_registration_id'=rid::text and user_id=student and event_type='grant' and amount=1200;
 if n<>1 then raise exception 'Student grant not exactly once';end if;
 if exists(select 1 from public.shopping_credit_ledger where metadata->>'course_registration_id'=rid::text and user_id<>student) then raise exception 'Credit assigned to someone else';end if;
 insert into credit_acceptance values('After course ends','PASS: student +1200; inviter +0; one ledger entry');
 second_run:=public.grant_finished_course_shopping_credit();
 third_run:=public.grant_finished_course_shopping_credit();
 select available_balance into final_balance from public.shopping_credit_accounts where user_id=student;
 if final_balance<>after_balance then raise exception 'Balance changed on repeat: %',final_balance-after_balance;end if;
 select count(*) into n from public.shopping_credit_ledger where metadata->>'course_registration_id'=rid::text;
 if n<>1 then raise exception 'Duplicate ledger entries';end if;
 if exists(select 1 from public.pending_course_shopping_credit where registration_id=rid) then raise exception 'Still queued after grant';end if;
 insert into credit_acceptance values('Repeat grant twice','PASS: student +0; still exactly one ledger entry');
 insert into credit_acceptance values('Actual function responses',jsonb_build_object('first',first_run,'second',second_run,'third',third_run)::text);
end;$$;
select * from credit_acceptance;
rollback;