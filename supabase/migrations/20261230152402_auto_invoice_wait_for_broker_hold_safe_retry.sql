-- Do not reserve automatic invoices while broker holds remain open.
-- Repeat only after a verified hold resolution and a reservation that never started dispatch.
CREATE OR REPLACE FUNCTION rr_lease_private.company_auto_invoice_evidence(p_load_id uuid, p_sources jsonb, p_charges jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
 owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
 trip public.rr_lease_loads; draft jsonb; billing rr_lease_private.company_billing_events;
 docs jsonb:='[]'; files jsonb:='[]'; src jsonb; rec jsonb; report record;
 doc public.rr_lease_documents; scan rr_lease_private.company_scan_versions;
 packet jsonb; total_ bigint; extra_ bigint:=0; bytes_ bigint:=0; reports jsonb; snapshot jsonb;
begin
 select l.* into trip from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
 where l.id=p_load_id and o.carrier_user_id=owner_ and o.company_archived_at is null;
 if not found then return jsonb_build_object('blocking_reasons',jsonb_build_array('owner_required'));end if;
 if not exists(select from rr_lease_private.company_auto_invoice_settings s
   join rr_lease_private.company_auto_invoice_deliveries d on d.owner_id=s.owner_id and d.enabled_at=s.enabled_at
   where s.owner_id=owner_ and s.enabled and d.load_id=trip.id and d.delivered_at>=s.enabled_at
   and exists(select from rr_lease_private.driver_stop_completions c where c.load_id=trip.id
     and c.stop_key=(select r->>'key' from rr_lease_private.route_stops(trip) r where r->>'kind'='delivery'
        order by (r->>'number')::int desc limit 1) and c.done_at between s.enabled_at and clock_timestamp())) then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('future_delivery_required'));end if;
 if trip.status not in ('delivered','closed') or trip.final_pod_id is null or not rr_lease_private.invoice_finished(trip.id) or rr_lease_private.product_return_open(trip.id) then
 return jsonb_build_object('blocking_reasons',jsonb_build_array('load_not_closed'));
 end if;
 if trip.cancelled_at is not null or trip.actual_delivery_date is null
   or trip.actual_delivery_date>(now() at time zone 'America/Chicago')::date
   or trip.load_type is distinct from 'FREIGHT' or trip.billing_channel is distinct from 'FIRSTLINE_FACTORED'
   or coalesce(trip.gross_cents,0)<=0 or coalesce(trip.load_number,'')!~'^[A-Za-z0-9._-]{1,60}$'
   or trip.load_number ~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
   or lower(coalesce(trip.broker_rules->>'testOnly','false'))='true'
   then return jsonb_build_object('blocking_reasons',jsonb_build_array('delivery_review_required'));end if;
 select * into billing from rr_lease_private.current_company_billing where load_id=trip.id;
 if coalesce(billing.status,'none')<>'none' or billing.invoice_number is not null
   or exists(select from rr_lease_private.company_packet_attempts where load_id=trip.id and (status<>'retry' or dispatch_started_at is not null))
   or exists(select from rr_lease_private.company_resend_invoice_receipts where load_id=trip.id)
   or exists(select from rr_lease_private.company_invoice_drafts where load_id=trip.id)
   or exists(select from rr_lease_private.invoice_requests where load_id=trip.id)
   or exists(select from public.rr_lease_factoring where load_id=trip.id)
   or exists(select from public.rr_lease_documents d where d.load_id=trip.id and d.kind='invoice' and (d.is_current or not exists(select from rr_lease_private.company_packet_attempts a where a.load_id=trip.id and a.packet_document_id=d.id and a.packet_sha256=d.sha256 and a.status='retry' and a.dispatch_started_at is null))) then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('existing_invoice_requires_review'));end if;
 draft:=rr_lease_private.packet_draft(owner_,null,1,trip.id)->0;
 if draft->>'status' is distinct from 'ready' or draft->'blocking_reasons' is distinct from '[]'::jsonb
   or draft->>'gross_cents' is distinct from trip.gross_cents::text
   or exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=trip.id
      and not exists(select from rr_lease_private.driver_stop_completions c
         where c.load_id=trip.id and c.stop_key=g.stop_key and c.done_at is not null)) then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('approved_rate_and_pods_required'));end if;
 if p_sources is null or p_charges is null then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('signed_documents_and_charges_review_required'));end if;
 if jsonb_typeof(p_sources) is distinct from 'array' or jsonb_array_length(p_sources) not between 2 and 20
   or jsonb_typeof(p_charges) is distinct from 'object' or octet_length(p_charges::text)>20000
   or p_charges->>'freightCents' is distinct from trip.gross_cents::text
   or coalesce(p_charges->>'lumperDecision','') not in ('none','broker','carrier')
   or jsonb_typeof(p_charges->'lumperIncluded') is distinct from 'boolean'
   or jsonb_typeof(p_charges->'receipts') is distinct from 'array'
   or jsonb_array_length(p_charges->'receipts')>18
   or (nullif(p_charges->>'revisedRateId','') is not null and
   p_charges->>'revisedRateId' is distinct from rr_lease_private.lumper_current_approval(trip.id)->>'document_id') then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('charges_review_required'));end if;
 for rec in select value from jsonb_array_elements(p_charges->'receipts') loop
   if coalesce(rec->>'cents','')!~'^[1-9][0-9]{0,10}$'
     or rec->>'payer' is distinct from p_charges->>'lumperDecision'
     or (rec->>'treatment'='reimburse' and p_charges->'lumperIncluded'<>'false'::jsonb)
     or (rec->>'treatment'='included' and p_charges->'lumperIncluded'<>'true'::jsonb)
     or coalesce(rec->>'reference','')!~'^[ -~]{0,64}$'
     then return jsonb_build_object('blocking_reasons',jsonb_build_array('charges_review_required'));end if;
   if rec->>'treatment'='reimburse' then extra_:=extra_+(rec->>'cents')::bigint;end if;
 end loop;
 if (p_charges->>'lumperDecision'='none' and jsonb_array_length(p_charges->'receipts')<>0)
   or (p_charges->>'lumperDecision'='carrier' and jsonb_array_length(p_charges->'receipts')=0) then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('charges_review_required'));end if;
 -- Every existing driver report must agree with the exact owner-reviewed receipt.
 for report in select * from rr_lease_private.delivery_lumper_reports where load_id=trip.id loop
   if report.payer='broker' and report.document_id is null and report.amount_cents=0
     and p_charges->>'lumperDecision'='broker' then continue; end if;
   if (report.payer<>'none' and (report.payer is distinct from p_charges->>'lumperDecision' or not exists(
      select from jsonb_array_elements(p_charges->'receipts') r where r->>'docId'=report.document_id::text
       and r->>'cents'=report.amount_cents::text and r->>'payer'=report.payer))) then
     return jsonb_build_object('blocking_reasons',jsonb_build_array('driver_lumper_report_changed'));end if;
 end loop;
 total_:=trip.gross_cents+extra_;
 packet:=jsonb_build_object('sources',p_sources,'receipts',p_charges->'receipts',
   'freightCents',trip.gross_cents,'totalCents',total_);
 if rr_lease_private.packet_sources_ok(trip,owner_,draft,packet) is not true then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('source_changed'));end if;
 for src in select value from jsonb_array_elements(p_sources) loop
   select * into doc from public.rr_lease_documents where id=(src->>'id')::uuid and load_id=trip.id;
   if not found then return jsonb_build_object('blocking_reasons',jsonb_build_array('document_unavailable'));end if;
   select * into scan from rr_lease_private.company_scan_versions where document_id=doc.id and load_id=trip.id
     and carrier_user_id=owner_ and original_sha256=doc.sha256 and not (doc.id=any(rr_lease_private.invoice_supplement_ids(trip.id))) order by revision desc limit 1;
   if coalesce(scan.byte_size,doc.byte_size) not between 1 and 33554432
     or (scan.sha256 is null and (doc.storage_backend<>'database' or (doc.mime_type<>'application/pdf' and not (doc.mime_type in ('image/jpeg','image/png') and doc.kind in ('supporting','expense') and exists(select from jsonb_array_elements(p_charges->'receipts') r where r->>'docId'=doc.id::text)))))
     or (scan.sha256 is not null and scan.pdf is null) then
     return jsonb_build_object('blocking_reasons',jsonb_build_array('unsupported_document'));end if;
   bytes_:=bytes_+coalesce(scan.byte_size,doc.byte_size);
   docs:=docs||jsonb_build_array(to_jsonb(doc)||case when doc.id=any(rr_lease_private.invoice_supplement_ids(trip.id))
     then jsonb_build_object('invoice_supplement',true) else '{}'::jsonb end);
   files:=files||jsonb_build_array(jsonb_build_object('id',doc.id,'revision',coalesce(scan.revision,0),
     'corrected',scan.sha256 is not null,'sha256',coalesce(scan.sha256,doc.sha256),
     'size',coalesce(scan.byte_size,doc.byte_size),'mime',case when scan.sha256 is not null then 'application/pdf' else doc.mime_type end,'backend','inline'));
 end loop;
 if bytes_>33554432 then return jsonb_build_object('blocking_reasons',jsonb_build_array('packet_too_large'));end if;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.stop_key),'[]') into reports
   from rr_lease_private.delivery_lumper_reports r where load_id=trip.id;
 snapshot:=jsonb_build_object('load',jsonb_build_object('id',trip.id,'load_number',trip.load_number,'load_type',trip.load_type,
   'billing_channel',trip.billing_channel,'status',trip.status,'cancelled_at',trip.cancelled_at,'broker_name',trip.broker_name,
   'gross_cents',trip.gross_cents,'actual_delivery_date',trip.actual_delivery_date,'final_pod_id',trip.final_pod_id,
   'pickup_address',trip.pickup_address,'delivery_address',trip.delivery_address,'broker_rules',trip.broker_rules),
   'draft',draft,'billing',jsonb_build_object('load_id',trip.id,'status','none','revision',coalesce(billing.revision,0),'invoice_number',null),
   'ratecon',docs->0,'documents',docs,'charges',p_charges,'files',files,'reports',reports);
 return jsonb_build_object('blocking_reasons','[]'::jsonb,'snapshot',snapshot,
   'evidence_hash',encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),'total_cents',total_);
exception when invalid_text_representation or numeric_value_out_of_range then
 return jsonb_build_object('blocking_reasons',jsonb_build_array('source_changed'));
end $function$
;
CREATE OR REPLACE FUNCTION public.rr_company_auto_invoice_next(p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); j rr_lease_private.company_auto_invoice_jobs;
 evidence jsonb; input_ jsonb; file_ jsonb; files_ jsonb:='[]'; bytes_ bytea;
begin
 if office is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return null;end if;
 perform rr_lease_private.step2c_lock_carrier(office);
 perform o.id from public.rr_lease_operators o where o.workspace_kind='carrier' and o.carrier_user_id=office for update; if not found or rr_dispatch_private.rate_mail_lease(p_lease) is distinct from office then raise exception 'Inactive company lease';end if;
 select * into j from rr_lease_private.company_auto_invoice_jobs where owner_id=office
   and (status in ('pending','ready') or (status='preparing' and claimed_at<now()-interval '5 minutes'))
   and packet_claim_id is null and not exists(select from rr_dispatch_private.broker_mail_holds h where h.load_id=company_auto_invoice_jobs.load_id and h.owner_id=office and h.handled_at is null) and rr_lease_private.invoice_due(load_id) and not rr_lease_private.product_return_open(load_id) order by reviewed_at limit 1 for update skip locked;
 if not found then return null;end if;
 perform 1 from public.rr_lease_loads where id=j.load_id for update;
 if not rr_lease_private.invoice_due(j.load_id) or rr_lease_private.product_return_open(j.load_id) then return null;end if;
 evidence:=rr_lease_private.company_auto_invoice_evidence(j.load_id,j.sources,j.charges);
 if evidence->'blocking_reasons'<>'[]'::jsonb or evidence->>'evidence_hash' is distinct from j.evidence_hash then
   update rr_lease_private.company_auto_invoice_jobs set status='held',reason=coalesce(evidence#>>'{blocking_reasons,0}','source_changed'),updated_at=clock_timestamp() where id=j.id;
   return jsonb_build_object('status','held','job_id',j.id);end if;
 input_:=evidence->'snapshot';
 for file_ in select value from jsonb_array_elements(input_->'files') loop
   if (file_->>'corrected')::boolean then
     select pdf into bytes_ from rr_lease_private.company_scan_versions where document_id=(file_->>'id')::uuid and revision=(file_->>'revision')::integer;
   else
     select string_agg(bytes,''::bytea order by chunk_index) into bytes_ from rr_lease_private.document_chunks where document_id=(file_->>'id')::uuid;
   end if;
   if bytes_ is null or octet_length(bytes_)<>(file_->>'size')::integer or encode(sha256(bytes_),'hex')<>file_->>'sha256'
     or not (case file_->>'mime' when 'application/pdf' then substring(bytes_ from 1 for 5)=convert_to('%PDF-','UTF8') when 'image/jpeg' then substring(bytes_ from 1 for 3)=decode('ffd8ff','hex') when 'image/png' then substring(bytes_ from 1 for 8)=decode('89504e470d0a1a0a','hex') else false end) then
     update rr_lease_private.company_auto_invoice_jobs set status='held',reason='document_unavailable',updated_at=clock_timestamp() where id=j.id;
     return jsonb_build_object('status','held','job_id',j.id);end if;
   files_:=files_||jsonb_build_array(file_||jsonb_build_object('bytes',translate(encode(bytes_,'base64'),E'\n','')));
 end loop;
 update rr_lease_private.company_auto_invoice_jobs set status='preparing',reason=null,claim_lease=p_lease,
   claimed_at=clock_timestamp(),updated_at=clock_timestamp(),packet=null,pdf=null where id=j.id;
 return jsonb_build_object('status','claimed','job_id',j.id,
   'input',(input_-'files'-'reports')||jsonb_build_object('date',to_char(now() at time zone 'America/Chicago','YYYY-MM-DD')),'files',files_);
end $function$
;

CREATE OR REPLACE FUNCTION public.rr_company_auto_invoice_send_claim(p_lease uuid, p_job_id uuid, p_packet jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); j rr_lease_private.company_auto_invoice_jobs; evidence jsonb; result jsonb;
begin
 if office is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return '{"status":"denied"}';end if;
 perform rr_lease_private.step2c_lock_carrier(office);
 perform o.id from public.rr_lease_operators o where o.workspace_kind='carrier' and o.carrier_user_id=office for update; if not found or rr_dispatch_private.rate_mail_lease(p_lease) is distinct from office then raise exception 'Inactive company lease';end if;
 select * into j from rr_lease_private.company_auto_invoice_jobs where id=p_job_id and owner_id=office and claim_lease=p_lease for update;
 if not found or j.status<>'ready' or j.packet_claim_id is not null or j.packet is distinct from p_packet or j.pdf is null then return '{"status":"stale"}';end if;
 perform 1 from public.rr_lease_loads where id=j.load_id for update;
 if not rr_lease_private.invoice_due(j.load_id) or rr_lease_private.product_return_open(j.load_id) or exists(select from rr_dispatch_private.broker_mail_holds h where h.load_id=j.load_id and h.owner_id=office and h.handled_at is null) then return '{"status":"held"}';end if;
 if exists(select from rr_lease_private.final_pod_queue w where w.load_id=j.load_id and w.review_id=j.review_id and w.state<>'queued') then
 update rr_lease_private.company_auto_invoice_jobs set status='held',reason='office_change',updated_at=clock_timestamp() where id=j.id;
 return '{"status":"stale"}';end if;
 evidence:=rr_lease_private.company_auto_invoice_evidence(j.load_id,j.sources,j.charges);
 if evidence->'blocking_reasons'<>'[]'::jsonb or evidence->>'evidence_hash' is distinct from j.evidence_hash then return '{"status":"stale"}';end if;
 result:=public.rr_company_packet_claim(office,j.load_id,p_packet);
 if result->>'status'='claimed' then
   update rr_lease_private.company_auto_invoice_jobs set status='sending',packet_claim_id=(result->>'claim_id')::uuid,
     claimed_at=clock_timestamp(),updated_at=clock_timestamp() where id=j.id;
 end if;
 return result;
end $function$
;
CREATE OR REPLACE FUNCTION rr_lease_private.run_final_pods()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare k uuid; needs_wake boolean:=false; outcome text;
begin
 -- A reviewed broker hold can unblock a failed reservation that never reached the transport.
 -- Never retry an ambiguous submission or any claim with a recorded dispatch start.
 for k in select j.load_id from rr_lease_private.company_auto_invoice_jobs j
 join rr_lease_private.company_packet_attempts a on a.claim_id=j.packet_claim_id and a.load_id=j.load_id
 where j.status='review' and j.reason='document_unavailable' and a.status='retry' and a.dispatch_started_at is null
 and exists(select from rr_dispatch_private.broker_mail_holds h where h.load_id=j.load_id and h.owner_id=j.owner_id and h.handled_at>a.finished_at)
 and not exists(select from rr_dispatch_private.broker_mail_holds h where h.load_id=j.load_id and h.owner_id=j.owner_id and h.handled_at is null)
 and not exists(select from rr_lease_private.company_resend_invoice_receipts r where r.load_id=j.load_id)
 and not exists(select from rr_lease_private.company_packet_attempts x where x.load_id=j.load_id and (x.status<>'retry' or x.dispatch_started_at is not null))
 and not rr_lease_private.product_return_open(j.load_id) limit 5 loop
   perform rr_lease_private.step2c_lock_carrier((select owner_id from rr_lease_private.company_auto_invoice_jobs where load_id=k));
   update rr_lease_private.company_auto_invoice_jobs j set status='pending',reason=null,packet_claim_id=null,claim_lease=null,claimed_at=null,updated_at=clock_timestamp()
    where j.load_id=k and j.status='review' and j.reason='document_unavailable'
      and exists(select from rr_lease_private.company_packet_attempts a where a.claim_id=j.packet_claim_id and a.status='retry' and a.dispatch_started_at is null)
      and not exists(select from rr_lease_private.company_resend_invoice_receipts r where r.load_id=k)
      and not exists(select from rr_lease_private.company_packet_attempts a where a.load_id=k and (a.status<>'retry' or a.dispatch_started_at is not null))
      and not exists(select from rr_dispatch_private.broker_mail_holds h where h.load_id=k and h.owner_id=j.owner_id and h.handled_at is null)
      and not rr_lease_private.product_return_open(k);
   if found then
     update rr_lease_private.final_pod_queue w set state='queued',reason=null,updated_at=clock_timestamp()
       where w.load_id=k and w.state='review';
     needs_wake:=true;
   end if;
 end loop;
 for k in select load_id from rr_lease_private.final_pod_queue where state='waiting' and due<=now() and not rr_lease_private.product_return_open(load_id) order by due limit 5 loop
 outcome:=rr_lease_private.process_final_pod(k);
 if outcome='queued' then needs_wake:=true;end if;
 end loop;
 if needs_wake then
 begin
 update rr_dispatch_private.broker_watch_state set next_run=now() where owner_id=rr_dispatch_private.broker_watch_owner() and error_code is null
 and (lease_until is null or lease_until<=now()) and (ticket_expires is null or ticket_expires<=now());
 if found then perform rr_dispatch_private.wake_broker_watch();end if;
 exception when others then raise warning 'Deferred to scheduled worker %',sqlstate;end;
 end if;
end $function$
;
