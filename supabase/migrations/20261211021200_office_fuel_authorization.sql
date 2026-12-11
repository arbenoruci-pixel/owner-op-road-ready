-- Explicit carrier opt-in for the background fuel reader. Deploying the schema
-- alone never authorizes access to any existing Outlook connection.
begin;
set local lock_timeout='4s';

create table rr_lease_private.office_fuel_mail_authorizations (
  carrier_user_id uuid primary key references auth.users(id) on delete cascade,
  mailbox text not null unique check (mailbox='nartaexpress@hotmail.com'),
  subject_id text not null check (length(subject_id) between 1 and 180),
  grant_id uuid not null,
  enabled_at timestamptz not null default now()
);
alter table rr_lease_private.office_fuel_mail_authorizations enable row level security;
revoke all on rr_lease_private.office_fuel_mail_authorizations from public,anon,authenticated,service_role;

create function rr_lease_private.office_fuel_carrier()
returns uuid language sql stable security invoker set search_path='' as $$
  select a.carrier_user_id
    from rr_lease_private.office_fuel_mail_authorizations a
    join rr_lease_private.operator_mail_sender s
      on s.singleton and s.sender_email=a.mailbox and s.subject_id=a.subject_id and s.grant_id=a.grant_id
    join rr_lease_private.carrier_intake_mailboxes m
      on m.carrier_user_id=a.carrier_user_id and m.email=a.mailbox
    join auth.users u
      on u.id=a.carrier_user_id and lower(u.email)=a.mailbox and u.email_confirmed_at is not null
   where s.invoice_drafts_consent and a.mailbox='nartaexpress@hotmail.com';
$$;

-- Administrator invokes this only for the carrier owner's explicit fuel-import
-- request. The existing Mail.ReadWrite consent proves Microsoft capability;
-- the separate row above records permission to use it for fuel.
create function rr_lease_private.enable_office_fuel_import(p_carrier uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
begin
  insert into rr_lease_private.office_fuel_mail_authorizations
    (carrier_user_id,mailbox,subject_id,grant_id)
  select u.id,m.email,s.subject_id,s.grant_id
    from auth.users u
    join rr_lease_private.carrier_intake_mailboxes m
      on m.carrier_user_id=u.id and m.email=lower(u.email)
    join rr_lease_private.operator_mail_sender s on s.singleton and s.sender_email=m.email
   where u.id=p_carrier and u.email_confirmed_at is not null and m.email='nartaexpress@hotmail.com'
     and s.invoice_drafts_consent and s.grant_id is not null and nullif(s.subject_id,'') is not null
  on conflict do nothing;
  return coalesce(rr_lease_private.office_fuel_carrier()=p_carrier,false);
end $$;

-- The importer lease relation is installed by the following migration.
create function public.rr_office_fuel_read_grant(p_lease_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  carrier uuid := rr_lease_private.office_fuel_carrier();
begin
  if carrier is null or p_lease_id is null or not exists (
    select from rr_lease_private.office_fuel_sync
    where singleton and lease_id=p_lease_id and lease_until>clock_timestamp()
  ) then return null; end if;
  return (
    select jsonb_build_object('sender',a.mailbox,'subject',a.subject_id,'revision',s.revision,
                              'refresh',v.decrypted_secret)
      from rr_lease_private.office_fuel_mail_authorizations a
      join rr_lease_private.operator_mail_sender s on s.singleton and s.grant_id=a.grant_id
           and s.subject_id=a.subject_id and s.sender_email=a.mailbox and s.invoice_drafts_consent
      join vault.decrypted_secrets v on v.id=s.grant_id
     where a.carrier_user_id=carrier
  );
end $$;

revoke all on function rr_lease_private.office_fuel_carrier(),
  rr_lease_private.enable_office_fuel_import(uuid),public.rr_office_fuel_read_grant(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_office_fuel_read_grant(uuid) to service_role;
commit;
