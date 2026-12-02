begin;
set local lock_timeout = '4s';

-- Older records and untimed clients use the server's original arrival receipt.
alter table rr_lease_private.driver_stop_arrivals add column reported_at timestamptz;
comment on column rr_lease_private.driver_stop_arrivals.arrived_at is 'Server receipt time of the first committed arrival.';
comment on column rr_lease_private.driver_stop_arrivals.reported_at is 'Original device timestamp submitted on the first driver tap.';

-- Keep route changes separate from rate, settlement and other office edits.
-- Nullable additive columns leave every active load and membership untouched.
alter table public.rr_lease_loads add column arrival_route_changed_at timestamptz;
alter table public.rr_lease_operators add column arrival_driver_changed_at timestamptz;

create function rr_lease_private.stamp_arrival_route() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' then
    new.arrival_route_changed_at:=clock_timestamp();
  elsif row(new.operator_id,new.load_type,new.status,new.steps,new.pickup_address,new.pickup_number,new.pickup_at,new.pickup_timezone,
            new.delivery_address,new.delivery_number,new.delivery_at,new.delivery_timezone)
        is distinct from
        row(old.operator_id,old.load_type,old.status,old.steps,old.pickup_address,old.pickup_number,old.pickup_at,old.pickup_timezone,
            old.delivery_address,old.delivery_number,old.delivery_at,old.delivery_timezone) then
    new.arrival_route_changed_at:=clock_timestamp();
  else
    new.arrival_route_changed_at:=coalesce(old.arrival_route_changed_at,old.updated_at);
  end if;
  return new;
end $$;
create trigger rr_arrival_route_epoch before insert or update on public.rr_lease_loads
  for each row execute function rr_lease_private.stamp_arrival_route();

-- The assigned operator on a freight load is immutable, while the driver's
-- login for that operator can change. A report predating reassignment needs review.
create function rr_lease_private.stamp_arrival_driver() returns trigger
language plpgsql set search_path='' as $$
begin
  if row(new.driver_user_id,new.carrier_user_id,new.workspace_kind)
    is distinct from row(old.driver_user_id,old.carrier_user_id,old.workspace_kind) then
    new.arrival_driver_changed_at:=clock_timestamp();
  else
    new.arrival_driver_changed_at:=old.arrival_driver_changed_at;
  end if;
  return new;
end $$;
create trigger rr_arrival_driver_epoch before update of driver_user_id,carrier_user_id,workspace_kind,arrival_driver_changed_at
  on public.rr_lease_operators for each row execute function rr_lease_private.stamp_arrival_driver();

create or replace function rr_lease_private.add_arrival_state(p_load_id uuid, p_route jsonb)
returns jsonb language sql stable set search_path='' as $$
  with eligible as (
    select not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
      and exists(select from rr_lease_private.pod_office_mail_transport t where t.carrier_user_id=o.carrier_user_id) as enabled,
      l.steps
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id where l.id=p_load_id
  ), stops as (
    select stop,ord, count(*) over(partition by stop->>'kind') as kind_count
    from jsonb_array_elements(p_route) with ordinality as s(stop,ord)
  ), arrivals as (
    select a.*, not exists(select from stops where stop->>'key'=a.stop_key) as missing
    from rr_lease_private.driver_stop_arrivals a where a.load_id=p_load_id
  )
  select coalesce(jsonb_agg(s.stop||jsonb_build_object(
    'arrivalEnabled', (select enabled from eligible),
    'arrivalTimeEnabled',true,
    'arrivedAt',least(a.reported_at,a.arrived_at),
    'receivedAt',a.arrived_at,
    'officeNotice',case when a.id is null then null when a.status='accepted' then 'submitted'
                        when a.status='review' then 'review' else 'queued' end,
    'arrivalNeedsReview',a.id is null and exists(select from arrivals x where x.missing and x.kind=s.stop->>'kind'
      and not ((s.stop->>'key')=any(x.kind_keys)))
  ) order by s.ord),'[]'::jsonb)
  from stops s left join lateral (
    select x.* from arrivals x where x.stop_key=s.stop->>'key' or (
      x.missing and x.kind=s.stop->>'kind' and x.sole_legacy and s.kind_count=1
      and (select count(*) from arrivals y where y.kind=x.kind)=1
      and not exists(select from eligible e cross join lateral jsonb_array_elements(e.steps) step
        where nullif(step->>'id','') is not null and md5(x.kind||':'||lower(step->>'id'))=split_part(s.stop->>'key','-',1)))
    order by (x.stop_key=s.stop->>'key') desc limit 1
  ) a on true
$$;

create function rr_lease_private.record_stop_arrival(p_load_id uuid,p_stop_key text,p_reported_at timestamptz)
returns jsonb language plpgsql set search_path='' as $$
declare
  l public.rr_lease_loads; o public.rr_lease_operators;
  route jsonb; stop jsonb; received timestamptz; reported timestamptz; sole boolean; keys text[];
begin
  select a.* into l from public.rr_lease_loads a join public.rr_lease_operators owner on owner.id=a.operator_id
    where a.id=p_load_id and a.load_type='FREIGHT' and (
      (owner.workspace_kind='leased' and owner.driver_user_id=auth.uid()) or
      (owner.workspace_kind='carrier' and owner.carrier_user_id=auth.uid()))
    for no key update of a for share of owner;
  if not found then raise exception 'Assigned load unavailable' using errcode='42501'; end if;
  select * into strict o from public.rr_lease_operators where id=l.operator_id;
  route:=public.rr_lease_driver_route(l.id);
  select value into stop from jsonb_array_elements(route) where value->>'key'=p_stop_key;
  if stop is null then raise exception 'Route changed. Refresh the load.' using errcode='22023'; end if;
  if not (stop->>'arrivalEnabled')::boolean then raise exception 'Office arrival notices are unavailable for this load'; end if;
  if stop->>'arrivedAt' is not null then
    return jsonb_build_object('arrivedAt',stop->'arrivedAt','receivedAt',stop->'receivedAt','officeNotice',stop->'officeNotice');
  end if;
  if (stop->>'arrivalNeedsReview')::boolean then raise exception 'Route changed after arrival. Check with dispatch.'; end if;
  if l.status not in ('assigned','picked_up') or stop->>'doneAt' is not null or jsonb_array_length(stop->'pods')>0
    then raise exception 'This stop is no longer active'; end if;
  received:=clock_timestamp();
  if p_reported_at is not null then
    if not isfinite(p_reported_at) or p_reported_at > received + interval '5 minutes' then
      raise exception 'Check the device clock and the recorded arrival time with dispatch.' using errcode='22023';
    end if;
    -- A stable stop ID may survive an address correction. A queued report from
    -- the older load version must not claim arrival at the corrected location.
    if p_reported_at < greatest(coalesce(l.arrival_route_changed_at,l.updated_at),o.arrival_driver_changed_at) then
      raise exception 'Route or driver assignment changed after the arrival time. Check with dispatch.' using errcode='22023';
    end if;
    reported:=p_reported_at;
  end if;
  select count(*)=1,array_agg(value->>'key') into sole,keys from jsonb_array_elements(route) where value->>'kind'=stop->>'kind';
  -- Address-edit fallback is only for legacy address-based identities.
  if sole and exists(select from jsonb_array_elements(l.steps) step where nullif(step->>'id','') is not null
    and md5((stop->>'kind')||':'||lower(step->>'id'))=split_part(p_stop_key,'-',1)) then sole:=false; end if;
  insert into rr_lease_private.driver_stop_arrivals(load_id,carrier_user_id,stop_key,kind,sole_legacy,kind_keys,stop_snapshot,driver_name,actor,arrived_at,reported_at)
    values(l.id,o.carrier_user_id,p_stop_key,stop->>'kind',sole,keys,
      jsonb_build_object('place',stop->'place','address',stop->'address','number',stop->'number','zone',stop->'zone'),
      o.driver_name,auth.uid(),received,reported);
  return jsonb_build_object('arrivedAt',least(reported,received),'receivedAt',received,'officeNotice','queued');
end $$;

create or replace function public.rr_lease_driver_stop_arrive(p_load_id uuid,p_stop_key text)
returns jsonb language sql security definer set search_path='' as $$
  select rr_lease_private.record_stop_arrival(p_load_id,p_stop_key,null)-'receivedAt'
$$;

create function public.rr_lease_driver_stop_arrive_at(p_load_id uuid,p_stop_key text,p_reported_at timestamptz)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
  if p_reported_at is null then raise exception 'Arrival time is required' using errcode='22023'; end if;
  return rr_lease_private.record_stop_arrival(p_load_id,p_stop_key,p_reported_at);
end $$;

create or replace function public.rr_office_notice_claim() returns jsonb
language plpgsql security definer set search_path='' as $$
declare carrier uuid:=rr_lease_private.pod_office_mail_carrier(); job rr_lease_private.driver_stop_arrivals; pod jsonb;
begin
  if carrier is null then return null; end if;
  pod:=public.rr_office_pod_mail_claim();
  if pod is not null then return pod; end if;
  update rr_lease_private.driver_stop_arrivals set status='review',claim_id=null,lease_until=null,
    reason='Send result unknown. Check the notice reference in Hotmail.'
    where carrier_user_id=carrier and status='sending' and lease_until<=clock_timestamp();
  select * into job from rr_lease_private.driver_stop_arrivals
    where carrier_user_id=carrier and ((status in ('pending','retry') and available_at<=clock_timestamp())
      or (status='processing' and lease_until<=clock_timestamp()))
    order by available_at,arrived_at,id limit 1 for update skip locked;
  if not found then return null; end if;
  update rr_lease_private.driver_stop_arrivals set status='processing',claim_id=gen_random_uuid(),
    lease_until=clock_timestamp()+interval '3 minutes',attempts=attempts+1 where id=job.id returning * into job;
  return (select jsonb_build_object('notice_kind','arrival','arrival_id',job.id,'claim_id',job.claim_id,
    'carrier_user_id',carrier,'load_id',l.id,'load_number',l.load_number,'broker',l.broker_name,'driver',job.driver_name,
    'received_at',job.arrived_at,'reported_at',least(job.reported_at,job.arrived_at),'stop_kind',job.kind,'stop',job.stop_snapshot) from public.rr_lease_loads l where l.id=job.load_id);
end $$;

revoke all on function rr_lease_private.stamp_arrival_driver(),rr_lease_private.stamp_arrival_route(),
  rr_lease_private.record_stop_arrival(uuid,text,timestamptz),
  public.rr_lease_driver_stop_arrive_at(uuid,text,timestamptz) from public,anon,authenticated,service_role;
grant execute on function public.rr_lease_driver_stop_arrive_at(uuid,text,timestamptz) to authenticated;
commit;
