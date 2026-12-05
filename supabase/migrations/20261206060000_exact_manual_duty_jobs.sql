begin;

-- This inbox transports a single, witnessed manual correction to the installation
-- holding the logbook. The logbook itself is written by its normal device writer.
create table road_ready_private.exact_manual_duty_jobs (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid not null,
  generation bigint not null,
  session_id uuid not null,
  manifest jsonb not null,
  manifest_hash bytea not null,
  instruction text not null check (length(trim(instruction)) between 5 and 1800),
  status text not null default 'pending' check (status in ('pending','applied','conflict')),
  receipt jsonb,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  unique (owner_id,device_id,generation,manifest_hash),
  check ((status='pending' and receipt is null and completed_at is null) or
         (status<>'pending' and receipt is not null and completed_at is not null))
);
alter table road_ready_private.exact_manual_duty_jobs enable row level security;
revoke all on road_ready_private.exact_manual_duty_jobs from public,anon,authenticated,service_role;

-- This function is available only to the database operator recording the
-- specific owner instruction. The client independently checks the phone copy.
create function road_ready_private.queue_exact_manual_duty_v1(
  p_owner uuid, p_device uuid, p_generation bigint, p_manifest jsonb, p_instruction text
) returns uuid language plpgsql security invoker set search_path='' as $$
declare
  holder road_ready_private.active_devices;
  job_id uuid;
  digest bytea;
  day_key text:=p_manifest->>'day';
  op text:=p_manifest->>'kind';
  prior_row jsonb:=p_manifest->'before';
  next_row jsonb:=p_manifest->'after';
  starts int;
  ends int;
  header public.road_ready_records;
  saved jsonb;
  entry record;
  signatures jsonb:=p_manifest->'signatures';
  expected_days text[];
  target jsonb;
  refs jsonb;
  day_rows jsonb:='[]';
  prior jsonb;
  following jsonb;
begin
  select * into holder from road_ready_private.active_devices
    where user_id=p_owner and device_id=p_device and generation=p_generation
      and session_id is not null and not receive_pending for share;
  if not found or not exists(select 1 from auth.sessions where user_id=p_owner and id=holder.session_id)
    or not exists(select 1 from public.rr_lease_operators where carrier_user_id=p_owner and workspace_kind='carrier')
    then raise exception 'Current carrier installation required' using errcode='42501'; end if;
  if p_manifest is null or jsonb_typeof(p_manifest)<>'object' or pg_column_size(p_manifest)>16000
    or not (p_manifest ?& array['version','driverId','kind','day','startMin','endMin','status','before','after','targetId','city','state','signatures','reason'])
    or (p_manifest-array['version','driverId','kind','day','startMin','endMin','status','before','after','targetId','city','state','signatures','reason'])<>'{}'
    or p_manifest->'version' is distinct from '2'::jsonb or p_manifest->>'driverId' is distinct from 'driver_primary'
    or coalesce(op,'') not in ('missing_state','confirmed_gap') or coalesce(day_key,'') !~ '^\d{4}-\d{2}-\d{2}$'
    or jsonb_typeof(signatures) is distinct from 'object' or jsonb_typeof(prior_row) is distinct from 'object'
    or jsonb_typeof(next_row) is null or jsonb_typeof(next_row) not in ('object','null')
    or jsonb_typeof(p_manifest->'reason') is distinct from 'string' or length(trim(coalesce(p_manifest->>'reason',''))) not between 5 and 600
    or length(trim(coalesce(p_instruction,''))) not between 5 and 1800
    or coalesce(p_manifest->>'status','') not in ('ON','D','OFF','SB')
    or jsonb_typeof(p_manifest->'startMin') is distinct from 'number' or jsonb_typeof(p_manifest->'endMin') is distinct from 'number'
    or coalesce(p_manifest->>'startMin','') !~ '^\d{1,4}$' or coalesce(p_manifest->>'endMin','') !~ '^\d{1,4}$'
    then raise exception 'Invalid authorized correction'; end if;
  starts:=(p_manifest->>'startMin')::int; ends:=(p_manifest->>'endMin')::int;
  if starts<0 or ends<=starts or ends>1440 then raise exception 'Invalid event minutes'; end if;
  digest:=sha256(convert_to(p_manifest::text,'UTF8'));
  select id into job_id from road_ready_private.exact_manual_duty_jobs
    where owner_id=p_owner and device_id=p_device and generation=p_generation and session_id=holder.session_id and manifest_hash=digest;
  if found then return job_id; end if;
  select array_agg(distinct d) into expected_days from unnest(array[day_key,prior_row->>'day',next_row->>'day']) d where d is not null;
  if not (signatures ?& expected_days) or (select count(*) from jsonb_object_keys(signatures))<>cardinality(expected_days)
    then raise exception 'Missing exact signature preconditions'; end if;
  for entry in select key,value from jsonb_each(signatures) loop
    if entry.key !~ '^\d{4}-\d{2}-\d{2}$' or abs(entry.key::date-day_key::date)>1 then raise exception 'Invalid neighboring day'; end if;
    select * into strict header from public.road_ready_records where user_id=p_owner and device_id=p_device
      and driver_id='driver_primary' and day=entry.key and kind='logbook_days' and origin='device' and not deleted;
    if header.last_seen_run is null or to_jsonb(header.data#>>'{signature,certifiedFingerprint}') is distinct from nullif(entry.value,'null'::jsonb)
      or (entry.value<>'null' and (header.data#>'{signature,signed}' is distinct from 'true'::jsonb or entry.value#>>'{}' !~ '^rods-110[.]1[.]0-[0-9a-f]{8}$'))
      or (entry.value='null' and ((header.data->'signature'->>'signed')='true' or (header.data->'signature') ? 'certifiedContent'))
      then raise exception 'Signed evidence or device inventory changed'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('day',r.day,'event',r.data)),'[]'::jsonb) into saved
      from public.road_ready_records r where r.user_id=p_owner and r.device_id=p_device and r.driver_id='driver_primary'
        and r.day=entry.key and r.kind='duty_events' and r.origin='device' and not r.deleted and r.last_seen_run=header.last_seen_run;
    if (header.data->>'events')::int is distinct from jsonb_array_length(saved) then raise exception 'Incomplete current duty inventory'; end if;
    day_rows:=day_rows || saved;
  end loop;
  refs:=jsonb_build_array(prior_row);
  if next_row<>'null' then refs:=refs || jsonb_build_array(next_row); end if;
  for entry in select value ref from jsonb_array_elements(refs) loop
    if not (entry.ref ?& array['day','id','status','startMin','endMin'])
      or (entry.ref-array['day','id','status','startMin','endMin'])<>'{}'
      or length(coalesce(entry.ref->>'id','')) not between 1 and 700
      or not exists(select 1 from jsonb_array_elements(day_rows) r where r->'day'=entry.ref->'day'
        and r->'event' @> (entry.ref-'day')) then raise exception 'Exact anchor changed'; end if;
  end loop;
  select r into prior from jsonb_array_elements(day_rows) r where r->>'day'<day_key
    or (r->>'day'=day_key and (r#>>'{event,endMin}')::int<=starts)
    order by r->>'day' desc,(r#>>'{event,endMin}')::int desc limit 1;
  select r into following from jsonb_array_elements(day_rows) r where r->>'day'>day_key
    or (r->>'day'=day_key and (r#>>'{event,startMin}')::int>=ends)
    order by r->>'day',(r#>>'{event,startMin}')::int limit 1;
  if prior->'day' is distinct from prior_row->'day' or prior#>'{event,id}' is distinct from prior_row->'id'
    or following#>>'{event,id}' is distinct from next_row->>'id' or following->>'day' is distinct from next_row->>'day'
    then raise exception 'Adjacent duty entries changed'; end if;
  if op='missing_state' then
    select r->'event' into strict target from jsonb_array_elements(day_rows) r where r->>'day'=day_key
      and r#>>'{event,id}'=p_manifest->>'targetId';
    if target->'startMin' is distinct from p_manifest->'startMin' or target->'endMin' is distinct from p_manifest->'endMin'
      or target->'status' is distinct from p_manifest->'status' or trim(coalesce(target->>'state',''))<>''
      or coalesce(p_manifest->>'state','') !~ '^[A-Z]{2}$' or length(trim(coalesce(p_manifest->>'city',''))) not between 1 and 180
      or target->'city' is distinct from p_manifest->'city' or prior#>'{event,city}' is distinct from p_manifest->'city'
      or following#>'{event,city}' is distinct from p_manifest->'city' or prior#>'{event,state}' is distinct from p_manifest->'state'
      or following#>'{event,state}' is distinct from p_manifest->'state' then raise exception 'No matching location evidence'; end if;
  else
    if p_manifest->>'city' is distinct from '' or p_manifest->>'state' is distinct from '' or p_manifest->'targetId' is distinct from 'null'::jsonb
      or p_manifest->>'status' not in ('OFF','SB','ON') or prior_row->'status' is distinct from p_manifest->'status'
      or (case when prior_row->>'day'=day_key then (prior_row->>'endMin')::int<>starts
           else (prior_row->>'day')::date<>day_key::date-1 or starts<>0 end)
      or (next_row<>'null' and (case when next_row->>'day'=day_key then (next_row->>'startMin')::int<>ends
            else (next_row->>'day')::date<>day_key::date+1 or ends<>1440 end))
      or exists(select 1 from jsonb_array_elements(day_rows) r where r->>'day'=day_key
          and (r#>>'{event,startMin}')::int<ends and (r#>>'{event,endMin}')::int>starts)
      then raise exception 'Requested gap has changed'; end if;
    if next_row='null' and abs(current_date-day_key::date)>1 then raise exception 'An open tail requires the current terminal day'; end if;
  end if;
  insert into road_ready_private.exact_manual_duty_jobs(owner_id,device_id,generation,session_id,manifest,manifest_hash,instruction)
    values(p_owner,p_device,p_generation,holder.session_id,p_manifest,digest,p_instruction)
    on conflict(owner_id,device_id,generation,manifest_hash) do nothing returning id into job_id;
  if job_id is null then select id into strict job_id from road_ready_private.exact_manual_duty_jobs
    where owner_id=p_owner and device_id=p_device and generation=p_generation and session_id=holder.session_id and manifest_hash=digest; end if;
  return job_id;
end;
$$;
revoke all on function road_ready_private.queue_exact_manual_duty_v1(uuid,uuid,bigint,jsonb,text) from public,anon,authenticated,service_role;
create function public.rr_pending_exact_manual_duty_v1(p_device uuid,p_generation bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=road_ready_private.duty_repair_owner(p_device,p_generation);
  packet jsonb;
begin
  select jsonb_build_object('id',j.id,'manifest',j.manifest,'createdAt',j.created_at) into packet
    from road_ready_private.exact_manual_duty_jobs j
    where j.owner_id=actor and j.device_id=p_device and j.generation=p_generation and j.session_id=(auth.jwt()->>'session_id')::uuid
      and j.status='pending' order by j.created_at,j.id limit 1;
  return packet;
end;
$$;

create function public.rr_ack_exact_manual_duty_v1(p_device uuid,p_generation bigint,p_job uuid,p_status text,p_receipt jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=road_ready_private.duty_repair_owner(p_device,p_generation);
  job road_ready_private.exact_manual_duty_jobs;
begin
  select * into strict job from road_ready_private.exact_manual_duty_jobs j where j.id=p_job and j.owner_id=actor
    and j.device_id=p_device and j.generation=p_generation and j.session_id=(auth.jwt()->>'session_id')::uuid for update;
  if p_status is null or p_status not in ('applied','conflict') or jsonb_typeof(p_receipt) is distinct from 'object'
     or pg_column_size(p_receipt)>1048576 then raise exception 'Invalid duty repair receipt'; end if;
  if p_status='applied' then
    if p_receipt->'candidateIds' is distinct from jsonb_build_array(job.id::text)
      or p_receipt->'days' is distinct from jsonb_build_array(job.manifest->>'day')
      or nullif(p_receipt->>'committedAt','') is null then
      raise exception 'Receipt does not match the authorized correction';
    end if;
  elsif length(trim(coalesce(p_receipt->>'reason',''))) not between 1 and 1200 then
    raise exception 'Missing conflict reason';
  end if;
  if job.status='pending' then
    update road_ready_private.exact_manual_duty_jobs set status=p_status,receipt=p_receipt,completed_at=now() where id=job.id;
  elsif job.status<>p_status or job.receipt is distinct from p_receipt then
    raise exception 'A completed repair receipt cannot be replaced';
  end if;
  return jsonb_build_object('id',p_job,'status',p_status);
end;
$$;
revoke all on function public.rr_pending_exact_manual_duty_v1(uuid,bigint),public.rr_ack_exact_manual_duty_v1(uuid,bigint,uuid,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_pending_exact_manual_duty_v1(uuid,bigint),public.rr_ack_exact_manual_duty_v1(uuid,bigint,uuid,text,jsonb)
  to authenticated;
notify pgrst,'reload schema';
commit;
