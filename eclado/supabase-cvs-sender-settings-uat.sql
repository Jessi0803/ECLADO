-- TEST only. The two ECPay CVS carriers share one sender default.
begin;
set local lock_timeout='5s';

create table if not exists public.cvs_sender_defaults_test (
  singleton boolean primary key default true check(singleton),
  sender_name text not null,
  sender_phone text not null,
  version integer not null default 1,
  updated_by uuid,
  updated_at timestamptz not null default now()
);
alter table public.cvs_sender_defaults_test enable row level security;
revoke all on public.cvs_sender_defaults_test from public,anon,authenticated,service_role;

insert into public.cvs_sender_defaults_test(sender_name,sender_phone) values ('昭澄','0900000000')
on conflict (singleton) do nothing;

create or replace function public.cvs_sender_settings_test(
  p_name text default null,p_phone text default null,p_version integer default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  s public.cvs_sender_defaults_test%rowtype;
  sender_name_trimmed text := btrim(p_name);
  sender_phone_trimmed text := btrim(p_phone);
begin
  if auth.uid() is null or not public.is_eclado_admin()
    or not public.has_backoffice_permission('member_pricing.manage') or not public.has_backoffice_permission('orders.write') then
    raise exception '沒有超商物流設定權限' using errcode='42501';
  end if;
  if p_name is null and p_phone is null and p_version is null then
    select * into s from public.cvs_sender_defaults_test where singleton;
  else
    if sender_name_trimmed is null or sender_name_trimmed !~ '^[A-Za-z㐀-鿿𠀀-𲎯]+( [A-Za-z㐀-鿿𠀀-𲎯]+)*$'
      or char_length(sender_name_trimmed) + char_length(regexp_replace(sender_name_trimmed,'[A-Za-z ]','','g')) not between 4 and 10 then
      raise exception '寄件人姓名請填寫 2–5 個中文字或 4–10 個英文字，不含數字及特殊符號。' using errcode='22023';
    end if;
    if coalesce(sender_phone_trimmed,'') !~ '^09[0-9]{8}$' then
      raise exception '寄件人手機請填寫 09 開頭的 10 碼數字。' using errcode='22023';
    end if;
    update public.cvs_sender_defaults_test set sender_name=sender_name_trimmed,sender_phone=sender_phone_trimmed,
      version=version+1,updated_by=auth.uid(),updated_at=now()
      where singleton and version=p_version returning * into s;
    if not found then
      raise exception '寄件人設定已更新，請重新載入頁面再儲存。' using errcode='40001';
    end if;
  end if;
  if not found then raise exception '尚未設定預設寄件人。' using errcode='22023'; end if;
  return jsonb_build_object('name',s.sender_name,'phone',s.sender_phone,'version',s.version);
end $$;
revoke all on function public.cvs_sender_settings_test(text,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.cvs_sender_settings_test(text,text,integer) to authenticated;

alter table public.cvs_ecpay_label_test add column if not exists sender_name text,
  add column if not exists sender_phone text;

create or replace function public.cvs_reserve_ecpay_shipment_with_sender_test(p_actor uuid,p_order_id text,p_box integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  reservation jsonb;
  sender public.cvs_sender_defaults_test%rowtype;
begin
  reservation := public.cvs_ecpay_shipment(p_actor,p_order_id,'reserve',p_box,null);
  if reservation->>'fresh' <> 'true' then return reservation; end if;
  select * into sender from public.cvs_sender_defaults_test where singleton;
  if not found then raise exception '請先在系統設定儲存超商預設寄件人。' using errcode='22023'; end if;
  update public.cvs_ecpay_label_test set sender_name=sender.sender_name,sender_phone=sender.sender_phone
    where order_id=p_order_id and box=p_box;
  return reservation || jsonb_build_object('senderName',sender.sender_name,'senderPhone',sender.sender_phone);
end $$;
revoke all on function public.cvs_reserve_ecpay_shipment_with_sender_test(uuid,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.cvs_reserve_ecpay_shipment_with_sender_test(uuid,text,integer) to service_role;

notify pgrst,'reload schema';
commit;
