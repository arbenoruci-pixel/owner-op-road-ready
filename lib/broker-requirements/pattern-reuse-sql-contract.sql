begin;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select public.rr_company_broker_watch_enable(true);
reset role;
select rr_dispatch_private.wake_broker_watch();
do $test$
declare office uuid:='00000000-0000-4000-8000-000000000001'; lid uuid:='00000000-0000-4000-8000-000000000030'; job jsonb; lease uuid; ticket text; c jsonb; a text:=repeat('a',64); b text:=repeat('b',64); d text:=repeat('d',64); e text:=repeat('e',64);
begin
  select body->>'ticket' into ticket from net.requests order by ctid desc limit 1;
  job:=public.rr_broker_watch_claim(ticket);lease:=(job->>'lease')::uuid;
  if lease is null then raise exception 'Missing lease';end if;
  perform public.rr_broker_operational_queue(lease,jsonb_build_array(jsonb_build_object('loadId',lid,'messageId','pattern-replay','sender','tracking@broker.example','subject','Load 123456','receivedAt',clock_timestamp(),'senderMatched',true)));
  if not public.rr_broker_operational_record(lease,lid,'pattern-replay',jsonb_build_array(
    jsonb_build_object('quote','Please attach unfamiliar manifest.','key',a,'origin','unclassified','category',''),
    jsonb_build_object('quote','Please provide the reference.','key',b,'origin','unclassified','category',''),
    jsonb_build_object('quote','Latest message fromAI','key',d,'origin','unclassified','category',''),
    jsonb_build_object('quote','If not, please send pics of 2 boxes of tomatoes.','key',e,'origin','unclassified','category','')),null) then raise exception 'Source record failed';end if;
  insert into rr_dispatch_private.broker_requirement_memory(owner_id,pattern_key,category) values(office,a,'other');
  if public.rr_broker_pattern_replay(lease)<>1 then raise exception 'Stored memory not replayed';end if;
  if (select items->0->>'origin' from rr_dispatch_private.broker_operational_review where message_id='pattern-replay')<>'learned' then raise exception 'Wrong memory provenance';end if;
  if (select items->3->>'category' from rr_dispatch_private.broker_operational_review where message_id='pattern-replay')<>'count_check' then raise exception 'Local photo replay missing';end if;
  update rr_ai_private.control set enabled=false where owner_id=office;
  if public.rr_broker_pattern_candidates(lease)<>'[]'::jsonb then raise exception 'Paused provider candidates exposed';end if;
  update rr_ai_private.control set enabled=true where owner_id=office;
  if jsonb_array_length(public.rr_broker_pattern_candidates(lease))<>1 then raise exception 'Noise/memory not filtered';end if;
  c:=public.rr_broker_pattern_claim(lease,array[b],repeat('f',64));
  if c is null or c->>'ticket' is null then raise exception 'Missing claim';end if;
  if public.rr_broker_pattern_claim(lease,array[b],repeat('f',64)) is not null then raise exception 'Repeated paid pattern';end if;
  if public.rr_broker_pattern_finish(lease,(c->>'batchId')::uuid,jsonb_build_object(d,'other')) then raise exception 'Foreign pattern accepted';end if;
  if not public.rr_broker_pattern_finish(lease,(c->>'batchId')::uuid,jsonb_build_object(b,'pickup_ref')) then raise exception 'Valid classification not recorded';end if;
  if public.rr_broker_pattern_finish(lease,(c->>'batchId')::uuid,jsonb_build_object(b,'pickup_ref')) then raise exception 'Finish replay accepted';end if;
  if (select items->1->>'origin' from rr_dispatch_private.broker_operational_review where message_id='pattern-replay')<>'ai' then raise exception 'AI suggestion not replayed';end if;
  if (select items->1->>'quote' from rr_dispatch_private.broker_operational_review where message_id='pattern-replay')<>'Please provide the reference.' then raise exception 'Original evidence changed';end if;
  if exists(select 1 from rr_dispatch_private.broker_requirement_memory where owner_id=office and pattern_key=b) then raise exception 'Unverified AI became approved memory';end if;
  if exists(select 1 from jsonb_array_elements(rr_dispatch_private.broker_operational_inbox()) x where x->>'quote'='Latest message fromAI') then raise exception 'Notification heading shown as task';end if;
  if not exists(select 1 from rr_dispatch_private.broker_operational_review a cross join lateral jsonb_array_elements(a.items) i where a.message_id='pattern-replay' and i->>'quote'='Latest message fromAI') then raise exception 'Original heading removed';end if;
  if has_function_privilege('authenticated','public.rr_broker_pattern_claim(uuid,text[],text)','execute') then raise exception 'Browser may claim paid pattern';end if;
end $test$;
rollback;
