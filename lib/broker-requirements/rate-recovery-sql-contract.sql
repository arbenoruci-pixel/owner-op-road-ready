-- Synthetic fixtures only. Exercise the service and owner RPCs independently.
begin;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select public.rr_company_broker_watch_enable(true);
reset role;
update rr_dispatch_private.broker_watch_state set lease_id='00000000-0000-4000-8000-000000000260',
 lease_until=now()+interval '10 minutes',window_end=now() where owner_id=auth.uid();
insert into rr_dispatch_private.rate_mail_messages(owner_id,message_id,subject,sender,received_at,mode,scanned_at)
 values(auth.uid(),'test-message','Rate confirmation','test@example.invalid',now(),'strong',now());
insert into rr_dispatch_private.rate_mail_files(id,owner_id,message_id,attachment_id,name,byte_size)
 select ('00000000-0000-4000-8000-00000000030'||n)::uuid,auth.uid(),'test-message','attachment-'||n,
 'test-'||n||'.pdf',case when n=4 then 4194305 else 7000 end from generate_series(1,6) n;
insert into rr_dispatch_private.rate_mail_preflight(file_id,owner_id,status,attempts,checked_at,next_attempt,error_code)
 select id,owner_id,'failed',3,now()-case name when 'test-2.pdf' then interval '8 days' else interval '1 hour' end,
 now()-interval '30 minutes',case when name='test-3.pdf' then 'rate_mail_invalid_pdf' end
 from rr_dispatch_private.rate_mail_files where message_id='test-message' and name<>'test-6.pdf';
update rr_dispatch_private.rate_mail_files set sha256=repeat('a',64) where name='test-5.pdf';
set local role authenticated;
do $$declare checks jsonb:=public.rr_company_intake_learning_status()->'ratePreflight';begin
 if checks->>'failed' is distinct from '3' or checks->>'retrying' is distinct from '1'
   or jsonb_array_length(checks->'issues') is distinct from 4 then raise exception 'Wrong queue totals';end if;
 if checks::text like '%test-message%' or checks::text like '%attachment-%' then raise exception 'Provider metadata exposed';end if;
end $$;
reset role;
do $$declare
 lease uuid:='00000000-0000-4000-8000-000000000260';
 legacy uuid:='00000000-0000-4000-8000-000000000301';
 fresh uuid:='00000000-0000-4000-8000-000000000306';
 other uuid:='00000000-0000-4000-8000-000000000002';
 q jsonb:=public.rr_rate_preflight_pending(lease);
begin
 if has_function_privilege('authenticated','public.rr_rate_preflight_record(uuid,uuid,text,text)','execute')
  or has_function_privilege('authenticated','public.rr_rate_mail_digest(uuid,uuid,text)','execute')
  or has_function_privilege('anon','public.rr_company_intake_learning_status()','execute')
  or not has_function_privilege('service_role','public.rr_rate_preflight_record(uuid,uuid,text,text)','execute')
  then raise exception 'Unexpected permission';end if;
 if public.rr_rate_preflight_pending(other) is distinct from '[]'::jsonb
  or public.rr_rate_preflight_record(other,legacy,null,'rate_mail_changed') is not false then raise exception 'Invalid lease accepted';end if;
 if jsonb_array_length(q) is distinct from 2 or q->0->>'id' is distinct from legacy::text
  or q->1->>'id' is distinct from fresh::text then raise exception 'Wrong files queued %',q;end if;
 if public.rr_rate_preflight_record(lease,legacy,null,'rate_mail_changed') is not true then raise exception 'Recovery attempt rejected';end if;
 perform public.rr_rate_preflight_record(lease,legacy,null,'rate_mail_incomplete');
 if not exists(select 1 from rr_dispatch_private.rate_mail_preflight where file_id=legacy and status='failed'
  and attempts=4 and next_attempt is null and error_code='rate_mail_changed') then raise exception 'Extra retry or incorrect reason';end if;
 if public.rr_rate_preflight_record(lease,fresh,repeat('f',64),'rate_mail_incomplete') is not false then raise exception 'Contradictory result';end if;
 perform public.rr_rate_preflight_record(lease,fresh,null,'raw provider message and sensitive details');
 perform public.rr_rate_preflight_record(lease,fresh,null,'rate_mail_incomplete');
 if not exists(select 1 from rr_dispatch_private.rate_mail_preflight where file_id=fresh and status='retry'
  and attempts=1 and next_attempt>now() and error_code='intake_unavailable') then raise exception 'Unsafe error or rapid retry';end if;
 if public.rr_rate_preflight_pending(lease) is distinct from '[]'::jsonb then raise exception 'Noneligible files queued';end if;
 update rr_dispatch_private.rate_mail_preflight set next_attempt=now()-interval '1 minute' where file_id=fresh;
 if public.rr_rate_preflight_record(lease,fresh,repeat('c',64),null) is not true then raise exception 'Worker rejected eligible retry';end if;
 if not exists(select 1 from rr_dispatch_private.rate_mail_preflight where file_id=fresh and status='ready_for_reader'
   and attempts=2 and next_attempt is null and error_code is null) then raise exception 'Verified worker recovery failed';end if;
 if public.rr_rate_mail_digest(other,legacy,repeat('d',64)) is not null or public.rr_rate_mail_digest(auth.uid(),legacy,'bad') is not null
  then raise exception 'Invalid interactive digest';end if;
 if public.rr_rate_mail_digest(auth.uid(),legacy,repeat('d',64))->>'status' is distinct from 'pending' then raise exception 'Interactive recovery failed';end if;
 perform public.rr_rate_mail_digest(auth.uid(),legacy,repeat('d',64));
 if public.rr_rate_mail_digest(auth.uid(),legacy,repeat('e',64)) is not null then raise exception 'Changed digest accepted';end if;
 if not exists(select 1 from rr_dispatch_private.rate_mail_preflight where file_id=legacy and status='ready_for_reader'
   and attempts=5 and error_code is null and next_attempt is null) then raise exception 'Manual recovery did not clear once';end if;
 if exists(select 1 from rr_dispatch_private.rate_mail_files where message_id='test-message' and filed_document_id is not null)
  then raise exception 'Unexpected filing';end if;
end $$;
set local role authenticated;
do $$declare checks jsonb:=public.rr_company_intake_learning_status()->'ratePreflight';begin
 if checks->>'failed' is distinct from '3' or checks->>'retrying' is distinct from '0'
  or checks->>'readyForReader' is distinct from '2' or checks::text like '%test-1.pdf%' then raise exception 'Resolved issue still visible';end if;
end $$;
reset role;
-- Simulate a successful legacy retry and a newly exhausted check. A current
-- failure with a reason must never qualify as another historic recovery.
do $$declare
 lease uuid:='00000000-0000-4000-8000-000000000260';
 legacy uuid:='00000000-0000-4000-8000-000000000307';
 fresh uuid:='00000000-0000-4000-8000-000000000308';
begin
 insert into rr_dispatch_private.rate_mail_files(id,owner_id,message_id,attachment_id,name,byte_size) values
  (legacy,auth.uid(),'test-message','attachment-7','test-7.pdf',7000),
  (fresh,auth.uid(),'test-message','attachment-8','test-8.pdf',8000);
 insert into rr_dispatch_private.rate_mail_preflight(file_id,owner_id,status,attempts,checked_at,next_attempt)
  values(legacy,auth.uid(),'failed',3,now()-interval '1 day',null);
 perform public.rr_rate_preflight_record(lease,legacy,repeat('a',64),null);
 if not exists(select 1 from rr_dispatch_private.rate_mail_preflight where file_id=legacy and status='ready_for_reader'
  and attempts=4 and error_code is null and next_attempt is null) then raise exception 'Legacy worker recovery failed';end if;
 for i in 1..3 loop
  update rr_dispatch_private.rate_mail_preflight set next_attempt=now()-interval '1 minute' where file_id=fresh;
  perform public.rr_rate_preflight_record(lease,fresh,null,'rate_mail_incomplete');
 end loop;
 perform public.rr_rate_preflight_record(lease,fresh,repeat('f',64),null);
 if not exists(select 1 from rr_dispatch_private.rate_mail_preflight where file_id=fresh and status='failed'
  and attempts=3 and error_code='rate_mail_incomplete' and next_attempt is null)
  or public.rr_rate_preflight_pending(lease) is distinct from '[]'::jsonb then raise exception 'Retry limit exceeded';end if;
end $$;
-- An authenticated reply to an unlinked provider ID can help an owner
-- review the right invoice. It never records receipt or backdates consent.
update public.rr_lease_loads set status='delivered',billing_channel='FIRSTLINE_FACTORED' where load_number='123456';
insert into rr_lease_private.company_billing_events(load_id,carrier_user_id,status,invoice_number,amount_cents,invoiced_at,source,revision,sent_reference)
 values('00000000-0000-4000-8000-000000000030',auth.uid(),'invoiced','NEX-123456',200000,now()-interval '3 hours','outlook',1,'<original@example.invalid>');
insert into rr_dispatch_private.firstline_receipt_evidence(owner_id,message_id,invoice_number,subject,received_at,status,parent_id,load_hint,auth_pass)
 values(auth.uid(),'early','NEX-123456','Automatic reply: Narta Express LLC | Invoice NEX-123456 | Load 123456',
        now()-interval '2 hours','recognized','<provider@example.invalid>','123456',true);
set local role authenticated;
do $$begin
 if public.rr_company_intake_learning_status()->'receipts'->0->>'beforeAuto' is distinct from 'false'
  then raise exception 'No opt-in time available';end if;
 if not public.rr_company_firstline_set_auto(true) then raise exception 'Fixture opt-in failed';end if;
end $$;
reset role;
do $$declare r jsonb:=public.rr_company_intake_learning_status()->'receipts'->0;begin
 if r->>'beforeAuto' is distinct from 'true' or r->>'status' is distinct from 'source_review'
    or r->>'sourceKey' is distinct from 'NEX-123456:1' or r->>'operatorId' is distinct from '00000000-0000-4000-8000-000000000020'
    or r->>'loadId' is distinct from '00000000-0000-4000-8000-000000000030' then raise exception 'Incorrect pending reply scope %',r;end if;
 if rr_dispatch_private.firstline_promote(auth.uid(),'early') then raise exception 'Promoted old reply';end if;
 update rr_dispatch_private.firstline_receipt_evidence set auth_pass=false where message_id='early';
 if public.rr_company_intake_learning_status()->'receipts'->0->>'beforeAuto' is distinct from 'false'
  then raise exception 'Unauthenticated receipt given early reply hint';end if;
 update rr_dispatch_private.firstline_receipt_evidence set auth_pass=true,load_hint='987654' where message_id='early';
 r:=public.rr_company_intake_learning_status()->'receipts'->0;
 if r->>'beforeAuto' is distinct from 'false' or r->>'sourceKey' is not null then raise exception 'Wrong load associated';end if;
 update rr_dispatch_private.firstline_receipt_control set enabled_at=now()-interval '2 hours' where owner_id=auth.uid();
 update rr_dispatch_private.firstline_receipt_evidence set load_hint='123456' where message_id='early';
 if public.rr_company_intake_learning_status()->'receipts'->0->>'beforeAuto' is distinct from 'false'
  then raise exception 'Boundary receipt treated as old';end if;
 if exists(select 1 from public.rr_lease_audit_events where event_type='COMPANY_PACKET_RECEIVED')
    or exists(select 1 from rr_lease_private.company_billing_events where status<>'invoiced')
    or exists(select 1 from rr_dispatch_private.firstline_receipt_evidence where applied_at is not null)
    then raise exception 'Review changed billing or recorded a receipt';end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
do $$declare checks jsonb:=public.rr_company_intake_learning_status()->'ratePreflight';begin
 if checks->'issues' is distinct from '[]'::jsonb or checks->>'failed' is distinct from '0' then raise exception 'Cross-office issues';end if;
 if public.rr_company_intake_learning_status()->'receipts' is distinct from '[]'::jsonb then raise exception 'Cross-office receipts';end if;
end $$;
reset role;
rollback;
