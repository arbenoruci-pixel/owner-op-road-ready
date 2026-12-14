-- Whole-source proof must survive lossy clause extraction and current-message checks.
begin;
insert into auth.users(id,email,email_confirmed_at) values('00000000-0000-4000-8000-000000000003','driver@example.invalid',now());
update public.rr_lease_operators set driver_user_id='00000000-0000-4000-8000-000000000003',arrival_driver_changed_at=now()-interval '3 hours'
 where id='00000000-0000-4000-8000-000000000020';
update public.rr_lease_loads set workflow_route_changed_at=now()-interval '3 hours' where load_number='123456';
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select public.rr_company_broker_watch_enable(true);
select public.rr_company_broker_name_reply_set(true);
reset role;
update rr_dispatch_private.broker_name_reply_settings set enabled_at=now()-interval '2 hours';
update rr_dispatch_private.broker_watch_state set lease_id='00000000-0000-4000-8000-000000000060',lease_until=now()+interval '5 minutes';
insert into rr_dispatch_private.broker_watch_messages(owner_id,load_id,message_id,subject,sender,received_at,sender_matched,has_attachments)
 values('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000030','whole-name','Load 123456','dispatch@broker.example',now()-interval '2 minutes',true,false);
insert into rr_dispatch_private.broker_operational_review(owner_id,load_id,message_id,sender,received_at)
 select owner_id,load_id,message_id,sender,received_at from rr_dispatch_private.broker_watch_messages where message_id='whole-name';
do $test$
declare office uuid:='00000000-0000-4000-8000-000000000001'; load_ uuid:='00000000-0000-4000-8000-000000000030'; lease uuid:='00000000-0000-4000-8000-000000000060';
 rows_ jsonb:=jsonb_build_array(jsonb_build_object('quote','Please provide driver''s name.','key',repeat('a',64),'category','dispatch','origin','local')); body_ text;
begin
 -- Existing extracted-only callers can preserve review evidence but never authorize a send.
 if not public.rr_broker_operational_record(lease,load_,'whole-name',rows_,null) then raise exception 'Legacy source record incompatible';end if;
 if exists(select 1 from rr_dispatch_private.proactive_candidates(office,now()) where kind='broker_driver_name') then raise exception 'Lossy extracted evidence authorized name reply';end if;
 update rr_dispatch_private.broker_operational_review set analyzed_at=null where message_id='whole-name';
 if not public.rr_broker_operational_record(lease,load_,'whole-name',rows_,null,E'Please provide driver’s name.\n') then raise exception 'Whole minimal source record failed';end if;
 if (select count(*) from rr_dispatch_private.proactive_candidates(office,now()) where kind='broker_driver_name')<>1 then raise exception 'Whole minimal name-only message denied';end if;
 -- Every case retains the same apparently valid extracted first clause.
 foreach body_ in array array[
  E'Please provide driver''s name.\nAlso his phone number?',
  E'Please provide driver''s name.\nNever mind, do not send it.',
  E'Please provide driver''s name.\nThe previous request is withdrawn.',
  E'> Please provide driver''s name.',
  E'Forwarded message:\nPlease provide driver''s name.',
  E'Please provide driver''s name.\nUnrecognized extra requirement.',
  E'Please provide driver''s name.\nRegards, Dispatch'] loop
  update rr_dispatch_private.broker_operational_review set analyzed_at=null,name_request_body=null where message_id='whole-name';
  if not public.rr_broker_operational_record(lease,load_,'whole-name',rows_,null,body_) then raise exception 'Mixed source should remain review evidence';end if;
  if exists(select 1 from rr_dispatch_private.proactive_candidates(office,now()) where kind='broker_driver_name') then raise exception 'Mixed, quoted or retracted message authorized reply: %',body_;end if;
 end loop;
 update rr_dispatch_private.broker_operational_review set analyzed_at=null,name_request_body=null where message_id='whole-name';
 if public.rr_broker_operational_record(lease,load_,'whole-name',rows_,null,repeat('x',24001))
  or public.rr_broker_operational_record(lease,load_,'whole-name',rows_,null,null) then raise exception 'Missing/truncated source accepted';end if;
 if exists(select 1 from rr_dispatch_private.proactive_candidates(office,now()) where kind='broker_driver_name') then raise exception 'Unverified source became send candidate';end if;
 if not public.rr_broker_operational_record(lease,load_,'whole-name',rows_,null,'Please provide driver''s name.') then raise exception 'Current minimal source failed';end if;
 insert into rr_dispatch_private.broker_operational_review(owner_id,load_id,message_id,sender,received_at,items,analyzed_at)
 values(office,load_,'newer-withdrawal','dispatch@broker.example',now()-interval '1 minute','[]',now());
 if exists(select 1 from rr_dispatch_private.proactive_candidates(office,now()) where kind='broker_driver_name') then raise exception 'Later unclassified broker message ignored';end if;
 delete from rr_dispatch_private.broker_operational_review where message_id='newer-withdrawal';
 insert into rr_dispatch_private.broker_watch_messages(owner_id,load_id,message_id,subject,sender,received_at,sender_matched,has_attachments)
 values(office,load_,'not-yet-read','Load 123456','dispatch@broker.example',now()-interval '1 minute',true,false);
 if exists(select 1 from rr_dispatch_private.proactive_candidates(office,now()) where kind='broker_driver_name') then raise exception 'Later unread broker message ignored';end if;
 delete from rr_dispatch_private.broker_watch_messages where message_id='not-yet-read';
 if (select count(*) from rr_dispatch_private.proactive_candidates(office,now()) where kind='broker_driver_name')<>1 then raise exception 'Valid minimal source stopped qualifying';end if;
 if has_function_privilege('anon','public.rr_broker_operational_record(uuid,uuid,text,jsonb,text,text)','execute')
  or has_function_privilege('authenticated','public.rr_broker_operational_record(uuid,uuid,text,jsonb,text,text)','execute') then raise exception 'Client can forge whole-source proof';end if;
 if public.rr_broker_operational_record('00000000-0000-4000-8000-000000000999',load_,'whole-name',rows_,null,'Please provide driver''s name.') then raise exception 'Invalid lease accepted';end if;
end $test$;
rollback;
