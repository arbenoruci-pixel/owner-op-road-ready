-- Carrier-approved routing for a particular shipment. No tokens or body text.
begin;
set local lock_timeout='4s';

create table rr_dispatch_private.broker_mail_routes(
  load_id uuid primary key references public.rr_lease_loads(id) on delete cascade,
  owner_id uuid not null references auth.users(id) on delete cascade,
  load_number text not null,
  broker_email text not null,
  revision uuid not null default gen_random_uuid(),
  settings jsonb not null,
  updated_at timestamptz not null default clock_timestamp()
);
create table rr_dispatch_private.broker_mail_route_snapshots(
  event text not null check(event in ('pickup_arrival','pickup_documents','delivery_arrival','pod')),
  job_id uuid not null,
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  load_number text not null,
  broker_email text not null,
  route jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(event,job_id)
);
alter table rr_dispatch_private.broker_mail_routes enable row level security;
alter table rr_dispatch_private.broker_mail_route_snapshots enable row level security;
revoke all on rr_dispatch_private.broker_mail_routes,rr_dispatch_private.broker_mail_route_snapshots from public,anon,authenticated,service_role;

create function rr_dispatch_private.broker_mail_route_context(p_actor uuid,p_load_id uuid)
returns jsonb language sql stable security definer set search_path='' as $fn$
  select jsonb_build_object('loadNumber',l.load_number,'brokerEmail',rr_lease_private.pickup_bol_recipient(l))
  from public.rr_lease_loads l
  join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_actor and o.company_archived_at is null
  join auth.users u on u.id=p_actor and u.email_confirmed_at is not null
    and lower(u.email)='nartaexpress@hotmail.com'
    and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false)
    and to_jsonb(u)->>'deleted_at' is null
    and coalesce((to_jsonb(u)->>'banned_until')::timestamptz<=clock_timestamp(),true)
  where l.id=p_load_id and l.load_type='FREIGHT' and l.cancelled_at is null
    and l.status in ('assigned','picked_up','delivered')
$fn$;

create function rr_dispatch_private.broker_mail_routes_get(p_load_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); current_ jsonb; row_ rr_dispatch_private.broker_mail_routes;
begin
  if office is null or office is distinct from auth.uid() then raise exception 'Office owner required' using errcode='42501';end if;
  current_:=rr_dispatch_private.broker_mail_route_context(office,p_load_id);
  if current_ is null then raise exception 'Load unavailable' using errcode='42501';end if;
  select * into row_ from rr_dispatch_private.broker_mail_routes where load_id=p_load_id and owner_id=office;
  return current_||jsonb_build_object('revision',row_.revision,'settings',coalesce(row_.settings,'{}'::jsonb),
    'stale',row_.revision is not null and (row_.broker_email is distinct from current_->>'brokerEmail'
      or row_.load_number is distinct from current_->>'loadNumber'));
end $fn$;

create function rr_dispatch_private.broker_mail_routes_save(p_actor uuid,p_load_id uuid,p_broker text,p_number text,p_expected uuid,p_settings jsonb)
returns uuid language plpgsql security definer set search_path='' as $fn$
declare current_ jsonb; row_ rr_dispatch_private.broker_mail_routes; event_ text; item jsonb; t jsonb; a jsonb; new_ uuid:=gen_random_uuid();
begin
  if p_actor is null or p_load_id is null then return null;end if;
  perform pg_advisory_xact_lock(hashtextextended('broker-route:'||p_load_id::text,0));
  current_:=rr_dispatch_private.broker_mail_route_context(p_actor,p_load_id);
  if current_ is null or nullif(p_broker,'') is null or nullif(p_number,'') is null
    or current_->>'brokerEmail' is distinct from p_broker or current_->>'loadNumber' is distinct from p_number then return null;end if;
  if jsonb_typeof(p_settings) is distinct from 'object' or octet_length(p_settings::text)>32000
    or p_settings-array['pickup_arrival','pickup_documents','delivery_arrival','pod']<>'{}'::jsonb
    or not (p_settings ?& array['pickup_arrival','pickup_documents','delivery_arrival','pod']) then
    raise exception 'Invalid routing settings' using errcode='22023';end if;
  for event_,item in select key,value from jsonb_each(p_settings) loop
    if item->>'mode'='broker' then
      if item<>'{"mode":"broker"}'::jsonb then raise exception 'Invalid direct route';end if;
      continue;
    end if;
    if item->>'mode' is distinct from 'thread' or item-array['mode','thread']<>'{}'::jsonb then raise exception 'Invalid route mode';end if;
    t:=item->'thread';
    if jsonb_typeof(t) is distinct from 'object' or t-array['messageId','internetMessageId','subject','to','cc','sender']<>'{}'::jsonb
      or coalesce(length(t->>'messageId'),0) not between 1 and 2048
      or coalesce(length(t->>'internetMessageId'),0) not between 5 and 300
      or coalesce(t->>'internetMessageId','') !~ '^<[^<>[:space:][:cntrl:]]+@[^<>[:space:][:cntrl:]]+>$'
      or coalesce(length(t->>'subject'),0) not between 1 and 246 or t->>'subject' !~* '^re:' or t->>'subject' ~ '[[:cntrl:]]'
      or coalesce(length(t->>'sender'),0) not between 1 and 254
      or jsonb_typeof(t->'to') is distinct from 'array' or jsonb_typeof(t->'cc') is distinct from 'array'
      then raise exception 'Invalid thread metadata';end if;
    a:=(t->'to')||(t->'cc');
    if jsonb_array_length(t->'to')=0 or jsonb_array_length(a)>7
      or exists(select from jsonb_array_elements(a) r where jsonb_typeof(r)<>'string' or length(r#>>'{}')>254
        or (r#>>'{}') !~ '^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$'
        or (r#>>'{}') in ('nartaexpress@hotmail.com','docs@nartaexpress.com'))
      or (select count(distinct value) from jsonb_array_elements(a))<>jsonb_array_length(a)
      then raise exception 'Invalid thread recipients';end if;
  end loop;
  select * into row_ from rr_dispatch_private.broker_mail_routes where load_id=p_load_id for update;
  if row_.revision is distinct from p_expected or (row_.revision is not null and row_.owner_id<>p_actor) then return null;end if;
  insert into rr_dispatch_private.broker_mail_routes(load_id,owner_id,load_number,broker_email,revision,settings)
    values(p_load_id,p_actor,p_number,p_broker,new_,p_settings)
    on conflict(load_id) do update set load_number=excluded.load_number,broker_email=excluded.broker_email,revision=new_,
      settings=excluded.settings,updated_at=clock_timestamp();
  return new_;
end $fn$;

-- Only the existing server-side mail workers call this after obtaining a
-- valid load/document/arrival send claim. Pin once per logical send job.
create function rr_dispatch_private.broker_mail_route_snapshot(p_load_id uuid,p_job_id uuid,p_event text,p_recipient text,p_started_parts int)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare l public.rr_lease_loads; owner_ uuid; existing rr_dispatch_private.broker_mail_route_snapshots;
  config rr_dispatch_private.broker_mail_routes; route_ jsonb:='{"mode":"broker"}'::jsonb;
begin
  if p_load_id is null or p_job_id is null or p_event is null or p_event not in ('pickup_arrival','pickup_documents','delivery_arrival','pod')
    or p_started_parts is null or p_started_parts<0 or nullif(p_recipient,'') is null then raise exception 'Invalid routing request';end if;
  perform pg_advisory_xact_lock(hashtextextended('broker-route:'||p_load_id::text,0));
  select a.* into l from public.rr_lease_loads a where a.id=p_load_id;
  if l.id is null or rr_lease_private.pickup_bol_recipient(l) is distinct from lower(p_recipient) then raise exception 'Assigned broker changed';end if;
  select * into existing from rr_dispatch_private.broker_mail_route_snapshots where event=p_event and job_id=p_job_id;
  if found then
    if existing.load_id<>p_load_id or existing.broker_email<>lower(p_recipient) or existing.load_number<>l.load_number
      then raise exception 'Previous email route changed';end if;
    return existing.route;
  end if;
  select carrier_user_id into owner_ from public.rr_lease_operators where id=l.operator_id;
  select * into config from rr_dispatch_private.broker_mail_routes where load_id=p_load_id;
  if found and p_started_parts=0 then
    if config.owner_id is distinct from owner_ or config.broker_email<>lower(p_recipient) or config.load_number<>l.load_number
      then raise exception 'Review broker email routing';end if;
    route_:=config.settings->p_event;
    if route_ is null then raise exception 'Review broker email routing';end if;
  end if;
  -- A pre-migration multipart send keeps its original single-recipient route.
  insert into rr_dispatch_private.broker_mail_route_snapshots(event,job_id,load_id,load_number,broker_email,route)
    values(p_event,p_job_id,p_load_id,l.load_number,lower(p_recipient),route_);
  return route_;
end $fn$;

create function public.rr_company_broker_mail_routes(p_load_id uuid) returns jsonb language sql security invoker set search_path='' as $fn$
  select rr_dispatch_private.broker_mail_routes_get(p_load_id) $fn$;
create function public.rr_broker_mail_route_context(p_actor uuid,p_load_id uuid) returns jsonb language sql security invoker set search_path='' as $fn$
  select rr_dispatch_private.broker_mail_route_context(p_actor,p_load_id) $fn$;
create function public.rr_broker_mail_routes_save(p_actor uuid,p_load_id uuid,p_broker text,p_number text,p_expected uuid,p_settings jsonb) returns uuid language sql security invoker set search_path='' as $fn$
  select rr_dispatch_private.broker_mail_routes_save(p_actor,p_load_id,p_broker,p_number,p_expected,p_settings) $fn$;
create function public.rr_broker_mail_route_snapshot(p_load_id uuid,p_job_id uuid,p_event text,p_recipient text,p_started_parts int) returns jsonb language sql security invoker set search_path='' as $fn$
  select rr_dispatch_private.broker_mail_route_snapshot(p_load_id,p_job_id,p_event,p_recipient,p_started_parts) $fn$;
revoke all on function rr_dispatch_private.broker_mail_route_context(uuid,uuid),rr_dispatch_private.broker_mail_routes_get(uuid),
  rr_dispatch_private.broker_mail_routes_save(uuid,uuid,text,text,uuid,jsonb),rr_dispatch_private.broker_mail_route_snapshot(uuid,uuid,text,text,int),
  public.rr_company_broker_mail_routes(uuid),public.rr_broker_mail_route_context(uuid,uuid),
  public.rr_broker_mail_routes_save(uuid,uuid,text,text,uuid,jsonb),public.rr_broker_mail_route_snapshot(uuid,uuid,text,text,int)
  from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_mail_routes_get(uuid),public.rr_company_broker_mail_routes(uuid) to authenticated;
grant execute on function rr_dispatch_private.broker_mail_route_context(uuid,uuid),rr_dispatch_private.broker_mail_routes_save(uuid,uuid,text,text,uuid,jsonb),
  rr_dispatch_private.broker_mail_route_snapshot(uuid,uuid,text,text,int),public.rr_broker_mail_route_context(uuid,uuid),
  public.rr_broker_mail_routes_save(uuid,uuid,text,text,uuid,jsonb),public.rr_broker_mail_route_snapshot(uuid,uuid,text,text,int) to service_role;
notify pgrst,'reload schema';
commit;
