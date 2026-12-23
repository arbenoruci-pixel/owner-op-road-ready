-- Disposable PostgreSQL only. An accepted claim, a provider UUID and a mail
-- Message-ID are different identifiers, even for the same exact PDF.
begin;
update rr_ai_private.control set enabled=false;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select public.rr_company_broker_watch_enable(true);
select public.rr_company_firstline_set_auto(true);
reset role;
select set_config('request.jwt.claim.sub','',true);
update rr_dispatch_private.broker_watch_state set lease_id='00000000-0000-4000-8000-000000000260',
 lease_until=now()+interval '10 minutes',window_end=now();
update rr_dispatch_private.firstline_receipt_control set enabled_at=now()-interval '1 hour';
update public.rr_lease_loads set status='delivered' where load_number='123456';

insert into rr_lease_private.company_packet_attempts(claim_id,owner_id,load_id,invoice_number,billing_revision,
 total_cents,packet_document_id,packet_sha256,status,claimed_at,finished_at)
values('00000000-0000-4000-8000-000000000301','00000000-0000-4000-8000-000000000001',
 '00000000-0000-4000-8000-000000000030','NEX-123456',0,200000,
 '00000000-0000-4000-8000-000000000302',repeat('a',64),'accepted',now()-interval '95 seconds',now()-interval '90 seconds');
insert into public.rr_lease_documents(id,load_id,kind,is_ready,sha256)
 select packet_document_id,load_id,'invoice',true,packet_sha256 from rr_lease_private.company_packet_attempts;
insert into rr_lease_private.company_billing_events(load_id,carrier_user_id,status,invoice_number,amount_cents,
 invoiced_at,source,revision,sent_reference)
 select load_id,owner_id,'invoiced',invoice_number,total_cents,finished_at,'outlook',billing_revision+1,
  'Outlook accepted '||claim_id from rr_lease_private.company_packet_attempts;
insert into rr_lease_private.company_resend_invoice_receipts(claim_id,load_id,provider_message_id,submitted_at)
 select claim_id,load_id,'00000000-0000-4000-8000-000000000303',now()-interval '91 seconds'
 from rr_lease_private.company_packet_attempts;

-- Keep setup/assertions privileged, but exercise the public mailbox APIs using
-- the same worker permissions and empty user identity as the scheduled job.
create function pg_temp.check_ack(
 label text,expected boolean,proof jsonb default '{}',authenticated_sender boolean default true,
 received timestamptz default now()-interval '10 seconds',transport text default 'domain',retry boolean default false,
 title text default null
) returns void language plpgsql as $$
declare
 lease uuid:='00000000-0000-4000-8000-000000000260';
 subject_ text:=coalesce(title,'Automatic reply: Narta Express LLC | Invoice NEX-123456 | Load 123456');
 parent text:=case transport when 'domain' then '<original@email.amazonses.com>' else '<original@outlook.com>' end;
 before_ int; after_ int; result boolean; submitted jsonb; billing jsonb;
begin
 select jsonb_agg(b) into billing from rr_lease_private.company_billing_events b;
 select count(*) into before_ from public.rr_lease_audit_events where event_type='COMPANY_PACKET_RECEIVED';
 if retry then
  update rr_dispatch_private.firstline_receipt_evidence set next_attempt=now()
   where message_id=label and status='recognized' and applied_at is null and attempts<3 and next_attempt>now();
  if not found then raise exception 'Receipt not retained for retry';end if;
 else
  insert into rr_dispatch_private.firstline_receipt_evidence(owner_id,message_id,invoice_number,subject,received_at)
  values('00000000-0000-4000-8000-000000000001',label,'NEX-123456',subject_,received);
 end if;
 submitted:=jsonb_build_object('parentId',parent,'transport',transport,'sentAt',now()-interval '92 seconds',
  'packetSha256',repeat('a',64),'rateSha256',null)||proof;
 set local role service_role;
 if auth.uid() is not null then raise exception 'Worker has a user identity';end if;
 if (label='domain' or retry) and not exists(select from jsonb_array_elements(public.rr_firstline_pending(lease)) m
  where m->>'messageId'=label and m->>'verifySubmission'='true') then raise exception 'Worker did not request original proof';end if;
 if label in ('off','pre-opt-in') and exists(select from jsonb_array_elements(public.rr_firstline_pending(lease)) m
  where m->>'messageId'=label and m->>'verifySubmission'='true') then raise exception 'Unrequested original read';end if;
 result:=public.rr_firstline_record(lease,label,jsonb_build_object('format','firstline_ack_v1',
  'invoiceNumber','NEX-123456','subject',subject_,'receivedAt',received,'receiptId','<'||label||'@example.invalid>',
  'parentId',parent,'loadHint','123456','authPass',authenticated_sender,'submission',submitted),null);
 reset role;
 select count(*) into after_ from public.rr_lease_audit_events where event_type='COMPANY_PACKET_RECEIVED';
 if (expected and result is not true) or after_<>before_+expected::int
   or exists(select from rr_dispatch_private.firstline_receipt_evidence where message_id=label and applied_at is not null)<>expected
   or (expected and not exists(select from rr_dispatch_private.firstline_receipt_evidence where message_id=label
     and applied_load_id='00000000-0000-4000-8000-000000000030' and applied_source_revision=1))
 then raise exception 'Unexpected receipt promotion for %',label;end if;
 if billing is distinct from (select jsonb_agg(b) from rr_lease_private.company_billing_events b)
   or exists(select from public.rr_lease_factoring_events) or exists(select from net.requests)
 then raise exception 'Unexpected financial or external side effect for %',label;end if;
end $$;

savepoint original;
select pg_temp.check_ack('domain',true);
select pg_temp.check_ack('duplicate',false);
set local role authenticated;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $$begin
 if not exists(select from jsonb_array_elements(public.rr_company_intake_learning_status()->'receipts') r
  where r->>'invoiceNumber'='NEX-123456' and r->>'status'='confirmed_exact')
 then raise exception 'Verified domain receipt missing from intake status';end if;
end $$;
rollback to original;

-- Missing CC on the first poll retains the receipt. A later poll can verify it.
select pg_temp.check_ack('delayed',false,null);
select pg_temp.check_ack('delayed',true,retry=>true);
rollback to original;
select pg_temp.check_ack('no-copy',false,null);
select pg_temp.check_ack('no-copy',false,null,retry=>true);
select pg_temp.check_ack('no-copy',false,null,retry=>true);
update rr_dispatch_private.firstline_receipt_evidence set next_attempt=now() where message_id='no-copy';
do $$begin
 if not exists(select from rr_dispatch_private.firstline_receipt_evidence
  where message_id='no-copy' and attempts=3 and status='recognized' and applied_at is null)
  or jsonb_array_length(public.rr_firstline_pending('00000000-0000-4000-8000-000000000260'))<>0
 then raise exception 'Missing copy did not stop after three attempts';end if;
end $$;
rollback to original;

-- A matching invoice number alone never authorizes a receipt.
select pg_temp.check_ack('unverified',false,authenticated_sender=>false);
select pg_temp.check_ack('unlinked',false,null);
select pg_temp.check_ack('wrong-parent',false,'{"parentId":"<unrelated@email.amazonses.com>"}');
select pg_temp.check_ack('wrong-pdf',false,jsonb_build_object('packetSha256',repeat('b',64)));
select pg_temp.check_ack('unexpected-rate',false,jsonb_build_object('rateSha256',repeat('c',64)));
select pg_temp.check_ack('wrong-time',false,jsonb_build_object('sentAt',now()-interval '30 minutes'));
select pg_temp.check_ack('future',false,received=>now()+interval '1 hour');
select pg_temp.check_ack('wrong-transport',false,transport=>'outlook');
rollback to original;
update rr_dispatch_private.firstline_receipt_control set auto_confirm_exact=false,enabled_at=null;
select pg_temp.check_ack('off',false);
update rr_dispatch_private.firstline_receipt_control set auto_confirm_exact=true,enabled_at=now();
select pg_temp.check_ack('pre-opt-in',false);
rollback to original;
update rr_lease_private.company_packet_attempts set total_cents=200001;
select pg_temp.check_ack('wrong-amount',false);
rollback to original;
update rr_lease_private.company_packet_attempts set billing_revision=1;
select pg_temp.check_ack('wrong-revision',false);
rollback to original;
update rr_lease_private.company_packet_attempts set owner_id='00000000-0000-4000-8000-000000000002';
select pg_temp.check_ack('other-owner',false);
rollback to original;
update rr_lease_private.company_resend_invoice_receipts set provider_status='bounced';
select pg_temp.check_ack('provider-bounce',false);
rollback to original;
insert into rr_lease_private.company_invoice_bounce_evidence(claim_id,load_id,billing_revision,original_message_id)
 select claim_id,load_id,1,'<original@email.amazonses.com>' from rr_lease_private.company_packet_attempts;
select pg_temp.check_ack('bounced-parent',false);
rollback to original;
insert into rr_lease_private.company_invoice_resend_drafts(claim_id,owner_id,load_id,billing_revision,status)
 select gen_random_uuid(),owner_id,load_id,1,'review' from rr_lease_private.company_packet_attempts;
select pg_temp.check_ack('conflicting-resend',false);
rollback to original;
update rr_lease_private.company_billing_events set status='paid';
select pg_temp.check_ack('already-paid',false);
rollback to original;
update public.rr_lease_loads set cancelled_at=now();
select pg_temp.check_ack('cancelled',false);
rollback to original;
delete from rr_lease_private.company_resend_invoice_receipts;
select pg_temp.check_ack('missing-provider',false);
select pg_temp.check_ack('outlook',true,transport=>'outlook');
rollback to original;

-- Simulate a delayed message, followed by an overlapping scan. Only one
-- evidence row can exist for an immutable message ID.
update rr_dispatch_private.firstline_receipt_control set checked_through=now()-interval '15 minutes';
do $$
declare
 lease uuid:='00000000-0000-4000-8000-000000000260';
 win jsonb; subj text:='Automatic reply: Invoice NEX-03-0123456 | Sample Transport, Inc. | Narta Express LLC | $2,000.00';
begin
 if rr_dispatch_private.firstline_subject(subj) is distinct from 'NEX-03-0123456'
    or rr_dispatch_private.firstline_subject(subj||' | 1 of 2') is not null
    or rr_dispatch_private.firstline_subject(replace(subj,'Sample','NEX-9')) is not null
    or rr_dispatch_private.firstline_subject(replace(subj,'Sample','Supplemental')) is not null
    or rr_dispatch_private.firstline_subject(replace(subj,'2,000','20,00')) is not null
 then raise exception 'Invoice-first recognition failed';end if;
 for i in 1..2 loop
  win:=public.rr_firstline_window(lease);
  if (win->>'from')::timestamptz is distinct from now()-interval '45 minutes'
     or public.rr_firstline_discover(lease,(win->>'from')::timestamptz,(win->>'through')::timestamptz,
     jsonb_build_array(jsonb_build_object('messageId','late','invoiceNumber','NEX-03-0123456',
       'subject',subj,'receivedAt',now()-interval '20 minutes')),null) is not true
  then raise exception 'Overlapping discovery failed';end if;
  update rr_dispatch_private.firstline_receipt_control set checked_through=now()-interval '15 minutes';
 end loop;
 if (select count(*) from rr_dispatch_private.firstline_receipt_evidence where message_id='late')<>1
 then raise exception 'Duplicate discovery';end if;
end $$;
rollback to original;

delete from rr_lease_private.company_resend_invoice_receipts;
do $$
declare subj text:='Automatic reply: Invoice NEX-123456 | Sample Transport, Inc. | Narta Express LLC | $2,000.00';
begin
 perform pg_temp.check_ack('wrong-total',false,transport=>'outlook',title=>replace(subj,'2,000','2,001'));
 perform pg_temp.check_ack('wrong-file',false,jsonb_build_object('packetSha256',repeat('b',64)),transport=>'outlook',title=>subj);
 perform pg_temp.check_ack('missing-packet',false,null,transport=>'outlook',title=>subj);
 perform pg_temp.check_ack('invoice-first',true,transport=>'outlook',title=>subj);
 perform pg_temp.check_ack('invoice-first-again',false,transport=>'outlook',title=>subj);
end $$;
rollback to original;

-- The original bounced. The recovery reused the original claim ID and PDF,
-- optionally adding a new rate confirmation. It has its own reopened audit.
update rr_lease_private.company_packet_attempts set claimed_at=now()-interval '2 days',finished_at=now()-interval '2 days'+interval '3 seconds';
update rr_lease_private.company_billing_events set invoiced_at=(select finished_at from rr_lease_private.company_packet_attempts);
insert into rr_lease_private.company_saved_domain_resends(claim_id,owner_id,load_id,document_id,billing_revision,
 packet_sha256,rate_sha256,status,claimed_at,finished_at)
 select claim_id,owner_id,load_id,packet_document_id,1,packet_sha256,repeat('c',64),'submitted',
 now()-interval '95 seconds',now()-interval '89 seconds' from rr_lease_private.company_packet_attempts;
insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,after_data,created_at)
 select operator_id,'load',id,'COMPANY_PACKET_BOUNCED','{"invoice":"NEX-123456","billingRevision":1}',now()-interval '1 day'
 from public.rr_lease_loads where load_number='123456';
select pg_temp.check_ack('still-bounced',false,jsonb_build_object('rateSha256',repeat('c',64)));
insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,actor_id,after_data,created_at)
 select operator_id,'load',id,'COMPANY_PACKET_DELIVERY_DISPUTED','00000000-0000-4000-8000-000000000001',
 jsonb_build_object('invoice','NEX-123456','billingRevision',1,'assertion','provider_resubmitted',
  'ownerReference','Verified domain resend submitted: '||provider_message_id),now()-interval '90 seconds'
 from public.rr_lease_loads join rr_lease_private.company_resend_invoice_receipts on load_id=id;
select pg_temp.check_ack('missing-rate',false);
savepoint recovery;
insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,after_data)
 select operator_id,'load',id,'COMPANY_PACKET_DELIVERY_DISPUTED','{"invoice":"NEX-123456","billingRevision":1}'
 from public.rr_lease_loads where load_number='123456';
select pg_temp.check_ack('later-dispute',false,jsonb_build_object('rateSha256',repeat('c',64)));
rollback to recovery;
select pg_temp.check_ack('recovery',true,jsonb_build_object('rateSha256',repeat('c',64)));
do $$begin
 if (select count(*) from public.rr_lease_audit_events)<>3
  or not exists(select from public.rr_lease_audit_events where event_type='COMPANY_PACKET_RECEIVED'
   and after_data->>'invoice'='NEX-123456' and after_data->>'billingRevision'='1' and actor_id is null)
 then raise exception 'Incorrect recovery audit';end if;
end $$;
rollback;
