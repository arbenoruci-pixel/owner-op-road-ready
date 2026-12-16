-- Disposable synthetic PostgreSQL, never a live migration.
-- Apply scripts/narta-ai/operations-fixture.sql and 20261214001500_narta_autonomous_operations.sql,
-- then this fixture, the operations_review migration and operations-queue-contract.sql.
alter table public.rr_lease_loads add column actual_delivery_date date,add column pod_received_at timestamptz,add column tonu_confirmation_id uuid;
alter table public.rr_lease_documents add column file_name text,add column created_at timestamptz default now(),add column sha256 text;
create table public.rr_lease_mail_events(load_id uuid,document_id uuid,carrier_user_id uuid,rejected_at timestamptz,verified_for_billing boolean,sha256 text);
create table public.rr_lease_ledger_entries(id uuid,operator_id uuid,load_id uuid,entry_type text,status text,approved_by uuid,amount_cents bigint,source_document_id uuid,reversal_of_id uuid,created_at timestamptz default now());
create table rr_lease_private.driver_stop_arrivals(id uuid,load_id uuid,stop_key text,actor uuid,kind text,arrived_at timestamptz,carrier_user_id uuid);
create table rr_lease_private.detention_stop_updates(arrival_id uuid,contacted_at timestamptz,check_in_at timestamptz);
create table rr_lease_private.step3_decisions(carrier_user_id uuid,entity_id uuid,kind text,payload jsonb);
create table rr_lease_private.delivery_lumper_reports(load_id uuid,stop_key text,payer text,amount_cents bigint,reported_at timestamptz);
create table rr_lease_private.lumper_rate_requests(load_id uuid,stop_key text,status text,provider_id uuid,changed_at timestamptz);
