begin;
set local lock_timeout = '4s';

-- The trusted sender may reserve one message for a reviewed set of originals.
-- The review key is independent of the order in which checkboxes were selected.
create table rr_lease_private.arrival_pod_mail (
  id uuid primary key default gen_random_uuid(),
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  stop_key text not null, arrived_at timestamptz not null, recipient text not null,
  document_ids uuid[] not null, actor uuid not null, context_digest text not null,
  status text not null check (status in ('preparing','sending','accepted','review','retry')),
  claim uuid not null default gen_random_uuid(), changed_at timestamptz not null default clock_timestamp(),
  unique(load_id,stop_key,arrived_at,recipient,document_ids)
);
create index arrival_pod_mail_actor_time on rr_lease_private.arrival_pod_mail(actor,changed_at);
alter table rr_lease_private.arrival_pod_mail enable row level security;
revoke all on rr_lease_private.arrival_pod_mail from public,anon,authenticated,service_role;

create function rr_lease_private.arrival_pod_context(
  p_actor uuid,p_load_id uuid,p_stop_key text,p_document_ids uuid[],p_recipient text,p_arrived_at timestamptz
) returns jsonb language plpgsql set search_path='' as $$
declare
  l public.rr_lease_loads; stops jsonb; stop jsonb; stop_position bigint; label text;
  broker text; arrived timestamptz; docs jsonb; total_bytes bigint;
begin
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
  arrived:=(stop->>'arrivedAt')::timestamptz;
  if arrived is null or (stop->>'arrivalNeedsReview')::boolean or
      date_trunc('milliseconds',arrived) is distinct from date_trunc('milliseconds',p_arrived_at) then
    raise invalid_parameter_value using message='Sync the arrival and review this stop again';
  end if;
  label:=initcap(stop->>'kind');
  if (select count(*) from jsonb_array_elements(stops) s where s->>'kind'=stop->>'kind')>1 then
    label:=label||' '||(stop->>'number');
  end if;

  -- A load-wide billing marker never assigns a document to a particular receiver.
  -- Only released originals explicitly attached to current/earlier deliveries qualify.
  select jsonb_agg(jsonb_build_object('id',d.id,'name',d.file_name,'mime',d.mime_type,'size',d.byte_size,
      'stopLabel','Delivery '||(s.item->>'number'),
      'sha256',d.sha256,'backend',d.storage_backend,'path',d.storage_path)
      order by s.pos,x.attached_at,d.id),sum(d.byte_size)
    into docs,total_bytes
    from jsonb_array_elements(stops) with ordinality s(item,pos)
    join rr_lease_private.driver_stop_pods x on x.load_id=l.id and x.stop_key=s.item->>'key'
    join public.rr_lease_documents d on d.id=x.document_id and d.load_id=l.id
    where s.pos<=stop_position and s.item->>'kind'='delivery' and d.id=any(p_document_ids)
      and d.kind='pod' and d.is_ready and d.operator_visible
      and not exists(select from public.rr_lease_mail_events e where e.document_id=d.id and e.rejected_at is not null);
  if coalesce(jsonb_array_length(docs),0)<>cardinality(p_document_ids) then
    raise insufficient_privilege using message='Selected POD unavailable for this arrival';
  end if;
  if total_bytes>3145728 or cardinality(p_document_ids)>16 then
    return jsonb_build_object('status','attachment_limit','recipient',broker);
  end if;
  return jsonb_build_object('recipient',broker,'arrivedAt',arrived,'loadNumber',l.load_number,'label',label,
    'stop',jsonb_build_object('kind',stop->>'kind','number',(stop->>'number')::integer,
      'place',stop->>'place','address',stop->>'address','zone',stop->>'zone'),'documents',docs);
end $$;

create function public.rr_claim_arrival_pod_mail(
  p_actor uuid,p_load_id uuid,p_stop_key text,p_document_ids uuid[],p_recipient text,p_arrived_at timestamptz,
  p_status_only boolean default false
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  ctx jsonb; docs jsonb; ids uuid[]; current_state text; digest text; m rr_lease_private.arrival_pod_mail;
begin
  if p_status_only is null then raise invalid_parameter_value using message='Invalid review'; end if;
  perform pg_advisory_xact_lock(hashtextextended('arrival-pod:'||p_actor::text,0));
  ctx:=rr_lease_private.arrival_pod_context(p_actor,p_load_id,p_stop_key,p_document_ids,p_recipient,p_arrived_at);
  if ctx->>'status'='attachment_limit' then return ctx; end if;
  select array_agg(id order by id) into ids from unnest(p_document_ids) as s(id);
  select * into m from rr_lease_private.arrival_pod_mail
   where load_id=p_load_id and stop_key=p_stop_key and document_ids=ids and recipient=p_recipient
     and arrived_at=(ctx->>'arrivedAt')::timestamptz for update;
  current_state:=case
    when m.id is null then 'ready'
    when m.status='sending' and m.changed_at<clock_timestamp()-interval '2 minutes' then 'review'
    when m.status='preparing' and m.changed_at<clock_timestamp()-interval '2 minutes' then 'retry'
    when m.status='preparing' then 'sending' else m.status end;
  -- An accepted or uncertain handoff stays visible if dispatch later disconnects Mail.
  if current_state not in ('ready','retry') then
    return jsonb_build_object('status',current_state,'recipient',p_recipient);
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
    insert into rr_lease_private.arrival_pod_mail(load_id,stop_key,arrived_at,recipient,document_ids,actor,context_digest,status)
      values(p_load_id,p_stop_key,(ctx->>'arrivedAt')::timestamptz,p_recipient,ids,p_actor,digest,'preparing')
      returning * into m;
  else
    update rr_lease_private.arrival_pod_mail set actor=p_actor,status='preparing',claim=gen_random_uuid(),
      context_digest=digest,changed_at=clock_timestamp() where id=m.id returning * into m;
  end if;
  select jsonb_agg(case when doc->>'backend'='database' then doc||jsonb_build_object('bytes',(
        select translate(encode(string_agg(c.bytes,''::bytea order by c.chunk_index),'base64'),E'\n','')
          from rr_lease_private.document_chunks c where c.document_id=(doc->>'id')::uuid))
      else doc end order by pos) into docs from jsonb_array_elements(ctx->'documents') with ordinality s(doc,pos);
  return ctx||jsonb_build_object('status','preparing','jobId',m.id,'claim',m.claim,'documents',docs);
end $$;

create function public.rr_advance_arrival_pod_mail(p_job uuid,p_claim uuid,p_status text)
returns boolean language plpgsql security definer set search_path='' as $$
declare m rr_lease_private.arrival_pod_mail; ctx jsonb;
begin
  select * into m from rr_lease_private.arrival_pod_mail where id=p_job and claim=p_claim;
  if not found then return false; end if;
  if p_status='sending' then
    if rr_lease_private.pod_office_mail_carrier() is null then return false; end if;
    begin
      ctx:=rr_lease_private.arrival_pod_context(m.actor,m.load_id,m.stop_key,m.document_ids,m.recipient,m.arrived_at);
    exception when insufficient_privilege or invalid_parameter_value then return false; end;
    if encode(sha256(convert_to(ctx::text,'UTF8')),'hex')<>m.context_digest then return false; end if;
  end if;
  update rr_lease_private.arrival_pod_mail set status=p_status,changed_at=clock_timestamp()
    where id=p_job and claim=p_claim and (
      (status='preparing' and p_status='sending' and changed_at>=clock_timestamp()-interval '2 minutes')
      or (p_status='retry' and status in ('preparing','sending'))
      or (status='sending' and p_status in ('accepted','review')));
  return found;
end $$;

revoke all on function rr_lease_private.arrival_pod_context(uuid,uuid,text,uuid[],text,timestamptz),
  public.rr_claim_arrival_pod_mail(uuid,uuid,text,uuid[],text,timestamptz,boolean),
  public.rr_advance_arrival_pod_mail(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_claim_arrival_pod_mail(uuid,uuid,text,uuid[],text,timestamptz,boolean),
  public.rr_advance_arrival_pod_mail(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
