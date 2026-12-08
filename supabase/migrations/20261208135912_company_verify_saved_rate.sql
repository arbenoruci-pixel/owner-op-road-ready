-- The carrier owner can file a previously saved dispatch original when
-- explicitly confirming the rate. Reading the draft never files a document.
begin;
set local lock_timeout='4s';
do $check$
begin
  if (select md5(prosrc) from pg_proc
      where oid='public.rr_company_confirm_rate(uuid,uuid,text,bigint,integer)'::regprocedure)
      is distinct from '46634bd485bad5a0cf59dc1664214274' then
    raise exception 'Review the updated invoice approval checks before installing saved PDF verification.';
  end if;
end $check$;

create or replace function public.rr_company_confirm_rate(p_load_id uuid,p_document_id uuid,p_sha256 text,p_gross_cents bigint,p_total integer)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  trip public.rr_lease_loads; doc public.rr_lease_documents; event_id uuid;
  owner_id_ uuid:=auth.uid(); raw bytea; tail_bytes bytea; parts int; inv text;
  ledger_before jsonb;
begin
  trip:=rr_lease_private.company_review_trip(p_load_id,p_total);
  if p_gross_cents is null or p_gross_cents not between 1 and 100000000000
    or trip.gross_cents is distinct from p_gross_cents or nullif(btrim(trip.broker_name),'') is null
    or nullif(btrim(trip.pickup_address),'') is null or nullif(btrim(trip.delivery_address),'') is null then
    raise exception 'Check the broker, route and current rate before approving.' using errcode='22023';
  end if;
  select d.* into doc from public.rr_lease_documents d
    where d.id=p_document_id and d.load_id=trip.id and d.kind='ratecon' and d.is_current and d.is_ready
      and d.sha256=p_sha256 and p_sha256 ~ '^[a-f0-9]{64}$' and public.rr_lease_original_ready(d.id)
    for update of d;
  if not found then
    raise exception 'The signed PDF changed or is unavailable. Reopen the invoice and review the current PDF.' using errcode='40001';
  end if;

  inv:='NEX-'||trip.load_number;
  perform pg_advisory_xact_lock(hashtextextended(owner_id_::text||':invoice:'||upper(inv),0));
  perform pg_advisory_xact_lock(hashtextextended(owner_id_::text||':'||p_sha256,0));
  if exists(select from public.rr_lease_documents d where d.load_id=trip.id and d.kind='ratecon' and d.is_current and d.id<>p_document_id)
    or exists(select from public.rr_lease_mail_events e where e.carrier_user_id=owner_id_ and e.sha256=p_sha256 and e.load_id<>trip.id)
    or exists(select from public.rr_lease_ledger_entries where load_id=trip.id and source_kind='MANUAL' and status<>'VOID')
    or exists(select from rr_lease_private.step2c_mail_sources src
        join rr_lease_private.step2c_archives a on a.id=src.archive_id and a.carrier_user_id=src.carrier_user_id
        join rr_lease_private.intake_review r on r.carrier_user_id=src.carrier_user_id and r.source_ref=src.source_ref and r.attachment_ref=src.attachment_ref
        where src.carrier_user_id=owner_id_ and a.sha256=p_sha256 and r.resolved_at is null) then
    raise exception 'Check the original and any amendments in Intake first.' using errcode='22023';
  end if;

  select m.id into event_id from public.rr_lease_mail_events m
    where m.document_id=doc.id and m.load_id=doc.load_id and m.sha256=doc.sha256
      and m.carrier_user_id=owner_id_ and m.rejected_at is null and nullif(btrim(m.evidence),'') is not null
      and nullif(btrim(m.message_id),'') is not null
      and ((m.source_kind='email' and nullif(btrim(m.sender_email),'') is not null)
        or (m.source_kind='owner_upload' and m.sender_email is null and
          (m.message_id like 'chat:_%' or m.message_id='myload:invoice:'||doc.id::text
            or m.message_id='myload:dispatch:'||doc.id::text or m.message_id='myload:filing:'||doc.id::text)))
    for update of m;
  if not found then
    -- An invalid, rejected or mismatched event is never a missing event.
    -- Only an unambiguous, first dispatch original can be newly filed.
    if not doc.operator_visible or doc.revision<>1 or doc.storage_backend<>'database'
      or doc.mime_type<>'application/pdf' or doc.byte_size not between 10 and 12582912
      or doc.storage_path<>trip.operator_id::text||'/'||trip.id::text||'/'||doc.id::text
      or exists(select from public.rr_lease_mail_events e where e.document_id=doc.id
                  or (e.carrier_user_id=owner_id_ and e.sha256=doc.sha256))
      or exists(select from public.rr_lease_documents d where d.load_id=trip.id and d.id<>doc.id and d.kind in ('ratecon','invoice'))
      or exists(select from public.rr_lease_documents d join public.rr_lease_loads l on l.id=d.load_id
          join public.rr_lease_operators o on o.id=l.operator_id
          where o.carrier_user_id=owner_id_ and d.id<>doc.id and d.sha256=doc.sha256)
      or exists(select from rr_lease_private.intake_review r where r.load_document_id=doc.id)
      or exists(select from rr_lease_private.step2c_archives a where a.carrier_user_id=owner_id_ and a.sha256=doc.sha256)
      or exists(select from rr_lease_private.step2b_upload_intents u where u.document_id=doc.id)
      or exists(select from rr_lease_private.step3_decisions z where z.entity_id=doc.id) then
      raise exception 'This PDF has a conflicting source or revision. Review the original in Intake before billing.' using errcode='22023';
    end if;
    if exists(select from rr_lease_private.company_packet_attempts a where a.owner_id=owner_id_
        and a.status<>'retry' and (a.load_id=trip.id or upper(a.invoice_number)=upper(inv)))
      or exists(select from rr_lease_private.current_company_billing b where b.carrier_user_id=owner_id_
        and (upper(b.invoice_number)=upper(inv) or (b.load_id=trip.id and (b.invoice_number is not null
          or b.amount_cents is distinct from trip.gross_cents))))
      or exists(select from public.rr_lease_factoring f join public.rr_lease_loads l on l.id=f.load_id
        join public.rr_lease_operators o on o.id=l.operator_id
        where o.carrier_user_id=owner_id_ and upper(f.invoice_no)=upper(inv)) then
      raise exception 'Check the existing invoice and submission status before billing.' using errcode='40001';
    end if;
    select count(*),string_agg(c.bytes,''::bytea order by c.chunk_index) into parts,raw
      from rr_lease_private.document_chunks c where c.document_id=doc.id and c.chunk_index between 0 and doc.chunk_count-1;
    tail_bytes:=btrim(substring(raw from greatest(1,doc.byte_size-1023)),decode('00090a0c0d20','hex'));
    if parts<>doc.chunk_count or octet_length(raw) is distinct from doc.byte_size
      or encode(sha256(raw),'hex') is distinct from doc.sha256 or substring(raw from 1 for 5)<>'%PDF-'::bytea
      or substring(tail_bytes from octet_length(tail_bytes)-4)<>'%%EOF'::bytea then
      raise exception 'The saved PDF is incomplete or changed. Check the signed original before billing.' using errcode='22023';
    end if;
    -- Register this owner's filing of the stored bytes, with a distinct ID.
    -- Do not infer an email sender or who initially uploaded the document.
    select jsonb_agg(to_jsonb(e) order by to_jsonb(e)) into ledger_before from public.rr_lease_ledger_entries e where e.load_id=trip.id;
    insert into public.rr_lease_mail_events(carrier_user_id,load_id,document_id,message_id,source_kind,sender_email,sha256,verified_for_billing,evidence)
      values(owner_id_,trip.id,doc.id,'myload:filing:'||doc.id::text,'owner_upload',null,doc.sha256,false,
        'Carrier owner filed the existing dispatch PDF for billing in MyLoad invoice review. Original uploader unknown.')
      returning id into event_id;
    if ledger_before is distinct from (select jsonb_agg(to_jsonb(e) order by to_jsonb(e))
        from public.rr_lease_ledger_entries e where e.load_id=trip.id) then
      raise exception 'Check the existing settlement entries before filing this rate.' using errcode='40001';
    end if;
  end if;

  perform rr_lease_private.step3_decide(owner_id_,'INVOICE_RATE',p_document_id,
    jsonb_build_object('loadId',trip.id,'sha256',p_sha256,'gross_cents',p_gross_cents,'deliveries',p_total),
    'Owner confirmed the agreed amount and delivery count against the signed rate confirmation.');
  update public.rr_lease_mail_events set verified_for_billing=true where id=event_id and not verified_for_billing;
  update rr_lease_private.pod_invoice_drafts set delivery_total=p_total,updated_at=clock_timestamp()
    where load_id=trip.id and delivery_total is null;
  return true;
end $$;
revoke all on function public.rr_company_confirm_rate(uuid,uuid,text,bigint,integer) from public,anon,service_role;
grant execute on function public.rr_company_confirm_rate(uuid,uuid,text,bigint,integer) to authenticated;
commit;
