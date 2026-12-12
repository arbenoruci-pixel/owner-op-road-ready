-- Increase the per-message raw-document budget to 18,000,000 bytes.
-- Existing recipient and document identity checks, file size guards, grants,
-- and immutable multipart receipts remain unchanged.

CREATE OR REPLACE FUNCTION rr_lease_private.arrival_pod_context(p_actor uuid, p_load_id uuid, p_stop_key text, p_document_ids uuid[], p_recipient text, p_arrived_at timestamp with time zone, p_purpose text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  l public.rr_lease_loads; stops jsonb; stop jsonb; stop_position bigint; label text;
  broker text; arrived timestamptz; docs jsonb; total_bytes bigint;
begin
  if p_purpose is null or p_purpose not in ('arrival','delivery_review') then
    raise invalid_parameter_value using message='Invalid mail purpose';
  end if;
  select src.* into l from public.rr_lease_loads src
    join public.rr_lease_operators o on o.id=src.operator_id
    join rr_lease_private.pod_office_mail_transport t on t.singleton and t.carrier_user_id=o.carrier_user_id
    join auth.users owner on owner.id=t.carrier_user_id and lower(owner.email)='nartaexpress@hotmail.com'
      and owner.email_confirmed_at is not null
  where src.id=p_load_id and src.load_type='FREIGHT' and src.status in ('assigned','picked_up','delivered')
    and exists(select from auth.users u where u.id=p_actor and u.email_confirmed_at is not null
      and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false))
    and ((o.workspace_kind='leased' and o.driver_user_id=p_actor)
      or (o.workspace_kind='carrier' and o.carrier_user_id=p_actor))
    and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=src.id)
  for share of src,o;
  if not found then raise insufficient_privilege using message='Assigned freight load unavailable'; end if;
  broker:=rr_lease_private.pickup_bol_recipient(l);
  if broker is null or broker is distinct from p_recipient then
    raise invalid_parameter_value using message='Review the assigned broker address';
  end if;
  if coalesce(cardinality(p_document_ids),0)=0 or array_ndims(p_document_ids)<>1
     or (select count(distinct id) from unnest(p_document_ids) as ids(id))<>cardinality(p_document_ids) then
    raise invalid_parameter_value using message='Review the selected PODs';
  end if;

  select rr_lease_private.add_arrival_state(l.id,jsonb_agg(s.item order by s.pos))
    into stops from rr_lease_private.route_stops(l) with ordinality s(item,pos);
  select s.item,s.pos into stop,stop_position from jsonb_array_elements(stops) with ordinality s(item,pos)
    where s.item->>'key'=p_stop_key;
  if p_purpose='delivery_review' then
    if stop->>'kind' is distinct from 'delivery' then
      raise invalid_parameter_value using message='Review the selected delivery';
    end if;
  else
    arrived:=(stop->>'arrivedAt')::timestamptz;
    if arrived is null or (stop->>'arrivalNeedsReview')::boolean or
        date_trunc('milliseconds',arrived) is distinct from date_trunc('milliseconds',p_arrived_at) then
      raise invalid_parameter_value using message='Sync the arrival and review this stop again';
    end if;
  end if;
  label:=initcap(stop->>'kind');
  if (select count(*) from jsonb_array_elements(stops) s where s->>'kind'=stop->>'kind')>1 then
    label:=label||' '||(stop->>'number');
  end if;

  -- A load-wide billing marker never assigns a document to a particular receiver.
  -- Arrival messages may include earlier drops. A paperwork review belongs to one drop.
  select jsonb_agg(jsonb_build_object('id',d.id,'name',d.file_name,'mime',d.mime_type,'size',d.byte_size,
      'stopLabel','Delivery '||(s.item->>'number'),
      'sha256',d.sha256,'backend',d.storage_backend,'path',d.storage_path) ||
      case when p_purpose='delivery_review' then jsonb_build_object('stopKey',x.stop_key) else '{}'::jsonb end
      order by s.pos,x.attached_at,d.id),sum(d.byte_size)
    into docs,total_bytes
    from jsonb_array_elements(stops) with ordinality s(item,pos)
    join rr_lease_private.driver_stop_pods x on x.load_id=l.id and x.stop_key=s.item->>'key'
    join public.rr_lease_documents d on d.id=x.document_id and d.load_id=l.id
    where s.pos<=stop_position and s.item->>'kind'='delivery' and d.id=any(p_document_ids)
      and (p_purpose='arrival' or x.stop_key=p_stop_key)
      and d.kind='pod' and d.is_ready and d.operator_visible
      and not exists(select from public.rr_lease_mail_events e where e.document_id=d.id and e.rejected_at is not null);
  if coalesce(jsonb_array_length(docs),0)<>cardinality(p_document_ids) then
    raise insufficient_privilege using message='Selected POD unavailable for this arrival';
  end if;
  if total_bytes>18000000 or cardinality(p_document_ids)>16 then
    return jsonb_build_object('status','attachment_limit','recipient',broker);
  end if;
  return jsonb_build_object('recipient',broker,'arrivedAt',arrived,'loadNumber',l.load_number,'label',label,
    'stop',jsonb_build_object('kind',stop->>'kind','number',(stop->>'number')::integer,
      'place',stop->>'place','address',stop->>'address','zone',stop->>'zone'),'documents',docs)
    || case when p_purpose='delivery_review' then jsonb_build_object('purpose',p_purpose) else '{}'::jsonb end;
end $function$;

CREATE OR REPLACE FUNCTION rr_lease_private.pickup_mail_boundaries(files jsonb)
 RETURNS integer[]
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
declare
  ends integer[]:='{}'; file_bytes integer; n integer:=0; used integer:=0; in_part integer:=0;
begin
  for file_bytes in select (f->>'size')::integer from jsonb_array_elements(files) f loop
    if file_bytes is null or file_bytes not between 1 and 2900000 then
      raise invalid_parameter_value using message='Rescan the large original in smaller pages.';
    end if;
    if in_part=25 or used+file_bytes>18000000 then
      ends:=array_append(ends,n); used:=0; in_part:=0;
    end if;
    n:=n+1; used:=used+file_bytes; in_part:=in_part+1;
  end loop;
  return array_append(ends,n);
end $function$;

CREATE OR REPLACE FUNCTION public.rr_claim_pickup_mail(p_actor uuid, p_load_id uuid, p_stop_key text, p_document_ids uuid[], p_recipient text, p_cc text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  context jsonb; packet rr_lease_private.pickup_mail_packets; payload jsonb;
  manifest uuid[]; ends integer[]; first_file integer; part integer; fingerprint bytea;
begin
  begin
    context:=rr_lease_private.pickup_mail_context(p_actor,p_load_id,p_stop_key,p_document_ids,p_recipient,p_cc,null);
    if context->>'status'<>'preparing' then return context; end if;
    ends:=rr_lease_private.pickup_mail_boundaries(context->'files');
  exception when invalid_parameter_value or insufficient_privilege then
    -- Recheck authorization before disclosing any snapshot to this caller.
    context:=rr_lease_private.pickup_mail_state(p_actor,p_load_id,p_stop_key);
    if (context->>'sentParts')::integer>0 and context->>'status'<>'accepted' then
      return context||jsonb_build_object('status','review','reason','Check the original selection with dispatch.');
    end if;
    raise;
  end;
  fingerprint:=sha256(convert_to(context::text,'UTF8'));
  select array_agg(id::uuid order by pos) into manifest
    from jsonb_array_elements_text(context->'documentIds') with ordinality chosen(id,pos);
  -- Do not repartition any previously submitted multipart pickup.
  ends:=coalesce((select q.part_ends from rr_lease_private.pickup_mail_packets q
    where q.load_id=p_load_id and q.stop_key=p_stop_key and q.sent_parts>0
      and q.document_ids=manifest and q.recipient=p_recipient and q.cc=p_cc
      and q.context_hash=fingerprint and cardinality(q.part_ends)>0),ends);
  -- Load and advisory locks were acquired by pickup_mail_context. The lease
  -- token is rotated for each individual part, including safe retries.
  insert into rr_lease_private.pickup_mail_packets as q(load_id,stop_key,actor,recipient,cc,status,document_ids,context_hash,part_ends)
    values(p_load_id,p_stop_key,p_actor,p_recipient,p_cc,'preparing',manifest,fingerprint,ends)
    on conflict(load_id,stop_key) do update set actor=excluded.actor,recipient=excluded.recipient,cc=excluded.cc,status='preparing',
      document_ids=excluded.document_ids,context_hash=excluded.context_hash,part_ends=excluded.part_ends,
      claim=gen_random_uuid(),changed_at=clock_timestamp()
    where (q.status='retry' or (q.status='preparing' and q.changed_at<clock_timestamp()-interval '2 minutes'))
      and (q.sent_parts=0 or (q.document_ids=excluded.document_ids and q.recipient=excluded.recipient
        and q.cc=excluded.cc and q.context_hash=excluded.context_hash and q.part_ends=excluded.part_ends))
    returning * into packet;
  if not found then
    context:=rr_lease_private.pickup_mail_state(p_actor,p_load_id,p_stop_key);
    if context->>'status'='retry' then
      return context||jsonb_build_object('status','review','reason','Continue with the same pickup files and contacts.');
    end if;
    return context;
  end if;
  part:=packet.sent_parts+1;
  first_file:=coalesce(ends[part-1],0)+1;
  select jsonb_agg(f.item||jsonb_build_object('bytes',case when f.item->>'backend'='database' then
      (select translate(encode(string_agg(c.bytes,''::bytea order by c.chunk_index),'base64'),E'\n','')
       from rr_lease_private.document_chunks c where c.document_id=(f.item->>'id')::uuid) end) order by f.pos)
    into payload from jsonb_array_elements(context->'files') with ordinality f(item,pos)
    where f.pos between first_file and ends[part];
  return context||jsonb_build_object('jobId',packet.id,'claim',packet.claim,'files',payload,
    'part',part,'parts',cardinality(ends),'sentParts',packet.sent_parts,'offset',first_file-1);
end $function$;
