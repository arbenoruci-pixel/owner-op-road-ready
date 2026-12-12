-- The carrier owner approved Resend for factoring invoices on 2026-12-12.
-- An explicit owner action in MyLoad is still required for each invoice.
-- Keep FirstLine business acknowledgement tracked separately; do not claim it exists.
begin;
set local lock_timeout='4s';
alter table rr_lease_private.company_resend_invoice_transport
  add column owner_authorized_at timestamptz;
update rr_lease_private.company_resend_invoice_transport
 set enabled=true,owner_authorized_at=clock_timestamp(),updated_at=clock_timestamp()
 where singleton and sender='docs@nartaexpress.com' and owner_authorized_at is null;

create or replace function public.rr_company_resend_invoice_ready()
returns boolean language sql stable security definer set search_path=''
as $$
  select coalesce(
    (select auth.uid()='adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
      and c.enabled and (c.firstline_confirmed or c.owner_authorized_at is not null)
      and exists(select 1 from vault.secrets s where s.name='narta_resend_sending_api_key')
     from rr_lease_private.company_resend_invoice_transport c where c.singleton),false);
$$;

create or replace function public.rr_company_resend_invoice_grant()
returns jsonb language sql stable security definer set search_path=''
as $$
  select case when c.enabled and (c.firstline_confirmed or c.owner_authorized_at is not null)
    then jsonb_build_object('enabled',true,'sender',c.sender,'key',v.decrypted_secret)
    else null end
  from rr_lease_private.company_resend_invoice_transport c
  join vault.decrypted_secrets v on v.name='narta_resend_sending_api_key'
  where c.singleton and c.sender='docs@nartaexpress.com';
$$;
revoke all on function public.rr_company_resend_invoice_ready(),public.rr_company_resend_invoice_grant()
 from public,anon,authenticated,service_role;
grant execute on function public.rr_company_resend_invoice_ready() to authenticated,service_role;
grant execute on function public.rr_company_resend_invoice_grant() to service_role;
commit;
