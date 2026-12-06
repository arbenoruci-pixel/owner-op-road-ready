begin;
set local lock_timeout='4s';

-- Reopen only the paperwork part of a completed pickup. Physical timestamps
-- continue to stop the detention clock and feed trip history unchanged.
create table rr_lease_private.pickup_loading (
  load_id uuid not null,
  stop_key text not null,
  opened_by uuid not null,
  opened_at timestamptz not null default clock_timestamp(),
  closed_by uuid,
  closed_at timestamptz,
  primary key(load_id,stop_key),
  foreign key(load_id,stop_key) references rr_lease_private.driver_stop_completions(load_id,stop_key) on delete cascade,
  check ((closed_at is null)=(closed_by is null))
);
alter table rr_lease_private.pickup_loading enable row level security;
revoke all on rr_lease_private.pickup_loading from public,anon,authenticated,service_role;

-- Recheck on every read as well as on open. A later stop supersedes this
-- request even when its arrival was backdated or synced out of order.
create function rr_lease_private.pickup_loading_available(l public.rr_lease_loads,p_stop_key text)
returns boolean language sql stable set search_path='' as $$
  with stops as materialized (
    select item->>'key' as key,item->>'kind' as kind,ord
    from rr_lease_private.route_stops(l) with ordinality route(item,ord)
  ), events as (
    select stop_key,arrived_at as recorded_at from rr_lease_private.driver_stop_arrivals where load_id=l.id
    union all select stop_key,done_at from rr_lease_private.driver_stop_completions where load_id=l.id
    union all select stop_key,attached_at from rr_lease_private.driver_stop_pods where load_id=l.id
  )
  select exists(
    select from stops pickup
    join rr_lease_private.driver_stop_completions c on c.load_id=l.id and c.stop_key=pickup.key
    where l.load_type='FREIGHT' and l.status in ('assigned','picked_up') and l.final_pod_id is null
      and pickup.kind='pickup' and pickup.key=p_stop_key
      and not exists(
        select from events e left join stops other on other.key=e.stop_key
        where e.stop_key<>pickup.key and (other.ord is null or other.ord>pickup.ord or e.recorded_at>c.done_at)
      )
  )
$$;
revoke all on function rr_lease_private.pickup_loading_available(public.rr_lease_loads,text) from public,anon,authenticated,service_role;

create function public.rr_pickup_loading(p_load_id uuid,p_stop_key text,p_open boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid:=auth.uid();
  l public.rr_lease_loads;
begin
  if p_open is null or nullif(btrim(p_stop_key),'') is null then
    raise exception 'Choose a pickup and action.' using errcode='22023';
  end if;
  select src.* into l from public.rr_lease_loads src join public.rr_lease_operators op on op.id=src.operator_id
    where src.id=p_load_id and src.load_type='FREIGHT' and src.status in ('assigned','picked_up')
      and op.company_archived_at is null
      and (op.carrier_user_id=actor_id or (not p_open and op.workspace_kind='leased' and op.driver_user_id=actor_id))
    for no key update of src for share of op;
  if not found then raise insufficient_privilege using message='Assigned pickup unavailable.'; end if;
  if not rr_lease_private.pickup_loading_available(l,p_stop_key) then
    raise exception 'This pickup is no longer available. Refresh the load.' using errcode='22023';
  end if;
  if p_open then
    insert into rr_lease_private.pickup_loading as marker(load_id,stop_key,opened_by)
      values(l.id,p_stop_key,actor_id)
      on conflict(load_id,stop_key) do update set opened_by=excluded.opened_by,opened_at=excluded.opened_at,
        closed_by=null,closed_at=null
      where marker.closed_at is not null or marker.opened_by<>excluded.opened_by;
  else
    update rr_lease_private.pickup_loading set closed_by=actor_id,closed_at=clock_timestamp()
      where load_id=l.id and stop_key=p_stop_key and closed_at is null;
  end if;
  return true;
end $$;
revoke all on function public.rr_pickup_loading(uuid,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.rr_pickup_loading(uuid,text,boolean) to authenticated;

-- Preserve the current route's grants, company access and arrival enrichment.
-- The new property is absent on all ordinary stops. Abort on unexpected SQL.
do $migration$
declare
  definition text:=pg_get_functiondef('public.rr_lease_driver_route(uuid)'::regprocedure);
  original text:=$src$s.stop||jsonb_build_object('doneAt',c.done_at$src$;
  expanded text:=$src$s.stop||case when exists(
      select from rr_lease_private.pickup_loading m
      where m.load_id=l.id and m.stop_key=s.stop->>'key' and m.closed_at is null
        and m.opened_by=o.carrier_user_id and o.company_archived_at is null
        and rr_lease_private.pickup_loading_available(l,m.stop_key)
    ) then '{"pickupReopened":true}'::jsonb else '{}'::jsonb end||jsonb_build_object('doneAt',c.done_at$src$;
begin
  if length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Unexpected driver route definition';
  end if;
  execute replace(definition,original,expanded);
end $migration$;

notify pgrst,'reload schema';
commit;
