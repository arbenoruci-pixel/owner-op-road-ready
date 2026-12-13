-- Executed only in the disposable synthetic CI database.
begin;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$
declare k text:=repeat('a',64); s jsonb;
begin
  s:=public.rr_company_broker_watch_status();
  if s->>'enabled'<>'false' or s->>'available'<>'true' then raise exception 'Monitor must be off until opt-in';end if;
  if public.rr_company_broker_requirement_learn(jsonb_build_object(k,'tracking')) is not true
     or public.rr_company_broker_requirement_lookup(array[k])->>k<>'tracking' then raise exception 'Memory round-trip failed';end if;
  for i in 1..3 loop if public.rr_company_broker_requirement_reserve_ai() is not true then raise exception 'Unexpected budget limit';end if;end loop;
  if public.rr_company_broker_requirement_reserve_ai() is not false then raise exception 'Budget exceeded';end if;
  if has_function_privilege('authenticated','public.rr_broker_watch_grant(uuid,uuid)','execute') then raise exception 'Grant visible to client';end if;
  if public.rr_company_broker_watch_enable(true) is not true then raise exception 'Explicit owner enable failed';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$
begin
  if public.rr_company_broker_requirement_lookup(array[repeat('a',64)])<>'{}'::jsonb then raise exception 'Cross-office memory leak';end if;
  if public.rr_company_broker_watch_enable(true) is not false then raise exception 'Wrong office enabled';end if;
end $$;
reset role;
-- Exercise the dynamic interval without changing any production rows.
do $$
declare owner_ uuid:='00000000-0000-4000-8000-000000000001'; stamp timestamptz:=clock_timestamp();
begin
  if rr_dispatch_private.broker_watch_delay(owner_,stamp)<>interval '15 minutes' then raise exception 'Unknown appointment not protected';end if;
  update public.rr_lease_loads set pickup_at=stamp+interval '8 hours',delivery_at=stamp+interval '2 days' where load_number='123456';
  if rr_dispatch_private.broker_watch_delay(owner_,stamp)<>interval '30 minutes' then raise exception 'Distant appointment polling not reduced';end if;
  update public.rr_lease_loads set pickup_at=stamp+interval '90 minutes' where load_number='123456';
  if rr_dispatch_private.broker_watch_delay(owner_,stamp)<>interval '15 minutes' then raise exception 'Near pickup not prioritized';end if;
  update public.rr_lease_loads set status='delivered' where load_number='123456';
  if rr_dispatch_private.broker_watch_delay(owner_,stamp) is not null then raise exception 'Idle mailbox poll scheduled';end if;
  update public.rr_lease_loads set status='assigned' where load_number='123456';
end $$;
select rr_dispatch_private.wake_broker_watch();
do $$
declare ticket text; job jsonb; lease uuid; messages jsonb;
begin
  select body->>'ticket' into ticket from net.requests limit 1;
  if ticket is null then raise exception 'No authorized scheduled request';end if;
  job:=public.rr_broker_watch_claim(ticket);
  if jsonb_array_length(job->'loads')<>1 or job->'loads'->0->>'number'<>'123456' then raise exception 'Wrong active load scope';end if;
  lease:=(job->>'lease')::uuid;
  if public.rr_broker_watch_claim(ticket) is not null then raise exception 'Ticket replay accepted';end if;
  if public.rr_broker_watch_grant('00000000-0000-4000-8000-000000000002',null) is not null then raise exception 'Wrong owner granted access';end if;
  if public.rr_broker_watch_grant(null,lease)->>'subject'<>'synthetic-subject' then raise exception 'Valid lease grant unavailable';end if;
  messages:=jsonb_build_array(jsonb_build_object('loadId','00000000-0000-4000-8000-000000000030','messageId','synthetic-message',
    'subject','Load 123456','sender','dispatch@broker.example','receivedAt',clock_timestamp(),'senderMatched',true,'hasAttachments',false));
  if public.rr_broker_watch_finish(lease,messages,null) is not true then raise exception 'Watch finish failed';end if;
  if public.rr_broker_watch_finish(lease,messages,null) is not false then raise exception 'Old lease replay accepted';end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$
begin
  if jsonb_array_length(public.rr_company_broker_watch_status()->'alerts')<>1 then raise exception 'Missing new email alert';end if;
end $$;
reset role;
update public.rr_lease_loads set steps='[{"title":"Broker email review","brokerRequirementReview":{"messageIds":["synthetic-message"]}}]' where load_number='123456';
set local role authenticated;
do $$
begin
  if jsonb_array_length(public.rr_company_broker_watch_status()->'alerts')<>0 then raise exception 'Reviewed message still alerted';end if;
  if public.rr_company_broker_watch_enable(false) is not true then raise exception 'Disable failed';end if;
end $$;
reset role;
do $$
begin
  if public.rr_broker_watch_grant('00000000-0000-4000-8000-000000000001',null) is not null then raise exception 'Read grant survived disable';end if;
end $$;
rollback;
