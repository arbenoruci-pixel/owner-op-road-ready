-- Run with psql -v ON_ERROR_STOP=1 -f gatewayArchive.test.sql in an EMPTY, DISPOSABLE database.
-- Minimal Supabase actor and workspace fixtures for exercising the real migration.
create role anon;
create role authenticated;
create role service_role;
create schema auth;
create schema rr_lease_private;
create table auth.users(id uuid primary key);
create table public.rr_lease_operators(carrier_user_id uuid, workspace_kind text);
create function auth.uid() returns uuid language sql stable as
  $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create function public.owner_op_access_v1() returns jsonb language sql stable as
  $$select jsonb_build_object('approved',current_setting('fixture.approved',true) is distinct from 'no')$$;
\ir ../../supabase/migrations/20261206040000_owner_gateway_source_inbox.sql

begin;
insert into auth.users values ('aaaa0000-0000-4000-8000-000000000001'),('aaaa0000-0000-4000-8000-000000000002');
insert into public.rr_lease_operators select id,'carrier' from auth.users;
set local role service_role;
do $$
declare
  u uuid:='aaaa0000-0000-4000-8000-000000000001';
  b bytea:=convert_to('truck,state,miles'||chr(10)||'Fixture,TX,10','UTF8');
  h text:=encode(sha256(b),'hex'); attachment text:=encode(b,'base64'); first_id uuid;
begin
  first_id:=public.rr_stage_owner_gateway_source(u,'fixture.csv',h,attachment,'test gateway','fixture');
  perform set_config('fixture.source',first_id::text,true);
  if public.rr_stage_owner_gateway_source(u,'fixture.csv',h,attachment,'test gateway','fixture')<>first_id then
    raise exception 'Retry changed the source identity';
  end if;
  begin
    perform public.rr_stage_owner_gateway_source(u,'renamed.csv',h,attachment,'test gateway','fixture');
    raise exception 'Changed provenance was accepted';
  exception when unique_violation then null; end;
  begin
    perform public.rr_stage_owner_gateway_source(u,'fixture.csv',repeat('f',64),attachment,'test gateway','fixture');
    raise exception 'Changed bytes were accepted';
  exception when invalid_parameter_value then null; end;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','aaaa0000-0000-4000-8000-000000000002',true);
do $$
begin
  if exists(select from public.rr_owner_gateway_sources()) or
     exists(select from public.rr_owner_gateway_source_original(current_setting('fixture.source')::uuid)) then
    raise exception 'Another carrier could access the source';
  end if;
  begin
    perform public.rr_stage_owner_gateway_source(auth.uid(),'a.csv',repeat('0',64),'YQ==','test','fixture');
    raise exception 'Client was permitted to stage a source';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub','aaaa0000-0000-4000-8000-000000000001',true);
do $$
declare original record;
begin
  if (select count(*) from public.rr_owner_gateway_sources())<>1 then raise exception 'Original count is wrong'; end if;
  select * into strict original from public.rr_owner_gateway_source_original(current_setting('fixture.source')::uuid);
  if decode(original.original_base64,'base64')<>convert_to('truck,state,miles'||chr(10)||'Fixture,TX,10','UTF8')
    then raise exception 'Original bytes changed'; end if;
  perform set_config('fixture.approved','no',true);
  if exists(select from public.rr_owner_gateway_sources()) then raise exception 'Unapproved account could read the source'; end if;
end $$;
set local role anon;
do $$begin
  begin
    perform public.rr_owner_gateway_sources();
    raise exception 'Anonymous user could list originals';
  exception when insufficient_privilege then null; end;
end $$;
rollback;
