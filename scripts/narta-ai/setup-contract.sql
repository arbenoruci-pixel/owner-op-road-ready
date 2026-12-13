-- Disposable test database only: prove owner-only and no mutations.
begin;
insert into rr_ai_private.control(owner_id,token_hash) values('00000000-0000-4000-8000-000000000001',extensions.digest(repeat('a',64),'sha256'));
do $$begin
  if has_function_privilege('anon','public.rr_company_ai_setup_check(text)','execute') or
     has_function_privilege('service_role','public.rr_company_ai_setup_check(text)','execute') then raise exception 'Unexpected setup permission';end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$begin
  if not public.rr_company_ai_setup_check(repeat('a',64)) then raise exception 'Valid paused setup refused';end if;
  if public.rr_company_ai_setup_check(repeat('b',64)) or public.rr_company_ai_setup_check(null) then raise exception 'Invalid token accepted';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$begin
  if public.rr_company_ai_setup_check(repeat('a',64)) then raise exception 'Driver verified office setup';end if;
end $$;
reset role;
do $$begin
  if (select enabled from rr_ai_private.control) or exists(select from rr_ai_private.reservations) then raise exception 'Setup verification mutated control or reserved funds';end if;
end $$;
rollback;
