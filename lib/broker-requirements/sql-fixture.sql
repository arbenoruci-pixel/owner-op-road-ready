-- Standalone synthetic PostgreSQL fixture; never run this against production.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema auth;
create schema rr_dispatch_private;
create schema rr_lease_private;
create schema extensions;
create schema vault;
create schema cron;
create schema net;
create extension pgcrypto with schema extensions;
create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,is_anonymous boolean default false,
  deleted_at timestamptz,banned_until timestamptz);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth,rr_dispatch_private to authenticated,service_role;
create table rr_lease_private.operator_mail_sender(singleton boolean, sender_email text,subject_id text,grant_id uuid,
  revision uuid,invoice_drafts_consent boolean);
create table rr_lease_private.carrier_intake_mailboxes(carrier_user_id uuid,email text);
create table vault.decrypted_secrets(id uuid primary key,decrypted_secret text);
create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,driver_user_id uuid,company_archived_at timestamptz,driver_name text);
create table public.rr_lease_loads(id uuid primary key,operator_id uuid references public.rr_lease_operators(id),
  load_number text,load_type text,status text,cancelled_at timestamptz,updated_at timestamptz default now(),pickup_at timestamptz,delivery_at timestamptz,steps jsonb default '[]',broker_rules jsonb default '{}');
create table cron.jobs(name text,spec text,command text);
create function cron.schedule(text,text,text) returns bigint language sql as $$insert into cron.jobs values($1,$2,$3);select 1::bigint$$;
create table net.requests(url text,body jsonb,timeout_milliseconds int);
create function net.http_post(url text,body jsonb,timeout_milliseconds int) returns bigint language sql as
  $$insert into net.requests values(url,body,timeout_milliseconds);select 1::bigint$$;
create function rr_dispatch_private.layout_owner(p_write boolean) returns uuid language plpgsql security invoker set search_path='' as $$
declare who uuid:=auth.uid();
begin
  if who not in ('00000000-0000-4000-8000-000000000001'::uuid,'00000000-0000-4000-8000-000000000002'::uuid) or who is null
    then raise exception 'Company access required' using errcode='42501';end if;
  return who;
end $$;
revoke all on function rr_dispatch_private.layout_owner(boolean) from public,anon,authenticated,service_role;
insert into auth.users(id,email,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000000001','nartaexpress@hotmail.com',now()),
 ('00000000-0000-4000-8000-000000000002','other@example.invalid',now());
insert into rr_lease_private.carrier_intake_mailboxes values('00000000-0000-4000-8000-000000000001','nartaexpress@hotmail.com');
insert into rr_lease_private.operator_mail_sender values(true,'nartaexpress@hotmail.com','synthetic-subject',
 '00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000011',true);
insert into vault.decrypted_secrets values('00000000-0000-4000-8000-000000000010','synthetic-grant');
insert into public.rr_lease_operators(id,carrier_user_id,driver_name) values
 ('00000000-0000-4000-8000-000000000020','00000000-0000-4000-8000-000000000001','Test Driver');
insert into public.rr_lease_loads(id,operator_id,load_number,load_type,status,steps,broker_rules) values
 ('00000000-0000-4000-8000-000000000030','00000000-0000-4000-8000-000000000020','123456','FREIGHT','assigned','[]','{"brokerEmail":"dispatch@broker.example"}');

create function rr_lease_private.pickup_bol_recipient(l public.rr_lease_loads) returns text language sql immutable as $$select lower(l.broker_rules->>'brokerEmail')$$;

create table public.rr_lease_documents(id uuid primary key default gen_random_uuid(),load_id uuid,kind text,is_ready boolean,created_at timestamptz default clock_timestamp(),sha256 text);

-- Narrow synthetic implementation of the existing production route resolver.
-- Production function remains untouched.
create table rr_lease_private.driver_stop_completions(load_id uuid,stop_key text,done_at timestamptz);
create function rr_lease_private.route_stops(l public.rr_lease_loads) returns setof jsonb language sql stable as $fn$
  select jsonb_build_object('kind',k,'key',k||'-'||ord) from (
    select case when lower(coalesce(s->>'kind',s->>'title',''))~'^pickup' then 'pickup' else 'delivery' end k,ord
    from jsonb_array_elements(l.steps) with ordinality x(s,ord)
    where lower(coalesce(s->>'kind',s->>'title',''))~'^(pickup|delivery)'
  ) r
$fn$;

-- Isolated synthetic opt-in for the central budget gate.
create schema rr_ai_private;
create table rr_ai_private.control(owner_id uuid primary key,enabled boolean not null default false);
insert into rr_ai_private.control values('00000000-0000-4000-8000-000000000001',true);
