-- Additional synthetic source shapes for learned mail intake.
alter table public.rr_lease_documents add column is_current boolean not null default true;
alter table public.rr_lease_loads add column billing_channel text default 'FIRSTLINE_FACTORED';
create table if not exists rr_lease_private.ratecon_test_loads(load_id uuid);
create table public.rr_lease_factoring(load_id uuid primary key,invoice_no text);
create table public.rr_lease_factoring_events(id uuid primary key default gen_random_uuid(),carrier_user_id uuid,operator_id uuid,load_id uuid,event_type text,review_status text,invoice_reference text,amount_cents bigint,event_at timestamptz,reverses_id uuid);
create table rr_lease_private.company_billing_events(load_id uuid,carrier_user_id uuid,status text,invoice_number text,amount_cents bigint,invoiced_at timestamptz,source text,revision int,sent_reference text,receipt_reference text,received_at timestamptz,primary key(load_id,revision));
create view rr_lease_private.current_company_billing as select distinct on(load_id) * from rr_lease_private.company_billing_events order by load_id,revision desc;
create table public.rr_lease_audit_events(id bigint generated always as identity,operator_id uuid,entity_type text,entity_id uuid,event_type text,actor_id uuid,db_role text,after_data jsonb,created_at timestamptz default clock_timestamp());
create function rr_lease_private.lock_company_team(p_owner uuid) returns void language sql as $$select pg_advisory_xact_lock(hashtextextended(p_owner::text,0))$$;
