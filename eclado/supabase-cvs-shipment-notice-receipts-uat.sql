-- TEST only. Preserve provider acceptance references without storing recipients in completed jobs.
begin;
set local lock_timeout='5s';

alter table public.cvs_shipment_notices_test add column if not exists provider_request_id text;

create or replace function public.cvs_finish_shipment_notice_with_receipt_test(
  p_key uuid,p_lease uuid,p_result text,p_provider_id text
) returns boolean language plpgsql security definer set search_path='' as $$
begin
  if not public.cvs_finish_shipment_notice_test(p_key,p_lease,p_result) then return false; end if;
  if p_result='accepted' and p_provider_id ~ '^[a-zA-Z0-9_-]{1,120}$' then
    update public.cvs_shipment_notices_test set provider_request_id=p_provider_id where message_key=p_key;
  end if;
  return true;
end $$;
revoke all on function public.cvs_finish_shipment_notice_with_receipt_test(uuid,uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.cvs_finish_shipment_notice_with_receipt_test(uuid,uuid,text,text) to service_role;

notify pgrst,'reload schema';
commit;
