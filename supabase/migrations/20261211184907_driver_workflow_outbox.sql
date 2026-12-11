begin;
set local lock_timeout='4s';

-- Status/accounting changes caused by replaying an original POD are not route
-- changes. This additive epoch only invalidates work recorded against changed
-- stop details, instructions or assignment. Existing rows remain untouched.
alter table public.rr_lease_loads add column workflow_route_changed_at timestamptz;
create function rr_lease_private.stamp_driver_workflow_route() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' then
    new.workflow_route_changed_at:=clock_timestamp();
  elsif row(new.operator_id,new.load_type,new.steps,new.pickup_address,new.pickup_number,new.pickup_at,new.pickup_timezone,
      new.delivery_address,new.delivery_number,new.delivery_at,new.delivery_timezone,new.broker_rules,new.reefer_instructions,new.billing_channel)
    is distinct from
    row(old.operator_id,old.load_type,old.steps,old.pickup_address,old.pickup_number,old.pickup_at,old.pickup_timezone,
      old.delivery_address,old.delivery_number,old.delivery_at,old.delivery_timezone,old.broker_rules,old.reefer_instructions,old.billing_channel) then
    new.workflow_route_changed_at:=clock_timestamp();
  else
    new.workflow_route_changed_at:=old.workflow_route_changed_at;
  end if;
  return new;
end $$;
revoke all on function rr_lease_private.stamp_driver_workflow_route() from public,anon,authenticated,service_role;
create trigger rr_driver_workflow_epoch before insert or update on public.rr_lease_loads
  for each row execute function rr_lease_private.stamp_driver_workflow_route();

-- One durable receipt and the corresponding stage effect commit together.
-- No caller can read or write this ledger directly, including service_role.
create table rr_lease_private.driver_workflow_receipts (
  actor uuid not null references auth.users(id) on delete cascade,
  request_id uuid not null,
  operator_id uuid not null references public.rr_lease_operators(id),
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  stop_key text not null,
  action text not null,
  occurred_at timestamptz not null,
  payload jsonb not null,
  applied_at timestamptz not null,
  response jsonb not null,
  primary key(actor,request_id)
);
create index driver_workflow_receipts_load on rr_lease_private.driver_workflow_receipts(load_id,stop_key);
alter table rr_lease_private.driver_workflow_receipts enable row level security;
revoke all on rr_lease_private.driver_workflow_receipts from public,anon,authenticated,service_role;

-- Keep the installed-client entry point intact. Copy its current guarded
-- implementation into an unexposed helper, changing only the action clock
-- and the first completion timestamp. Abort rather than guess at SQL drift.
do $migration$
declare
  definition text:=pg_get_functiondef('public.rr_driver_terminal_step(uuid,text,text)'::regprocedure);
  original text;
  replacement text;
begin
  original:='CREATE OR REPLACE FUNCTION public.rr_driver_terminal_step(p_load_id uuid, p_stop_key text, p_action text)';
  replacement:='CREATE FUNCTION rr_lease_private.driver_terminal_step_at(p_load_id uuid, p_stop_key text, p_action text, p_occurred_at timestamp with time zone)';
  if length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Unexpected terminal step signature';
  end if;
  definition:=replace(definition,original,replacement);
  original:=E' SECURITY DEFINER\n';
  if length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Unexpected terminal step security';
  end if;
  definition:=replace(definition,original,E' SECURITY INVOKER\n');
  original:='action_time:=clock_timestamp();';
  if length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Unexpected terminal action clock';
  end if;
  definition:=replace(definition,original,'action_time:=p_occurred_at;');
  original:='insert into rr_lease_private.driver_stop_completions(load_id,stop_key,actor) values(l.id,p_stop_key,actor)';
  replacement:='insert into rr_lease_private.driver_stop_completions(load_id,stop_key,actor,done_at) values(l.id,p_stop_key,actor,action_time)';
  if length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Unexpected terminal completion insert';
  end if;
  execute replace(definition,original,replacement);
end $migration$;
revoke all on function rr_lease_private.driver_terminal_step_at(uuid,text,text,timestamptz) from public,anon,authenticated,service_role;

-- The legacy arrival epoch includes load status. Replaying a status update
-- must not invalidate a later arrival recorded during the same offline trip.
-- Keep every installed-client API and arrival/notice guard unchanged; this
-- private copy uses the workflow route epoch already checked by the outbox.
do $migration$
declare
  definition text:=pg_get_functiondef('rr_lease_private.record_stop_arrival_with_notices(uuid,text,timestamptz,boolean)'::regprocedure);
  original text;
  replacement text;
begin
  if (select prosecdef from pg_proc where oid='rr_lease_private.record_stop_arrival_with_notices(uuid,text,timestamptz,boolean)'::regprocedure) then
    raise exception 'Unexpected arrival helper security';
  end if;
  original:='CREATE OR REPLACE FUNCTION rr_lease_private.record_stop_arrival_with_notices(p_load_id uuid, p_stop_key text, p_reported_at timestamp with time zone, p_notify_broker boolean)';
  replacement:='CREATE FUNCTION rr_lease_private.driver_workflow_arrival_at(p_load_id uuid, p_stop_key text, p_reported_at timestamp with time zone, p_notify_broker boolean)';
  if length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Unexpected arrival helper signature';
  end if;
  definition:=replace(definition,original,replacement);
  original:='greatest(coalesce(l.arrival_route_changed_at,l.updated_at),o.arrival_driver_changed_at)';
  replacement:='greatest(l.workflow_route_changed_at,o.arrival_driver_changed_at)';
  if length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Unexpected arrival route epoch guard';
  end if;
  execute replace(definition,original,replacement);
end $migration$;
revoke all on function rr_lease_private.driver_workflow_arrival_at(uuid,text,timestamptz,boolean) from public,anon,authenticated,service_role;

-- Every normal route read includes the immutable basis for local commands.
-- A missing version from an older cache means the initial rollout baseline.
do $migration$
declare
  definition text:=pg_get_functiondef('public.rr_lease_driver_route(uuid)'::regprocedure);
  original text:='s.stop||';
  expanded text:=$src$s.stop||jsonb_build_object(
      'workflowRouteVersion',coalesce(l.workflow_route_changed_at::text,'initial'),
      'workflowDriverVersion',coalesce(o.arrival_driver_changed_at::text,'initial'))||$src$;
begin
  if length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Unexpected driver route definition';
  end if;
  execute replace(definition,original,expanded);
end $migration$;

create function public.rr_driver_workflow_apply(
  p_request_id uuid,p_operator_id uuid,p_load_id uuid,p_stop_key text,
  p_action text,p_occurred_at timestamptz,p_payload jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid:=auth.uid();
  l public.rr_lease_loads;
  o public.rr_lease_operators;
  prior rr_lease_private.driver_workflow_receipts;
  marker rr_lease_private.pickup_loading;
  stop jsonb;
  result jsonb;
  recorded timestamptz;
  before_time timestamptz;
begin
  if actor_id is null or not exists(select from auth.users u where u.id=actor_id
      and u.email_confirmed_at is not null and u.deleted_at is null
      and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<=now())) then
    raise insufficient_privilege using message='Sign in to your assigned load.';
  end if;
  if p_request_id is null or p_operator_id is null or p_load_id is null
      or p_stop_key is null or length(p_stop_key) not between 1 and 120
      or p_action is null or (p_action not in ('arrive','check_in','handled','broker_ok','complete','pickup_close')
        and p_action !~ '^sent:[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$')
      or p_occurred_at is null or not isfinite(p_occurred_at)
      or p_occurred_at>clock_timestamp()+interval '5 minutes'
      or p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>2048 then
    raise invalid_parameter_value using message='Review the saved stop action and device time.';
  end if;
  if exists(select from jsonb_object_keys(p_payload) k where k not in ('routeVersion','driverVersion','notifyBroker','confirmed'))
      or (p_payload ? 'routeVersion' and (jsonb_typeof(p_payload->'routeVersion')<>'string' or nullif(p_payload->>'routeVersion','') is null))
      or (p_payload ? 'driverVersion' and (jsonb_typeof(p_payload->'driverVersion')<>'string' or nullif(p_payload->>'driverVersion','') is null))
      or (p_payload ? 'notifyBroker' and jsonb_typeof(p_payload->'notifyBroker')<>'boolean')
      or (p_payload ? 'confirmed' and jsonb_typeof(p_payload->'confirmed')<>'boolean') then
    raise invalid_parameter_value using message='Review the saved stop action.';
  end if;

  -- Serializes conflicting copies of one command before locking its load.
  perform pg_advisory_xact_lock(hashtextextended('driver-workflow:'||actor_id::text||':'||p_request_id::text,0));
  select src.* into l from public.rr_lease_loads src join public.rr_lease_operators op on op.id=src.operator_id
    where src.id=p_load_id and src.operator_id=p_operator_id and src.load_type='FREIGHT'
      and op.company_archived_at is null
      and (op.carrier_user_id=actor_id or (op.workspace_kind='leased' and op.driver_user_id=actor_id)
        or (p_action='complete' and rr_lease_private.company_access(op.carrier_user_id,actor_id)))
    for no key update of src for share of op;
  if not found then raise insufficient_privilege using message='Assigned load unavailable.'; end if;
  select * into strict o from public.rr_lease_operators where id=l.operator_id;

  -- An ambiguous network response can be replayed after this load advances.
  -- Current account and assignment authorization above still apply first.
  select * into prior from rr_lease_private.driver_workflow_receipts
    where actor=actor_id and request_id=p_request_id;
  if found then
    if row(prior.operator_id,prior.load_id,prior.stop_key,prior.action,prior.occurred_at,prior.payload)
        is distinct from row(p_operator_id,p_load_id,p_stop_key,p_action,p_occurred_at,p_payload) then
      raise unique_violation using message='This saved action ID was already used for different work.';
    end if;
    return prior.response||jsonb_build_object('replayed',true);
  end if;
  if l.status not in ('assigned','picked_up','delivered') then
    raise invalid_parameter_value using message='This load is no longer active. Check with dispatch.';
  end if;
  if coalesce(p_payload->>'routeVersion','initial') is distinct from coalesce(l.workflow_route_changed_at::text,'initial')
      or coalesce(p_payload->>'driverVersion','initial') is distinct from coalesce(o.arrival_driver_changed_at::text,'initial')
      or p_occurred_at<greatest(l.workflow_route_changed_at,o.arrival_driver_changed_at) then
    raise invalid_parameter_value using message='Route or driver assignment changed. Saved work needs dispatch review.';
  end if;
  select x into stop from jsonb_array_elements(public.rr_lease_driver_route(l.id)) x where x->>'key'=p_stop_key;
  if stop is null or coalesce((stop->>'arrivalNeedsReview')::boolean,false) then
    raise invalid_parameter_value using message='This stop changed. Saved work needs dispatch review.';
  end if;
  if (p_action='broker_ok' or p_action like 'sent:%') and p_payload->>'confirmed' is distinct from 'true' then
    raise invalid_parameter_value using message='The driver must explicitly confirm this stop action.';
  end if;

  if p_action='arrive' then
    perform rr_lease_private.driver_workflow_arrival_at(l.id,p_stop_key,p_occurred_at,
      coalesce((p_payload->>'notifyBroker')::boolean,false));
  elsif p_action='pickup_close' then
    if l.status not in ('assigned','picked_up') or not rr_lease_private.pickup_loading_available(l,p_stop_key) then
      raise invalid_parameter_value using message='This pickup is no longer available. Check with dispatch.';
    end if;
    select * into marker from rr_lease_private.pickup_loading where load_id=l.id and stop_key=p_stop_key for update;
    if not found or marker.opened_by is distinct from o.carrier_user_id or p_occurred_at<marker.opened_at then
      raise invalid_parameter_value using message='This pickup paperwork changed. Saved work needs dispatch review.';
    end if;
    update rr_lease_private.pickup_loading set closed_by=actor_id,closed_at=p_occurred_at
      where load_id=l.id and stop_key=p_stop_key and closed_at is null;
  else
    before_time:=case p_action
      when 'check_in' then (stop->>'arrivedAt')::timestamptz
      when 'handled' then (stop->'terminalProgress'->>'checkedInAt')::timestamptz
      when 'complete' then greatest((stop->'terminalProgress'->>'handledAt')::timestamptz,
        (stop->'terminalProgress'->>'brokerOkAt')::timestamptz)
      else (stop->'terminalProgress'->>'handledAt')::timestamptz end;
    if before_time is not null and p_occurred_at<before_time then
      raise invalid_parameter_value using message='Stop times are out of order. Saved work needs dispatch review.';
    end if;
    perform rr_lease_private.driver_terminal_step_at(l.id,p_stop_key,p_action,p_occurred_at);
  end if;
  select x into stop from jsonb_array_elements(public.rr_lease_driver_route(l.id)) x where x->>'key'=p_stop_key;
  recorded:=clock_timestamp();
  result:=jsonb_build_object('requestId',p_request_id,'action',p_action,'occurredAt',p_occurred_at,
    'appliedAt',recorded,'replayed',false,'status','applied','stop',stop);
  insert into rr_lease_private.driver_workflow_receipts(actor,request_id,operator_id,load_id,stop_key,action,occurred_at,payload,applied_at,response)
    values(actor_id,p_request_id,o.id,l.id,p_stop_key,p_action,p_occurred_at,p_payload,recorded,result);
  return result;
end $$;
revoke all on function public.rr_driver_workflow_apply(uuid,uuid,uuid,text,text,timestamptz,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rr_driver_workflow_apply(uuid,uuid,uuid,text,text,timestamptz,jsonb) to authenticated;

notify pgrst,'reload schema';
commit;
