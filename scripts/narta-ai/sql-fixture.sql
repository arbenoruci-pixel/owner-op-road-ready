-- Disposable PostgreSQL only. No production data or credentials.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema auth;create schema extensions;create schema rr_dispatch_private;
create extension pgcrypto with schema extensions;
create table auth.users(id uuid primary key,email_confirmed_at timestamptz);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth to authenticated;
create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,driver_user_id uuid,company_archived_at timestamptz);
create function rr_dispatch_private.layout_owner(boolean) returns uuid language sql stable as $$select auth.uid()$$;
create table rr_dispatch_private.rate_layouts(owner_id uuid);
create table rr_dispatch_private.broker_requirement_memory(owner_id uuid);
create table rr_dispatch_private.rate_checks(owner_id uuid,completed_at timestamptz);
create table rr_dispatch_private.broker_watch_state(owner_id uuid,last_success timestamptz,checked_through timestamptz,error_code text);
insert into auth.users values ('00000000-0000-4000-8000-000000000001',now()),('00000000-0000-4000-8000-000000000002',now()),('00000000-0000-4000-8000-000000000003',now());
insert into public.rr_lease_operators values ('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002',null);
insert into rr_dispatch_private.rate_layouts values ('00000000-0000-4000-8000-000000000001'),('00000000-0000-4000-8000-000000000003');
