-- Disposable synthetic database. No production data or external calls.
create role anon nologin; create role authenticated nologin; create role service_role nologin;
create schema auth; create schema rr_ai_private; create schema rr_dispatch_private; create schema rr_lease_private; create schema cron;
create table auth.users(id uuid primary key,email_confirmed_at timestamptz,is_anonymous boolean default false,deleted_at timestamptz,banned_until timestamptz);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth,rr_ai_private,rr_dispatch_private to authenticated,service_role;
create function rr_dispatch_private.layout_owner(p_write boolean) returns uuid language sql stable as $$select auth.uid()$$;
create table cron.jobs(name text primary key,spec text,command text);
create function cron.schedule(text,text,text) returns bigint language sql as $$insert into cron.jobs values($1,$2,$3);select 1::bigint$$;
create table rr_ai_private.control(owner_id uuid primary key);
create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,driver_user_id uuid,company_archived_at timestamptz,driver_name text,arrival_driver_changed_at timestamptz,workspace_kind text default 'leased');
create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_number text,broker_name text,load_type text,status text,
 cancelled_at timestamptz,updated_at timestamptz,gross_cents bigint,broker_rules jsonb default '{}',billing_channel text default 'FIRSTLINE_FACTORED',
 workflow_route_changed_at timestamptz,payment_deadline date,settlement_id uuid,steps jsonb default '[]');
create table public.rr_lease_settlements(id uuid primary key,operator_id uuid,status text,paid_at timestamptz,payment_reference text,payment_amount_cents bigint);
create table public.rr_lease_settlement_snapshots(settlement_id uuid primary key,operator_id uuid,issued_at timestamptz,net_cents bigint);
create table public.rr_lease_documents(id uuid primary key default gen_random_uuid(),load_id uuid,kind text,is_ready boolean default true,is_current boolean default true);
create table rr_lease_private.ratecon_test_loads(load_id uuid);
create table public.rr_lease_factoring(load_id uuid primary key,status text,invoice_no text,amount_cents bigint,sent_reference text,sent_at timestamptz,funded_at timestamptz,funding_reference text);
create table public.rr_lease_factoring_events(id uuid primary key default gen_random_uuid(),carrier_user_id uuid,operator_id uuid,load_id uuid,
 event_type text,review_status text,invoice_reference text,amount_cents bigint,event_at timestamptz,reverses_id uuid);
create table public.rr_lease_audit_events(id bigint generated always as identity,operator_id uuid,entity_type text,entity_id uuid,event_type text,after_data jsonb,created_at timestamptz default clock_timestamp());
create table rr_lease_private.company_billing_events(load_id uuid,carrier_user_id uuid,status text,invoice_number text,amount_cents bigint,invoiced_at timestamptz,
 paid_at timestamptz,source text,revision int,sent_reference text,receipt_reference text,received_at timestamptz,primary key(load_id,revision));
create view rr_lease_private.current_company_billing as select distinct on(load_id) * from rr_lease_private.company_billing_events order by load_id,revision desc;
create table rr_lease_private.company_packet_attempts(claim_id uuid primary key,load_id uuid,owner_id uuid,invoice_number text,total_cents bigint);
create table rr_lease_private.company_resend_invoice_receipts(claim_id uuid,load_id uuid,provider_status text,changed_at timestamptz);
create table rr_lease_private.terminal_stop_progress(load_id uuid,stop_key text,checked_in_at timestamptz,handled_at timestamptz,broker_ok_at timestamptz,primary key(load_id,stop_key));
create table rr_lease_private.driver_stop_completions(load_id uuid,stop_key text,done_at timestamptz,primary key(load_id,stop_key));
create table rr_lease_private.pickup_effective_filings(document_id uuid,stop_key text,attachment_kind text,filed_at timestamptz);
create table rr_lease_private.driver_stop_pods(document_id uuid,load_id uuid,stop_key text,attached_at timestamptz);
create function rr_lease_private.route_stops(l public.rr_lease_loads) returns setof jsonb language sql stable as $$select value from jsonb_array_elements(l.steps)$$;
create function rr_lease_private.terminal_stop_rules(l public.rr_lease_loads,s jsonb) returns jsonb language sql stable as $$select jsonb_build_object('awaitBrokerOk',coalesce(s->'awaitBrokerOk','false'::jsonb))$$;
create table rr_lease_private.test_detention(arrival_id uuid,load_id uuid,operator_id uuid,stop_key text,notify_at timestamptz,contacted_at timestamptz,broker_rule boolean,check_in_at timestamptz);
create function rr_lease_private.detention_stops(p_load_id uuid,p_user_id uuid) returns setof rr_lease_private.test_detention language sql stable as $$select * from rr_lease_private.test_detention where load_id=p_load_id$$;
create table rr_lease_private.test_lumper(load_id uuid,paid_cents bigint,approved boolean);
create function rr_lease_private.lumper_rate_snapshot(p_load_id uuid) returns jsonb language sql stable as $$select jsonb_build_object('paid_cents',coalesce(sum(paid_cents),0)) from rr_lease_private.test_lumper where load_id=p_load_id$$;
create function rr_lease_private.lumper_current_approval(p_load_id uuid) returns jsonb language sql stable as $$select jsonb_build_object('verified',true) from rr_lease_private.test_lumper where load_id=p_load_id and approved limit 1$$;
create table rr_dispatch_private.broker_driver_requirements(id uuid primary key,owner_id uuid,load_id uuid,operator_id uuid,driver_id uuid,
 stop_key text,phase text,created_at timestamptz,driver_confirmed_at timestamptz,source_received_at timestamptz,claimed_at timestamptz,mail_status text,provider_id uuid);
create table rr_dispatch_private.broker_operational_review(owner_id uuid,load_id uuid,message_id text,sender text,received_at timestamptz,items jsonb,analyzed_at timestamptz,error_code text);
create table rr_dispatch_private.rate_layouts(owner_id uuid);
create table rr_dispatch_private.broker_requirement_memory(owner_id uuid);
create table rr_dispatch_private.rate_mail_files(owner_id uuid,filed_document_id uuid);
create table rr_ai_private.health_recoveries(owner_id uuid);
insert into auth.users(id,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000000001',now()),('00000000-0000-4000-8000-000000000002',now()),('00000000-0000-4000-8000-000000000003',now());
insert into rr_ai_private.control values('00000000-0000-4000-8000-000000000001');
insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,driver_name) values
 ('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','Synthetic Driver'),
 ('00000000-0000-4000-8000-000000000020','00000000-0000-4000-8000-000000000002',null,'Other office');
