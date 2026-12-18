-- Disposable fixture only: provider evidence finalizes a billing callback.
-- No mail/provider calls are made and all changes roll back.
begin;
do $contract$
declare
  owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  job rr_lease_private.company_packet_attempts;
  provider_ text:=gen_random_uuid()::text;
  billing_ jsonb;
  result_ jsonb;
begin
  select * into strict job from rr_lease_private.company_packet_attempts
    where owner_id=owner_ and invoice_number='NEX-00123' and status='sending' and packet_document_id is not null;
  set local role authenticated;
  perform set_config('app.uid',gen_random_uuid()::text,true);
  if public.rr_company_packet_verify_submission(job.load_id)->>'status' is distinct from 'denied' then
    raise exception 'Another user could recover an owner invoice';
  end if;
  perform set_config('app.uid',owner_::text,true);
  if public.rr_company_packet_verify_submission(job.load_id)->>'status' is distinct from 'sending' then
    raise exception 'Missing provider evidence changed a reserved invoice';
  end if;
  set local role service_role;
  perform set_config('app.uid','',true);
  if public.rr_company_resend_invoice_record(job.load_id,job.claim_id,provider_) is not true
    or public.rr_company_packet_finish(job.load_id,job.claim_id,'review') is not true then
    raise exception 'Could not create lost callback fixture';
  end if;
  reset role;
  update public.rr_lease_documents set is_ready=false where id=job.packet_document_id;
  set local role authenticated;
  perform set_config('app.uid',owner_::text,true);
  if public.rr_company_packet_verify_submission(job.load_id)->>'status' is distinct from 'review' then
    raise exception 'Incomplete archived packet was accepted';
  end if;
  reset role;
  update public.rr_lease_documents set is_ready=true,sha256=repeat('f',64) where id=job.packet_document_id;
  set local role authenticated;
  if public.rr_company_packet_verify_submission(job.load_id)->>'status' is distinct from 'review' then
    raise exception 'Wrong archived packet hash was accepted';
  end if;
  reset role;
  update public.rr_lease_documents set sha256=job.packet_sha256 where id=job.packet_document_id;
  set local role authenticated;
  result_:=public.rr_company_packet_verify_submission(job.load_id);
  if result_->>'status' is distinct from 'accepted' then
    raise exception 'Exact durable provider evidence could not recover: %',result_;
  end if;
  if public.rr_company_packet_verify_submission(job.load_id)->>'status' is distinct from 'accepted' then
    raise exception 'Repeated verification changed an accepted invoice';
  end if;
  billing_:=public.rr_company_billing_status(array[job.load_id])->0;
  if billing_->>'status' is distinct from 'invoiced' or billing_->>'paid_at' is not null
    or billing_->>'firstlineDelivery' is distinct from 'pending' then
    raise exception 'Submission was confused with FirstLine receipt or payment';
  end if;
  reset role;
  if (select count(*) from rr_lease_private.company_billing_events where load_id=job.load_id)<>1
    or (select count(*) from rr_lease_private.company_resend_invoice_receipts where claim_id=job.claim_id)<>1
    or (select is_current from public.rr_lease_documents where id=job.packet_document_id) is not true then
    raise exception 'Recovery duplicated evidence or lost the archived invoice';
  end if;
end $contract$;
rollback;

begin;
do $contract$
declare
  owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  job rr_lease_private.company_packet_attempts;
  other_load_ uuid;
begin
  select * into strict job from rr_lease_private.company_packet_attempts
    where owner_id=owner_ and invoice_number='NEX-00123' and status='sending' and packet_document_id is not null;
  select id into strict other_load_ from public.rr_lease_loads where id<>job.load_id;
  set local role service_role;
  if public.rr_company_resend_invoice_record(job.load_id,job.claim_id,gen_random_uuid()::text) is not true then
    raise exception 'Could not create stored receipt fixture';
  end if;
  reset role;
  update rr_lease_private.company_resend_invoice_receipts set load_id=other_load_ where claim_id=job.claim_id;
  set local role authenticated;
  perform set_config('app.uid',owner_::text,true);
  if public.rr_company_packet_verify_submission(job.load_id)->>'status' is distinct from 'sending' then
    raise exception 'A provider receipt for another load changed the invoice';
  end if;
  reset role;
  update rr_lease_private.company_resend_invoice_receipts set load_id=job.load_id where claim_id=job.claim_id;
  set local role authenticated;
  if public.rr_company_packet_verify_submission(job.load_id)->>'status' is distinct from 'accepted' then
    raise exception 'Stored exact receipt could not finalize an interrupted sending callback';
  end if;
end $contract$;
rollback;
