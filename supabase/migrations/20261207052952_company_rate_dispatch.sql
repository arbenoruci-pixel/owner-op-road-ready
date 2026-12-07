-- A new MyLoad dispatch and its original PDF commit together. No revision,
-- reassignment, billing approval, driver action or outbound email is implied.
begin;
set local lock_timeout='4s';

-- Do not make the existing finance and invitation schema visible to clients.
create schema rr_dispatch_private;
revoke all on schema rr_dispatch_private from public,anon,authenticated,service_role;
grant usage on schema rr_dispatch_private to authenticated;

create function rr_dispatch_private.assign_ratecon(
  p_operator_id uuid,p_broker text,p_load_number text,p_fields jsonb,
  p_file_name text,p_sha256 text,p_base64 text
) returns jsonb language plpgsql security definer set search_path='' as $dispatch$
declare
  v_actor uuid:=auth.uid();
  v_owner uuid:=rr_lease_private.company_owner_for_actor(v_actor);
  v_operator public.rr_lease_operators;
  v_trip public.rr_lease_loads;
  v_broker text:=btrim(p_broker);
  v_number text:=btrim(p_load_number);
  v_rules jsonb:=coalesce(p_fields->'broker_rules','{}'::jsonb);
  v_raw bytea; v_tail bytea; v_size integer; v_part integer;
  v_doc uuid; v_replay boolean; v_proof text;
  v_pickup timestamptz; v_delivery timestamptz;
begin
  if v_actor is null or v_owner is null then
    raise exception 'Sign in to an authorized company office.' using errcode='42501';
  end if;
  -- This also holds the carrier row against a concurrent administrator
  -- revocation. Authenticate again after waiting, including on a retry.
  perform rr_lease_private.step2c_lock_carrier(v_owner);
  if rr_lease_private.company_access(v_owner,v_actor) is not true or
    not exists(select from auth.users u where u.id=v_actor and u.email_confirmed_at is not null
      and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false)
      and to_jsonb(u)->>'deleted_at' is null
      and coalesce((to_jsonb(u)->>'banned_until')::timestamptz<=clock_timestamp(),true)) then
    raise exception 'Sign in to an authorized company office.' using errcode='42501';
  end if;
  -- A carrier drives under the owner account and has no separate driver UUID.
  select o.* into v_operator from public.rr_lease_operators o
    where o.id=p_operator_id and o.carrier_user_id=v_owner and o.company_archived_at is null
      and (o.workspace_kind='carrier' or (o.workspace_kind='leased' and o.driver_user_id is not null))
    for share of o;
  if not found or not exists(select from auth.users u
      where u.id=case when v_operator.workspace_kind='carrier' then v_owner else v_operator.driver_user_id end
      and u.email_confirmed_at is not null and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false)
      and to_jsonb(u)->>'deleted_at' is null
      and coalesce((to_jsonb(u)->>'banned_until')::timestamptz<=clock_timestamp(),true)) then
    raise exception 'Choose an active driver in this company.' using errcode='42501';
  end if;

  if nullif(v_broker,'') is null or length(v_broker)>200 or v_broker ~ '[[:cntrl:]]'
     or nullif(v_number,'') is null or length(v_number)>120 or v_number ~ '[[:cntrl:]]' then
    raise exception 'Confirm the broker and load number.' using errcode='22023';
  end if;
  if jsonb_typeof(p_fields) is distinct from 'object' or octet_length(p_fields::text)>524288
    or p_fields - array['gross_cents','pickup_address','delivery_address','steps','accessorials','broker_rules',
      'pickup_number','delivery_number','pickup_at','delivery_at','pickup_timezone','delivery_timezone','reefer_instructions'] <> '{}'
    or coalesce(p_fields->>'gross_cents','') !~ '^[1-9][0-9]{0,11}$'
    or (p_fields->>'gross_cents')::numeric>100000000000
    or jsonb_typeof(p_fields->'pickup_address') is distinct from 'string'
    or jsonb_typeof(p_fields->'delivery_address') is distinct from 'string'
    or (p_fields->>'pickup_address') !~ '[^[:space:]]' or (p_fields->>'delivery_address') !~ '[^[:space:]]'
    or length(p_fields->>'pickup_address')>1000 or length(p_fields->>'delivery_address')>1000
    or jsonb_typeof(p_fields->'steps') is distinct from 'array' then
    raise exception 'Confirm the gross, pickup, delivery and dispatch instructions.' using errcode='22023';
  end if;
  if exists(select from jsonb_each(p_fields) f where f.key in
       ('pickup_number','delivery_number','reefer_instructions','pickup_at','delivery_at','pickup_timezone','delivery_timezone')
       and (jsonb_typeof(f.value) not in ('null','string')
         or length(f.value#>>'{}')>case when f.key='reefer_instructions' then 2000 else 200 end))
    or jsonb_array_length(p_fields->'steps') not between 1 and 50
    or exists(select from jsonb_array_elements(p_fields->'steps') s where jsonb_typeof(s)<>'object'
       or jsonb_typeof(s->'title') is distinct from 'string' or jsonb_typeof(s->'detail') is distinct from 'string'
       or (s->>'title') !~ '[^[:space:]]' or (s->>'detail') !~ '[^[:space:]]'
       or length(s->>'title')>200 or length(s->>'detail')>2000) then
    raise exception 'Review the references and each dispatch step.' using errcode='22023';
  end if;
  if jsonb_typeof(v_rules)<>'object' or v_rules - array['tracking','detention','layover','lumper','podDeadline'] <> '{}'
    or exists(select from jsonb_each(v_rules) r where jsonb_typeof(r.value)<>'string' or length(r.value#>>'{}')>2000) then
    raise exception 'Review the broker requirements.' using errcode='22023';
  end if;
  if exists(select from (
      select p_fields->>'pickup_at' as stamp,p_fields->>'pickup_timezone' as zone_name
      union all select p_fields->>'delivery_at',p_fields->>'delivery_timezone'
      union all select s->>'at',s->>'zone' from jsonb_array_elements(p_fields->'steps') s
        where s->>'kind' in ('pickup','delivery')
    ) t
    where (t.zone_name is not null and not exists(select from pg_catalog.pg_timezone_names z where z.name=t.zone_name))
       or (t.stamp is not null and (t.zone_name is null
           or t.stamp !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]{1,6})?)?(Z|[+-][0-9]{2}:[0-9]{2})$'))) then
    raise exception 'Appointments need an explicit offset and time zone.' using errcode='22023';
  end if;
  begin
    v_pickup:=(p_fields->>'pickup_at')::timestamptz;
    v_delivery:=(p_fields->>'delivery_at')::timestamptz;
    if exists(select from (
        select (s->>'at')::timestamptz as stamp,lag((s->>'at')::timestamptz) over(order by n) as prior_stamp
        from jsonb_array_elements(p_fields->'steps') with ordinality route(s,n)
        where s->>'kind' in ('pickup','delivery') and s->>'at' is not null
      ) times where stamp<prior_stamp) then
      raise exception 'Check the appointment times and stop order.' using errcode='22023';
    end if;
  exception when data_exception then
    raise exception 'Check the appointment dates and times.' using errcode='22023';
  end;
  if v_delivery<v_pickup then
    raise exception 'Check the order of the pickup and delivery times.' using errcode='22023';
  end if;

  if p_file_name is null or length(p_file_name) not between 5 and 255 or p_file_name !~* '[.]pdf$'
    or p_file_name ~ '[[:cntrl:]/]' or strpos(p_file_name,chr(92))>0
    or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
    or p_base64 is null or octet_length(p_base64) not between 1 and 16777216 then
    raise exception 'Choose an original PDF up to 12 MB.' using errcode='22023';
  end if;
  begin
    v_raw:=decode(p_base64,'base64');
  exception when data_exception then
    raise exception 'Invalid PDF encoding.' using errcode='22023';
  end;
  v_size:=octet_length(v_raw);
  v_tail:=btrim(substring(v_raw from greatest(1,v_size-1023)),decode('00090a0c0d20','hex'));
  if v_size not between 10 and 12582912 or substring(v_raw from 1 for 5)<>'%PDF-'::bytea
    or substring(v_tail from octet_length(v_tail)-4)<>'%%EOF'::bytea
    or encode(sha256(v_raw),'hex')<>p_sha256 or translate(encode(v_raw,'base64'),chr(10),'')<>p_base64 then
    raise exception 'Incomplete PDF or checksum mismatch.' using errcode='22023';
  end if;

  -- Match the intake worker's business-key and original-file locks. A load
  -- number without its broker is not a unique dispatch identity.
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text||':'||lower(v_broker)||':'||lower(v_number),0));
  select l.* into v_trip from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where o.carrier_user_id=v_owner and lower(btrim(l.broker_name))=lower(v_broker)
      and lower(btrim(l.load_number))=lower(v_number)
    order by (l.operator_id=p_operator_id),l.id limit 1 for update of l;
  v_replay:=found;
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text||':'||p_sha256,0));
  if v_replay then
    if v_trip.operator_id<>p_operator_id or v_trip.status<>'assigned' then
      raise exception 'This broker load already exists. Review its assignment.' using errcode='23505';
    end if;
  else
    if exists(select from public.rr_lease_documents d join public.rr_lease_loads l on l.id=d.load_id
        join public.rr_lease_operators o on o.id=l.operator_id where o.carrier_user_id=v_owner and d.sha256=p_sha256)
      or exists(select from public.rr_lease_mail_events m where m.carrier_user_id=v_owner and m.sha256=p_sha256)
      or exists(select from rr_lease_private.step2c_mail_sources src
        join rr_lease_private.step2c_archives a on a.id=src.archive_id and a.carrier_user_id=src.carrier_user_id
        join rr_lease_private.intake_review r on r.carrier_user_id=src.carrier_user_id and r.source_ref=src.source_ref and r.attachment_ref=src.attachment_ref
        where src.carrier_user_id=v_owner and a.sha256=p_sha256 and r.resolved_at is null) then
      raise exception 'This original is already filed or waiting in Intake. Review it there.' using errcode='23505';
    end if;
    -- Insert only. The regular stage helper can return an existing load for
    -- a revision, which a new dispatch must never modify.
    insert into public.rr_lease_loads(operator_id,broker_name,load_number,status)
      values(p_operator_id,v_broker,v_number,'staging') returning * into v_trip;
    -- The existing broker trigger can route an Amazon load to direct pay.
    -- Keep the same freight-only boundary as the independent intake review.
    if v_trip.billing_channel<>'FIRSTLINE_FACTORED' or v_trip.load_type<>'FREIGHT' then
      raise exception 'Use the direct freight workflow for this broker.' using errcode='22023';
    end if;
    perform rr_lease_private.step2b_prepare_itemized(v_trip.id,p_fields->'accessorials');

    v_doc:=gen_random_uuid();
    insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_backend,storage_path)
      values(v_doc,v_trip.id,'ratecon',p_file_name,'application/pdf',v_size,p_sha256,'database',
        p_operator_id::text||'/'||v_trip.id::text||'/'||v_doc::text);
    for v_part in 0..((v_size-1)/49152) loop
      perform public.rr_lease_put_chunk(v_doc,v_part,
        translate(encode(substring(v_raw from 1+v_part*49152 for 49152),'base64'),chr(10),''));
    end loop;
    if public.rr_lease_finish_original(v_doc) is not true then
      raise exception 'Could not finalize the stored original.';
    end if;
    -- The stable read must run in a new statement after chunk verification.
    if public.rr_lease_original_ready(v_doc) is not true then
      raise exception 'Could not verify the stored original.';
    end if;
    update public.rr_lease_documents set is_current=true,operator_visible=true where id=v_doc;
    -- Existing broker contact, driver route and opted-in load alert triggers
    -- consume the reviewed steps. No client-controlled status or pay split.
    update public.rr_lease_loads set gross_cents=(p_fields->>'gross_cents')::bigint,
      pickup_address=btrim(p_fields->>'pickup_address'),delivery_address=btrim(p_fields->>'delivery_address'),
      pickup_number=p_fields->>'pickup_number',delivery_number=p_fields->>'delivery_number',
      pickup_at=v_pickup,delivery_at=v_delivery,pickup_timezone=p_fields->>'pickup_timezone',
      delivery_timezone=p_fields->>'delivery_timezone',reefer_instructions=p_fields->>'reefer_instructions',
      steps=p_fields->'steps',broker_rules=v_rules,status='assigned',updated_at=clock_timestamp()
      where id=v_trip.id and operator_id=p_operator_id and status='staging' returning * into strict v_trip;
  end if;

  -- Bind the acknowledgement to this reviewer, original, entire reviewed
  -- payload and stored load version. A retry cannot overwrite a later edit.
  v_proof:='MyLoad dispatch reviewed by '||v_actor::text||' for operator '||p_operator_id::text||
    '. Request SHA-256 '||encode(sha256(convert_to(jsonb_build_array(v_trip.id,extract(epoch from v_trip.updated_at),
      v_broker,v_number,p_fields,p_file_name,p_sha256)::text,'UTF8')),'hex');
  if v_replay then
    select d.id into v_doc from public.rr_lease_documents d join public.rr_lease_mail_events m
      on m.document_id=d.id and m.load_id=d.load_id and m.sha256=d.sha256
      where d.load_id=v_trip.id and d.kind='ratecon' and d.is_current and d.operator_visible and d.is_ready
        and d.sha256=p_sha256 and m.carrier_user_id=v_owner and m.source_kind='owner_upload'
        and m.message_id='myload:dispatch:'||d.id::text and m.evidence=v_proof for share of d,m;
    if not found then
      raise exception 'This broker load already exists. Review the original and assignment.' using errcode='23505';
    end if;
  else
    insert into public.rr_lease_mail_events(carrier_user_id,load_id,document_id,message_id,source_kind,
      sender_email,sha256,verified_for_billing,evidence)
      values(v_owner,v_trip.id,v_doc,'myload:dispatch:'||v_doc::text,'owner_upload',null,p_sha256,false,v_proof);
  end if;
  return jsonb_build_object('loadId',v_trip.id,'documentId',v_doc,'operatorId',v_trip.operator_id,
    'loadNumber',v_trip.load_number,'sha256',p_sha256,'status',v_trip.status,'replay',v_replay);
end $dispatch$;

create function public.rr_company_assign_ratecon(
  p_operator_id uuid,p_broker text,p_load_number text,p_fields jsonb,
  p_file_name text,p_sha256 text,p_base64 text
) returns jsonb language sql security invoker set search_path='' as $api$
  select rr_dispatch_private.assign_ratecon(p_operator_id,p_broker,p_load_number,p_fields,p_file_name,p_sha256,p_base64);
$api$;

revoke all on function rr_dispatch_private.assign_ratecon(uuid,text,text,jsonb,text,text,text),
  public.rr_company_assign_ratecon(uuid,text,text,jsonb,text,text,text) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.assign_ratecon(uuid,text,text,jsonb,text,text,text),
  public.rr_company_assign_ratecon(uuid,text,text,jsonb,text,text,text) to authenticated;

-- Extend only the document-bound upload identifier. The carrier owner's
-- independent rate decision and all existing billing checks remain in force.
do $source$
declare
  target constant regprocedure:='public.rr_company_confirm_rate(uuid,uuid,text,bigint,integer)'::regprocedure;
  old_source constant text:=$old$m.message_id='myload:invoice:'||d.id::text$old$;
  new_source constant text:=$new$(m.message_id='myload:invoice:'||d.id::text or m.message_id='myload:dispatch:'||d.id::text)$new$;
  definition text:=pg_get_functiondef(target);
begin
  if (select md5(prosrc) from pg_proc where oid=target) is distinct from 'fa6c4ed2d3d0a0d464e3d2481ba0e107'
     or strpos(definition,old_source)=0 then
    raise exception 'Review the current invoice approval checks before adding a dispatch source.';
  end if;
  execute replace(definition,old_source,new_source);
end $source$;
notify pgrst,'reload schema';
commit;
