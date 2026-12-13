-- Disposable database fixture only.
create role anon nologin;create role authenticated nologin;create role service_role nologin;
create schema auth;create schema rr_dispatch_private;
grant usage on schema rr_dispatch_private to authenticated;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,company_archived_at timestamptz);
create table public.rr_lease_loads(id uuid primary key,operator_id uuid,status text);
create table rr_dispatch_private.fixture_evidence(owner_id uuid,item jsonb);
create function rr_dispatch_private.layout_owner(boolean) returns uuid language sql as $$
 select case when auth.uid()='00000000-0000-4000-8000-000000000002'::uuid then '00000000-0000-4000-8000-000000000001'::uuid else auth.uid() end
$$;
create function rr_dispatch_private.broker_operational_inbox() returns jsonb language sql as $$
 select coalesce(jsonb_agg(item),'[]') from rr_dispatch_private.fixture_evidence where owner_id=auth.uid()
$$;
insert into auth.users values ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000002'),('00000000-0000-4000-8000-000000000003');
insert into public.rr_lease_operators values ('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000001',null),('00000000-0000-4000-8000-000000000011','00000000-0000-4000-8000-000000000003',null);
insert into public.rr_lease_loads values ('00000000-0000-4000-8000-000000000020','00000000-0000-4000-8000-000000000010','assigned'),
('00000000-0000-4000-8000-000000000021','00000000-0000-4000-8000-000000000010','delivered'),
('00000000-0000-4000-8000-000000000022','00000000-0000-4000-8000-000000000011','assigned');
insert into rr_dispatch_private.fixture_evidence values
('00000000-0000-4000-8000-000000000001','{"loadId":"00000000-0000-4000-8000-000000000020","messageId":"m1","quote":"Send the BOL","category":"loaded_documents","receivedAt":"2026-12-13T10:00:00Z"}'),
('00000000-0000-4000-8000-000000000001','{"loadId":"00000000-0000-4000-8000-000000000020","messageId":"m2","quote":"send the BOL","category":"loaded_documents","receivedAt":"2026-12-13T11:00:00Z"}'),
('00000000-0000-4000-8000-000000000001','{"loadId":"00000000-0000-4000-8000-000000000021","messageId":"m3","quote":"POD attached","category":"pod","receivedAt":"2026-12-13T09:00:00Z"}'),
('00000000-0000-4000-8000-000000000003','{"loadId":"00000000-0000-4000-8000-000000000022","messageId":"m4","quote":"Other company","category":"updates","receivedAt":"2026-12-13T09:00:00Z"}');
