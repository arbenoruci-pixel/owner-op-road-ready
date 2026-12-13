-- Separate pickup evidence; no changes to terminal, logbook, documents or email actions.
begin;
set local lock_timeout='4s';
create schema rr_pickup_equipment_private;
revoke all on schema rr_pickup_equipment_private from public,anon,authenticated,service_role;
grant usage on schema rr_pickup_equipment_private to authenticated;
create table rr_pickup_equipment_private.readings(
  id uuid primary key default gen_random_uuid(),
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  stop_key text not null check(length(btrim(stop_key)) between 1 and 256),
  route_version text not null,
  driver_version text not null,
  equipment text not null check(equipment in ('reefer','dry_van')),
  temperature_f numeric,
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  constraint pickup_equipment_temperature check(
    (equipment='dry_van' and temperature_f is null) or
    (equipment='reefer' and temperature_f is not null and temperature_f between -100 and 160 and trunc(temperature_f,1)=temperature_f))
);
create index pickup_equipment_reading_scope on rr_pickup_equipment_private.readings(load_id,stop_key,route_version,driver_version,recorded_at desc,id desc);
alter table rr_pickup_equipment_private.readings enable row level security;
revoke all on rr_pickup_equipment_private.readings from public,anon,authenticated,service_role;

-- Reuse the existing route and assignment authorization; do not grant access
-- to the older private lease schema or bypass the confirmed arrival.
create function rr_pickup_equipment_private.scope(p_load_id uuid,p_stop_key text,p_write boolean)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare actor uuid:=auth.uid(); row_ record; stop_ jsonb; editable_ boolean;
begin
  if actor is null or nullif(btrim(p_stop_key),'') is null or length(p_stop_key)>256 then
    raise insufficient_privilege using message='Assigned pickup unavailable.';
  end if;
  if p_write then
    select l.status,o.carrier_user_id,o.driver_user_id,o.workspace_kind into row_
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and l.load_type='FREIGHT' and l.status in ('assigned','picked_up')
      and o.company_archived_at is null
      and (o.carrier_user_id=actor or (o.workspace_kind='leased' and o.driver_user_id=actor))
    for no key update of l for share of o;
  else
    select l.status,o.carrier_user_id,o.driver_user_id,o.workspace_kind into row_
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and l.load_type='FREIGHT' and l.status in ('assigned','picked_up','delivered','closed')
      and o.company_archived_at is null
      and (rr_lease_private.company_access(o.carrier_user_id,actor) or (o.workspace_kind='leased' and o.driver_user_id=actor));
  end if;
  if not found then raise insufficient_privilege using message='Assigned pickup unavailable.';end if;
  select value into stop_ from jsonb_array_elements(coalesce(public.rr_lease_driver_route(p_load_id),'[]'::jsonb))
    where value->>'key'=p_stop_key and value->>'kind'='pickup';
  if stop_ is null or stop_->>'workflowRouteVersion' is null or stop_->>'workflowDriverVersion' is null then
    raise exception 'Pickup changed. Refresh the assigned load.' using errcode='22023';
  end if;
  editable_:=row_.status in ('assigned','picked_up') and
    (row_.carrier_user_id=actor or (row_.workspace_kind='leased' and row_.driver_user_id=actor))
    and stop_->>'arrivedAt' is not null and coalesce(stop_->>'arrivalNeedsReview','false')<>'true' and stop_->>'doneAt' is null;
  return jsonb_build_object('editable',coalesce(editable_,false),'routeVersion',stop_->>'workflowRouteVersion','driverVersion',stop_->>'workflowDriverVersion');
end $fn$;

create function rr_pickup_equipment_private.latest(p_load_id uuid,p_stop_key text,p_scope jsonb)
returns jsonb language sql stable security definer set search_path='' as $fn$
  select jsonb_build_object('id',r.id,'equipment',r.equipment,'temperatureF',r.temperature_f,'recordedAt',r.recorded_at)
  from rr_pickup_equipment_private.readings r
  where r.load_id=p_load_id and r.stop_key=p_stop_key
    and r.route_version=p_scope->>'routeVersion' and r.driver_version=p_scope->>'driverVersion'
  order by r.recorded_at desc,r.id desc limit 1
$fn$;

create function rr_pickup_equipment_private.read_pickup(p_load_id uuid,p_stop_key text)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare scope_ jsonb;
begin
  scope_:=rr_pickup_equipment_private.scope(p_load_id,p_stop_key,false);
  return scope_||jsonb_build_object('record',rr_pickup_equipment_private.latest(p_load_id,p_stop_key,scope_));
end $fn$;

-- Append corrections, rather than overwriting the earlier reported reading.
-- A retry of an already-saved value is idempotent; stale edits cannot replace a newer value.
create function rr_pickup_equipment_private.save_pickup(p_load_id uuid,p_stop_key text,p_equipment text,p_temperature_f numeric,
  p_route_version text,p_driver_version text,p_previous_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare scope_ jsonb; latest_ jsonb; saved_ rr_pickup_equipment_private.readings;
begin
  if p_equipment is null or p_equipment not in ('reefer','dry_van') or
    (p_equipment='dry_van' and p_temperature_f is not null) or
    (p_equipment='reefer' and (p_temperature_f is null or not (p_temperature_f between -100 and 160) or trunc(p_temperature_f,1)<>p_temperature_f)) then
    raise exception 'Check equipment type and temperature in Fahrenheit.' using errcode='22023';
  end if;
  scope_:=rr_pickup_equipment_private.scope(p_load_id,p_stop_key,true);
  if not coalesce((scope_->>'editable')::boolean,false) or
    scope_->>'routeVersion' is distinct from p_route_version or scope_->>'driverVersion' is distinct from p_driver_version then
    raise exception 'Pickup changed or is already complete. Refresh before recording.' using errcode='22023';
  end if;
  latest_:=rr_pickup_equipment_private.latest(p_load_id,p_stop_key,scope_);
  if latest_ is not null and latest_->>'equipment'=p_equipment and (latest_->>'temperatureF')::numeric is not distinct from p_temperature_f then
    return scope_||jsonb_build_object('record',latest_);
  end if;
  if (latest_->>'id')::uuid is distinct from p_previous_id then
    raise exception 'A newer reading exists. Reload the saved details.' using errcode='22023';
  end if;
  insert into rr_pickup_equipment_private.readings(load_id,stop_key,route_version,driver_version,equipment,temperature_f,recorded_by)
    values(p_load_id,p_stop_key,p_route_version,p_driver_version,p_equipment,p_temperature_f,auth.uid()) returning * into saved_;
  return scope_||jsonb_build_object('record',jsonb_build_object('id',saved_.id,'equipment',saved_.equipment,'temperatureF',saved_.temperature_f,'recordedAt',saved_.recorded_at));
end $fn$;

create function public.rr_pickup_equipment_get(p_load_id uuid,p_stop_key text)
returns jsonb language sql security invoker set search_path='' as $fn$
  select rr_pickup_equipment_private.read_pickup(p_load_id,p_stop_key)
$fn$;
create function public.rr_pickup_equipment_save(p_load_id uuid,p_stop_key text,p_equipment text,p_temperature_f numeric,
  p_route_version text,p_driver_version text,p_previous_id uuid)
returns jsonb language sql security invoker set search_path='' as $fn$
  select rr_pickup_equipment_private.save_pickup(p_load_id,p_stop_key,p_equipment,p_temperature_f,p_route_version,p_driver_version,p_previous_id)
$fn$;
revoke all on all functions in schema rr_pickup_equipment_private from public,anon,authenticated,service_role;
revoke all on function public.rr_pickup_equipment_get(uuid,text),public.rr_pickup_equipment_save(uuid,text,text,numeric,text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function rr_pickup_equipment_private.read_pickup(uuid,text),rr_pickup_equipment_private.save_pickup(uuid,text,text,numeric,text,text,uuid),
  public.rr_pickup_equipment_get(uuid,text),public.rr_pickup_equipment_save(uuid,text,text,numeric,text,text,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
