\set ON_ERROR_STOP on
create role anon nologin;
create role authenticated nologin;
create schema auth;
create schema storage;
grant usage on schema public,auth,storage to authenticated,anon;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant execute on function auth.uid() to authenticated,anon;
create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid not null,driver_user_id uuid,workspace_kind text,company_archived_at timestamptz);
create table public.rr_lease_wallet_documents(id uuid primary key,operator_id uuid not null,category text,title text,file_name text,mime_type text,byte_size integer,sha256 text,chunk_count integer,is_ready boolean,is_current boolean,issued_on date,expires_on date,created_at timestamptz default now(),unique(operator_id,id));
create table public.rr_lease_loads(id uuid primary key,operator_id uuid,status text,actual_delivery_date date,pickup_at timestamptz);
create table public.rr_lease_documents(id uuid primary key,load_id uuid,is_ready boolean,created_at timestamptz);
create table public.rr_driver_tool_records(id uuid primary key,operator_id uuid,kind text,record_date date);
create table public.road_ready_account_workspaces(user_id uuid primary key,revision bigint,payload jsonb,updated_at timestamptz);
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(bucket_id text,name text,primary key(bucket_id,name));
alter table storage.objects enable row level security;
grant select,insert,update,delete on storage.objects to authenticated;
alter table rr_lease_operators enable row level security;
grant select on rr_lease_operators to authenticated;
create policy own_operator on rr_lease_operators for select to authenticated using (auth.uid() in (carrier_user_id,driver_user_id));
alter table rr_driver_tool_records enable row level security;
grant select on rr_driver_tool_records to authenticated;
create policy own_maintenance on rr_driver_tool_records for select to authenticated using (exists(select 1 from rr_lease_operators o where o.id=operator_id));
alter table rr_lease_wallet_documents enable row level security;
grant select on rr_lease_wallet_documents to authenticated;
create policy own_wallet on rr_lease_wallet_documents for select to authenticated using (exists(select from rr_lease_operators o where o.id=operator_id));
insert into rr_lease_operators values
 ('10000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001',null,'carrier',null),
 ('10000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001','leased',null),
 ('10000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000002','leased',null),
 ('10000000-0000-0000-0000-000000000004','20000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000003','leased',now());
insert into road_ready_account_workspaces values('20000000-0000-0000-0000-000000000001',5,jsonb_build_object('records',jsonb_build_object(
 '["day","driver_primary","2026-01-01"]',jsonb_build_object('certifyStatus','Certified','eventsByDay',jsonb_build_array(jsonb_build_object('status','OFF','startMin',0,'endMin',1440))),
 '["day","other_driver","2026-01-01"]',jsonb_build_object('certifyStatus','Needs signature','eventsByDay','[]'::jsonb))),now());

-- Mirror the existing production operator display field used by deadline summaries.
alter table public.rr_lease_operators add column driver_name text not null default 'Fixture driver';

-- Minimal existing arrival source shape; no live data or queue logic.
create schema rr_lease_private;
alter table public.rr_lease_loads add column load_number text,add column broker_rules jsonb default '{}'::jsonb;
create table rr_lease_private.driver_stop_arrivals(id uuid primary key,load_id uuid,carrier_user_id uuid,stop_key text,kind text,driver_name text,actor uuid,arrived_at timestamptz,reported_at timestamptz,status text);
insert into public.rr_lease_loads(id,operator_id,status,load_number,broker_rules) values
 ('50000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','delivered','REAL-1','{}'),
 ('50000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','cancelled','TEST-1','{}'),
 ('50000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000003','delivered','OTHER-1','{}');
insert into rr_lease_private.driver_stop_arrivals values
 ('60000000-0000-0000-0000-000000000001','50000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','pickup','pickup','Fixture owner','20000000-0000-0000-0000-000000000001','2026-01-01T16:00:00Z','2026-01-01T16:01:00Z','accepted'),
 ('60000000-0000-0000-0000-000000000002','50000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000001','pickup','pickup','Fixture owner','20000000-0000-0000-0000-000000000001','2026-01-01T16:00:00Z','2026-01-01T16:01:00Z','accepted'),
 ('60000000-0000-0000-0000-000000000003','50000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000002','pickup','pickup','Other driver','30000000-0000-0000-0000-000000000002','2026-01-01T16:00:00Z','2026-01-01T16:01:00Z','accepted');

alter table public.rr_lease_documents add column kind text;

alter table public.rr_lease_wallet_documents add column slot_key text;
