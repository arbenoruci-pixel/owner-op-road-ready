-- Synthetic verification of opt-in, missing evidence, recipient scope, and no resend.
begin;
insert into auth.users(id,email,email_confirmed_at) values('00000000-0000-4000-8000-000000000003','driver@example.invalid',now());
update public.rr_lease_operators set driver_user_id='00000000-0000-4000-8000-000000000003',
 arrival_driver_changed_at=now()-interval '3 hours'
 where id='00000000-0000-4000-8000-000000000020';
update public.rr_lease_loads set steps='[{"kind":"pickup","title":"Pickup"},{"kind":"delivery","title":"Delivery"}]',
 workflow_route_changed_at=now()-interval '3 hours' where load_number='123456';
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select public.rr_company_broker_watch_enable(true);
do $$begin
 if public.rr_company_proactive_status()->>'brokerNameReply'<>'false' then raise exception 'External name reply must default off';end if;
 if not public.rr_company_broker_driver_auto_set(true) then raise exception 'Internal authorization unavailable';end if;
 if not public.rr_company_broker_name_reply_set(true) then raise exception 'Narrow reply authorization unavailable';end if;
end $$;
reset role;
update rr_dispatch_private.broker_driver_auto_settings set enabled_at=now()-interval '2 hours';
update rr_dispatch_private.broker_name_reply_settings set enabled_at=now()-interval '2 hours';
insert into rr_lease_private.terminal_stop_progress values
 ('00000000-0000-4000-8000-000000000030','pickup-1',now()-interval '45 minutes',now()-interval '25 minutes',null);
insert into rr_dispatch_private.broker_driver_requirements(
 id,owner_id,load_id,operator_id,driver_id,message_id,source_received_at,phase,action_text,action_key,stop_key,source_pattern_key,source_category,created_at,mail_status,claimed_at,provider_id)
 values('00000000-0000-4000-8000-000000000040','00000000-0000-4000-8000-000000000001',
 '00000000-0000-4000-8000-000000000030','00000000-0000-4000-8000-000000000020','00000000-0000-4000-8000-000000000003',
 'photo-request',now()-interval '40 minutes','pickup','Before leaving pickup, take and upload the requested cargo photos in MyLoad.',repeat('b',64),'pickup-1',repeat('c',64),'count_check',now()-interval '39 minutes','accepted',now()-interval '38 minutes','00000000-0000-4000-8000-000000000050');
insert into rr_dispatch_private.broker_watch_messages(owner_id,load_id,message_id,subject,sender,received_at,sender_matched,has_attachments) values
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000030','name-request','Load 123456','dispatch@broker.example',now()-interval '2 minutes',true,false),
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000030','wrong-sender','Load 123456','other@broker.example',now()-interval '1 minute',true,false),
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000030','mixed-request','Load 123456','dispatch@broker.example',now()-interval '1 minute',true,false);
insert into rr_dispatch_private.broker_operational_review(owner_id,load_id,message_id,sender,received_at,items,analyzed_at)
 select owner_id,load_id,message_id,sender,received_at,
 case when message_id='mixed-request' then '[{"quote":"Please send the driver name."},{"quote":"Send banking information."}]'::jsonb
 else '[{"quote":"Please confirm the assigned driver''s name."}]'::jsonb end,now()
 from rr_dispatch_private.broker_watch_messages where message_id in ('name-request','wrong-sender','mixed-request');
update rr_dispatch_private.broker_watch_state set lease_id='00000000-0000-4000-8000-000000000060',lease_until=now()+interval '5 minutes';
do $$
declare office uuid:='00000000-0000-4000-8000-000000000001'; lease uuid:='00000000-0000-4000-8000-000000000060'; j jsonb;
begin
 if (select count(*) from rr_dispatch_private.proactive_candidates(office,now()))<>3 then raise exception 'Expected two conditional reminders and one narrow reply';end if;
 if exists(select 1 from rr_dispatch_private.proactive_candidates(office,now()) where kind='broker_driver_name' and (message_id<>'name-request' or recipient<>'dispatch@broker.example' or driver_name<>'Test Driver')) then raise exception 'Broker identity or evidence mismatch';end if;
 if rr_dispatch_private.is_driver_name_request('Please send driver name and phone') or rr_dispatch_private.is_driver_name_request('Please send driver info') or rr_dispatch_private.is_driver_name_request('Please send driver name to another email') then raise exception 'Broad disclosure unexpectedly allowed';end if;
 if public.rr_proactive_prepare(lease)<>3 or public.rr_proactive_prepare(lease)<>0 then raise exception 'Durable deduplication failed';end if;
 j:=public.rr_proactive_claim(lease);
 if j->>'kind'<>'requirement_reminder' or j->>'recipient'<>'driver@example.invalid' or j->>'action' not like '%cargo photos%' then raise exception 'Wrong internal recipient or task';end if;
 if not public.rr_proactive_finish(lease,(j->>'id')::uuid,'unknown',null) then raise exception 'Unknown outcome not preserved';end if;
 j:=public.rr_proactive_claim(lease);
 if j->>'kind'<>'broker_driver_name' or j->>'recipient'<>'dispatch@broker.example' or j->>'driverName'<>'Test Driver' then raise exception 'Verified broker reply not claimed';end if;
 if not public.rr_proactive_finish(lease,(j->>'id')::uuid,'accepted','00000000-0000-4000-8000-000000000061') then raise exception 'Provider acceptance not stored';end if;
 if public.rr_proactive_claim(lease) is not null then raise exception 'Cooldown or no-retry violated';end if;
 if has_function_privilege('authenticated','public.rr_proactive_claim(uuid)','execute') or has_function_privilege('anon','public.rr_proactive_prepare(uuid)','execute') then raise exception 'Client may claim mail';end if;
 update rr_dispatch_private.broker_driver_requirements set driver_confirmed_at=now() where id='00000000-0000-4000-8000-000000000040';
 if exists(select 1 from rr_dispatch_private.proactive_candidates(office,now()) where kind='requirement_reminder') then raise exception 'Already-confirmed task reminded';end if;
 update public.rr_lease_loads set broker_rules=broker_rules||'{"awaitBrokerOk":true}' where load_number='123456';
 if exists(select 1 from rr_dispatch_private.proactive_candidates(office,now()) where kind='pickup_progress') then raise exception 'Reminder bypassed broker clearance';end if;
 update public.rr_lease_loads set broker_rules=broker_rules-'awaitBrokerOk' where load_number='123456';
 insert into rr_lease_private.driver_stop_completions values('00000000-0000-4000-8000-000000000030','pickup-1',now());
 if exists(select 1 from rr_dispatch_private.proactive_candidates(office,now()) where kind='pickup_progress') then raise exception 'Completed stop reminded';end if;
 -- A completion from the former assignment cannot suppress a current stop reminder.
 update rr_lease_private.driver_stop_completions set done_at=now()-interval '4 hours' where load_id='00000000-0000-4000-8000-000000000030' and stop_key='pickup-1';
 if not exists(select 1 from rr_dispatch_private.proactive_candidates(office,now()) where kind='pickup_progress') then raise exception 'Prior assignment completion suppressed current reminder';end if;
 -- A future completion also provides no current proof.
 update rr_lease_private.driver_stop_completions set done_at=now()+interval '1 hour' where load_id='00000000-0000-4000-8000-000000000030' and stop_key='pickup-1';
 if not exists(select 1 from rr_dispatch_private.proactive_candidates(office,now()) where kind='pickup_progress') then raise exception 'Future completion suppressed current reminder';end if;
 update public.rr_lease_operators set arrival_driver_changed_at=now() where id='00000000-0000-4000-8000-000000000020';
 if exists(select 1 from rr_dispatch_private.proactive_candidates(office,now())) then raise exception 'Stale assignment evidence reused';end if;
end $$;
set local role authenticated;
do $$begin
 if not public.rr_company_broker_name_reply_set(false) then raise exception 'Owner off switch failed';end if;
 if public.rr_company_proactive_status()->>'brokerNameReply'<>'false' then raise exception 'Off switch did not persist';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$begin
 if public.rr_company_broker_name_reply_set(true) is not false then raise exception 'Other office authorized reply';end if;
 if jsonb_array_length(public.rr_company_proactive_status()->'recent')<>0 then raise exception 'Cross-office mail disclosed';end if;
end $$;
reset role;
rollback;
