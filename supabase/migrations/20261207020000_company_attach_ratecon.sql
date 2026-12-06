-- A dispatched trip can predate its signed rate PDF. Attach the missing
-- original in one transaction, leaving the owner's rate decision separate.
begin;
set local lock_timeout='4s';

create function public.rr_company_attach_ratecon(
  p_load_id uuid,p_load_number text,p_gross_cents bigint,p_total integer,
  p_file_name text,p_sha256 text,p_base64 text
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); trip public.rr_lease_loads; doc_id uuid:=gen_random_uuid();
  raw bytea; tail_bytes bytea; n integer; part integer; inv text; ledger_before jsonb;
begin
  if actor is null then raise exception 'Carrier owner required.' using errcode='42501'; end if;
  -- Locks the owner, load, draft and any draft settlement. Checks the
  -- current route count, office billing, factoring and invoice requests.
  trip:=rr_lease_private.company_review_trip(p_load_id,p_total);
  if p_load_number is distinct from trip.load_number or p_gross_cents is null
    or p_gross_cents not between 1 and 100000000000 or p_gross_cents is distinct from trip.gross_cents
    or nullif(btrim(trip.broker_name),'') is null or nullif(btrim(trip.pickup_address),'') is null
    or nullif(btrim(trip.delivery_address),'') is null then
    raise exception 'Check the load number, broker, route and rate.' using errcode='22023';
  end if;
  if p_file_name is null or char_length(p_file_name) not between 5 and 255
    or p_file_name ~ '[[:cntrl:]/]' or strpos(p_file_name,chr(92))>0 or p_file_name !~* '[.]pdf$'
    or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
    or p_base64 is null or octet_length(p_base64) not between 1 and 16777216 then
    raise exception 'Choose the original PDF up to 12 MB.' using errcode='22023';
  end if;

  inv:='NEX-'||trip.load_number;
  perform pg_advisory_xact_lock(hashtextextended(actor::text||':invoice:'||upper(inv),0));
  if exists(select from public.rr_lease_documents d where d.load_id=trip.id and d.kind in ('ratecon','invoice'))
    or exists(select from rr_lease_private.company_packet_attempts a where a.owner_id=actor
      and a.status<>'retry' and (a.load_id=trip.id or upper(a.invoice_number)=upper(inv)))
    or exists(select from rr_lease_private.current_company_billing b where b.carrier_user_id=actor
      and (upper(b.invoice_number)=upper(inv) or (b.load_id=trip.id and (b.invoice_number is not null
        or b.amount_cents is distinct from trip.gross_cents))))
    or exists(select from public.rr_lease_factoring f join public.rr_lease_loads l on l.id=f.load_id
      join public.rr_lease_operators o on o.id=l.operator_id
      where o.carrier_user_id=actor and upper(f.invoice_no)=upper(inv)) then
    raise exception 'A rate confirmation or invoice already exists. Refresh this load.' using errcode='40001';
  end if;

  begin
    raw:=decode(p_base64,'base64');
  exception when data_exception then
    raise exception 'Invalid PDF encoding.' using errcode='22023';
  end;
  n:=octet_length(raw);
  -- PDF white space is NUL, HT, LF, FF, CR or space.
  tail_bytes:=btrim(substring(raw from greatest(1,n-1023)),decode('00090a0c0d20','hex'));
  if n not between 10 and 12582912 or substring(raw from 1 for 5)<>'%PDF-'::bytea
    or substring(tail_bytes from octet_length(tail_bytes)-4)<>'%%EOF'::bytea
    or encode(sha256(raw),'hex')<>p_sha256 or translate(encode(raw,'base64'),E'\n','')<>p_base64 then
    raise exception 'Incomplete PDF or checksum mismatch.' using errcode='22023';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(actor::text||':'||p_sha256,0));
  if exists(select from public.rr_lease_documents d join public.rr_lease_loads l on l.id=d.load_id
      join public.rr_lease_operators o on o.id=l.operator_id where o.carrier_user_id=actor and d.sha256=p_sha256)
    or exists(select from public.rr_lease_mail_events e where e.carrier_user_id=actor and e.sha256=p_sha256)
    or exists(select from public.rr_lease_ledger_entries where load_id=trip.id and source_kind='MANUAL' and status<>'VOID')
    or exists(select from rr_lease_private.step2c_mail_sources src
      join rr_lease_private.step2c_archives a on a.id=src.archive_id and a.carrier_user_id=src.carrier_user_id
      join rr_lease_private.intake_review r on r.carrier_user_id=src.carrier_user_id and r.source_ref=src.source_ref and r.attachment_ref=src.attachment_ref
      where src.carrier_user_id=actor and a.sha256=p_sha256 and r.resolved_at is null) then
    raise exception 'Check the existing original or amendment in Intake.' using errcode='22023';
  end if;

  -- Normal evidence triggers stay enabled. Roll back if they would also
  -- repair or reprice an out-of-sync ledger during this document upload.
  select jsonb_agg(to_jsonb(e) order by to_jsonb(e)) into ledger_before
    from public.rr_lease_ledger_entries e where e.load_id=trip.id;
  insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_backend,storage_path)
    values(doc_id,trip.id,'ratecon',p_file_name,'application/pdf',n,p_sha256,'database',
      trip.operator_id::text||'/'||trip.id::text||'/'||doc_id::text);
  for part in 0..((n-1)/49152) loop
    perform public.rr_lease_put_chunk(doc_id,part,
      translate(encode(substring(raw from 1+part*49152 for 49152),'base64'),E'\n',''));
  end loop;
  if public.rr_lease_finish_original(doc_id) is not true then raise exception 'Incomplete original'; end if;
  if public.rr_lease_original_ready(doc_id) is not true then raise exception 'Original is unavailable'; end if;
  -- This evidence is for office billing only. Do not republish a dispatch.
  update public.rr_lease_documents set is_current=true,operator_visible=false where id=doc_id;
  insert into public.rr_lease_mail_events(carrier_user_id,load_id,document_id,message_id,source_kind,
    sender_email,sha256,verified_for_billing,evidence)
    values(actor,trip.id,doc_id,'myload:invoice:'||doc_id::text,'owner_upload',null,p_sha256,false,
      'Original PDF uploaded by the carrier owner in MyLoad invoice review for load '||trip.load_number||'. Rate confirmation pending.');
  if ledger_before is distinct from (select jsonb_agg(to_jsonb(e) order by to_jsonb(e))
    from public.rr_lease_ledger_entries e where e.load_id=trip.id) then
    raise exception 'Check the existing ledger before attaching this rate confirmation.' using errcode='40001';
  end if;
  return doc_id;
end $$;
revoke all on function public.rr_company_attach_ratecon(uuid,text,bigint,integer,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_attach_ratecon(uuid,text,bigint,integer,text,text,text) to authenticated;

-- Accept only this document's own authenticated upload ID. Preserve every
-- other condition, including the separate immutable approval and intake checks.
do $extend$
declare
  target constant regprocedure:='public.rr_company_confirm_rate(uuid,uuid,text,bigint,integer)'::regprocedure;
  previous constant text:=$old$m.message_id like 'chat:_%'$old$;
  replacement constant text:=$new$(m.message_id like 'chat:_%' or m.message_id='myload:invoice:'||d.id::text)$new$;
  definition text:=pg_get_functiondef(target);
begin
  if (select md5(prosrc) from pg_proc where oid=target) is distinct from 'b23d87d3b5a49187c53e86265b2a85bc'
    or strpos(definition,previous)=0 then
    raise exception 'Review the changed invoice rate approval function before extending its upload sources.';
  end if;
  execute replace(definition,previous,replacement);
end $extend$;
notify pgrst, 'reload schema';
commit;
