begin;
set local lock_timeout='4s';

-- Keep the legacy filing receipts, including the original request IDs and stop
-- links. Existing BOL-only consumers always filter on the document's own kind.
alter table rr_lease_private.pickup_bol_filings
  add column attachment_kind text not null default 'bol' check (attachment_kind in ('bol','seal','cargo'));

-- One document may have several retry receipts. Only show supporting records
-- explicitly filed here, never a lumper receipt, rate con, or delivery photo.
create function public.rr_pickup_attachments(p_load_id uuid,p_stop_key text)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(to_jsonb(d)||jsonb_build_object('attachment_kind',coalesce(f.attachment_kind,'bol'))
    order by d.created_at,d.id),'[]'::jsonb)
  from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
  cross join lateral (
    select stop->>'key' as key,count(*) over() as pickup_count
    from rr_lease_private.route_stops(l) stop where stop->>'kind'='pickup'
  ) s
  join public.rr_lease_documents d on d.load_id=l.id and d.is_ready and d.kind in ('bol','supporting')
  left join lateral (
    select r.attachment_kind,r.stop_key from rr_lease_private.pickup_bol_filings r
      where r.document_id=d.id order by r.filed_at,r.request_id limit 1
  ) f on true
  where l.id=p_load_id and l.load_type='FREIGHT' and l.status in ('assigned','picked_up','delivered')
    and o.company_archived_at is null and s.key=p_stop_key
    and (o.carrier_user_id=auth.uid() or (o.workspace_kind='leased' and o.driver_user_id=auth.uid() and d.operator_visible))
    and ((f.stop_key=s.key and ((d.kind='bol' and f.attachment_kind='bol')
        or (d.kind='supporting' and f.attachment_kind in ('seal','cargo'))))
      or (d.kind='bol' and s.pickup_count=1 and f.stop_key is null))
$$;

-- Pickup evidence is append-only, independent of terminal completion, email
-- and billing. Driver and carrier can keep adding pages after loading.
create function public.rr_pickup_attachment_file(p_load_id uuid,p_stop_key text,p_request_id uuid,p_file_name text,p_mime text,p_base64 text,p_sha256 text,p_kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid:=auth.uid(); l public.rr_lease_loads; o public.rr_lease_operators;
  d public.rr_lease_documents; prior rr_lease_private.pickup_bol_filings; raw bytea; doc_id uuid;
  doc_kind text:=case when p_kind='bol' then 'bol' else 'supporting' end;
begin
  if actor_id is null then raise insufficient_privilege using message='Sign in to your assigned load.'; end if;
  if p_kind is null or p_kind not in ('bol','seal','cargo')
     or p_request_id is null or p_stop_key is null or p_file_name is null or length(btrim(p_file_name)) not between 1 and 255
     or p_file_name ~ '[[:cntrl:]/\\]' or p_mime is null or p_mime not in ('application/pdf','image/jpeg','image/png','image/webp')
     or p_base64 is null or length(p_base64) not between 4 and 3866668 or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$' then
    raise exception 'Select a supported pickup file up to 2.9 MB.' using errcode='22023';
  end if;
  p_file_name:=btrim(p_file_name);
  -- Lock order: driver request, load, then member. Route/assignment changes
  -- cannot race the attribution or yield two receipts for conflicting retries.
  perform pg_advisory_xact_lock(hashtextextended('rr-pickup-bol:'||actor_id::text,0));
  select src.* into l from public.rr_lease_loads src join public.rr_lease_operators op on op.id=src.operator_id
    where src.id=p_load_id and src.load_type='FREIGHT' and src.status in ('assigned','picked_up','delivered')
      and op.company_archived_at is null
      and (op.carrier_user_id=actor_id or (op.workspace_kind='leased' and op.driver_user_id=actor_id))
    for no key update of src for share of op;
  if not found then raise insufficient_privilege using message='Assigned freight load unavailable.'; end if;
  select * into strict o from public.rr_lease_operators where id=l.operator_id;
  if not exists(select from rr_lease_private.route_stops(l) stop where stop->>'key'=p_stop_key and stop->>'kind'='pickup') then
    raise exception 'Pickup changed. Refresh the load.' using errcode='22023';
  end if;
  raw:=decode(p_base64,'base64');
  if octet_length(raw) not between 1 and 2900000 or encode(sha256(raw),'hex')<>p_sha256
     or not rr_lease_private.step2b_magic(raw,p_mime) then
    raise exception 'File contents, type or checksum do not match.' using errcode='22023';
  end if;
  select * into prior from rr_lease_private.pickup_bol_filings where actor=actor_id and request_id=p_request_id;
  if found then
    select * into d from public.rr_lease_documents
      where id=prior.document_id and load_id=l.id and kind=doc_kind and is_ready
        and (operator_visible or o.carrier_user_id=actor_id) for share;
    if not found or row(prior.stop_key,prior.attachment_kind,prior.submitted_name,d.sha256,d.mime_type)
      is distinct from row(p_stop_key,p_kind,p_file_name,p_sha256,p_mime) then
      raise exception 'This request was already used for another file.' using errcode='23505';
    end if;
    return to_jsonb(d)||jsonb_build_object('attachment_kind',p_kind);
  end if;

  -- Reject a known document from a different load of this carrier. Serialize
  -- concurrent filings of the same bytes on different loads before checking.
  perform pg_advisory_xact_lock(hashtextextended(o.carrier_user_id::text||':'||p_sha256,0));
  if exists(select from public.rr_lease_documents known join public.rr_lease_loads kl on kl.id=known.load_id
    join public.rr_lease_operators ko on ko.id=kl.operator_id
    where ko.carrier_user_id=o.carrier_user_id and known.sha256=p_sha256
      and (known.load_id<>l.id or known.kind<>doc_kind)) then
    raise exception 'These bytes match different paperwork. Check the original.' using errcode='23505';
  end if;
  select * into d from public.rr_lease_documents where load_id=l.id and kind=doc_kind and sha256=p_sha256 for share;
  if found then
    if not d.is_ready or d.mime_type<>p_mime or (o.workspace_kind='leased' and not d.operator_visible)
      or exists(select from rr_lease_private.pickup_bol_filings f where f.document_id=d.id
        and (f.stop_key<>p_stop_key or f.attachment_kind<>p_kind))
      or (doc_kind='supporting' and not exists(select from rr_lease_private.pickup_bol_filings f where f.document_id=d.id)) then
      raise exception 'This original needs office review before filing at this pickup.' using errcode='23505';
    end if;
  else
    doc_id:=gen_random_uuid();
    -- Content and type already verified above. Filing a ready original and
    -- its immutable 48 KiB chunks together avoids firing POD/billing updates.
    insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_backend,storage_path,is_ready,operator_visible)
      values(doc_id,l.id,doc_kind,p_file_name,p_mime,octet_length(raw),p_sha256,'database',
        o.id::text||'/'||l.id::text||'/'||doc_id::text,true,true) returning * into d;
    insert into rr_lease_private.document_chunks(document_id,chunk_index,bytes)
      select d.id,n,substring(raw from n*49152+1 for 49152) from generate_series(0,d.chunk_count-1) n;
  end if;
  insert into rr_lease_private.pickup_bol_filings(actor,request_id,document_id,stop_key,submitted_name,attachment_kind)
    values(actor_id,p_request_id,d.id,p_stop_key,p_file_name,p_kind);
  return to_jsonb(d)||jsonb_build_object('attachment_kind',p_kind);
end $$;

revoke all on function public.rr_pickup_attachments(uuid,text),public.rr_pickup_attachment_file(uuid,text,uuid,text,text,text,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_pickup_attachments(uuid,text),public.rr_pickup_attachment_file(uuid,text,uuid,text,text,text,text,text)
  to authenticated;
notify pgrst,'reload schema';
commit;
