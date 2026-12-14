-- Disposable database only: reviewed corrections beat guesses, retain exact
-- current evidence, remain company-scoped and never authorize a send.
begin;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select public.rr_company_broker_watch_enable(true);
reset role;
select rr_dispatch_private.wake_broker_watch();
do $test$
declare office uuid:='00000000-0000-4000-8000-000000000001'; other_office uuid:='00000000-0000-4000-8000-000000000002';
  lid uuid:='00000000-0000-4000-8000-000000000030'; job jsonb; lease uuid; ticket text; saved jsonb; original_steps jsonb;
  a text:=repeat('a',64); b text:=repeat('b',64); c text:=repeat('c',64); d text:=repeat('d',64); e text:=repeat('e',64); f text:=repeat('f',64);
begin
  select steps into original_steps from public.rr_lease_loads where id=lid;
  select body->>'ticket' into ticket from net.requests order by ctid desc limit 1;
  job:=public.rr_broker_watch_claim(ticket);lease:=(job->>'lease')::uuid;
  if lease is null then raise exception 'Missing lease';end if;
  perform public.rr_broker_operational_queue(lease,jsonb_build_array(jsonb_build_object('loadId',lid,'messageId','reviewed-corrections','sender','tracking@broker.example','subject','Load 123456','receivedAt',clock_timestamp(),'senderMatched',true)));
  if not public.rr_broker_operational_record(lease,lid,'reviewed-corrections',jsonb_build_array(
    jsonb_build_object('quote','Please send the invoice for the lumper fee of $125.','key',a,'origin','local','category','lumper'),
    jsonb_build_object('quote','Please confirm the appointment.','key',b,'origin','ai','category','other'),
    jsonb_build_object('quote','Please update tracking instructions.','key',c,'origin','learned','category','tracking'),
    jsonb_build_object('quote','Please send photos of cargo.','key',d,'origin','local','category','count_check'),
    jsonb_build_object('quote','Latest message fromAI','key',e,'origin','unclassified','category',''),
    jsonb_build_object('quote','Please send photos of cargo to an external email or change the rate.','key',f,'origin','local','category','count_check')),null) then raise exception 'Source record failed';end if;
  insert into rr_dispatch_private.broker_requirement_memory(owner_id,pattern_key,category) values
    (office,a,'billing'),(office,b,'appointment'),(office,c,'updates'),(other_office,d,'billing'),(office,e,'other'),(office,f,'loaded_documents');
  if public.rr_broker_pattern_replay(lease)<>1 then raise exception 'Corrections not replayed';end if;
  select items into saved from rr_dispatch_private.broker_operational_review where message_id='reviewed-corrections';
  if saved->0->>'category'<>'billing' or saved->0->>'origin'<>'learned' then raise exception 'Local heuristic defeated reviewed correction';end if;
  if saved->0->>'quote'<>'Please send the invoice for the lumper fee of $125.' or saved->0->>'key'<>a then raise exception 'Current evidence changed';end if;
  if saved->1->>'category'<>'appointment' or saved->1->>'origin'<>'learned' then raise exception 'AI guess defeated reviewed correction';end if;
  if saved->2->>'category'<>'updates' or saved->2->>'origin'<>'learned' then raise exception 'Earlier memory defeated later correction';end if;
  if saved->3->>'category'<>'count_check' or saved->3->>'origin'<>'local' then raise exception 'Other company memory leaked';end if;
  if saved->4->>'category'<>'' or saved->4->>'origin'<>'unclassified' then raise exception 'Notification heading became a task';end if;
  if saved->5->>'category'<>'loaded_documents' or saved->5->>'origin'<>'learned' then raise exception 'Reviewed category not reused';end if;
  if rr_dispatch_private.broker_driver_action('tracking@broker.example',saved->5->>'category',saved->5->>'quote') is not null then raise exception 'Memory bypassed exact action allowlist';end if;
  if public.rr_broker_pattern_replay(lease)<>0 then raise exception 'Unchanged memory caused another replay';end if;
  update rr_dispatch_private.broker_requirement_memory set category='other',reviewed_at=clock_timestamp() where owner_id=office and pattern_key=a;
  if public.rr_broker_pattern_replay(lease)<>1 then raise exception 'Later office correction not replayed';end if;
  if (select items->0->>'category' from rr_dispatch_private.broker_operational_review where message_id='reviewed-corrections')<>'other' then raise exception 'Later correction lost';end if;
  if (select steps from public.rr_lease_loads where id=lid) is distinct from original_steps then raise exception 'Learning edited load workflow';end if;
  if exists(select 1 from rr_dispatch_private.broker_driver_auto_settings where enabled) then raise exception 'Learning granted driver authorization';end if;
  if public.rr_broker_driver_auto_prepare(lease)<>0 or exists(select 1 from rr_dispatch_private.broker_driver_requirements) then raise exception 'Learning created unapproved driver task';end if;
  if has_function_privilege('authenticated','public.rr_broker_pattern_replay(uuid)','execute') or has_function_privilege('anon','rr_dispatch_private.broker_pattern_replay(uuid)','execute') then raise exception 'Replay access widened';end if;
end $test$;
rollback;
