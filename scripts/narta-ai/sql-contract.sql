begin;
insert into rr_ai_private.control(owner_id,token_hash) values('00000000-0000-4000-8000-000000000001',extensions.digest(repeat('a',64),'sha256'));
do $$begin
  if rr_ai_private.cycle_start('2027-01-08',9)<>'2026-12-09' or rr_ai_private.cycle_start('2027-01-09',9)<>'2027-01-09' then raise exception 'Wrong credit cycle';end if;
  if has_table_privilege('anon','rr_ai_private.control','select') or has_table_privilege('authenticated','rr_ai_private.reservations','select') then raise exception 'Private table exposed';end if;
  if has_function_privilege('anon','public.rr_company_ai_control_set(boolean,integer)','execute') then raise exception 'Anonymous switch';end if;
end $$;
set local role anon;
do $$begin
  if public.rr_ai_budget_reserve(repeat('a',64),'00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000001','reader_classify',1) then raise exception 'Disabled switch allowed a call';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$begin
  if not public.rr_company_ai_control_set(true,100) then raise exception 'Owner enable failed';end if;
  if public.rr_company_ai_control_status()->>'rateLayouts'<>'1' then raise exception 'Learning data not isolated';end if;
end $$;
reset role;
set local role anon;
do $$declare tok text:=repeat('a',64); a uuid:='00000000-0000-4000-8000-000000000010'; b uuid:='00000000-0000-4000-8000-000000000011'; c uuid:='00000000-0000-4000-8000-000000000012'; driver uuid:='00000000-0000-4000-8000-000000000002'; stranger uuid:='00000000-0000-4000-8000-000000000003';
begin
  if public.rr_ai_budget_reserve(repeat('b',64),a,driver,'reader_read',2) then raise exception 'Wrong server token accepted';end if;
  if public.rr_ai_budget_reserve(tok,a,stranger,'reader_read',2) then raise exception 'Cross-company actor accepted';end if;
  if not public.rr_ai_budget_reserve(tok,a,driver,'reader_read',2) then raise exception 'Two-pass reserve failed';end if;
  if public.rr_ai_budget_reserve(tok,a,driver,'reader_read',2) then raise exception 'Replay accepted';end if;
  if public.rr_ai_budget_reserve(tok,b,driver,'reader_classify',1) then raise exception 'Budget exceeded';end if;
  if public.rr_ai_budget_settle(tok,a,0,0) then raise exception 'Unknown usage refunded';end if;
  if not public.rr_ai_budget_settle(tok,a,2000,200) then raise exception 'Settlement failed';end if;
  if public.rr_ai_budget_settle(tok,a,2000,200) then raise exception 'Settlement replay accepted';end if;
  if not public.rr_ai_budget_reserve(tok,b,driver,'reader_classify',1) then raise exception 'Released capacity not usable';end if;
  if not public.rr_ai_budget_reserve(tok,c,driver,'reader_extract',1) then raise exception 'Second hold failed';end if;
  if public.rr_ai_budget_reserve(tok,'00000000-0000-4000-8000-000000000013',driver,'reader_extract',1) then raise exception 'Unknown holds did not count';end if;
end $$;
reset role;
set local role authenticated;
do $$declare s jsonb:=public.rr_company_ai_control_status();begin
  if s->>'heldMicros'<>'800000' or s->>'calls'<>'4' or s->>'estimatedUsedMicros'<>'2640' then raise exception 'Wrong control totals %',s;end if;
  if not public.rr_company_ai_control_set(false,100) then raise exception 'Kill switch failed';end if;
end $$;
reset role;
-- Scheduled worker is scoped to the configured owner after ticket consumption.
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select public.rr_company_ai_control_set(true,5000);
reset role;
set local role anon;
do $$begin
  if public.rr_ai_budget_reserve(repeat('a',64),'00000000-0000-4000-8000-000000000020',null,'reader_classify',1) then raise exception 'Actorless reader permitted';end if;
  if not public.rr_ai_budget_reserve(repeat('a',64),'00000000-0000-4000-8000-000000000020',null,'broker_watch',1) then raise exception 'Scheduled broker reserve denied';end if;
  if public.rr_ai_budget_reserve(repeat('a',64),'00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000002','broker_watch',1) then raise exception 'Driver treated as scheduled owner';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
set local role authenticated;
do $$begin
  if public.rr_company_ai_control_set(true,10000) then raise exception 'Other office changed settings';end if;
  if public.rr_company_ai_control_status()->>'provisioned'<>'false' then raise exception 'Other office learned config';end if;
end $$;
reset role;
rollback;
