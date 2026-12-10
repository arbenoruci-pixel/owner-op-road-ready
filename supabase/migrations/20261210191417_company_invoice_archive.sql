-- Retain the exact approved packet before external submission. Only a confirmed
-- accepted attempt makes it the current invoice; refusals remain retryable.
begin;
set local lock_timeout='4s';

alter table rr_lease_private.company_packet_attempts
  add column packet_document_id uuid references public.rr_lease_documents(id);

create function rr_lease_private.publish_packet_original(p_claim_id uuid)
returns boolean language plpgsql security invoker set search_path='' as $$
declare job rr_lease_private.company_packet_attempts; doc public.rr_lease_documents;
begin
  select * into job from rr_lease_private.company_packet_attempts where claim_id=p_claim_id;
  if not found or job.status<>'accepted' or job.packet_document_id is null then return false; end if;
  select * into doc from public.rr_lease_documents where id=job.packet_document_id and load_id=job.load_id
    and kind='invoice' and mime_type='application/pdf' and sha256=job.packet_sha256 and is_ready;
  if not found or exists(select from public.rr_lease_documents d where d.load_id=job.load_id
    and d.kind='invoice' and d.is_current and d.id<>doc.id) then return false; end if;
  -- Keep the company PDF private to the office; driver document permissions and
  -- all invoice, receipt, factoring and payment evidence remain unchanged.
  update public.rr_lease_documents set is_current=true where id=doc.id and not is_current;
  return true;
end $$;
revoke all on function rr_lease_private.publish_packet_original(uuid) from public,anon,authenticated,service_role;

-- The edge worker already authenticated p_actor and validated the complete PDF.
-- The database binds its bytes to the claimed SHA-256, load and invoice. This
-- also restores an older accepted packet from its exact Sent Items attachment.
create function public.rr_company_packet_store(p_actor uuid,p_load_id uuid,p_claim_id uuid,p_pdf text)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  job rr_lease_private.company_packet_attempts; doc public.rr_lease_documents;
  operator_ uuid; bytes_ bytea; doc_id uuid; part int;
begin
  if p_actor is distinct from owner_ or p_pdf is null or length(p_pdf)>4194304 then return false; end if;
  bytes_:=decode(p_pdf,'base64');
  if octet_length(bytes_) not between 12 and 2883584
    or substring(bytes_ from 1 for 5)<>convert_to('%PDF-','UTF8')
    or position(convert_to('%%EOF','UTF8') in substring(bytes_ from greatest(1,octet_length(bytes_)-32)))=0
    then return false; end if;
  perform rr_lease_private.step2c_lock_carrier(owner_);
  select o.id into operator_ from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=owner_ and o.company_archived_at is null
    for update of l for share of o;
  if not found then return false; end if;
  select * into job from rr_lease_private.company_packet_attempts where claim_id=p_claim_id
    and load_id=p_load_id and owner_id=owner_ for update;
  if not found or job.status not in ('sending','review','accepted')
    or job.packet_sha256<>encode(sha256(bytes_),'hex') then return false; end if;
  if job.status='accepted' and not exists(select from rr_lease_private.company_billing_events b
    where b.load_id=job.load_id and b.carrier_user_id=owner_ and b.source='outlook'
      and b.invoice_number=job.invoice_number and b.amount_cents=job.total_cents
      and b.status in ('invoiced','paid') and b.sent_reference is not null) then return false; end if;
  if exists(select from public.rr_lease_documents d where d.load_id=p_load_id and d.kind='invoice'
    and d.is_current and d.sha256<>job.packet_sha256) then return false; end if;

  select * into doc from public.rr_lease_documents where load_id=p_load_id and kind='invoice'
    and sha256=job.packet_sha256;
  if found then
    if doc.mime_type<>'application/pdf' or doc.byte_size<>octet_length(bytes_)
      or doc.storage_backend<>'database' or not doc.is_ready
      or (job.packet_document_id is not null and job.packet_document_id<>doc.id) then return false; end if;
    doc_id:=doc.id;
  else
    if job.packet_document_id is not null then return false; end if;
    doc_id:=gen_random_uuid();
    insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,
      storage_backend,storage_path,is_current,operator_visible)
    values(doc_id,p_load_id,'invoice',job.invoice_number||'.pdf','application/pdf',octet_length(bytes_),
      job.packet_sha256,'database',operator_::text||'/'||p_load_id::text||'/'||doc_id::text,false,false);
    for part in 0..((octet_length(bytes_)+49151)/49152)-1 loop
      perform public.rr_lease_put_chunk(doc_id,part,
        translate(encode(substring(bytes_ from part*49152+1 for 49152),'base64'),E'\n',''));
    end loop;
    if public.rr_lease_finish_original(doc_id) is not true then raise exception 'Invoice archive verification failed'; end if;
  end if;
  update rr_lease_private.company_packet_attempts set packet_document_id=doc_id where claim_id=job.claim_id;
  if job.status='accepted' and rr_lease_private.publish_packet_original(job.claim_id) is not true then
    raise exception 'Invoice archive needs review';
  end if;
  return true;
exception when invalid_parameter_value or invalid_text_representation then return false;
end $$;
revoke all on function public.rr_company_packet_store(uuid,uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_packet_store(uuid,uuid,uuid,text) to service_role;

-- Preserve all existing send and reconciliation guards. Older in-flight workers
-- may finish without an archive; their exact attachment can be restored above.
do $install$
declare fn regprocedure:='rr_lease_private.finish_packet(uuid,uuid,text,text)'::regprocedure; body text; revised text;
begin
  select prosrc into strict body from pg_proc where oid=fn;
  if md5(body)<>'a666e25d2cbaf6d8c470680ac3cf20da' then raise exception 'Review changed invoice finalization'; end if;
  revised:=replace(body,'if p_status=''accepted'' then',
    'if p_status=''accepted'' then
    if job.packet_document_id is not null and rr_lease_private.publish_packet_original(job.claim_id) is not true
      then raise exception ''Invoice archive needs review''; end if;');
  if revised=body then raise exception 'Invoice archive hook missing'; end if;
  execute replace(pg_get_functiondef(fn),body,revised);
end $install$;
notify pgrst,'reload schema';
commit;
