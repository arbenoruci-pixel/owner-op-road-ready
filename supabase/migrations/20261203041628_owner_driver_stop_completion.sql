begin;
set local lock_timeout = '4s';

-- The driver of a carrier-owned load uses the same per-stop receipt as a leased driver.
create or replace function public.rr_lease_driver_stop_done(p_load_id uuid, p_stop_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid := auth.uid();
  assigned public.rr_lease_loads;
begin
  select l.* into assigned
    from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id = l.operator_id
   where l.id = p_load_id and l.load_type = 'FREIGHT'
     and l.status in ('assigned', 'picked_up', 'delivered')
     and ((o.workspace_kind = 'leased' and o.driver_user_id = actor_id)
       or (o.workspace_kind = 'carrier' and o.carrier_user_id = actor_id))
   for share of l, o;

  if not found then
    raise exception 'Assigned load unavailable' using errcode = '42501';
  end if;
  if not exists (select from rr_lease_private.route_stops(assigned) s where s->>'key' = p_stop_key) then
    raise exception 'Route changed. Refresh the load.' using errcode = '22023';
  end if;

  insert into rr_lease_private.driver_stop_completions(load_id, stop_key, actor)
    values (assigned.id, p_stop_key, actor_id)
    on conflict (load_id, stop_key) do nothing;
  return true;
end $$;

-- CREATE OR REPLACE retains the existing authenticated-only execution grant.
commit;
