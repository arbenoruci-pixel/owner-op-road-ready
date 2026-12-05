begin;

-- This inbox transports an enumerated owner instruction to the installation
-- holding the logbook. The logbook itself is written by its normal device writer.
create table road_ready_private.duty_repair_jobs (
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
alter table road_ready_private.duty_repair_jobs enable row level security;
revoke all on road_ready_private.duty_repair_jobs from public,anon,authenticated,service_role;

-- Operator-side only. No authenticated or service client can enqueue or edit a
-- manifest. Every requested gap must be empty in this install's retained signed
-- day. Its previous and following recorded events must match signed intervals.
create function road_ready_private.queue_duty_repair_v1(
  p_owner uuid, p_device uuid, p_generation bigint, p_manifest jsonb, p_instruction text
) returns uuid language plpgsql security invoker set search_path='' as $$
declare
  holder road_ready_private.active_devices;
  requested jsonb;
  candidate jsonb;
  signed_day record;
  sig jsonb;
  archived jsonb := '{}'::jsonb;
  day_ref text;
  anchor_ref text;
  next_ref text;
  beginning integer;
  ending integer;
  digest bytea;
  existing_id uuid;
begin
  select * into holder from road_ready_private.active_devices
    where user_id=p_owner and device_id=p_device and generation=p_generation
      and session_id is not null and not receive_pending for share;
  if not found or not exists(select 1 from auth.sessions where user_id=p_owner and id=holder.session_id)
    or not exists(select 1 from public.rr_lease_operators where carrier_user_id=p_owner and workspace_kind='carrier')
    then raise exception 'A current carrier logbook device is required' using errcode='42501'; end if;
  if jsonb_typeof(p_manifest) is distinct from 'object' or p_manifest->'version' is distinct from '1'::jsonb
    or p_manifest->>'driverId' is distinct from 'driver_primary' or pg_column_size(p_manifest)>1048576
    or (p_manifest - array['version','driverId','candidates','signatures'])<>'{}'::jsonb
    or jsonb_typeof(p_manifest->'candidates') is distinct from 'array'
    or jsonb_typeof(p_manifest->'signatures') is distinct from 'object'
    then raise exception 'Invalid duty repair manifest'; end if;
  requested:=p_manifest->'candidates';
  if jsonb_array_length(requested) not between 1 and 4000 then raise exception 'Expected specified duty intervals'; end if;
  digest:=sha256(convert_to(p_manifest::text,'UTF8'));
  select id into existing_id from road_ready_private.duty_repair_jobs
    where owner_id=p_owner and device_id=p_device and generation=p_generation and manifest_hash=digest;
  if found then return existing_id; end if;

  for signed_day in select * from jsonb_each_text(p_manifest->'signatures') loop
    if signed_day.key !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      or not exists(select 1 from jsonb_array_elements(requested) c where signed_day.key in (c->>'day',c->>'anchorDay',c->>'nextDay'))
      then raise exception 'Invalid signature date'; end if;
    select r.data into strict sig from public.road_ready_records r
      where r.user_id=p_owner and r.device_id=p_device and r.day=signed_day.key and r.driver_id='driver_primary'
        and not r.deleted and r.origin='device' and r.kind='signatures';
    if sig->'signed' is distinct from 'true'::jsonb
      or sig->>'certifiedFingerprint' is distinct from signed_day.value
      or signed_day.value !~ '^rods-110[.]1[.]0-[a-f0-9]{8}$'
      or sig#>>'{certifiedContent,day}' is distinct from signed_day.key
      or jsonb_typeof(sig#>'{certifiedContent,events}') is distinct from 'array'
      or nullif(sig#>>'{certifiedContent,homeTimezone}','') is null
      or signed_day.key::date >= (now() at time zone (sig#>>'{certifiedContent,homeTimezone}'))::date
      then raise exception 'A historical signed source changed or is missing for %',signed_day.key; end if;
    archived:=jsonb_set(archived,array[signed_day.key],sig#>'{certifiedContent,events}');
  end loop;

  for candidate in select value from jsonb_array_elements(requested) loop
    if jsonb_typeof(candidate) is distinct from 'object'
      or not (candidate ?& array['id','day','startMin','endMin','status','anchorDay','anchorId','nextDay','nextId'])
      or (candidate - array['id','day','startMin','endMin','status','anchorDay','anchorId','nextDay','nextId'])<>'{}'::jsonb
      or jsonb_typeof(candidate->'startMin') is distinct from 'number' or jsonb_typeof(candidate->'endMin') is distinct from 'number'
      or coalesce(candidate->>'startMin','') !~ '^[0-9]{1,4}$' or coalesce(candidate->>'endMin','') !~ '^[0-9]{1,4}$'
      or coalesce(candidate->>'status','') not in ('SB','OFF','ON','D')
      or length(coalesce(candidate->>'anchorId','')) not between 1 and 700 or length(coalesce(candidate->>'nextId','')) not between 1 and 700
      then raise exception 'Invalid exact interval'; end if;
    day_ref:=candidate->>'day'; anchor_ref:=candidate->>'anchorDay'; next_ref:=candidate->>'nextDay';
    beginning:=(candidate->>'startMin')::integer; ending:=(candidate->>'endMin')::integer;
    if not (archived ?& array[day_ref,anchor_ref,next_ref]) or day_ref is null or anchor_ref is null or next_ref is null
      or anchor_ref>day_ref or next_ref<day_ref or beginning>=ending or ending>1440
      or candidate->>'id' is distinct from concat_ws('|','driver_primary',day_ref,beginning,ending,candidate->>'anchorId',candidate->>'nextId')
      or exists(select 1 from jsonb_array_elements(archived->day_ref) r
          where (r->>'startMin')::integer<ending and (r->>'endMin')::integer>beginning)
      then raise exception 'Requested interval overlaps signed time or lacks its source'; end if;

    -- Cross-check live event IDs against the frozen signed duty intervals.
    -- Superseded index rows can still exist, so an ID alone is insufficient.
    if exists (
      select 1 from (values (anchor_ref,candidate->>'anchorId',true),(next_ref,candidate->>'nextId',false)) b(day,id,preceding)
      where not exists (
        select 1 from public.road_ready_records r
        join lateral jsonb_array_elements(archived->b.day) s on s->>'status'=r.data->>'status'
          and s->'startMin'=r.data->'startMin' and s->'endMin'=r.data->'endMin'
        where r.user_id=p_owner and r.device_id=p_device and r.driver_id='driver_primary' and r.day=b.day
          and r.origin='device' and not r.deleted and r.kind='duty_events' and r.data->>'id'=b.id
          and (not b.preceding or r.data->>'status'=candidate->>'status')
          and (b.day<>day_ref or case when b.preceding then (s->>'endMin')::integer<=beginning
                                                     else (s->>'startMin')::integer>=ending end)
      )
    ) then raise exception 'A signed interval anchor changed or is missing'; end if;
  end loop;
  if (select count(distinct c->>'id') from jsonb_array_elements(requested) c) <> jsonb_array_length(requested)
    or exists (select 1 from (
      select (c->>'startMin')::integer as starts, max((c->>'endMin')::integer) over
        (partition by c->>'day' order by (c->>'startMin')::integer,(c->>'endMin')::integer rows between unbounded preceding and 1 preceding) as prior_end
      from jsonb_array_elements(requested) c) spans where starts<prior_end)
    then raise exception 'Duplicate or overlapping repair candidates'; end if;
  insert into road_ready_private.duty_repair_jobs(owner_id,device_id,generation,session_id,manifest,manifest_hash,instruction)
    values(p_owner,p_device,p_generation,holder.session_id,p_manifest,digest,p_instruction)
    on conflict(owner_id,device_id,generation,manifest_hash) do nothing returning id into existing_id;
  if existing_id is null then
    select id into strict existing_id from road_ready_private.duty_repair_jobs
      where owner_id=p_owner and device_id=p_device and generation=p_generation and manifest_hash=digest;
  end if;
  return existing_id;
end;
$$;
revoke all on function road_ready_private.queue_duty_repair_v1(uuid,uuid,bigint,jsonb,text) from public,anon,authenticated,service_role;

-- This check can only observe an existing lease. It cannot claim a device,
-- transfer the account, clear receive_pending, or extend a revoked session.
create function road_ready_private.duty_repair_owner(p_device uuid,p_generation bigint)
returns uuid language plpgsql security invoker set search_path='' as $$
declare
  owner_id uuid := auth.uid();
  sid uuid := (auth.jwt()->>'session_id')::uuid;
begin
  if owner_id is null or sid is null or not coalesce((public.owner_op_access_v1()->>'approved')::boolean,false)
    or not exists(select 1 from auth.sessions where id=sid and user_id=owner_id)
    then raise exception 'Current driver session required' using errcode='42501'; end if;
  perform 1 from road_ready_private.active_devices a where a.user_id=owner_id and a.device_id=p_device
    and a.session_id=sid and a.generation=p_generation and not a.receive_pending for share;
  if not found then raise exception 'Current active logbook required' using errcode='42501'; end if;
  return owner_id;
end;
$$;
revoke all on function road_ready_private.duty_repair_owner(uuid,bigint) from public,anon,authenticated,service_role;

create function public.rr_pending_duty_repair_v1(p_device uuid,p_generation bigint)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=road_ready_private.duty_repair_owner(p_device,p_generation);
  packet jsonb;
begin
  select jsonb_build_object('id',j.id,'manifest',j.manifest,'createdAt',j.created_at) into packet
    from road_ready_private.duty_repair_jobs j
    where j.owner_id=actor and j.device_id=p_device and j.generation=p_generation and j.session_id=(auth.jwt()->>'session_id')::uuid
      and j.status='pending' order by j.created_at,j.id limit 1;
  return packet;
end;
$$;

create function public.rr_ack_duty_repair_v1(p_device uuid,p_generation bigint,p_job uuid,p_status text,p_receipt jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=road_ready_private.duty_repair_owner(p_device,p_generation);
  job road_ready_private.duty_repair_jobs;
  ids jsonb;
  sent jsonb;
begin
  select * into strict job from road_ready_private.duty_repair_jobs j where j.id=p_job and j.owner_id=actor
    and j.device_id=p_device and j.generation=p_generation and j.session_id=(auth.jwt()->>'session_id')::uuid for update;
  if p_status is null or p_status not in ('applied','conflict') or jsonb_typeof(p_receipt) is distinct from 'object'
     or pg_column_size(p_receipt)>1048576 then raise exception 'Invalid duty repair receipt'; end if;
  if p_status='applied' then
    if jsonb_typeof(p_receipt->'candidateIds') is distinct from 'array' then raise exception 'Missing applied candidate IDs'; end if;
    select jsonb_agg(c->>'id' order by c->>'id') into ids from jsonb_array_elements(job.manifest->'candidates') c;
    select jsonb_agg(c order by c) into sent from jsonb_array_elements_text(p_receipt->'candidateIds') c;
    if ids is distinct from sent then raise exception 'Receipt does not cover the exact requested candidate IDs'; end if;
  elsif length(trim(coalesce(p_receipt->>'reason',''))) not between 1 and 1200 then
    raise exception 'Missing conflict reason';
  end if;
  if job.status='pending' then
    update road_ready_private.duty_repair_jobs set status=p_status,receipt=p_receipt,completed_at=now() where id=job.id;
  elsif job.status<>p_status or job.receipt is distinct from p_receipt then
    raise exception 'A completed repair receipt cannot be replaced';
  end if;
  return jsonb_build_object('id',p_job,'status',p_status);
end;
$$;
revoke all on function public.rr_pending_duty_repair_v1(uuid,bigint),public.rr_ack_duty_repair_v1(uuid,bigint,uuid,text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_pending_duty_repair_v1(uuid,bigint),public.rr_ack_duty_repair_v1(uuid,bigint,uuid,text,jsonb)
  to authenticated;
notify pgrst,'reload schema';
commit;
