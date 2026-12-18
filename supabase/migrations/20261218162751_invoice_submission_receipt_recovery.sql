-- Finish an interrupted billing callback using the exact durable provider
-- receipt. No provider calls, new sends, retry releases, or FirstLine receipts.
begin;
set local lock_timeout='4s';

create function public.rr_company_packet_verify_submission(p_load_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  job rr_lease_private.company_packet_attempts;
  provider_id text;
  saved boolean;
begin
  if auth.uid() is distinct from owner_ then return '{"status":"denied"}'; end if;
  perform rr_lease_private.step2c_lock_carrier(owner_);
  perform 1 from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=owner_ and o.company_archived_at is null
    for update of l for share of o;
  if not found then return '{"status":"denied"}'; end if;
  select * into job from rr_lease_private.company_packet_attempts
    where load_id=p_load_id and owner_id=owner_ and status<>'retry'
    for update;
  if not found or job.status='accepted' then return public.rr_company_packet_status(p_load_id); end if;
  -- A provider ID is useful only with this claim's intact archived original.
  select r.provider_message_id into provider_id
    from rr_lease_private.company_resend_invoice_receipts r
    join public.rr_lease_documents d on d.id=job.packet_document_id
      and d.load_id=job.load_id and d.kind='invoice' and d.is_ready
      and d.sha256=job.packet_sha256
    where r.claim_id=job.claim_id and r.load_id=job.load_id
      and r.recipient='ffg@firstlinefundinggroup.com'
      and public.rr_lease_original_ready(d.id);
  if provider_id is null then return public.rr_company_packet_status(p_load_id); end if;
  -- A durable submitted/delivered/bounced receipt establishes submission only.
  -- The existing billing/read-model keeps FirstLine acknowledgement separate.
  saved:=rr_lease_private.finish_packet(job.load_id,job.claim_id,'accepted',
    case when job.status='review' then 'Verified stored Resend submission: '||provider_id else null end);
  if saved is not true then return public.rr_company_packet_status(p_load_id); end if;
  return public.rr_company_packet_status(p_load_id);
end $$;
revoke all on function public.rr_company_packet_verify_submission(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_packet_verify_submission(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
