CREATE OR REPLACE FUNCTION rr_lease_private.arrival_pod_context(p_actor uuid, p_load_id uuid, p_stop_key text, p_document_ids uuid[], p_recipient text, p_arrived_at timestamp with time zone, p_purpose text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  l public.rr_lease_loads; stops jsonb; stop jsonb; stop_position bigint; label text;
  broker text; arrived timestamptz; docs jsonb; total_bytes bigint;
  receipt jsonb; report rr_lease_private.delivery_lumper_reports; request_ rr_lease_private.lumper_rate_requests;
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
  if p_purpose='delivery_review' then
    select * into report from rr_lease_private.delivery_lumper_reports 
      where load_id=l.id and stop_key=p_stop_key and payer in ('carrier','broker');
    if found and not exists(select from rr_lease_private.arrival_pod_mail already
       where already.load_id=l.id and already.stop_key=p_stop_key and already.purpose='delivery_review'
       and already.status='accepted' and already.recipient=p_recipient) then
      if report.payer='carrier' then
        select * into request_ from rr_lease_private.lumper_rate_requests where load_id=l.id and stop_key=p_stop_key;
        if not found or request_.status in ('review','sending') or
          (request_.status<>'accepted' and (exists(select from public.rr_lease_documents x where x.load_id=l.id and x.kind='invoice' and x.is_current)
          or exists(select from public.rr_lease_factoring x where x.load_id=l.id))) then
          return jsonb_build_object('status','review','recipient',broker);
        end if;
      end if;
      if report.payer='broker' or request_.status in ('pending','retry') then
        select jsonb_build_object('id',d.id,'name','Lumper receipt','mime',d.mime_type,'size',d.byte_size,
          'sha256',d.sha256,'backend',d.storage_backend,'payer',report.payer,'amountCents',report.amount_cents,
          'requestId',request_.id,'stopKey',p_stop_key)
          into receipt from public.rr_lease_documents d where d.id=report.document_id and d.load_id=l.id
          and d.kind='supporting' and d.is_ready and d.is_current and d.operator_visible and d.storage_backend='database'
          and d.byte_size between 1 and 2900000;
        if receipt is null then return jsonb_build_object('status','review','recipient',broker);end if;
        total_bytes:=total_bytes+(receipt->>'size')::integer;
      end if;
    end if;
  end if;
  if total_bytes>18000000 or cardinality(p_document_ids)>(case when p_purpose='delivery_review' then 29 else 16 end) then
    return jsonb_build_object('status','attachment_limit','recipient',broker);
  end if;
  return jsonb_build_object('recipient',broker,'arrivedAt',arrived,'loadNumber',l.load_number,'label',label,
    'stop',jsonb_build_object('kind',stop->>'kind','number',(stop->>'number')::integer,
      'place',stop->>'place','address',stop->>'address','zone',stop->>'zone'),'documents',docs)
    || case when receipt is not null then jsonb_build_object('lumper',receipt) else '{}'::jsonb end
    || case when p_purpose='delivery_review' then jsonb_build_object('purpose',p_purpose) else '{}'::jsonb end;
end $function$
;

CREATE OR REPLACE FUNCTION public.rr_claim_arrival_pod_mail(p_actor uuid, p_load_id uuid, p_stop_key text, p_document_ids uuid[], p_recipient text, p_arrived_at timestamp with time zone, p_status_only boolean, p_purpose text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  ctx jsonb; docs jsonb; ids uuid[]; current_state text; digest text; m rr_lease_private.arrival_pod_mail;
begin
  if p_status_only is null then raise invalid_parameter_value using message='Invalid review'; end if;
  perform pg_advisory_xact_lock(hashtextextended('arrival-pod:'||p_actor::text,0));
  -- Serialize identical reviews from multiple authorized sessions.
  perform pg_advisory_xact_lock(hashtextextended('pod-mail:'||p_load_id::text||':'||p_stop_key,0));
  ctx:=rr_lease_private.arrival_pod_context(p_actor,p_load_id,p_stop_key,p_document_ids,p_recipient,p_arrived_at,p_purpose);
  if ctx->>'status' in ('attachment_limit','review') then return ctx; end if;
  select array_agg(id order by id) into ids from unnest(p_document_ids) as s(id);
  select * into m from rr_lease_private.arrival_pod_mail
   where load_id=p_load_id and stop_key=p_stop_key and document_ids=ids and recipient=p_recipient
     and purpose=p_purpose and arrived_at is not distinct from (ctx->>'arrivedAt')::timestamptz for update;
  current_state:=case
    when m.id is null then 'ready'
    when m.status='sending' and m.changed_at<clock_timestamp()-interval '2 minutes' then 'review'
    when m.status='preparing' and m.changed_at<clock_timestamp()-interval '2 minutes' then 'retry'
    when m.status='preparing' then 'sending' else m.status end;
  -- An accepted or uncertain handoff stays visible if dispatch later disconnects Mail.
  if current_state not in ('ready','retry') then
    return jsonb_build_object('status',current_state,'recipient',p_recipient);
  end if;
  if p_purpose='delivery_review' and
      rr_lease_private.delivery_review_overlap(p_load_id,p_stop_key,ids,m.id) then
    return jsonb_build_object('status','review','recipient',p_recipient,
      'reason','Some selected PODs already have an email submission. Refresh receipts and review only unsent files.');
  end if;
  if rr_lease_private.pod_office_mail_carrier() is null then
    return jsonb_build_object('status','unavailable','recipient',p_recipient);
  end if;
  if p_status_only then return jsonb_build_object('status',current_state,'recipient',p_recipient); end if;
  if (select count(*) from rr_lease_private.arrival_pod_mail
      where actor=p_actor and changed_at>clock_timestamp()-interval '1 hour')>=60 then
    raise exception 'Too many recent mail requests';
  end if;
  digest:=encode(sha256(convert_to(ctx::text,'UTF8')),'hex');
  if m.id is null then
    insert into rr_lease_private.arrival_pod_mail(load_id,stop_key,arrived_at,recipient,document_ids,actor,context_digest,status,purpose)
      values(p_load_id,p_stop_key,(ctx->>'arrivedAt')::timestamptz,p_recipient,ids,p_actor,digest,'preparing',p_purpose)
      returning * into m;
  else
    update rr_lease_private.arrival_pod_mail set actor=p_actor,status='preparing',claim=gen_random_uuid(),
      context_digest=digest,changed_at=clock_timestamp() where id=m.id returning * into m;
  end if;
  select jsonb_agg(case when doc->>'backend'='database' then doc||jsonb_build_object('bytes',(
        select translate(encode(string_agg(c.bytes,''::bytea order by c.chunk_index),'base64'),E'\n','')
          from rr_lease_private.document_chunks c where c.document_id=(doc->>'id')::uuid))
      else doc end order by pos) into docs from jsonb_array_elements(ctx->'documents') with ordinality s(doc,pos);
  if ctx?'lumper' then
    ctx:=jsonb_set(ctx,'{lumper,bytes}',to_jsonb(coalesce((
      select replace(encode(string_agg(c.bytes,''::bytea order by c.chunk_index),'base64'),chr(10),'')
      from rr_lease_private.document_chunks c where c.document_id=(ctx#>>'{lumper,id}')::uuid),'')));
  end if;
  return ctx||jsonb_build_object('packetMode',true,'status','preparing','jobId',m.id,'claim',m.claim,'documents',docs);
end $function$
;

CREATE OR REPLACE FUNCTION public.rr_advance_arrival_pod_mail(p_job uuid, p_claim uuid, p_status text, p_provider_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare m rr_lease_private.arrival_pod_mail; ctx jsonb;
begin
  select * into m from rr_lease_private.arrival_pod_mail where id=p_job and claim=p_claim;
  if not found then return false; end if;
  if (p_status='accepted')<>(p_provider_id is not null) then return false;end if;
  if p_status='sending' then
    if m.status<>'preparing' or m.changed_at<clock_timestamp()-interval '2 minutes' then return false;end if;
    perform pg_advisory_xact_lock(hashtextextended('pod-mail:'||m.load_id::text||':'||m.stop_key,0));
    if m.purpose='delivery_review' and
        rr_lease_private.delivery_review_overlap(m.load_id,m.stop_key,m.document_ids,m.id) then return false; end if;
    if rr_lease_private.pod_office_mail_carrier() is null then return false; end if;
    begin
      ctx:=rr_lease_private.arrival_pod_context(m.actor,m.load_id,m.stop_key,m.document_ids,m.recipient,m.arrived_at,m.purpose);
    exception when insufficient_privilege or invalid_parameter_value then return false; end;
    if encode(sha256(convert_to(ctx::text,'UTF8')),'hex')<>m.context_digest then return false; end if;
  end if;
  update rr_lease_private.arrival_pod_mail set status=p_status,changed_at=clock_timestamp()
    where id=p_job and claim=p_claim and (
      (status='preparing' and p_status='sending' and changed_at>=clock_timestamp()-interval '2 minutes')
      or (p_status='retry' and status in ('preparing','sending'))
      or (status='sending' and p_status in ('accepted','review')));
  if not found then return false;end if;
  if m.purpose='delivery_review' then
    -- Same operation and provider receipt for POD and reimbursement. Ambiguity
    -- remains review-only. No independent retry can claim the same receipt.
    if p_status='sending' and ctx#>>'{lumper,payer}'='carrier' then
      update rr_lease_private.lumper_rate_requests set status='sending',claim=p_claim,recipient=m.recipient,changed_at=clock_timestamp()
      where id=(ctx#>>'{lumper,requestId}')::uuid and load_id=m.load_id and stop_key=m.stop_key and status in ('pending','retry');
      if not found then raise exception 'Lumper claim changed';end if;
    elsif p_status in ('accepted','retry','review') then
      update rr_lease_private.lumper_rate_requests set status=p_status,provider_id=p_provider_id,changed_at=clock_timestamp()
      where load_id=m.load_id and stop_key=m.stop_key and claim=p_claim and status='sending';
    end if;
    if p_status='accepted' then
      -- Narta is already CC'd on this exact packet. Never forward the private
      -- office link. Additional/waived files still use the private office batch.
      update rr_lease_private.pod_mail_outbox q set status='accepted',reason='Office copied on broker Finish packet '||m.id::text,
        changed_at=clock_timestamp()
      from rr_lease_private.driver_stop_pods p where p.load_id=m.load_id and p.stop_key=m.stop_key
        and q.load_id=m.load_id and q.document_id=p.document_id and q.document_id=any(m.document_ids)
        and q.status='pending' and q.attempts=0 and not q.addendum and q.claim_id is null
        and not (coalesce(q.reconciliation_history,'[]'::jsonb) @> '[{"event":"office_original_copy_requested"}]'::jsonb);
    end if;
  end if;
  return true;
end $function$
;

REVOKE ALL ON FUNCTION public.rr_advance_arrival_pod_mail(uuid,uuid,text,uuid) FROM public,anon,authenticated;

GRANT EXECUTE ON FUNCTION public.rr_advance_arrival_pod_mail(uuid,uuid,text,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.rr_lumper_rate_claim(p_actor uuid, p_load_id uuid, p_stop_key text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare l public.rr_lease_loads; q rr_lease_private.lumper_rate_requests; r rr_lease_private.delivery_lumper_reports; d public.rr_lease_documents; v_recipient text; stop_no text;
begin
  select src.* into l from public.rr_lease_loads src join public.rr_lease_operators o on o.id=src.operator_id
    join rr_lease_private.pod_office_mail_transport t on t.singleton and t.carrier_user_id=o.carrier_user_id
    join auth.users u on u.id=o.carrier_user_id and lower(u.email)='nartaexpress@hotmail.com' and u.email_confirmed_at is not null
    where src.id=p_load_id and src.load_type='FREIGHT' and src.status in ('assigned','picked_up','delivered','closed')
      and src.cancelled_at is null and o.company_archived_at is null
      and (o.carrier_user_id=p_actor or (o.workspace_kind='leased' and o.driver_user_id=p_actor))
      and exists(select from auth.users a where a.id=p_actor and a.email_confirmed_at is not null and not coalesce((to_jsonb(a)->>'is_anonymous')::boolean,false))
      and src.load_number !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
      and coalesce(src.broker_rules->>'testOnly','false')<>'true'
      and not exists(select from rr_lease_private.ratecon_test_loads x where x.load_id=src.id)
    for share of src,o;
  if not found then return '{"status":"denied"}';end if;
  select * into q from rr_lease_private.lumper_rate_requests where load_id=l.id and stop_key=p_stop_key for update;
  if not found then return '{"status":"missing"}';end if;
  if q.status not in ('pending','retry') then
    return jsonb_build_object('status',case when q.status='sending' and q.changed_at<now()-interval '2 minutes' then 'review' else q.status end,'recipient',q.recipient);
  end if;
  -- Unfinished deliveries are sent exclusively by the Finish worker.
  if not exists(select from rr_lease_private.driver_stop_completions c where c.load_id=l.id and c.stop_key=p_stop_key and c.done_at is not null)
    then return jsonb_build_object('status','pending');end if;
  if exists(select from public.rr_lease_documents x where x.load_id=l.id and x.kind='invoice' and x.is_current)
    or exists(select from public.rr_lease_factoring x where x.load_id=l.id) then return '{"status":"review"}';end if;
  v_recipient:=rr_lease_private.pickup_bol_recipient(l);
  if v_recipient is null then return '{"status":"needs_contact"}';end if;
  select * into strict r from rr_lease_private.delivery_lumper_reports where load_id=l.id and stop_key=p_stop_key and payer='carrier';
  select * into d from public.rr_lease_documents where id=r.document_id and load_id=l.id and kind='supporting' and is_ready and is_current and storage_backend='database';
  if not found then return '{"status":"review"}';end if;
  select s->>'number' into stop_no from rr_lease_private.route_stops(l) s where s->>'key'=p_stop_key and s->>'kind'='delivery';
  update rr_lease_private.lumper_rate_requests set status='sending',claim=gen_random_uuid(),recipient=v_recipient,changed_at=clock_timestamp()
    where id=q.id returning * into q;
  return jsonb_build_object('status','claimed','id',q.id,'claim',q.claim,'recipient',q.recipient,'load_id',l.id,'load_number',l.load_number,
    'delivery_number',coalesce(stop_no,''),'amount_cents',r.amount_cents,'document',jsonb_build_object('id',d.id,'name',d.file_name,'mime',d.mime_type,
      'size',d.byte_size,'sha256',d.sha256,'backend',d.storage_backend,'path',d.storage_path,'bytes',
      (select replace(encode(string_agg(c.bytes,''::bytea order by c.chunk_index),'base64'),chr(10),'') from rr_lease_private.document_chunks c where c.document_id=d.id)));
end;$function$
;

CREATE OR REPLACE FUNCTION public.rr_office_notice_claim()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare carrier uuid:=rr_lease_private.pod_office_mail_carrier(); job rr_lease_private.driver_stop_arrivals; pod jsonb;
begin
  if carrier is null then return null; end if;
  pod:=public.rr_office_pod_mail_claim();
  if pod is not null then return pod; end if;
  update rr_lease_private.driver_stop_arrivals set status='review',claim_id=null,lease_until=null,
    reason='Send result unknown. Check the notice reference in Hotmail.'
    where carrier_user_id=carrier and status='sending' and lease_until<=clock_timestamp();
  select * into job from rr_lease_private.driver_stop_arrivals
    where carrier_user_id=carrier and (broker_status is null or broker_status not in ('pending','processing','sending','retry'))
      and ((status in ('pending','retry') and available_at<=clock_timestamp())
      or (status='processing' and lease_until<=clock_timestamp()))
    order by available_at,arrived_at,id limit 1 for update skip locked;
  if not found then return null; end if;
  update rr_lease_private.driver_stop_arrivals set status='processing',claim_id=gen_random_uuid(),
    lease_until=clock_timestamp()+interval '3 minutes',attempts=attempts+1 where id=job.id returning * into job;
  return (select jsonb_build_object('notice_kind','arrival','arrival_id',job.id,'claim_id',job.claim_id,
    'carrier_user_id',carrier,'load_id',l.id,'load_number',l.load_number,'broker',l.broker_name,'driver',job.driver_name,
    'received_at',job.arrived_at,'reported_at',least(job.reported_at,job.arrived_at),'stop_kind',job.kind,'stop',job.stop_snapshot) from public.rr_lease_loads l where l.id=job.load_id);
end $function$
;

CREATE OR REPLACE FUNCTION public.rr_broker_arrival_mail_advance(p_arrival uuid, p_claim uuid, p_status text, p_reason text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare job rr_lease_private.driver_stop_arrivals; recipient text;
begin
  if p_status is null or p_status not in ('sending','accepted','retry','review') then return false; end if;
  select * into job from rr_lease_private.driver_stop_arrivals where id=p_arrival and broker_claim=p_claim for update;
  if not found then return false; end if;
  if p_status='sending' then
    if job.broker_status<>'processing' or job.broker_lease_until<=clock_timestamp()
      or job.carrier_user_id is distinct from rr_lease_private.pod_office_mail_carrier() then return false; end if;
    select rr_lease_private.pickup_bol_recipient(l) into recipient from public.rr_lease_loads l
      join public.rr_lease_operators o on o.id=l.operator_id
      where l.id=job.load_id and l.load_type='FREIGHT' and o.carrier_user_id=job.carrier_user_id
        and l.status in ('assigned','picked_up','delivered','closed')
        and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
      for share of l,o;
    if recipient is null or job.broker_recipient is distinct from recipient then
      update rr_lease_private.driver_stop_arrivals set broker_status='review',broker_reason='assigned_broker_changed',
        broker_claim=null,broker_lease_until=null where id=p_arrival;
      return false;
    end if;
  elsif (p_status='accepted' and job.broker_status<>'sending')
    or (p_status in ('review','retry') and job.broker_status not in ('processing','sending')) then return false;
  end if;
  update rr_lease_private.driver_stop_arrivals set
    status=case when p_status='accepted' and status='pending' and attempts=0 then 'accepted' else status end,
    reason=case when p_status='accepted' and status='pending' and attempts=0 then 'Narta copied on broker arrival' else reason end,
    broker_status=case when p_status='retry' and broker_attempts>=5 then 'review' else p_status end,
    broker_reason=left(nullif(btrim(p_reason),''),500),
    broker_available_at=case when p_status='retry' then clock_timestamp()+make_interval(secs=>30*(1<<least(broker_attempts,5)))
      else broker_available_at end,
    broker_lease_until=case when p_status='sending' then clock_timestamp()+interval '3 minutes' end,
    broker_claim=case when p_status='sending' then broker_claim end
    where id=p_arrival;
  return true;
end $function$
;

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
  if cardinality(ends)>1 and not exists(select from rr_lease_private.pickup_mail_packets q
    where q.load_id=p_load_id and q.stop_key=p_stop_key and q.sent_parts>0 and q.document_ids=manifest
      and q.context_hash=fingerprint and q.recipient=p_recipient and q.cc=p_cc) then
    return context-'files'||jsonb_build_object('status','review','reason','The pickup files exceed a single email. Ask dispatch to review the originals.');
  end if;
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
end $function$
;
