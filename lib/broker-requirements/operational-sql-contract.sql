-- Synthetic database test for the service-only queue and shared AI budget.
begin;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select public.rr_company_broker_watch_enable(true);
reset role;
select rr_dispatch_private.wake_broker_watch();
do $$
declare job jsonb; lease uuid; ticket text; ai_ticket text; hash_ text:=repeat('b',64);
  lid uuid:='00000000-0000-4000-8000-000000000030';
  rows_ jsonb;
begin
  select body->>'ticket' into ticket from net.requests order by ctid desc limit 1;
  job:=public.rr_broker_watch_claim(ticket);lease:=(job->>'lease')::uuid;
  if lease is null then raise exception 'Missing scheduled lease';end if;
  rows_:=public.rr_broker_operational_queue(lease,jsonb_build_array(jsonb_build_object('loadId',lid,'messageId','synthetic-operational','sender','tracking@broker.example','subject','Load 123456','receivedAt',clock_timestamp(),'senderMatched',true)));
  if jsonb_array_length(rows_)<>1 then raise exception 'Queue did not recognize verified broker';end if;
  if not public.rr_broker_operational_record(lease,lid,'synthetic-operational',jsonb_build_array(jsonb_build_object('quote','Please submit the proof.','key',repeat('a',64),'origin','ai','category','other')),null) then raise exception 'Could not preserve evidence';end if;
  ai_ticket:=public.rr_broker_operational_ai_issue(lease,hash_);
  if ai_ticket is null then raise exception 'Could not issue authorized AI ticket';end if;
  if public.rr_broker_operational_ai_consume(ai_ticket,repeat('c',64)) then raise exception 'Changed payload accepted';end if;
  if not public.rr_broker_operational_ai_consume(ai_ticket,hash_) then raise exception 'Valid AI ticket refused';end if;
  if public.rr_broker_operational_ai_consume(ai_ticket,hash_) then raise exception 'AI ticket replay accepted';end if;
  if has_function_privilege('authenticated','public.rr_broker_operational_queue(uuid,jsonb)','execute') then raise exception 'Queue exposed to client';end if;
  if has_table_privilege('anon','rr_dispatch_private.broker_operational_review','select') then raise exception 'Anonymous evidence leak';end if;
  if not public.rr_broker_watch_finish(lease,'[]',null) then raise exception 'Cannot complete watch';end if;
  update public.rr_lease_loads set status='delivered' where id=lid;
end $$;
set local role authenticated;
do $$begin
  if jsonb_array_length(public.rr_company_broker_operational_inbox())<>1 then raise exception 'Post-delivery evidence lost';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$begin
  if jsonb_array_length(public.rr_company_broker_operational_inbox())<>0 then raise exception 'Cross-office evidence leak';end if;
end $$;
reset role;
rollback;
