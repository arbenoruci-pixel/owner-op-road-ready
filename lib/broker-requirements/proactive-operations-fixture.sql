-- Additional disposable fixtures only; never run on production.
alter table public.rr_lease_loads add column workflow_route_changed_at timestamptz;
alter table public.rr_lease_operators add column arrival_driver_changed_at timestamptz;
create table rr_lease_private.terminal_stop_progress(
 load_id uuid,stop_key text,checked_in_at timestamptz,handled_at timestamptz,broker_ok_at timestamptz,
 primary key(load_id,stop_key)
);
create function rr_lease_private.terminal_stop_rules(l public.rr_lease_loads,s jsonb)
returns jsonb language sql stable as $$select jsonb_build_object('awaitBrokerOk',coalesce(l.broker_rules->'awaitBrokerOk','false'::jsonb))$$;
