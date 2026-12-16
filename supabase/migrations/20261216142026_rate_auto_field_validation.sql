-- Avoid shadowing the attachment parameter with the JSON record alias.
create or replace function rr_dispatch_private.file_auto_rate(
  f rr_dispatch_private.rate_mail_files, m rr_dispatch_private.rate_mail_messages,
  p_operator_id uuid, p_result jsonb, p_base64 text
) returns uuid language plpgsql set search_path='' as $$
declare
  v_owner uuid:=f.owner_id;
  v_trip public.rr_lease_loads;
  v_broker text:=btrim(p_result->>'broker');
  v_number text:=btrim(p_result->>'loadNumber');
  p_fields jsonb:=p_result->'fields';
  v_rules jsonb:=coalesce(p_fields->'broker_rules','{}'::jsonb);
  p_file_name text:=f.name; p_sha256 text:=f.sha256;
  v_raw bytea; v_tail bytea; v_size integer; v_part integer;
  v_doc uuid; v_pickup timestamptz; v_delivery timestamptz;
begin
  -- Never accept a load ID, operator or an email action from the extraction.
  if not exists(select 1 from public.rr_lease_operators o join auth.users u on
      u.id=case when o.workspace_kind='carrier' then v_owner else o.driver_user_id end
    where o.id=p_operator_id and o.carrier_user_id=v_owner and o.company_archived_at is null
      and o.workspace_kind in ('carrier','leased') and u.email_confirmed_at is not null
      and not coalesce(u.is_anonymous,false) and u.deleted_at is null and coalesce(u.banned_until<=clock_timestamp(),true)
      for share of o) then raise exception 'Active driver required'; end if;
  if f.owner_id is distinct from m.owner_id or f.message_id is distinct from m.message_id
    or f.filed_document_id is not null or p_result->>'sha256' is distinct from f.sha256
    or coalesce(v_number,'')!~'^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$' or v_broker ilike '%amazon%'
    or octet_length(p_base64)>5592408 or octet_length(p_result::text)>65536
    or p_fields#>>'{steps,0,kind}' is distinct from 'pickup'
    or not exists(select 1 from jsonb_array_elements(p_fields->'steps') s where s->>'kind'='delivery')
    or exists(select 1 from jsonb_array_elements(p_fields->'steps') s
      where s - array['kind','title','place','address','reference','schedule','at','zone','detail','brokerEmail','brokerPhone']<>'{}'::jsonb
        or (s?'brokerEmail' and ((s->>'brokerEmail') is distinct from (p_result->>'brokerEmail') or s->>'title'<>'Broker contact')))
    then raise exception 'Invalid email assignment'; end if;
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
  if exists(select from jsonb_each(p_fields) attr where attr.key in
       ('pickup_number','delivery_number','reefer_instructions','pickup_at','delivery_at','pickup_timezone','delivery_timezone')
       and (jsonb_typeof(attr.value) not in ('null','string')
         or length(attr.value#>>'{}')>case when attr.key='reefer_instructions' then 2000 else 200 end))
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


  perform pg_advisory_xact_lock(hashtextextended(v_owner::text||':'||lower(v_broker)||':'||lower(v_number),0));
  perform pg_advisory_xact_lock(hashtextextended(v_owner::text||':'||p_sha256,0));
  if exists(select 1 from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
       left join public.rr_lease_documents d on d.load_id=l.id where o.carrier_user_id=v_owner
        and (lower(btrim(l.load_number))=lower(v_number) or d.sha256=p_sha256))
    or exists(select 1 from public.rr_lease_mail_events e where e.carrier_user_id=v_owner and e.sha256=p_sha256)
    or exists(select 1 from rr_lease_private.step2c_mail_sources src
        join rr_lease_private.step2c_archives a on a.id=src.archive_id and a.carrier_user_id=src.carrier_user_id
        join rr_lease_private.intake_review r on r.carrier_user_id=src.carrier_user_id and r.source_ref=src.source_ref and r.attachment_ref=src.attachment_ref
        where src.carrier_user_id=v_owner and a.sha256=p_sha256 and r.resolved_at is null)
    then raise exception 'Review existing freight' using errcode='23505'; end if;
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
    -- Reuse the application's assignment, pay split and notification triggers.
    update public.rr_lease_loads set gross_cents=(p_fields->>'gross_cents')::bigint,
      pickup_address=btrim(p_fields->>'pickup_address'),delivery_address=btrim(p_fields->>'delivery_address'),
      pickup_number=p_fields->>'pickup_number',delivery_number=p_fields->>'delivery_number',
      pickup_at=v_pickup,delivery_at=v_delivery,pickup_timezone=p_fields->>'pickup_timezone',
      delivery_timezone=p_fields->>'delivery_timezone',reefer_instructions=p_fields->>'reefer_instructions',
      steps=p_fields->'steps',broker_rules=v_rules,status='assigned',updated_at=clock_timestamp()
      where id=v_trip.id and operator_id=p_operator_id and status='staging' returning * into strict v_trip;

  insert into public.rr_lease_mail_events(carrier_user_id,load_id,document_id,message_id,source_kind,
     sender_email,sha256,verified_for_billing,evidence)
   values(v_owner,v_trip.id,v_doc,m.message_id,'email',m.sender,p_sha256,false,
    'Automatic rate confirmation import from connected mailbox. Verified PDF and unique full driver name. Source '||f.id::text);
  return v_doc;
end $$;
revoke all on function rr_dispatch_private.file_auto_rate(rr_dispatch_private.rate_mail_files,rr_dispatch_private.rate_mail_messages,uuid,jsonb,text)
  from public,anon,authenticated,service_role;


