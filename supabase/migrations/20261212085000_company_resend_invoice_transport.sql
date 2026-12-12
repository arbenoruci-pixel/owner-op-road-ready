-- Feature-gated FirstLine invoice transport. Not enabled by this migration.
-- Only server-side service_role can decrypt the Resend sender key.
begin;
set local lock_timeout='4s';

create table rr_lease_private.company_resend_invoice_transport (
  singleton boolean primary key default true check(singleton),
  enabled boolean not null default false,
  firstline_confirmed boolean not null default false,
  sender text not null default 'docs@nartaexpress.com' check(sender='docs@nartaexpress.com'),
  confirmed_at timestamptz,
  updated_at timestamptz not null default clock_timestamp(),
  check (not firstline_confirmed or confirmed_at is not null)
);
insert into rr_lease_private.company_resend_invoice_transport(singleton) values(true);
alter table rr_lease_private.company_resend_invoice_transport enable row level security;
revoke all on rr_lease_private.company_resend_invoice_transport from public,anon,authenticated,service_role;

create table rr_lease_private.company_resend_invoice_receipts (
  claim_id uuid primary key references rr_lease_private.company_packet_attempts(claim_id),
  load_id uuid not null references public.rr_lease_loads(id),
  provider_message_id text not null unique check(provider_message_id ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'),
  recipient text not null default 'ffg@firstlinefundinggroup.com'
    check(recipient='ffg@firstlinefundinggroup.com'),
  provider_status text not null default 'submitted'
    check(provider_status in ('submitted','delivered','delayed','bounced','complained')),
  submitted_at timestamptz not null default clock_timestamp(),
  changed_at timestamptz not null default clock_timestamp(),
  unique(load_id,claim_id)
);
alter table rr_lease_private.company_resend_invoice_receipts enable row level security;
revoke all on rr_lease_private.company_resend_invoice_receipts from public,anon,authenticated,service_role;
create index company_resend_invoice_receipts_by_load
  on rr_lease_private.company_resend_invoice_receipts(load_id,submitted_at desc);

-- Safe readiness check for the Narta owner. Never returns credentials.
create function public.rr_company_resend_invoice_ready()
returns boolean language sql stable security definer set search_path=''
as $$
  select coalesce(
    (select auth.uid()='adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
      and c.enabled and c.firstline_confirmed
      and exists(select 1 from vault.secrets s where s.name='narta_resend_sending_api_key')
     from rr_lease_private.company_resend_invoice_transport c where c.singleton),false);
$$;
revoke all on function public.rr_company_resend_invoice_ready()
  from public,anon,authenticated,service_role;
grant execute on function public.rr_company_resend_invoice_ready() to authenticated,service_role;

-- Server-owned credential grant. Return NULL until FirstLine confirms the
-- sender and the owner enables invoices. Authenticated browsers cannot call it.
create function public.rr_company_resend_invoice_grant()
returns jsonb language sql stable security definer set search_path=''
as $$
  select case when c.enabled and c.firstline_confirmed
    then jsonb_build_object('enabled',true,'sender',c.sender,'key',v.decrypted_secret)
    else null end
  from rr_lease_private.company_resend_invoice_transport c
  join vault.decrypted_secrets v on v.name='narta_resend_sending_api_key'
  where c.singleton and c.sender='docs@nartaexpress.com';
$$;
revoke all on function public.rr_company_resend_invoice_grant()
  from public,anon,authenticated,service_role;
grant execute on function public.rr_company_resend_invoice_grant() to service_role;

-- Existing owner-only packet claim and unique invoice number checks remain
-- authoritative. This records provider ID before billing status can advance.
create function public.rr_company_resend_invoice_record(
  p_load_id uuid,p_claim_id uuid,p_provider_message_id text)
returns boolean language plpgsql security definer set search_path=''
as $$
declare
  job rr_lease_private.company_packet_attempts;
  saved boolean;
begin
  if coalesce(p_provider_message_id,'') !~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    then return false; end if;
  select * into job from rr_lease_private.company_packet_attempts j
   where j.claim_id=p_claim_id and j.load_id=p_load_id
     and j.owner_id='adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
     and j.status='sending' and j.packet_document_id is not null
   for update;
  if not found then return false; end if;
  insert into rr_lease_private.company_resend_invoice_receipts
     (claim_id,load_id,provider_message_id)
  values (p_claim_id,p_load_id,p_provider_message_id)
  on conflict(claim_id) do nothing returning true into saved;
  if saved is true then return true; end if;
  return exists(select 1 from rr_lease_private.company_resend_invoice_receipts r
    where r.claim_id=p_claim_id and r.load_id=p_load_id
      and r.provider_message_id=p_provider_message_id);
end $$;
revoke all on function public.rr_company_resend_invoice_record(uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_company_resend_invoice_record(uuid,uuid,text) to service_role;
commit;
