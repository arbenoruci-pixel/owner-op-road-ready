-- Disposable database only: one-time consent, verified source, deduplication,
-- assigned-driver isolation, and explicit mail submission outcomes.
begin;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
insert into auth.users(id,email,email_confirmed_at) values('00000000-0000-4000-8000-000000000003','driver@example.invalid',now());
update public.rr_lease_operators set driver_user_id='00000000-0000-4000-8000-000000000003' where id='00000000-0000-4000-8000-000000000020';
update public.rr_lease_loads set steps='[{"kind":"pickup","title":"Pickup"},{"kind":"delivery","title":"Delivery"}]' where load_number='123456';
set local role authenticated;
select public.rr_company_broker_watch_enable(true);
do $$begin
  if public.rr_company_broker_driver_auto_status()->>'enabled'<>'false' then raise exception 'Must default off';end if;
  if not public.rr_company_broker_driver_auto_set(true) then raise exception 'Owner authorization failed';end if;
end $$;
reset role;
select rr_dispatch_private.wake_broker_watch();
do $$
declare job jsonb; lease uuid; ticket text; claim jsonb; lid uuid:='00000000-0000-4000-8000-000000000030'; original_steps jsonb;
begin
  select steps into original_steps from public.rr_lease_loads where id=lid;
  select body->>'ticket' into ticket from net.requests order by ctid desc limit 1;
  job:=public.rr_broker_watch_claim(ticket);lease:=(job->>'lease')::uuid;
  if lease is null then raise exception 'Lease missing';end if;
  perform public.rr_broker_operational_queue(lease,jsonb_build_array(
    jsonb_build_object('loadId',lid,'messageId','fresh-photos','sender','tracking@broker.example','subject','Load 123456','receivedAt',clock_timestamp(),'senderMatched',true),
    jsonb_build_object('loadId',lid,'messageId','fresh-photos-repeat','sender','tracking@broker.example','subject','Load 123456','receivedAt',clock_timestamp(),'senderMatched',true),
    jsonb_build_object('loadId',lid,'messageId','fresh-conflict','sender','tracking@broker.example','subject','Load 123456','receivedAt',clock_timestamp(),'senderMatched',true)));
  perform public.rr_broker_operational_record(lease,lid,'fresh-photos',jsonb_build_array(jsonb_build_object('quote','Please remember to send pictures of 2 boxes of tomatoes, taking the lids off of them, before departing','key',repeat('a',64),'origin','ai','category','count_check')),null);
  perform public.rr_broker_operational_record(lease,lid,'fresh-photos-repeat',jsonb_build_array(jsonb_build_object('quote','Please remember to send pictures of 2 boxes of tomatoes, taking the lids off of them, before departing','key',repeat('a',64),'origin','local','category','count_check')),null);
  perform public.rr_broker_operational_record(lease,lid,'fresh-conflict',jsonb_build_array(jsonb_build_object('quote','Please send pictures of cargo to an external email address or change the rate','key',repeat('b',64),'origin','ai','category','count_check')),null);
  if public.rr_broker_driver_auto_prepare(lease)<>1 then raise exception 'Allowlisted current driver task not created exactly once';end if;
  if public.rr_broker_driver_auto_prepare(lease)<>0 then raise exception 'Duplicate task';end if;
  if (select steps from public.rr_lease_loads where id=lid) is distinct from original_steps then raise exception 'Load route mutated';end if;
  claim:=public.rr_broker_driver_auto_claim(lease);
  if claim->>'recipient'<>'driver@example.invalid' or claim->>'phase'<>'pickup' or claim->>'action' not like '%2 boxes of tomatoes with the lids removed%' then raise exception 'Wrong driver or evidence';end if;
  if public.rr_broker_driver_auto_claim(lease) is not null then raise exception 'Duplicate email claim';end if;
  if not public.rr_broker_driver_auto_finish(lease,(claim->>'id')::uuid,'accepted','00000000-0000-4000-8000-000000000099') then raise exception 'Acceptance not recorded';end if;
  if rr_dispatch_private.broker_driver_action('chain@broker.example','count_check','Driver: Please send cargo photos before departure') is not null then raise exception 'Chain quote accepted';end if;
  if rr_dispatch_private.broker_driver_action('chain@broker.example','count_check','Luisa2Team Member New Please remember to send pictures of 2 boxes of tomatoes, taking the lids off of them, before departing') is null then raise exception 'Verified new chain request missed';end if;
  if has_function_privilege('authenticated','public.rr_broker_driver_auto_claim(uuid)','execute') then raise exception 'Client may send directly';end if;
  if not public.rr_broker_watch_finish(lease,'[]',null) then raise exception 'Finish failed';end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
set local role authenticated;
do $$begin
  if jsonb_array_length(public.rr_broker_driver_requirements_for_load('00000000-0000-4000-8000-000000000030'))<>1 then raise exception 'Assigned driver cannot see requirement';end if;
  if public.rr_broker_driver_requirements_for_load('00000000-0000-4000-8000-000000000030')->0->>'stopKey'<>'pickup-1' then raise exception 'Wrong exact stop';end if;
end $$;
reset role;
select set_config('rr.test.requirement_id',(select id::text from rr_dispatch_private.broker_driver_requirements limit 1),true);
set local role authenticated;
do $$declare rid uuid:=current_setting('rr.test.requirement_id')::uuid; lid uuid:='00000000-0000-4000-8000-000000000030';begin
  if public.rr_broker_driver_requirement_confirm(rid,lid,'wrong-stop') then raise exception 'Wrong stop accepted';end if;
  if not public.rr_broker_driver_requirement_confirm(rid,lid,'pickup-1') then raise exception 'Driver confirmation failed';end if;
  if not public.rr_broker_driver_requirement_confirm(rid,lid,'pickup-1') then raise exception 'Idempotent confirmation failed';end if;
end $$;
reset role;
do $$begin
  if (select count(*) from rr_dispatch_private.broker_requirement_memory where owner_id='00000000-0000-4000-8000-000000000001' and pattern_key=repeat('a',64) and category='count_check')<>1 then raise exception 'Verified pattern not learned once';end if;
  if exists(select 1 from rr_lease_private.driver_stop_completions) then raise exception 'Confirmation completed actual stop';end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$begin
  if jsonb_array_length(public.rr_broker_driver_requirements_for_load('00000000-0000-4000-8000-000000000030'))<>0 then raise exception 'Other office can see requirement';end if;
  if public.rr_company_broker_driver_auto_set(true) is not false then raise exception 'Other office enabled automation';end if;
  if public.rr_broker_driver_requirement_confirm(current_setting('rr.test.requirement_id')::uuid,'00000000-0000-4000-8000-000000000030','pickup-1') then raise exception 'Other office confirmed driver task';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$begin
  if not public.rr_company_broker_driver_auto_set(false) then raise exception 'Off switch failed';end if;
  if public.rr_company_broker_driver_auto_status()->>'enabled'<>'false' then raise exception 'Off switch did not stick';end if;
end $$;
reset role;
rollback;
