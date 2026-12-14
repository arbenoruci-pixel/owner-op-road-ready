-- Additional synthetic source shapes for learned mail intake.
alter table public.rr_lease_documents add column is_current boolean not null default true;
alter table public.rr_lease_loads add column billing_channel text default 'FIRSTLINE_FACTORED';
create table if not exists rr_lease_private.ratecon_test_loads(load_id uuid);
create table public.rr_lease_factoring(load_id uuid primary key,invoice_no text);
create table public.rr_lease_factoring_events(id uuid primary key default gen_random_uuid(),carrier_user_id uuid,operator_id uuid,load_id uuid,event_type text,review_status text,invoice_reference text,amount_cents bigint,event_at timestamptz,reverses_id uuid);
create table rr_lease_private.company_billing_events(load_id uuid,carrier_user_id uuid,status text,invoice_number text,amount_cents bigint,invoiced_at timestamptz,source text,revision int,sent_reference text,receipt_reference text,received_at timestamptz,primary key(load_id,revision));
create view rr_lease_private.current_company_billing as select distinct on(load_id) * from rr_lease_private.company_billing_events order by load_id,revision desc;
create table public.rr_lease_audit_events(id bigint generated always as identity,operator_id uuid,entity_type text,entity_id uuid,event_type text,actor_id uuid,db_role text,after_data jsonb,created_at timestamptz default clock_timestamp());
-- Mirror the two distinct lock contexts. A mailbox worker has no user JWT.
create function rr_lease_private.lock_company_team(p_owner uuid) returns void language plpgsql as $$
begin
 if auth.uid() is null or auth.uid()<>p_owner then raise insufficient_privilege;end if;
 perform pg_advisory_xact_lock(hashtextextended(p_owner::text,0));
end $$;
create function rr_lease_private.step2c_lock_carrier(p_carrier uuid) returns void language plpgsql as $$
begin
 perform pg_advisory_xact_lock(hashtextextended('rr-step2c-carrier:'||p_carrier::text,0));
 perform 1 from public.rr_lease_operators where carrier_user_id=p_carrier for share;
 if not found then raise insufficient_privilege;end if;
end $$;

-- Narrow synthetic copies of the existing invoice transport records.
create table rr_lease_private.company_packet_attempts(
 claim_id uuid primary key,load_id uuid,owner_id uuid,invoice_number text,billing_revision int,
 total_cents bigint,packet_sha256 text,packet_document_id uuid,status text,claimed_at timestamptz,finished_at timestamptz
);
create table rr_lease_private.company_resend_invoice_receipts(
 claim_id uuid primary key,load_id uuid,provider_message_id text unique,recipient text default 'ffg@firstlinefundinggroup.com',
 provider_status text default 'submitted',submitted_at timestamptz,changed_at timestamptz default clock_timestamp()
);
create table rr_lease_private.company_saved_domain_resends(
 claim_id uuid primary key,load_id uuid,owner_id uuid,document_id uuid,billing_revision int,
 packet_sha256 text,rate_sha256 text,status text,claimed_at timestamptz,finished_at timestamptz
);
create table rr_lease_private.company_invoice_bounce_evidence(
 claim_id uuid,load_id uuid,billing_revision int,original_message_id text unique,sent_at timestamptz,received_at timestamptz,status text
);
create table rr_lease_private.company_invoice_resend_drafts(
 claim_id uuid primary key,owner_id uuid,load_id uuid,document_id uuid,billing_revision int,
 sha256 text,status text,created_at timestamptz,checked_at timestamptz
);
