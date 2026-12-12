-- Read-only Company Control Email Center.
-- Owner can view only metadata of its invoices sent through Resend.
-- Domain-level delivery/open/bounce timeline stays in the Resend dashboard.
begin;
set local lock_timeout='4s';

create function public.rr_company_resend_email_activity()
returns jsonb
language sql
stable
security definer
set search_path=''
as $$
  select case when auth.uid() = 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
    then coalesce((
      select jsonb_agg(jsonb_build_object(
        'invoiceNumber',z.invoice_number,
        'loadNumber',z.load_number,
        'broker',z.broker_name,
        'amountCents',z.total_cents,
        'recipient',z.recipient,
        'state',z.provider_status,
        'submittedAt',z.submitted_at,
        'providerId',z.provider_message_id
      ) order by z.submitted_at desc)
      from (
        select j.invoice_number,l.load_number,l.broker_name,j.total_cents,
          r.recipient,r.provider_status,r.submitted_at,r.provider_message_id
        from rr_lease_private.company_resend_invoice_receipts r
        join rr_lease_private.company_packet_attempts j
          on j.claim_id=r.claim_id and j.load_id=r.load_id
        join public.rr_lease_loads l on l.id=r.load_id
        join public.rr_lease_operators o on o.id=l.operator_id
        where o.carrier_user_id='adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
          and j.owner_id=o.carrier_user_id
        order by r.submitted_at desc
        limit 30
      ) z
    ),'[]'::jsonb)
    else '[]'::jsonb end;
$$;

revoke all on function public.rr_company_resend_email_activity() from public,anon,authenticated,service_role;
grant execute on function public.rr_company_resend_email_activity() to authenticated;
commit;
