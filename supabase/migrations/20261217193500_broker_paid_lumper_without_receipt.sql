-- Broker-paid with no receipt is an explicit decision. Zero here means
-- no carrier charge. Keep full evidence for all previously filed receipts.
alter table rr_lease_private.delivery_lumper_reports
  drop constraint delivery_lumper_reports_check,
  add constraint delivery_lumper_reports_check check (
    (payer in ('none','broker') and amount_cents=0 and document_id is null)
    or (payer in ('broker','carrier') and amount_cents between 1 and 10000000 and document_id is not null)
  );

-- Keep the installed authorization, route, POD, receipt and billing checks.
-- Fail the whole migration on a missing or ambiguous replacement.
do $migration$
declare
  patch record;
  original text;
  updated text;
begin
  for patch in select * from (values
    ('public.rr_driver_delivery_lumper_save(uuid,text,text,bigint,text,text,text,text)',
     $a$if p_payer='none' then$a$,
     $b$if p_payer='broker' and p_amount_cents=0
    and num_nonnulls(p_file_name,p_mime,p_base64,p_sha256)=0 then
    null; -- explicit broker payment without a separate receipt
  elsif p_payer='none' then$b$),
    ('public.rr_driver_delivery_lumper_save(uuid,text,text,bigint,text,text,text,text)',
     $a$if p_payer<>'none' then$a$,
     $b$if raw is not null then$b$),
    ('rr_lease_private.arrival_pod_context(uuid,uuid,text,uuid[],text,timestamptz,text)',
     $a$and payer in ('carrier','broker');$a$,
     $b$and payer in ('carrier','broker') and document_id is not null;$b$),
    ('rr_lease_private.process_final_pod(uuid)',
     $a$if lr.payer<>'broker' or lr.document_id is null or lr.amount_cents<=0 then$a$,
     $b$if lr.payer='broker' and lr.document_id is null and lr.amount_cents=0 then paid:='broker';continue;end if;
 if lr.payer<>'broker' or lr.document_id is null or lr.amount_cents<=0 then$b$),
    ('rr_lease_private.retry_invoice_on_close()',
     $a$if lr.payer<>'broker' or lr.document_id is null or lr.amount_cents<=0 then$a$,
     $b$if lr.payer='broker' and lr.document_id is null and lr.amount_cents=0 then paid:='broker';continue;end if;
 if lr.payer<>'broker' or lr.document_id is null or lr.amount_cents<=0 then$b$),
    ('rr_lease_private.company_auto_invoice_evidence(uuid,jsonb,jsonb)',
     $a$for report in select * from rr_lease_private.delivery_lumper_reports where load_id=trip.id loop$a$,
     $b$for report in select * from rr_lease_private.delivery_lumper_reports where load_id=trip.id loop
   if report.payer='broker' and report.document_id is null and report.amount_cents=0
     and p_charges->>'lumperDecision'='broker' then continue; end if;$b$)
  ) x(signature,old_part,new_part) loop
    original:=pg_get_functiondef(patch.signature::regprocedure);
    updated:=replace(original,patch.old_part,patch.new_part);
    if original is null or original=updated or
       length(updated)-length(original)<>length(patch.new_part)-length(patch.old_part) then
      raise exception 'Check the current definition of % before applying this migration',patch.signature;
    end if;
    execute updated;
  end loop;
end;
$migration$;
