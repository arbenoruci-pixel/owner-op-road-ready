-- Per-delivery, immutable driver declaration and separately filed receipt.
-- Does not modify existing PODs, invoices, settlements or terminal RPCs.
begin;
create table rr_lease_private.delivery_lumper_reports (
  load_id uuid not null references public.rr_lease_loads(id),
  stop_key text not null check(length(stop_key) between 1 and 200),
  actor uuid not null,
  payer text not null check(payer in ('none','broker','carrier')),
  amount_cents bigint not null,
  document_id uuid unique references public.rr_lease_documents(id),
  reported_at timestamptz not null default clock_timestamp(),
  primary key(load_id,stop_key),
  check((payer='none' and amount_cents=0 and document_id is null) or
        (payer in ('broker','carrier') and amount_cents between 1 and 10000000 and document_id is not null))
);
alter table rr_lease_private.delivery_lumper_reports enable row level security;
revoke all on rr_lease_private.delivery_lumper_reports from public,anon,authenticated;
create function public.rr_driver_delivery_lumpers(p_load_id uuid)
returns jsonb language plpgsql stable security definer set search_path to '' as $$
declare actor_id uuid:=auth.uid(); owner_id uuid;
begin
  select o.carrier_user_id into owner_id from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.company_archived_at is null and actor_id is not null and
      (o.carrier_user_id=actor_id or (o.workspace_kind='leased' and o.driver_user_id=actor_id) or
       rr_lease_private.company_access(o.carrier_user_id,actor_id));
  if not found then raise insufficient_privilege using message='Assigned load unavailable.';end if;
  return coalesce((select jsonb_agg(jsonb_build_object('load_id',r.load_id,'stop_key',r.stop_key,
      'payer',r.payer,'amount_cents',r.amount_cents,'document_id',r.document_id,'reported_at',r.reported_at,
      'sha256',d.sha256,'file_name',d.file_name,
      'receipt_current',coalesce(d.is_ready and d.is_current and d.kind='supporting' and d.load_id=r.load_id,false),
      'scan_revision',coalesce((select max(s.revision) from rr_lease_private.company_scan_versions s
        where s.document_id=d.id and s.load_id=r.load_id and s.carrier_user_id=owner_id and s.original_sha256=d.sha256),0))
      order by r.stop_key) from rr_lease_private.delivery_lumper_reports r
      left join public.rr_lease_documents d on d.id=r.document_id where r.load_id=p_load_id),'[]'::jsonb);
end;$$;
create function public.rr_driver_delivery_lumper_save(p_load_id uuid,p_stop_key text,p_payer text,p_amount_cents bigint,
  p_file_name text,p_mime text,p_base64 text,p_sha256 text)
returns jsonb language plpgsql security definer set search_path to '' as $$
declare actor_id uuid:=auth.uid(); l public.rr_lease_loads; o public.rr_lease_operators; 
  d public.rr_lease_documents; existing rr_lease_private.delivery_lumper_reports; raw bytea; doc_id uuid;
begin
  if actor_id is null then raise insufficient_privilege using message='Sign in to your assigned load.';end if;
  if p_payer is null or p_payer not in ('none','broker','carrier') or p_stop_key is null or length(p_stop_key) not between 1 and 200
    or p_amount_cents is null then raise exception 'Choose a lumper payment option.' using errcode='22023';end if;
  if p_payer='none' then
    if p_amount_cents<>0 or p_file_name is not null or p_mime is not null or p_base64 is not null or p_sha256 is not null
      then raise exception 'No lumper cannot have a receipt.' using errcode='22023';end if;
  else
    if p_amount_cents not between 1 and 10000000 or p_file_name is null or length(btrim(p_file_name)) not between 1 and 230
      or p_file_name ~ '[[:cntrl:]/\\]' or p_mime is null or p_mime not in ('application/pdf','image/jpeg','image/png','image/webp')
      or p_base64 is null or length(p_base64) not between 4 and 3866668 or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$'
      then raise exception 'Enter the receipt amount and choose a PDF or photo up to 2.9 MB.' using errcode='22023';end if;
    raw:=decode(p_base64,'base64');
    if octet_length(raw) not between 1 and 2900000 or encode(sha256(raw),'hex')<>p_sha256
      or not rr_lease_private.step2b_magic(raw,p_mime)
      then raise exception 'Receipt contents do not match.' using errcode='22023';end if;
  end if;
  select src.* into l from public.rr_lease_loads src join public.rr_lease_operators op on op.id=src.operator_id
    where src.id=p_load_id and src.load_type='FREIGHT' and op.company_archived_at is null and
      (op.carrier_user_id=actor_id or (op.workspace_kind='leased' and op.driver_user_id=actor_id))
    for no key update of src for share of op;
  if not found then raise insufficient_privilege using message='Assigned freight load unavailable.';end if;
  select * into strict o from public.rr_lease_operators where id=l.operator_id;
  if not exists(select from rr_lease_private.route_stops(l) s where s->>'key'=p_stop_key and s->>'kind'='delivery')
    then raise exception 'Delivery changed. Refresh your load.' using errcode='22023';end if;
  select * into existing from rr_lease_private.delivery_lumper_reports where load_id=l.id and stop_key=p_stop_key;
  if found then
    if existing.payer is distinct from p_payer or existing.amount_cents is distinct from p_amount_cents or
       (select sha256 from public.rr_lease_documents where id=existing.document_id) is distinct from p_sha256
       then raise exception 'A different lumper report is already saved. Ask dispatch to review it.' using errcode='23505';end if;
    return (select x from jsonb_array_elements(public.rr_driver_delivery_lumpers(l.id)) x where x->>'stop_key'=p_stop_key);
  end if;
  if l.status not in ('assigned','picked_up','delivered') or l.cancelled_at is not null
    or exists(select from rr_lease_private.driver_stop_completions c where c.load_id=l.id and c.stop_key=p_stop_key and c.done_at is not null)
    or exists(select from public.rr_lease_documents x where x.load_id=l.id and x.kind='invoice' and x.is_current)
    or exists(select from public.rr_lease_factoring x where x.load_id=l.id)
    then raise exception 'This delivery is already closed. Ask dispatch to review the existing paperwork.' using errcode='22023';end if;
  if p_payer<>'none' then
    perform pg_advisory_xact_lock(hashtextextended(o.carrier_user_id::text||':'||p_sha256,0));
    if exists(select from public.rr_lease_documents known join public.rr_lease_loads kl on kl.id=known.load_id
      join public.rr_lease_operators ko on ko.id=kl.operator_id where ko.carrier_user_id=o.carrier_user_id
      and known.sha256=p_sha256 and (known.load_id<>l.id or known.kind<>'supporting'))
      then raise exception 'These bytes match other paperwork. Photograph the lumper receipt separately.' using errcode='23505';end if;
    select * into d from public.rr_lease_documents where load_id=l.id and kind='supporting' and sha256=p_sha256 for share;
    if found then
      if not d.is_ready or not d.is_current or not d.operator_visible or d.mime_type<>p_mime
        or exists(select from rr_lease_private.delivery_lumper_reports r where r.document_id=d.id)
        or exists(select from rr_lease_private.pickup_bol_filings f where f.document_id=d.id)
        then raise exception 'This receipt is already linked to other paperwork.' using errcode='23505';end if;
      doc_id:=d.id;
    else
      doc_id:=gen_random_uuid();
      insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_backend,storage_path,is_ready,is_current,operator_visible)
        values(doc_id,l.id,'supporting','Lumper-'||btrim(p_file_name),p_mime,octet_length(raw),p_sha256,'database',
          o.id::text||'/'||l.id::text||'/'||doc_id::text,true,true,true) returning * into d;
      insert into rr_lease_private.document_chunks(document_id,chunk_index,bytes)
        select d.id,n,substring(raw from n*49152+1 for 49152) from generate_series(0,d.chunk_count-1) n;
    end if;
  end if;
  insert into rr_lease_private.delivery_lumper_reports(load_id,stop_key,actor,payer,amount_cents,document_id)
    values(l.id,p_stop_key,actor_id,p_payer,p_amount_cents,doc_id);
  return (select x from jsonb_array_elements(public.rr_driver_delivery_lumpers(l.id)) x where x->>'stop_key'=p_stop_key);
end;$$;
revoke all on function public.rr_driver_delivery_lumpers(uuid),public.rr_driver_delivery_lumper_save(uuid,text,text,bigint,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_driver_delivery_lumpers(uuid),public.rr_driver_delivery_lumper_save(uuid,text,text,bigint,text,text,text,text) to authenticated;
commit;
