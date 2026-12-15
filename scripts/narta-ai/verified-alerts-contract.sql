-- psql -X -v ON_ERROR_STOP=1 -f scripts/narta-ai/verified-alerts-contract.sql
-- Run in a fresh, disposable PostgreSQL cluster. No real users or services.
do $$ begin
 if to_regnamespace('rr_ai_private') is not null or to_regnamespace('auth') is not null
    or to_regclass('public.rr_lease_loads') is not null then
   raise exception 'Requires an empty synthetic database';
 end if;
end $$;
\ir operations-fixture.sql

alter table public.rr_lease_loads add column actual_delivery_date date, add column pod_received_at timestamptz;
alter table public.rr_lease_factoring add column claim_id uuid;
alter table rr_lease_private.company_packet_attempts add column status text,add column billing_revision int,add column packet_sha256 text;
alter table rr_lease_private.company_resend_invoice_receipts add column submitted_at timestamptz;
create table public.rr_lease_mail_events(load_id uuid,document_id uuid,rejected_at timestamptz);
create table rr_dispatch_private.firstline_receipt_evidence(owner_id uuid,applied_load_id uuid,invoice_number text,applied_source_revision int,
 submission_sha256 text,auth_pass bool,status text,submission_transport text,applied_at timestamptz,received_at timestamptz,message_id text);
-- Isolate the pre-existing submission verifier: its answer must be required even if all fields look correct.
create function rr_dispatch_private.firstline_submission_matches(uuid,text,uuid,int) returns boolean language sql stable as $$
 select $1='00000000-0000-4000-8000-000000000001' and $2='verified-original'
   and $3='00000000-0000-4000-8000-000000000100' and $4=1
$$;
create table rr_lease_private.company_invoice_resend_drafts(owner_id uuid,load_id uuid,claim_id uuid,previous_claim_id uuid,status text);
create table rr_lease_private.company_invoice_bounce_evidence(claim_id uuid,load_id uuid,received_at timestamptz);
create table rr_lease_private.pickup_mail_packets(id uuid primary key,load_id uuid,source text,status text,changed_at timestamptz,
 stop_key text,document_ids uuid[],sent_parts int,part_ends int[]);
create table rr_lease_private.pod_mail_outbox(document_id uuid primary key,load_id uuid,carrier_user_id uuid,status text,changed_at timestamptz);
create table rr_lease_private.driver_stop_arrivals(id uuid primary key,load_id uuid,carrier_user_id uuid,broker_status text,arrived_at timestamptz);
create table rr_lease_private.lumper_rate_requests(id uuid primary key,load_id uuid,status text,changed_at timestamptz);
create table rr_dispatch_private.broker_watch_state(owner_id uuid,next_run timestamptz,last_success timestamptz,error_code text);
create table rr_dispatch_private.broker_watch_authorization(owner_id uuid);
create table rr_ai_private.reservations(id uuid,owner_id uuid,settled_at timestamptz,created_at timestamptz);
alter table rr_ai_private.health_recoveries rename to fixture_stub_health_recoveries;
\ir ../../supabase/migrations/20261213162000_narta_system_health.sql
\ir ../../supabase/migrations/20261213164000_narta_pickup_finish_health.sql
\ir ../../supabase/migrations/20261214001500_narta_autonomous_operations.sql

-- Before the change, three issues are open despite exact evidence.
do $$
declare
 office uuid:='00000000-0000-4000-8000-000000000001';
 op uuid:='00000000-0000-4000-8000-000000000010';
 lid uuid:='00000000-0000-4000-8000-000000000100';
 claim uuid:=gen_random_uuid(); bol uuid:=gen_random_uuid(); pod uuid:=gen_random_uuid();
begin
 insert into public.rr_lease_loads(id,operator_id,load_number,broker_name,load_type,status,updated_at,gross_cents,
   workflow_route_changed_at,actual_delivery_date,pod_received_at,steps)
 values(lid,op,'876543','Synthetic Broker','FREIGHT','assigned',now(),20000,
   now()-interval '7 days',(now() at time zone 'America/Chicago')::date-2,now()-interval '2 days',
   jsonb_build_array(jsonb_build_object('key','pick','kind','pickup','at',now()-interval '4 days'),
                     jsonb_build_object('key','drop','kind','delivery','at',now()-interval '3 days')));
 insert into rr_lease_private.driver_stop_completions values(lid,'pick',now()-interval '4 days');
 insert into public.rr_lease_documents values(bol,lid,'supporting',true,false),(pod,lid,'pod',true,true);
 insert into rr_lease_private.pickup_effective_filings values(bol,'pick','bol',now()-interval '4 days');
 insert into rr_lease_private.driver_stop_pods values(pod,lid,'drop',now()-interval '2 days');
 insert into rr_lease_private.company_billing_events(load_id,carrier_user_id,status,invoice_number,amount_cents,invoiced_at,source,revision,sent_reference)
 values(lid,office,'invoiced','NEX-876543',20000,now()-interval '1 day','outlook',1,'Outlook accepted '||claim);
 insert into rr_lease_private.company_packet_attempts values(claim,lid,office,'NEX-876543',20000,'accepted',0,repeat('a',64));
 insert into rr_lease_private.company_invoice_bounce_evidence values(claim,lid,now()-interval '8 hours');
 insert into rr_lease_private.company_resend_invoice_receipts values(claim,lid,'submitted',now()-interval '6 hours',now()-interval '6 hours');
 insert into rr_dispatch_private.firstline_receipt_evidence values(office,lid,'NEX-876543',1,repeat('a',64),true,'recognized','domain',
   now()-interval '3 hours',now()-interval '4 hours','verified-original');
 perform rr_ai_private.ops_scan(office);
 perform rr_ai_private.refresh_health(office);
 if (select count(*) from rr_ai_private.ops_cases where state='open' and rule_code in ('appointment_review','bol_unlinked'))<>2
     or not exists(select from rr_ai_private.health_cases where state='open' and reason='bounce_recorded') then
   raise exception 'Failed to reproduce open warnings';
 end if;
end $$;

\ir ../../supabase/migrations/20261215032841_narta_verified_alerts.sql
\ir ../../supabase/migrations/20261215032841_narta_verified_alerts.sql

begin;
create temporary view checks as
 select d.* from rr_ai_private.control c cross join lateral
 rr_ai_private.ops_evaluate(rr_ai_private.ops_snapshot_data(c.owner_id,now()),now()) d;
create temporary view receipt_checks as
 select d.* from rr_ai_private.control c cross join lateral
 rr_ai_private.health_observations(c.owner_id,now()) d where module='invoice_delivery';
create function pg_temp.require(p_condition boolean,p_label text) returns void language plpgsql as $$
 begin if p_condition is not true then raise exception 'Failed: %',p_label; end if; end $$;
select pg_temp.require(not exists(
 select from pg_proc p cross join unnest(array['anon','authenticated','service_role']) roles(r)
 where p.pronamespace='rr_ai_private'::regnamespace and p.proname in ('ops_snapshot_data','ops_evaluate','health_observations')
 and (p.prosecdef or p.provolatile<>'s' or has_function_privilege(roles.r,p.oid,'EXECUTE'))),'private invoker-only readers');
select pg_temp.require(not exists(
 select from rr_ai_private.ops_cases where state='verified_recovered') and not exists(select from rr_ai_private.health_recoveries),
 'migration itself never modifies cases');
select rr_ai_private.ops_scan(owner_id),rr_ai_private.refresh_health(owner_id) from rr_ai_private.control;
select rr_ai_private.ops_scan(owner_id),rr_ai_private.refresh_health(owner_id) from rr_ai_private.control;
select pg_temp.require((select count(*)=1 from rr_ai_private.ops_history where transition='recovered' and proof='current_stop_bol')
 and (select count(*)=1 from rr_ai_private.ops_history where transition='recovered' and proof='delivered_invoiced_with_stop_pods')
 and (select count(*)=1 from rr_ai_private.health_recoveries where proof='verified_firstline_packet_receipt'),
 'one recovery per proven case across retries');
select pg_temp.require((select status='assigned' from public.rr_lease_loads)
 and not exists(select from rr_lease_private.driver_stop_completions where stop_key='drop')
 and (select count(*)=1 from rr_lease_private.company_invoice_bounce_evidence)
 and (select status='invoiced' from rr_lease_private.current_company_billing)
 and (select provider_status='submitted' from rr_lease_private.company_resend_invoice_receipts),
 'no fabricated check-in, delivery, payment, or provider status');

-- Each weak or conflicting signal must independently block recovery.
update rr_lease_private.pickup_effective_filings set stop_key='different';
select pg_temp.require(exists(select from checks where rule_code='bol_unlinked' and state='issue'),'wrong pickup');
update rr_lease_private.pickup_effective_filings set stop_key='pick',attachment_kind='photo';
select pg_temp.require(exists(select from checks where rule_code='bol_unlinked' and state='issue'),'wrong classification');
update rr_lease_private.pickup_effective_filings set attachment_kind='bol',filed_at=now()-interval '8 days';
select pg_temp.require(exists(select from checks where rule_code='bol_unlinked' and state='issue'),'older assignment');
update rr_lease_private.pickup_effective_filings set filed_at=now()-interval '4 days';
insert into public.rr_lease_mail_events select load_id,id,now() from public.rr_lease_documents;
select pg_temp.require(exists(select from checks where rule_code='bol_unlinked' and state='issue')
 and exists(select from checks where rule_code='appointment_review' and state='issue'),'rejected attachments');
update public.rr_lease_mail_events set rejected_at=null;
update public.rr_lease_loads set steps=steps||'[{"kind":"delivery","key":"drop2"}]'::jsonb;
select pg_temp.require(exists(select from checks where rule_code='appointment_review' and state='issue'),'partial POD coverage');
-- The load's earlier POD timestamp is insufficient for a later delivery.
-- Only a qualifying original per stop at invoice time can retire the alert.
savepoint second_drop;
with second_pod as (
 insert into public.rr_lease_documents(load_id,kind,is_ready,is_current)
 select id,'pod',true,true from public.rr_lease_loads returning id,load_id
)
insert into rr_lease_private.driver_stop_pods select id,load_id,'drop2',now()-interval '3 hours' from second_pod;
select pg_temp.require(exists(select from checks where rule_code='appointment_review' and state='issue')
 and exists(select from checks where rule_code='pod_unlinked' and stop_key='drop2' and state='clear'),
 'late POD remains linked without proving billing followed all drops');
with early_pod as (
 insert into public.rr_lease_documents(load_id,kind,is_ready,is_current)
 select id,'pod',true,true from public.rr_lease_loads returning id,load_id
)
insert into rr_lease_private.driver_stop_pods select id,load_id,'drop2',now()-interval '36 hours' from early_pod;
select pg_temp.require(exists(select from checks where rule_code='appointment_review' and stop_key='drop'
 and proof='delivered_invoiced_with_stop_pods'),'additional late page does not invalidate earlier proof');
insert into public.rr_lease_mail_events select load_id,document_id,now() from rr_lease_private.driver_stop_pods
 where stop_key='drop2' and attached_at<now()-interval '1 day';
select pg_temp.require(exists(select from checks where rule_code='appointment_review' and state='issue'),
 'rejected early POD cannot substitute for an eligible original');
rollback to second_drop;
update public.rr_lease_loads set steps=steps-2,actual_delivery_date=(now() at time zone 'America/Chicago')::date;
select pg_temp.require(exists(select from checks where rule_code='appointment_review' and state='issue'),'same-day appointment evidence');
update public.rr_lease_loads set actual_delivery_date=(now() at time zone 'America/Chicago')::date-2;
update rr_lease_private.company_billing_events set carrier_user_id=gen_random_uuid();
select pg_temp.require(exists(select from checks where rule_code='appointment_review' and state='issue'),'different billing owner');
update rr_lease_private.company_billing_events set carrier_user_id=(select owner_id from rr_ai_private.control);
update rr_lease_private.company_billing_events set sent_reference='Outlook accepted '||gen_random_uuid();
select pg_temp.require((select reason='bounce_recorded' from receipt_checks),'different billing claim with same packet');
update rr_lease_private.company_billing_events set sent_reference='Outlook accepted '||(select claim_id from rr_lease_private.company_packet_attempts);
update rr_dispatch_private.firstline_receipt_evidence set auth_pass=false;
select pg_temp.require((select reason='bounce_recorded' from receipt_checks),'unauthenticated');
update rr_dispatch_private.firstline_receipt_evidence set auth_pass=true,submission_sha256=repeat('b',64);
select pg_temp.require((select reason='bounce_recorded' from receipt_checks),'different packet');
update rr_dispatch_private.firstline_receipt_evidence set submission_sha256=repeat('a',64),message_id='unverified';
select pg_temp.require((select reason='bounce_recorded' from receipt_checks),'failed exact submission check');
update rr_dispatch_private.firstline_receipt_evidence set message_id='verified-original',applied_at=null;
select pg_temp.require((select reason='bounce_recorded' from receipt_checks),'recognized but unapplied');
update rr_dispatch_private.firstline_receipt_evidence set applied_at=now()-interval '3 hours';
select pg_temp.require((select proof='verified_firstline_packet_receipt' from receipt_checks),'restored exact proof');
-- A provider may report successful delivery after FirstLine has replied.
update rr_lease_private.company_resend_invoice_receipts set provider_status='delivered',changed_at=now()-interval '2 hours';
select rr_ai_private.refresh_health(owner_id) from rr_ai_private.control;
select pg_temp.require((select proof='verified_firstline_packet_receipt' from receipt_checks)
 and exists(select from rr_ai_private.health_cases where module='invoice_delivery' and state='recovered' and episode=1),
 'later positive provider update does not reopen the old bounce');
savepoint positive_delivery;
update rr_lease_private.company_invoice_bounce_evidence set received_at=now()-interval '1 hour';
select pg_temp.require((select reason='bounce_recorded' from receipt_checks),'newer bounce defeats a prior receipt');
rollback to positive_delivery;
update rr_lease_private.company_invoice_bounce_evidence set received_at=now()-interval '5 hours';
select pg_temp.require((select reason='bounce_recorded' from receipt_checks),'bounce after submission and before reply');
rollback to positive_delivery;
update rr_lease_private.company_resend_invoice_receipts set submitted_at=null;
select pg_temp.require((select reason='bounce_recorded' from receipt_checks),'missing submission time');
rollback to positive_delivery;
update rr_lease_private.company_resend_invoice_receipts set provider_status='bounced';
select pg_temp.require((select reason='bounce_recorded' from receipt_checks),'provider failure');
rollback to positive_delivery;
update rr_lease_private.company_packet_attempts set status='review';
select pg_temp.require((select reason='bounce_recorded' from receipt_checks),'unaccepted packet');
rollback to positive_delivery;
update rr_lease_private.company_billing_events set revision=revision+1;
select pg_temp.require((select reason='bounce_recorded' from receipt_checks),'changed billing revision');
rollback to positive_delivery;
update rr_lease_private.company_resend_invoice_receipts set provider_status='submitted';
select pg_temp.require((select reason='bounce_recorded' from receipt_checks),'later submission update is not delivery proof');
rollback to positive_delivery;
update rr_lease_private.company_resend_invoice_receipts set provider_status='submitted',changed_at=submitted_at;
insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,after_data,created_at)
 select operator_id,'load',id,'COMPANY_PACKET_DELIVERY_DISPUTED','{"invoice":"NEX-876543","billingRevision":1}',now()-interval '1 hour'
 from public.rr_lease_loads;
select rr_ai_private.refresh_health(owner_id) from rr_ai_private.control;
select pg_temp.require(exists(select from rr_ai_private.health_cases where module='invoice_delivery' and state='open' and episode=2)
 and (select count(*)=1 from rr_ai_private.health_recoveries where proof='verified_firstline_packet_receipt'),
 'newer dispute reopens the case and preserves its first recovery');
rollback;
