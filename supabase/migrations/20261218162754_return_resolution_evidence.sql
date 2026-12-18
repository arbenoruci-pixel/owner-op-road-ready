-- Office resolution records the exact originals that clear a return hold.
-- It neither sends an email nor replaces an approved final POD.
alter table rr_lease_private.product_returns
  add column resolution_documents uuid[] not null default '{}';

create or replace function public.rr_add_load_supplement(
  p_load_id uuid, p_category text, p_file_name text, p_mime text, p_base64 text, p_sha256 text
) returns jsonb language plpgsql security definer set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  l public.rr_lease_loads;
  carrier uuid;
  d public.rr_lease_documents;
  raw bytea;
  doc_id uuid;
  route jsonb;
  prefix text := case p_category when 'photo' then 'Photo' when 'pod' then 'Additional POD'
    when 'document' then 'Document' when 'return_photo' then 'Return photo' end;
begin
  if actor_id is null then raise insufficient_privilege; end if;
  if prefix is null or p_file_name is null or length(btrim(p_file_name)) not between 1 and 255
    or p_file_name ~ '[[:cntrl:]/\\]' or p_mime is null
    or p_mime not in ('application/pdf','image/jpeg','image/png','image/webp')
    or (p_category in ('photo','return_photo') and p_mime='application/pdf')
    or p_base64 is null or length(p_base64) not between 4 and 3866668
    or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$' then
    raise exception 'Invalid load attachment' using errcode='22023';
  end if;
  select src.* into l from public.rr_lease_loads src join public.rr_lease_operators op on op.id=src.operator_id
    where src.id=p_load_id and src.load_type='FREIGHT' and src.cancelled_at is null
      and src.status in ('assigned','picked_up','delivered','closed') and op.company_archived_at is null
      and (actor_id=case op.workspace_kind when 'leased' then op.driver_user_id when 'carrier' then op.carrier_user_id end
        or rr_lease_private.company_access(op.carrier_user_id,actor_id))
    for no key update of src for share of op;
  if not found then raise insufficient_privilege using message='Assigned freight unavailable'; end if;
  -- A driver can finish all deliveries before dispatch changes the load status.
  if p_category <> 'return_photo' and l.status in ('assigned','picked_up') then
    route := public.rr_lease_driver_route(l.id);
    if not exists (select from jsonb_array_elements(route) s where s->>'kind'='delivery')
      or exists (select from jsonb_array_elements(route) s where s->>'doneAt' is null and
        (s->>'terminalWorkflow'='true' or (s->>'kind'='delivery' and jsonb_array_length(s->'pods')=0
          and not ((l.pod_received_at is not null or l.final_pod_id is not null)
            and (select count(*) from jsonb_array_elements(route) x where x->>'kind'='delivery')=1)))) then
      raise exception 'Finish the delivery first' using errcode='55000';
    end if;
  end if;
  raw := decode(p_base64,'base64');
  if octet_length(raw) not between 1 and 2900000 or encode(sha256(raw),'hex') <> p_sha256
    or not rr_lease_private.step2b_magic(raw,p_mime) then
    raise exception 'File type or checksum mismatch' using errcode='22023';
  end if;
  select carrier_user_id into strict carrier from public.rr_lease_operators where id=l.operator_id;
  perform pg_advisory_xact_lock(hashtextextended(carrier::text||':'||p_sha256,0));
  -- Match pickup filing safeguards. Retry only the same verified attachment.
  if exists (select from public.rr_lease_documents known join public.rr_lease_loads kl on kl.id=known.load_id
    join public.rr_lease_operators ko on ko.id=kl.operator_id
    where ko.carrier_user_id=carrier and known.sha256=p_sha256 and (known.load_id<>l.id or known.kind<>'supporting')) then
    raise exception 'Already filed elsewhere' using errcode='23505';
  end if;
  select * into d from public.rr_lease_documents where load_id=l.id and kind='supporting' and sha256=p_sha256 for share;
  if found then
    if not d.is_ready or not d.operator_visible or d.mime_type<>p_mime or
      not exists (select from rr_lease_private.load_supplements s where s.document_id=d.id and s.category=p_category and s.actor=actor_id) then
      raise exception 'Already filed elsewhere' using errcode='23505';
    end if;
  else
    doc_id := gen_random_uuid();
    insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_backend,storage_path,is_ready,operator_visible)
      values(doc_id,l.id,'supporting',prefix||' - '||right(btrim(p_file_name),252-length(prefix)),p_mime,octet_length(raw),
        p_sha256,'database',l.operator_id::text||'/'||l.id::text||'/'||doc_id::text,true,true) returning * into d;
    insert into rr_lease_private.document_chunks(document_id,chunk_index,bytes)
      select d.id,n,substring(raw from n*49152+1 for 49152) from generate_series(0,d.chunk_count-1) n;
    insert into rr_lease_private.load_supplements(document_id,actor,category) values(d.id,actor_id,p_category);
  end if;
  return jsonb_build_object('id',d.id,'load_id',d.load_id,'category',p_category,'sha256',d.sha256);
end
$$;
revoke all on function public.rr_add_load_supplement(uuid,text,text,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_add_load_supplement(uuid,text,text,text,text,text) to authenticated;

create function public.rr_product_return_resolution_documents(p_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'file_name',d.file_name,'sha256',d.sha256)
   order by d.created_at desc,d.id),'[]'::jsonb)
 from rr_lease_private.product_returns r
 join public.rr_lease_loads l on l.id=r.load_id
 join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=r.owner_id and o.company_archived_at is null
 join public.rr_lease_documents d on d.load_id=l.id and d.kind='supporting' and d.is_ready and d.operator_visible
 join rr_lease_private.load_supplements s on s.document_id=d.id and s.category in ('pod','document')
 where r.id=p_id and rr_lease_private.company_access(r.owner_id,auth.uid()) and rr_lease_private.invoice_supplement_original_ok(d.id)
$$;

create function public.rr_resolve_product_return_with_evidence(p_id uuid,p_resolution text,p_documents uuid[])
returns boolean language plpgsql security definer set search_path='' as $$
declare r rr_lease_private.product_returns; ids uuid[];
begin
 select a.* into r from rr_lease_private.product_returns a
 join public.rr_lease_loads l on l.id=a.load_id
 join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=a.owner_id and o.company_archived_at is null
 where a.id=p_id and rr_lease_private.company_access(a.owner_id,auth.uid());
 if not found then raise exception 'Office resolution required' using errcode='42501';end if;
 if coalesce(length(btrim(p_resolution)),0) not between 1 and 500 or p_documents is null
   or cardinality(p_documents) not between 1 and 8 or array_position(p_documents,null) is not null then
   raise exception 'Attach and review the resolution evidence' using errcode='22023';end if;
 select array_agg(distinct id order by id) into ids from unnest(p_documents) id;
 if cardinality(ids)<>cardinality(p_documents) then raise exception 'Duplicate evidence' using errcode='22023';end if;
 perform rr_lease_private.step2c_lock_carrier(r.owner_id);
 -- Recheck the current assignment after the carrier lock and pin it with the return.
 select a.* into r from rr_lease_private.product_returns a
 join public.rr_lease_loads l on l.id=a.load_id
 join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=a.owner_id and o.company_archived_at is null
 where a.id=p_id and rr_lease_private.company_access(a.owner_id,auth.uid())
 for update of a,l for share of o;
 if not found then raise exception 'Office resolution required' using errcode='42501';end if;
 if r.resolved_at is not null then
   return r.resolution=btrim(p_resolution) and r.resolution_documents=ids;
 end if;
 -- Pin and verify the originals in this transaction. Metadata-only or cross-load IDs cannot release a hold.
 perform d.id from public.rr_lease_documents d join rr_lease_private.load_supplements s on s.document_id=d.id
 where d.id=any(ids) for share of d,s;
 if (select count(*) from public.rr_lease_documents d join rr_lease_private.load_supplements s on s.document_id=d.id
   where d.id=any(ids) and d.load_id=r.load_id and d.kind='supporting' and d.is_ready and d.operator_visible
   and s.category in ('pod','document') and rr_lease_private.invoice_supplement_original_ok(d.id))<>cardinality(ids) then
   raise exception 'Review the saved resolution originals on this load' using errcode='22023';end if;
 update rr_lease_private.product_returns set resolution_documents=ids,resolved_at=clock_timestamp(),resolved_by=auth.uid(),
   resolution=btrim(p_resolution),state=case when state in ('queued','preparing') then 'cancelled' else state end where id=r.id;
 -- The existing resolved_at trigger restarts the quiet hour and preserves existing submission/other-return guards.
 return true;
end $$;
revoke all on function public.rr_product_return_resolution_documents(uuid),
 public.rr_resolve_product_return_with_evidence(uuid,text,uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.rr_product_return_resolution_documents(uuid),
 public.rr_resolve_product_return_with_evidence(uuid,text,uuid[]) to authenticated;
