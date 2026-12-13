begin;
do $$
declare owner_ uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  load_ uuid:='00000000-0000-4000-8000-000000000020';
  doc_ uuid:='00000000-0000-4000-8000-000000000030';
  claim_ uuid:='00000000-0000-4000-8000-000000000050';
  provider_ text:='00000000-0000-4000-8000-000000000060';
  rate_doc uuid:='00000000-0000-4000-8000-000000000040';
  rate_bytes bytea:=convert_to('%PDF-1.4'||chr(10)||'%%EOF','UTF8'); rate_hash text; rate jsonb; v jsonb;
begin
  if auth.uid() is not null or not has_function_privilege('service_role','public.rr_company_saved_domain_resend_claim(uuid,uuid,uuid,integer,text,jsonb)','EXECUTE') or not has_function_privilege('service_role','public.rr_company_saved_domain_resend_finish(uuid,uuid,text,text)','EXECUTE') then raise exception 'Service-only RPC preflight invalid';end if;
  if has_function_privilege('authenticated','public.rr_company_saved_domain_resend_claim(uuid,uuid,uuid,integer,text,jsonb)','EXECUTE')
    or has_function_privilege('anon','public.rr_company_saved_domain_resend_finish(uuid,uuid,text,text)','EXECUTE')
    or has_table_privilege('authenticated','rr_lease_private.company_saved_domain_resends','SELECT') then raise exception 'Unsafe access';end if;
  if public.rr_company_saved_domain_resend_claim(gen_random_uuid(),load_,doc_,1,repeat('a',64),null)->>'status'<>'denied' then raise exception 'Other owner accepted';end if;
  if public.rr_company_saved_domain_resend_claim(owner_,load_,doc_,1,repeat('a',64),null)->>'status'<>'review' then raise exception 'No bounce allowed';end if;
  insert into rr_lease_private.company_invoice_bounce_evidence values(claim_,load_,1,clock_timestamp());
  insert into rr_lease_private.company_invoice_resend_drafts values(load_,'sent',clock_timestamp());
  if public.rr_company_saved_domain_resend_claim(owner_,load_,doc_,1,repeat('a',64),null)->>'status'<>'review' then raise exception 'Sent draft allowed';end if;
  update rr_lease_private.company_invoice_resend_drafts set status='ready';
  rate_hash:=encode(sha256(rate_bytes),'hex');
  insert into rr_lease_private.company_scan_versions values(rate_doc,load_,owner_,1,repeat('b',64),rate_hash,rate_bytes,octet_length(rate_bytes));
  rate:=jsonb_build_object('id',rate_doc,'revision',1,'sha256',rate_hash);
  if public.rr_company_saved_domain_resend_claim(owner_,load_,doc_,1,repeat('a',64),null)->>'status'<>'stale' then raise exception 'Unreviewed rate correction allowed';end if;
  set local role service_role;
  v:=public.rr_company_saved_domain_resend_claim(owner_,load_,doc_,1,repeat('a',64),rate);
  if v->>'status'<>'claimed' or v->'rate'->>'sha256'<>rate_hash or v->>'amountCents'<>'200000' then raise exception 'Valid original claim failed';end if;
  if public.rr_company_saved_domain_resend_claim(owner_,load_,doc_,1,repeat('a',64),rate)->>'status'<>'review' then raise exception 'Duplicate claimed';end if;
  if not public.rr_company_saved_domain_resend_finish(load_,claim_,'submitted',provider_) then raise exception 'Receipt not saved';end if;
  if not public.rr_company_saved_domain_resend_finish(load_,claim_,'submitted',provider_) then raise exception 'Receipt retry not idempotent';end if;
  if public.rr_company_saved_domain_resend_claim(owner_,load_,doc_,1,repeat('a',64),rate)->>'status'<>'submitted' then raise exception 'Duplicate send not blocked';end if;
  reset role;
  if (select count(*) from rr_lease_private.company_resend_invoice_receipts)<>1 or
     (select count(*) from public.rr_lease_audit_events where after_data->>'assertion'='provider_resubmitted')<>1 or
     (select amount_cents from rr_lease_private.company_billing_events)<>200000 then raise exception 'Receipt, audit or original amount incorrect';end if;
end $$;
rollback;
