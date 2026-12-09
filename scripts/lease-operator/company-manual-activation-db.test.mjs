// Disposable PostgreSQL only. PGLITE_MODULE may point to an isolated PGlite
// installation; this test never connects to Supabase or uses real credentials.
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';

const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const pg=new PGlite();
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const regression=name=>readFile(new URL(name+'.test.sql',import.meta.url),'utf8');
try{
  await pg.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema rr_lease_private;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,phone_confirmed_at timestamptz,
      phone text,last_sign_in_at timestamptz,is_anonymous boolean default false,deleted_at timestamptz,banned_until timestamptz,
      role text default 'authenticated',raw_app_meta_data jsonb default '{}',created_at timestamptz default now());
    create table auth.identities(id uuid primary key default gen_random_uuid(),user_id uuid not null references auth.users,
      provider text not null,provider_id text not null,identity_data jsonb not null,created_at timestamptz,updated_at timestamptz);
    create table auth.mfa_factors(id uuid primary key,user_id uuid not null references auth.users,factor_type text not null,
      status text not null,created_at timestamptz not null,updated_at timestamptz not null);
    create table auth.sessions(id uuid primary key,user_id uuid not null references auth.users,created_at timestamptz);
    create table auth.refresh_tokens(id bigint generated always as identity,user_id varchar(255));
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}'::jsonb)$$;
    grant usage on schema auth to anon,authenticated,service_role;
    create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid references auth.users,
      driver_user_id uuid references auth.users,workspace_kind text,share_bps int,company_name text,driver_name text);
    create table rr_lease_private.operator_invites(operator_id uuid primary key references public.rr_lease_operators,email text);
    create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_number text,broker_name text,gross_cents bigint,
      status text,load_type text,billing_channel text,cancelled_at timestamptz,pickup_address text,delivery_address text);
    create table rr_lease_private.step2c_archives(id uuid primary key);
    create table rr_lease_private.current_company_billing(load_id uuid,status text);
    -- Deployed policy observed by a read-only definition check on 2026-12-09.
    create function public.rr_lease_claim_membership() returns integer language plpgsql security definer as $$begin return 0;end$$;
  `);
  await pg.exec(await read('20261206021000_company_admin_membership'));
  await pg.exec(await read('20261206023000_company_admin_report_import'));
  await pg.exec(await read('20261206220000_company_invoice_requests'));
  // Use the real later tracking wrapper rather than testing a superseded
  // function shape. Its remaining billing prerequisites are unrelated here.
  const billing=await read('20261206230000_company_billing_status');
  const start=billing.indexOf('alter function rr_lease_private.invoice_request_context');
  const end=billing.indexOf('create function rr_lease_private.guard_company_billing_send',start);
  assert.ok(start>=0&&end>start);
  await pg.exec(billing.slice(start,end));
  const before=(await pg.query("select pg_get_functiondef('rr_lease_private.invoice_request_context(uuid,uuid)'::regprocedure) definition")).rows[0].definition;
  await pg.exec(await read('20261209184309_company_manual_activation'));
  const after=(await pg.query("select pg_get_functiondef('rr_lease_private.invoice_request_context(uuid,uuid)'::regprocedure) definition")).rows[0].definition;
  assert.equal(after,before,'later invoice tracking behavior stays intact');
  console.log('Manual activation migration loaded with current prerequisite function shapes.');
  await pg.exec(await regression('company-admin-membership'));
  console.log('Existing owner/admin membership regression passed.');
  await pg.exec(await regression('company-manual-activation'));
  console.log('Manual activation grants, provenance, expiry, attempts, atomic completion, recovery, revocation, and permanent scope passed.');
  assert.equal((await pg.query('select count(*)::int n from auth.users')).rows[0].n,0,'synthetic identities rolled back');
}catch(error){
  console.error({message:error.message,code:error.code,where:error.where,detail:error.detail});
  process.exitCode=1;
}finally{await pg.close();}
