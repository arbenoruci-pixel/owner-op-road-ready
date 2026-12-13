-- Disposable synthetic database only.
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create schema rr_lease_private;
create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,company_archived_at timestamptz);
create table public.rr_lease_loads(id uuid primary key,operator_id uuid);
create table public.rr_lease_documents(id uuid primary key,load_id uuid,kind text,is_current boolean,is_ready boolean,mime_type text,sha256 text);
create table rr_lease_private.company_packet_attempts(claim_id uuid primary key,load_id uuid,owner_id uuid,status text,packet_document_id uuid,packet_sha256 text,invoice_number text,total_cents bigint,sources jsonb);
create table rr_lease_private.company_billing_events(load_id uuid,carrier_user_id uuid,revision int,status text,source text,invoice_number text,amount_cents bigint,received_at timestamptz);
create view rr_lease_private.current_company_billing as select * from rr_lease_private.company_billing_events;
create table rr_lease_private.company_resend_invoice_receipts(claim_id uuid primary key,load_id uuid,provider_message_id text unique);
create table rr_lease_private.company_invoice_bounce_evidence(claim_id uuid,load_id uuid,billing_revision int,recorded_at timestamptz);
create table rr_lease_private.company_invoice_resend_drafts(load_id uuid,status text,checked_at timestamptz);
create table rr_lease_private.company_scan_versions(document_id uuid,load_id uuid,carrier_user_id uuid,revision int,original_sha256 text,sha256 text,pdf bytea,byte_size int);
create table public.rr_lease_audit_events(operator_id uuid,entity_type text,entity_id uuid,event_type text,actor_id uuid,db_role text,after_data jsonb,created_at timestamptz default clock_timestamp());
-- Mimic the actual browser-only company lock; a service call has no auth.uid().
create function rr_lease_private.lock_company_team(p_owner uuid) returns void language plpgsql as $$begin
  if auth.uid() is distinct from p_owner then raise insufficient_privilege using message='Company access unavailable';end if;
end$$;
create function rr_lease_private.step2c_lock_carrier(p_carrier uuid) returns void language plpgsql as $$begin
  if p_carrier is null or not exists(select from public.rr_lease_operators where carrier_user_id=p_carrier) then raise insufficient_privilege using message='Carrier required';end if;
  perform pg_advisory_xact_lock(hashtextextended('rr-step2c-carrier:'||p_carrier::text,0));
end$$;
create function rr_lease_private.invoice_resend_context(uuid,uuid,uuid,int,text,boolean) returns jsonb language sql as $$
  select jsonb_build_object('status','valid','number','NEX-100','amountCents',200000,'pdf','JVBERi0xLjQKJSVFT0Y=')
$$;
insert into public.rr_lease_operators values('00000000-0000-4000-8000-000000000010','adfe5868-3256-4fc4-80a3-27acb7c77404',null);
insert into public.rr_lease_loads values('00000000-0000-4000-8000-000000000020','00000000-0000-4000-8000-000000000010');
insert into public.rr_lease_documents values
 ('00000000-0000-4000-8000-000000000030','00000000-0000-4000-8000-000000000020','invoice',true,true,'application/pdf',repeat('a',64)),
 ('00000000-0000-4000-8000-000000000040','00000000-0000-4000-8000-000000000020','ratecon',true,true,'application/pdf',repeat('b',64));
insert into rr_lease_private.company_packet_attempts values('00000000-0000-4000-8000-000000000050','00000000-0000-4000-8000-000000000020','adfe5868-3256-4fc4-80a3-27acb7c77404',
 'accepted','00000000-0000-4000-8000-000000000030',repeat('a',64),'NEX-100',200000,
 jsonb_build_array(jsonb_build_object('id','00000000-0000-4000-8000-000000000040','revision',0,'sha256',repeat('b',64))));
insert into rr_lease_private.company_billing_events values('00000000-0000-4000-8000-000000000020','adfe5868-3256-4fc4-80a3-27acb7c77404',1,'invoiced','outlook','NEX-100',200000,null);
