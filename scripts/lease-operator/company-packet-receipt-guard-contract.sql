-- Run inside the disposable packet SQL fixture after an exact packet is archived.
-- Every change rolls back; no provider request is made.
begin;
do $contract$
declare
  owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  job rr_lease_private.company_packet_attempts;
  provider_ text:=gen_random_uuid()::text;
  state_ text; billing_ jsonb;
begin
  select * into strict job from rr_lease_private.company_packet_attempts
    where owner_id=owner_ and invoice_number='NEX-00123' and status='sending' and packet_document_id is not null;
  if exists(select from rr_lease_private.company_resend_invoice_receipts where claim_id=job.claim_id) then
    raise exception 'Expected a newly archived fixture packet';
  end if;
  foreach state_ in array array['submitted','delivered','delayed','bounced','complained'] loop
    set local role service_role;
    perform set_config('app.uid','',true);
    if public.rr_company_resend_invoice_record(job.load_id,job.claim_id,provider_) is not true then
      raise exception 'Could not retain provider submission';
    end if;
    reset role;
    update rr_lease_private.company_resend_invoice_receipts set provider_status=state_ where claim_id=job.claim_id;
    set local role service_role;
    if public.rr_company_packet_finish(job.load_id,job.claim_id,'retry') is not false then
      raise exception 'Service retry released a % provider receipt',state_;
    end if;
    if public.rr_company_packet_finish(job.load_id,job.claim_id,'review') is not true then
      raise exception 'Could not preserve uncertain finalization for review';
    end if;
    set local role authenticated;
    perform set_config('app.uid',owner_::text,true);
    if public.rr_company_packet_reconcile(job.load_id,job.claim_id,false,'Owner found no matching Hotmail Sent Item') is not false then
      raise exception 'Owner reconciliation released a % provider receipt',state_;
    end if;
    if public.rr_company_packet_status(job.load_id)->>'status' is distinct from 'review' then
      raise exception 'Provider-submitted invoice lost its reservation';
    end if;
    billing_:=public.rr_company_billing_status(array[job.load_id])->0;
    if billing_->>'status' is distinct from 'none' or billing_->>'paid_at' is not null then
      raise exception 'Receipt guard inferred billing acceptance or payment';
    end if;
    reset role;
    if (select status from rr_lease_private.company_packet_attempts where claim_id=job.claim_id)<>'review'
      or not exists(select from rr_lease_private.company_resend_invoice_receipts where claim_id=job.claim_id
        and provider_message_id=provider_ and provider_status=state_) then
      raise exception 'Blocked retry changed durable evidence';
    end if;
    -- Restore only the disposable fixture between lifecycle cases.
    update rr_lease_private.company_packet_attempts set status='sending',finished_at=null where claim_id=job.claim_id;
    delete from rr_lease_private.company_resend_invoice_receipts where claim_id=job.claim_id;
  end loop;
  set local role service_role;
  perform set_config('app.uid','',true);
  if public.rr_company_resend_invoice_record(job.load_id,job.claim_id,provider_) is not true
    or public.rr_company_packet_finish(job.load_id,job.claim_id,'review') is not true then
    raise exception 'Could not reproduce lost finalization after provider receipt';
  end if;
  set local role authenticated;
  perform set_config('app.uid',owner_::text,true);
  if public.rr_company_packet_reconcile(job.load_id,job.claim_id,true,'Owner verified the durable provider receipt') is not true then
    raise exception 'Verified submission could not be reconciled';
  end if;
  billing_:=public.rr_company_billing_status(array[job.load_id])->0;
  if billing_->>'status' is distinct from 'invoiced' or billing_->>'paid_at' is not null
    or billing_->>'firstlineDelivery' is distinct from 'pending' then
    raise exception 'Provider submission was confused with receipt or payment';
  end if;
  if public.rr_company_packet_reconcile(job.load_id,job.claim_id,false,'Owner attempts to reopen the accepted packet') is not false then
    raise exception 'Accepted packet was reopened';
  end if;
  reset role;
  if (select count(*) from rr_lease_private.company_billing_events where load_id=job.load_id)<>1
    or (select count(*) from rr_lease_private.company_resend_invoice_receipts where claim_id=job.claim_id)<>1
    or (select is_current from public.rr_lease_documents where id=job.packet_document_id) is not true then
    raise exception 'Reconciliation duplicated evidence or lost the archived PDF';
  end if;
end $contract$;
rollback;
