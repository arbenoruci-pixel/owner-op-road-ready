-- Include post-delivery paperwork without promoting it to signed delivery proof.
create function rr_lease_private.invoice_supplement_ids(p_load_id uuid)
returns uuid[] language sql stable set search_path='' as $$
 select coalesce(array_agg(d.id order by s.created_at,d.id),'{}'::uuid[])
 from rr_lease_private.load_supplements s join public.rr_lease_documents d on d.id=s.document_id
 where d.load_id=p_load_id and d.kind='supporting' and s.category in ('pod','document')
$$;
revoke all on function rr_lease_private.invoice_supplement_ids(uuid) from public,anon,authenticated,service_role;

-- The legacy original_ready helper only tests the metadata flag. These named
-- supplements must retain their exact stored original, even after scan edits.
create function rr_lease_private.invoice_supplement_original_ok(p_document_id uuid)
returns boolean language sql stable set search_path='' as $$
 select coalesce((select d.is_ready and d.kind='supporting' and d.storage_backend='database'
   and d.byte_size between 1 and 12582912 and d.sha256 ~ '^[a-f0-9]{64}$'
   and c.parts=d.chunk_count and c.first_part=0 and c.last_part=d.chunk_count-1
   and octet_length(c.original)=d.byte_size and encode(sha256(c.original),'hex')=d.sha256
 from public.rr_lease_documents d cross join lateral
   (select count(*) parts,min(chunk_index) first_part,max(chunk_index) last_part,
     string_agg(bytes,''::bytea order by chunk_index) original
    from rr_lease_private.document_chunks where document_id=d.id) c
 where d.id=p_document_id),false)
$$;
revoke all on function rr_lease_private.invoice_supplement_original_ok(uuid) from public,anon,authenticated,service_role;

create function public.rr_company_invoice_supplements(p_load_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare owner_ uuid; result jsonb;
begin
 select o.carrier_user_id into owner_ from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
 where l.id=p_load_id and o.company_archived_at is null and rr_lease_private.company_access(o.carrier_user_id,auth.uid());
 if not found then raise insufficient_privilege;end if;
 select coalesce(jsonb_agg(to_jsonb(d)||jsonb_build_object('invoice_supplement',true) order by s.created_at,d.id),'[]'::jsonb)
 into result from public.rr_lease_documents d join rr_lease_private.load_supplements s on s.document_id=d.id
 where d.load_id=p_load_id and d.id=any(rr_lease_private.invoice_supplement_ids(p_load_id));
 return result;
end $$;
revoke all on function public.rr_company_invoice_supplements(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_invoice_supplements(uuid) to authenticated;

-- Patch only the reviewed source constraints, preserving receipt, owner,
-- rate, coverage, byte identity and billing concurrency checks.
do $patch$
declare f text; old text; new text;
begin
 f:=pg_get_functiondef('rr_lease_private.packet_sources_ok(public.rr_lease_loads,uuid,jsonb,jsonb)'::regprocedure);
 old:='  for rec in select * from jsonb_array_elements(fees) loop';
 new:='  if not (rr_lease_private.invoice_supplement_ids(trip.id)::text[] <@ source_ids) then return false;end if;
  for rec in select * from jsonb_array_elements(fees) loop';
 if strpos(f,old)=0 then raise exception 'Packet receipt guard changed';end if;
 f:=replace(f,old,new);
 old:='and d.is_ready and d.is_current and d.sha256=src->>''sha256''';
 new:='and d.is_ready and (d.is_current or d.id=any(rr_lease_private.invoice_supplement_ids(trip.id)))
      and d.sha256=src->>''sha256'' and public.rr_lease_original_ready(d.id)
      and (not (d.id=any(rr_lease_private.invoice_supplement_ids(trip.id)))
        or rr_lease_private.invoice_supplement_original_ok(d.id))';
 if strpos(f,old)=0 then raise exception 'Packet document guard changed';end if;
 f:=replace(f,old,new);
 old:='or rr_lease_private.lumper_revised_doc(trip.id,doc.id))';
 new:='or rr_lease_private.lumper_revised_doc(trip.id,doc.id) or doc.id=any(rr_lease_private.invoice_supplement_ids(trip.id)))';
 if strpos(f,old)=0 then raise exception 'Packet additional source guard changed';end if;
 f:=replace(f,old,new);
 old:='    select coalesce(max(revision),0) into rev';
 new:='    if doc.id=any(rr_lease_private.invoice_supplement_ids(trip.id)) then
      if src->>''revision''<>''0'' then return false;end if;
      continue;
    end if;
    select coalesce(max(revision),0) into rev';
 if strpos(f,old)=0 then raise exception 'Packet scan guard changed';end if;
 execute replace(f,old,new);

 f:=pg_get_functiondef('rr_lease_private.invoice_draft_check(uuid,uuid,jsonb,jsonb)'::regprocedure);
 old:='and is_ready and is_current;';
 new:='and is_ready and (is_current or id=any(rr_lease_private.invoice_supplement_ids(trip.id)))
      and (not (id=any(rr_lease_private.invoice_supplement_ids(trip.id)))
        or rr_lease_private.invoice_supplement_original_ok(id));';
 if strpos(f,old)=0 then raise exception 'Draft document guard changed';end if;
 f:=replace(f,old,new);
 old:='and v.load_id=trip.id and v.carrier_user_id=owner_ and v.original_sha256=doc.sha256';
 new:=old||' and not (doc.id=any(rr_lease_private.invoice_supplement_ids(trip.id)))';
 if strpos(f,old)=0 then raise exception 'Draft scan guard changed';end if;
 f:=replace(f,old,new);
 old:='  if not (''invoice''=any(ids)) or (select sum';
 new:='  if not (rr_lease_private.invoice_supplement_ids(trip.id)::text[] <@ ids) then return ''invalid'';end if;
  if not (''invoice''=any(ids)) or (select sum';
 if strpos(f,old)=0 then raise exception 'Draft required attachment guard changed';end if;
 execute replace(f,old,new);

 f:=pg_get_functiondef('rr_lease_private.company_auto_invoice_evidence(uuid,jsonb,jsonb)'::regprocedure);
 old:='docs:=docs||jsonb_build_array(to_jsonb(doc));';
 new:='docs:=docs||jsonb_build_array(to_jsonb(doc)||case when doc.id=any(rr_lease_private.invoice_supplement_ids(trip.id))
     then jsonb_build_object(''invoice_supplement'',true) else ''{}''::jsonb end);';
 if strpos(f,old)=0 then raise exception 'Automatic invoice snapshot changed';end if;
 f:=replace(f,old,new);
 old:='and carrier_user_id=owner_ and original_sha256=doc.sha256 order by revision desc limit 1;';
 new:='and carrier_user_id=owner_ and original_sha256=doc.sha256 and not (doc.id=any(rr_lease_private.invoice_supplement_ids(trip.id))) order by revision desc limit 1;';
 if strpos(f,old)=0 then raise exception 'Automatic invoice scan changed';end if;
 execute replace(f,old,new);

 -- Quiet-hour production must use the same original-only supplemental set as
 -- manual packets. An incomplete or corrupt original then fails evidence review.
 f:=pg_get_functiondef('rr_lease_private.process_final_pod(uuid)'::regprocedure);
 old:='''revision'',coalesce((select max(v.revision) from rr_lease_private.company_scan_versions v where v.load_id=k and v.document_id=d.id and v.original_sha256=d.sha256),0))';
 new:='''revision'',case when d.id=any(rr_lease_private.invoice_supplement_ids(k)) then 0 else coalesce((select max(v.revision) from rr_lease_private.company_scan_versions v where v.load_id=k and v.document_id=d.id and v.original_sha256=d.sha256),0) end)';
 if strpos(f,old)=0 then raise exception 'Automatic invoice source revision changed';end if;
 f:=replace(f,old,new);
 old:='or d.id in(select document_id from rr_lease_private.delivery_lumper_reports where load_id=k));';
 new:='or d.id in(select document_id from rr_lease_private.delivery_lumper_reports where load_id=k)
   or d.id=any(rr_lease_private.invoice_supplement_ids(k)));';
 if strpos(f,old)=0 then raise exception 'Automatic invoice source selection changed';end if;
 execute replace(f,old,new);
end $patch$;
