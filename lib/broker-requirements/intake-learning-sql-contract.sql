begin;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select public.rr_company_broker_watch_enable(true);
do $$begin
 if public.rr_company_intake_learning_status()->>'autoConfirmExact'<>'false' then raise exception 'Auto receipt must default off';end if;
end $$;
reset role;
update public.rr_lease_loads set status='delivered',billing_channel='FIRSTLINE_FACTORED' where load_number='123456';
insert into public.rr_lease_loads(id,operator_id,load_number,load_type,status,billing_channel) values
 ('00000000-0000-4000-8000-000000000201','00000000-0000-4000-8000-000000000020','987654','FREIGHT','delivered','FIRSTLINE_FACTORED'),
 ('00000000-0000-4000-8000-000000000202','00000000-0000-4000-8000-000000000020','999999','FREIGHT','delivered','FIRSTLINE_FACTORED');
insert into rr_lease_private.company_billing_events(load_id,carrier_user_id,status,invoice_number,amount_cents,invoiced_at,source,revision,sent_reference) values
 ('00000000-0000-4000-8000-000000000030','00000000-0000-4000-8000-000000000001','invoiced','NEX-123456',200000,now()-interval '3 hours','outlook',1,'<original@example.invalid>'),
 ('00000000-0000-4000-8000-000000000201','00000000-0000-4000-8000-000000000001','invoiced','NEX-987654',300000,now()-interval '3 hours','outlook',1,'<different@example.invalid>'),
 ('00000000-0000-4000-8000-000000000202','00000000-0000-4000-8000-000000000001','invoiced','NEX-999999',400000,now()-interval '3 hours','outlook',1,'<third@example.invalid>');
update rr_dispatch_private.broker_watch_state set lease_id='00000000-0000-4000-8000-000000000260',lease_until=now()+interval '10 minutes',window_end=now() where owner_id='00000000-0000-4000-8000-000000000001';
do $$declare lease uuid:='00000000-0000-4000-8000-000000000260'; win jsonb; at_ timestamptz:=now()-interval '2 minutes'; subj text:='Automatic reply: Narta Express LLC | Invoice NEX-123456 | Load 123456';begin
 win:=public.rr_firstline_window(lease);
 if (win->>'from')::timestamptz<>now()-interval '7 days' then raise exception 'Independent backfill window missing';end if;
 if not public.rr_firstline_discover(lease,(win->>'from')::timestamptz,(win->>'through')::timestamptz,
  jsonb_build_array(jsonb_build_object('messageId','mail-1','invoiceNumber','NEX-123456','subject',subj,'receivedAt',at_)),null) then raise exception 'Discovery failed';end if;
 if jsonb_array_length(public.rr_firstline_pending(lease))<>1 then raise exception 'Durable receipt queue failed';end if;
 if not public.rr_firstline_record(lease,'mail-1',jsonb_build_object('format','firstline_ack_v1','invoiceNumber','NEX-123456','subject',subj,'receivedAt',at_,'receiptId','<receipt1@example.invalid>','parentId','<original@example.invalid>','loadHint','123456','authPass',true,'webLink','https://outlook.live.com/owa/?ItemID=example'),null) then raise exception 'Receipt evidence failed';end if;
 if exists(select 1 from public.rr_lease_audit_events) then raise exception 'Default shadow wrote billing';end if;
 if rr_dispatch_private.firstline_subject(subj||' | 1 of 2') is not null then raise exception 'Multipart receipt accepted';end if;
end $$;
set local role authenticated;
do $$begin
 if public.rr_company_intake_learning_status()->'receipts'->0->>'status'<>'exact_review' then raise exception 'Exact review missing';end if;
 if not public.rr_company_firstline_set_auto(true) then raise exception 'Owner opt-in failed';end if;
end $$;
reset role;
-- Synthetic opt-in precedes fresh messages only.
update rr_dispatch_private.firstline_receipt_control set enabled_at=now()-interval '1 minute';
insert into rr_dispatch_private.firstline_receipt_evidence(owner_id,message_id,invoice_number,subject,received_at) values
 ('00000000-0000-4000-8000-000000000001','mail-2','NEX-123456','Automatic reply: Narta Express LLC | Invoice NEX-123456 | Load 123456',now()-interval '10 seconds'),
 ('00000000-0000-4000-8000-000000000001','mail-3','NEX-987654','Automatic reply: Narta Express LLC | Invoice NEX-987654 | Load 987654',now()-interval '10 seconds'),
 ('00000000-0000-4000-8000-000000000001','mail-4','NEX-999999','Automatic reply: Narta Express LLC | Invoice NEX-999999 | Load 999999',now()-interval '10 seconds');
do $$declare lease uuid:='00000000-0000-4000-8000-000000000260'; e record;begin
 for e in select * from rr_dispatch_private.firstline_receipt_evidence where message_id in ('mail-2','mail-3','mail-4') loop
  if not public.rr_firstline_record(lease,e.message_id,jsonb_build_object('format','firstline_ack_v1','invoiceNumber',e.invoice_number,'subject',e.subject,
    'receivedAt',e.received_at,'receiptId','<'||e.message_id||'@example.invalid>','parentId',case e.message_id when 'mail-2' then '<original@example.invalid>' when 'mail-4' then '<third@example.invalid>' else '<unlinked-provider@example.invalid>' end,
    'loadHint',substring(e.invoice_number from 5),'authPass',e.message_id<>'mail-4'),null) then raise exception 'Receipt recording failed';end if;
 end loop;
 if (select count(*) from public.rr_lease_audit_events where event_type='COMPANY_PACKET_RECEIVED')<>1 then raise exception 'Exact opt-in did not record exactly one acknowledgment';end if;
 if exists(select 1 from public.rr_lease_audit_events where after_data->>'invoice'<>'NEX-123456' or after_data->>'billingRevision'<>'1') then raise exception 'Wrong invoice updated';end if;
 if exists(select 1 from rr_lease_private.company_billing_events where status<>'invoiced') then raise exception 'Financial state mutated';end if;
 if rr_dispatch_private.firstline_promote('00000000-0000-4000-8000-000000000001','mail-2') then raise exception 'Duplicate promotion';end if;
 if rr_dispatch_private.firstline_promote('00000000-0000-4000-8000-000000000001','mail-1') then raise exception 'Old message promoted after enable';end if;
 if has_function_privilege('authenticated','public.rr_firstline_record(uuid,text,jsonb,text)','execute') then raise exception 'Client can forge receipt';end if;
end $$;
-- Prior receipt evidence stays in history when the current invoice changes,
-- is disputed, or the invoice number is reused by a different load.
set local role authenticated;
do $$begin
 if not exists(select 1 from jsonb_array_elements(public.rr_company_intake_learning_status()->'receipts') x
   where x->>'invoiceNumber'='NEX-123456' and x->>'status'='confirmed_exact') then raise exception 'Current confirmed receipt missing';end if;
end $$;
reset role;
insert into rr_dispatch_private.firstline_receipt_evidence(owner_id,message_id,invoice_number,subject,received_at)
 values('00000000-0000-4000-8000-000000000001','mail-duplicate','NEX-123456','Automatic reply: Narta Express LLC | Invoice NEX-123456 | Load 123456',now()-interval '5 seconds');
do $$declare e rr_dispatch_private.firstline_receipt_evidence;begin
 select * into e from rr_dispatch_private.firstline_receipt_evidence where message_id='mail-duplicate';
 if not public.rr_firstline_record('00000000-0000-4000-8000-000000000260',e.message_id,
  jsonb_build_object('format','firstline_ack_v1','invoiceNumber',e.invoice_number,'subject',e.subject,'receivedAt',e.received_at,
   'receiptId','<mail-duplicate@example.invalid>','parentId','<original@example.invalid>','loadHint','123456','authPass',true),null) then raise exception 'Duplicate source evidence not retained';end if;
 if (select count(*) from public.rr_lease_audit_events where event_type='COMPANY_PACKET_RECEIVED')<>1 then raise exception 'Second receipt duplicated acknowledgment';end if;
end $$;
insert into rr_lease_private.company_billing_events(load_id,carrier_user_id,status,invoice_number,amount_cents,invoiced_at,source,revision,sent_reference)
 values('00000000-0000-4000-8000-000000000030','00000000-0000-4000-8000-000000000001','invoiced','NEX-123456',210000,now(),'outlook',2,'<corrected@example.invalid>');
set local role authenticated;
do $$begin
 if exists(select 1 from jsonb_array_elements(public.rr_company_intake_learning_status()->'receipts') x
   where x->>'invoiceNumber'='NEX-123456' and x->>'status'='confirmed_exact') then raise exception 'Old receipt confirmed corrected invoice';end if;
 if not exists(select 1 from jsonb_array_elements(public.rr_company_intake_learning_status()->'receipts') x
   where x->>'invoiceNumber'='NEX-123456' and x->>'status'='historical_ack') then raise exception 'Historical acknowledgment lost';end if;
end $$;
reset role;
delete from rr_lease_private.company_billing_events where load_id='00000000-0000-4000-8000-000000000030' and revision=2;
insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,after_data)
 values('00000000-0000-4000-8000-000000000020','load','00000000-0000-4000-8000-000000000030','COMPANY_PACKET_DELIVERY_DISPUTED',jsonb_build_object('invoice','NEX-123456','billingRevision','1'));
set local role authenticated;
do $$begin
 if exists(select 1 from jsonb_array_elements(public.rr_company_intake_learning_status()->'receipts') x
   where x->>'invoiceNumber'='NEX-123456' and x->>'status'='confirmed_exact') then raise exception 'Later dispute ignored by receipt status';end if;
end $$;
reset role;
delete from public.rr_lease_audit_events where event_type='COMPANY_PACKET_DELIVERY_DISPUTED';
-- Reused invoice numbers must remain ambiguous, preserving only prior history.
insert into rr_lease_private.company_billing_events(load_id,carrier_user_id,status,invoice_number,amount_cents,invoiced_at,source,revision,sent_reference)
 values('00000000-0000-4000-8000-000000000201','00000000-0000-4000-8000-000000000001','invoiced','NEX-123456',200000,now()-interval '3 hours','outlook',2,'<original@example.invalid>');
set local role authenticated;
do $$begin
 if exists(select 1 from jsonb_array_elements(public.rr_company_intake_learning_status()->'receipts') x
   where x->>'invoiceNumber'='NEX-123456' and x->>'status'='confirmed_exact') then raise exception 'Reused invoice number trusted';end if;
end $$;
reset role;
delete from rr_lease_private.company_billing_events where load_id='00000000-0000-4000-8000-000000000201' and revision=2;
insert into rr_dispatch_private.rate_mail_messages(owner_id,message_id,subject,sender,received_at,mode,scanned_at)
values('00000000-0000-4000-8000-000000000001','rate-learn','Rate Confirmation','dispatch@broker.example',now(),'strong',now());
insert into rr_dispatch_private.rate_mail_files(id,owner_id,message_id,attachment_id,name,byte_size) values
 ('00000000-0000-4000-8000-000000000270','00000000-0000-4000-8000-000000000001','rate-learn','file-1','rate-1.pdf',1000),
 ('00000000-0000-4000-8000-000000000271','00000000-0000-4000-8000-000000000001','rate-learn','file-2','rate-2.pdf',2000),
 ('00000000-0000-4000-8000-000000000272','00000000-0000-4000-8000-000000000001','rate-learn','file-3','rate-3.pdf',3000),
 ('00000000-0000-4000-8000-000000000273','00000000-0000-4000-8000-000000000001','rate-learn','file-4','rate-large.pdf',8000000);
insert into public.rr_lease_documents(id,load_id,kind,is_ready,sha256) values
 ('00000000-0000-4000-8000-000000000280','00000000-0000-4000-8000-000000000030','ratecon',true,repeat('a',64)),
 ('00000000-0000-4000-8000-000000000281','00000000-0000-4000-8000-000000000030','ratecon',true,repeat('b',64)),
 ('00000000-0000-4000-8000-000000000282','00000000-0000-4000-8000-000000000201','ratecon',true,repeat('b',64));
do $$declare lease uuid:='00000000-0000-4000-8000-000000000260';begin
 if jsonb_array_length(public.rr_rate_preflight_pending(lease))<>2 then raise exception 'Preflight bound failed';end if;
 if not public.rr_rate_preflight_record(lease,'00000000-0000-4000-8000-000000000270',repeat('a',64),null) then raise exception 'Unique preflight failed';end if;
 if not public.rr_rate_preflight_record(lease,'00000000-0000-4000-8000-000000000271',repeat('b',64),null) then raise exception 'Ambiguous preflight failed';end if;
 if not public.rr_rate_preflight_record(lease,'00000000-0000-4000-8000-000000000272',repeat('c',64),null) then raise exception 'New PDF preflight failed';end if;
 if public.rr_rate_preflight_record(lease,'00000000-0000-4000-8000-000000000273',repeat('d',64),null) then raise exception 'Oversized preflight permitted';end if;
 if (select filed_document_id from rr_dispatch_private.rate_mail_files where id='00000000-0000-4000-8000-000000000270')<>'00000000-0000-4000-8000-000000000280'::uuid then raise exception 'Unique PDF not deduplicated';end if;
 if exists(select 1 from rr_dispatch_private.rate_mail_files where id in ('00000000-0000-4000-8000-000000000271','00000000-0000-4000-8000-000000000272') and filed_document_id is not null) then raise exception 'Unsafe automatic filing';end if;
 if public.rr_rate_mail_digest('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000271',repeat('b',64))->>'status'<>'ambiguous' then raise exception 'Interactive digest bypassed ambiguity';end if;
end $$;
set local role authenticated;
do $$declare v jsonb:=public.rr_company_intake_learning_status();begin
 if v->'ratePreflight'->>'duplicateFiled'<>'1' or v->'ratePreflight'->>'ambiguous'<>'1' or v->'ratePreflight'->>'readyForReader'<>'1' then raise exception 'Learning metrics wrong';end if;
 if not public.rr_company_firstline_set_auto(false) then raise exception 'Owner off switch failed';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$begin
 if public.rr_company_firstline_set_auto(true) is not false then raise exception 'Other office enabled mail automation';end if;
 if jsonb_array_length(public.rr_company_intake_learning_status()->'receipts')<>0 then raise exception 'Cross-office receipt exposure';end if;
end $$;
reset role;
rollback;
