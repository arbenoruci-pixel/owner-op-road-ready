-- Synthetic source shapes for the isolated PostgreSQL health contract.
create schema rr_lease_private; create schema cron;
create table cron.jobs(name text,spec text,command text);
create function cron.schedule(text,text,text) returns bigint language sql as $$insert into cron.jobs values($1,$2,$3);select 1::bigint$$;
create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_type text,load_number text,cancelled_at timestamptz);
create table public.rr_lease_factoring(load_id uuid,claim_id uuid,status text);
create table rr_lease_private.company_invoice_resend_drafts(owner_id uuid,load_id uuid,claim_id uuid,previous_claim_id uuid,status text);
create table rr_lease_private.company_resend_invoice_receipts(claim_id uuid primary key,load_id uuid,provider_status text,submitted_at timestamptz,changed_at timestamptz);
create table rr_lease_private.company_invoice_bounce_evidence(claim_id uuid,load_id uuid,received_at timestamptz);
create table rr_lease_private.pickup_mail_packets(id uuid primary key,load_id uuid,source text,status text,changed_at timestamptz);
create table rr_lease_private.pod_mail_outbox(document_id uuid primary key,load_id uuid,carrier_user_id uuid,status text,changed_at timestamptz);
create table rr_lease_private.driver_stop_arrivals(id uuid primary key,load_id uuid,carrier_user_id uuid,broker_status text,arrived_at timestamptz);
create table rr_lease_private.lumper_rate_requests(id uuid primary key,load_id uuid,status text,changed_at timestamptz);
create table rr_dispatch_private.broker_driver_requirements(id uuid primary key,owner_id uuid,load_id uuid,mail_status text,claimed_at timestamptz,created_at timestamptz,provider_id uuid);
alter table rr_dispatch_private.broker_watch_state add column next_run timestamptz;
create table rr_dispatch_private.broker_watch_authorization(owner_id uuid);
insert into public.rr_lease_operators values('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000003',null,null);
insert into public.rr_lease_loads values('00000000-0000-4000-8000-000000000030','00000000-0000-4000-8000-000000000004','FREIGHT','123456',null),
 ('00000000-0000-4000-8000-000000000031','00000000-0000-4000-8000-000000000005','FREIGHT','other-company',null),
 ('00000000-0000-4000-8000-000000000032','00000000-0000-4000-8000-000000000004','FREIGHT','TEST-001',null);

-- Extra source shapes for the pickup-completion observation only.
alter table public.rr_lease_loads add column status text default 'assigned',add column workflow_route_changed_at timestamptz,add column test_stops jsonb default '[]'::jsonb;
alter table rr_lease_private.pickup_mail_packets add column stop_key text,add column document_ids uuid[],add column sent_parts integer default 0,add column part_ends integer[];
create table rr_lease_private.terminal_stop_progress(load_id uuid,stop_key text,checked_in_at timestamptz,handled_at timestamptz,broker_ok_at timestamptz,primary key(load_id,stop_key));
create table rr_lease_private.driver_stop_completions(load_id uuid,stop_key text,done_at timestamptz,primary key(load_id,stop_key));
create function rr_lease_private.route_stops(l public.rr_lease_loads) returns setof jsonb language sql stable as $$select value from jsonb_array_elements(l.test_stops)$$;
create function rr_lease_private.terminal_stop_rules(l public.rr_lease_loads,s jsonb) returns jsonb language sql stable as $$select s->'terminalRules'$$;
