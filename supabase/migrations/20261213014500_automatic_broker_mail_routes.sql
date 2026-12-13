-- Automatic, per-shipment broker routing. Existing direct delivery, claim
-- idempotency and office copies remain authoritative. No user email edits.
begin;
set local lock_timeout='4s';

alter table rr_dispatch_private.broker_mail_routes add column route_reason text;
alter table rr_dispatch_private.broker_mail_routes add column source_conversation text;

create function rr_dispatch_private.broker_email_scope(p_address text)
returns text language sql immutable strict set search_path='' as $fn$
  select case when lower(p_address)!~'^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$' then null
    when split_part(lower(p_address),'@',2) in ('gmail.com','outlook.com','hotmail.com','live.com','yahoo.com','aol.com','icloud.com','msn.com','protonmail.com','proton.me')
    then lower(p_address) else split_part(lower(p_address),'@',2) end
$fn$;

-- Context is service-only. The document filing timestamp bounds searches to
-- the current shipment instead of a similarly numbered historical shipment.
create function rr_dispatch_private.broker_auto_context(p_load_id uuid)
returns jsonb language sql stable security definer set search_path='' as $fn$
  select jsonb_build_object('loadId',l.id,'loadNumber',l.load_number,
    'brokerEmail',rr_lease_private.pickup_bol_recipient(l),'ownerId',o.carrier_user_id,
    'notBefore',coalesce((select min(d.created_at) from public.rr_lease_documents d
      where d.load_id=l.id and d.kind='ratecon' and d.is_ready),clock_timestamp())-interval '7 days')
  from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id and o.company_archived_at is null
  where l.id=p_load_id and l.load_type='FREIGHT' and l.cancelled_at is null
    and l.status in ('assigned','picked_up','delivered')
$fn$;

create function rr_dispatch_private.broker_auto_route_context(p_load_id uuid,p_job_id uuid,p_event text,p_recipient text,p_started_parts int)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare ctx jsonb; existing rr_dispatch_private.broker_mail_route_snapshots;
  config rr_dispatch_private.broker_mail_routes;
begin
  if p_job_id is null or p_event not in ('pickup_arrival','pickup_documents','delivery_arrival','pod') or p_started_parts<0
    then raise exception 'Invalid mail route';end if;
  ctx:=rr_dispatch_private.broker_auto_context(p_load_id);
  if ctx is null or ctx->>'brokerEmail' is distinct from lower(p_recipient) then raise exception 'Assigned broker changed';end if;
  select * into existing from rr_dispatch_private.broker_mail_route_snapshots where event=p_event and job_id=p_job_id;
  if found then
    if existing.load_id<>p_load_id or existing.broker_email<>lower(p_recipient) or existing.load_number<>ctx->>'loadNumber' then raise exception 'Previous email route changed';end if;
    return existing.route;
  end if;
  if p_started_parts>0 or rr_dispatch_private.broker_watch_owner() is distinct from (ctx->>'ownerId')::uuid then
    return '{"mode":"broker"}'::jsonb;
  end if;
  select * into config from rr_dispatch_private.broker_mail_routes where load_id=p_load_id;
  if found and config.broker_email=lower(p_recipient) and config.load_number=ctx->>'loadNumber'
    and config.owner_id=(ctx->>'ownerId')::uuid and config.updated_at>=clock_timestamp()-interval '30 minutes' then
    return coalesce(config.settings->p_event,'{"mode":"broker"}'::jsonb);
  end if;
  return ctx||jsonb_build_object('mode','resolve');
end $fn$;

create function rr_dispatch_private.broker_mail_route_store(p_load_id uuid,p_broker text,p_load_number text,p_thread jsonb,p_reason text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare ctx jsonb; office uuid; route_ jsonb; recipients jsonb; scope_ text; conversation_ text;
begin
  perform pg_advisory_xact_lock(hashtextextended('broker-route:'||p_load_id::text,0));
  ctx:=rr_dispatch_private.broker_auto_context(p_load_id);
  office:=(ctx->>'ownerId')::uuid;
  if ctx is null or office is null or rr_dispatch_private.broker_watch_owner() is distinct from office
    or ctx->>'brokerEmail' is distinct from p_broker or ctx->>'loadNumber' is distinct from p_load_number then return false;end if;
  scope_:=rr_dispatch_private.broker_email_scope(p_broker);
  if scope_ is null then return false;end if;
  if p_thread is null then
    if p_reason not in ('incomplete_mailbox','no_matching_thread','ambiguous_thread','unverified_team','mailbox_unavailable') or p_reason is null then return false;end if;
    route_:='{"mode":"broker"}';
  else
    if p_reason is not null or jsonb_typeof(p_thread) is distinct from 'object' or octet_length(p_thread::text)>18000
      or coalesce(length(p_thread->>'messageId'),0) not between 1 and 2048
      or coalesce(length(p_thread->>'conversationId'),0) not between 1 and 2048
      or coalesce(length(p_thread->>'internetMessageId'),0) not between 5 and 300
      or coalesce(p_thread->>'internetMessageId','')!~'^<[^<>[:space:][:cntrl:]]+@[^<>[:space:][:cntrl:]]+>$'
      or coalesce(length(p_thread->>'subject'),0) not between 1 and 246 or p_thread->>'subject'!~*'^re:' or p_thread->>'subject'~'[[:cntrl:]]'
      or position(lower(p_load_number) in lower(p_thread->>'subject'))=0
      or rr_dispatch_private.broker_email_scope(p_thread->>'sender') is distinct from scope_
      or (p_thread->>'receivedAt')::timestamptz < (ctx->>'notBefore')::timestamptz
      or jsonb_typeof(p_thread->'to') is distinct from 'array' or jsonb_typeof(p_thread->'cc') is distinct from 'array'
      then return false;end if;
    recipients:=(p_thread->'to')||(p_thread->'cc');
    if jsonb_array_length(p_thread->'to')<1 or jsonb_array_length(recipients)>7
      or exists(select from jsonb_array_elements(recipients) a where jsonb_typeof(a)<>'string'
        or rr_dispatch_private.broker_email_scope(a#>>'{}') is distinct from scope_
        or a#>>'{}' in ('nartaexpress@hotmail.com','docs@nartaexpress.com'))
      or (select count(distinct value) from jsonb_array_elements(recipients))<>jsonb_array_length(recipients)
      then return false;end if;
    conversation_:=p_thread->>'conversationId';
    route_:=jsonb_build_object('mode','thread','thread',p_thread);
  end if;
  insert into rr_dispatch_private.broker_mail_routes(load_id,owner_id,load_number,broker_email,settings,route_reason,source_conversation)
    values(p_load_id,office,p_load_number,p_broker,jsonb_build_object('pickup_arrival',route_,'pickup_documents',route_,'delivery_arrival',route_,'pod',route_),p_reason,conversation_)
    on conflict(load_id) do update set owner_id=excluded.owner_id,load_number=excluded.load_number,broker_email=excluded.broker_email,
      settings=excluded.settings,route_reason=excluded.route_reason,source_conversation=excluded.source_conversation,
      updated_at=clock_timestamp(),revision=gen_random_uuid();
  return true;
end $fn$;

create function rr_dispatch_private.broker_mail_route_refresh_targets(p_lease uuid,p_changed_load_ids uuid[])
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.broker_watch_owner(); targets jsonb;
begin
  if office is null or not exists(select from rr_dispatch_private.broker_watch_state where owner_id=office and lease_id=p_lease and lease_until>clock_timestamp()) then return '[]';end if;
  select coalesce(jsonb_agg(x.ctx),'[]') into targets from (
    select rr_dispatch_private.broker_auto_context(l.id) as ctx
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office and o.company_archived_at is null
    left join rr_dispatch_private.broker_mail_routes r on r.load_id=l.id
    where l.load_type='FREIGHT' and l.cancelled_at is null and l.status in ('assigned','picked_up')
      and rr_lease_private.pickup_bol_recipient(l) is not null
      and (l.id=any(p_changed_load_ids) or r.load_id is null or r.updated_at<clock_timestamp()-interval '30 minutes'
        or r.broker_email is distinct from rr_lease_private.pickup_bol_recipient(l) or r.load_number<>l.load_number)
    order by coalesce(r.updated_at,'-infinity'::timestamptz),l.id limit 4
  ) x;
  return targets;
end $fn$;

-- Replace the manual-only snapshot with an automatic, immutable event route.
create or replace function rr_dispatch_private.broker_mail_route_snapshot(p_load_id uuid,p_job_id uuid,p_event text,p_recipient text,p_started_parts int)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare ctx jsonb; route_ jsonb; old_ rr_dispatch_private.broker_mail_route_snapshots;
begin
  perform pg_advisory_xact_lock(hashtextextended('broker-route:'||p_load_id::text,0));
  ctx:=rr_dispatch_private.broker_auto_context(p_load_id);
  route_:=rr_dispatch_private.broker_auto_route_context(p_load_id,p_job_id,p_event,p_recipient,p_started_parts);
  if route_->>'mode'='resolve' then raise exception 'Broker route not resolved';end if;
  select * into old_ from rr_dispatch_private.broker_mail_route_snapshots where event=p_event and job_id=p_job_id;
  if found then return old_.route;end if;
  insert into rr_dispatch_private.broker_mail_route_snapshots(event,job_id,load_id,load_number,broker_email,route)
    values(p_event,p_job_id,p_load_id,ctx->>'loadNumber',lower(p_recipient),route_);
  return route_;
end $fn$;

create or replace function rr_dispatch_private.broker_mail_routes_get(p_load_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); ctx jsonb; r rr_dispatch_private.broker_mail_routes;
begin
  if office is distinct from auth.uid() then raise exception 'Office owner required';end if;
  ctx:=rr_dispatch_private.broker_auto_context(p_load_id);
  if ctx is null or office is distinct from (ctx->>'ownerId')::uuid then raise exception 'Load unavailable';end if;
  select * into r from rr_dispatch_private.broker_mail_routes where load_id=p_load_id and owner_id=office;
  return jsonb_build_object('brokerEmail',ctx->>'brokerEmail','settings',coalesce(r.settings,'{}'),
    'reason',r.route_reason,'updatedAt',r.updated_at,'watchEnabled',coalesce(rr_dispatch_private.broker_watch_owner()=office,false),
    'stale',r.load_id is not null and (r.broker_email is distinct from ctx->>'brokerEmail' or r.load_number<>ctx->>'loadNumber'));
end $fn$;

create function public.rr_broker_auto_route_context(p_load_id uuid,p_job_id uuid,p_event text,p_recipient text,p_started_parts int) returns jsonb
language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_auto_route_context(p_load_id,p_job_id,p_event,p_recipient,p_started_parts) $fn$;
create function public.rr_broker_mail_route_store(p_load_id uuid,p_broker text,p_load_number text,p_thread jsonb,p_reason text) returns boolean
language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_mail_route_store(p_load_id,p_broker,p_load_number,p_thread,p_reason) $fn$;
create function public.rr_broker_mail_route_refresh_targets(p_lease uuid,p_changed_load_ids uuid[]) returns jsonb
language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_mail_route_refresh_targets(p_lease,p_changed_load_ids) $fn$;

revoke all on function rr_dispatch_private.broker_email_scope(text),rr_dispatch_private.broker_auto_context(uuid),
  rr_dispatch_private.broker_auto_route_context(uuid,uuid,text,text,int),rr_dispatch_private.broker_mail_route_store(uuid,text,text,jsonb,text),
  rr_dispatch_private.broker_mail_route_refresh_targets(uuid,uuid[]),public.rr_broker_auto_route_context(uuid,uuid,text,text,int),
  public.rr_broker_mail_route_store(uuid,text,text,jsonb,text),public.rr_broker_mail_route_refresh_targets(uuid,uuid[])
  from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_auto_route_context(uuid,uuid,text,text,int),
  rr_dispatch_private.broker_mail_route_store(uuid,text,text,jsonb,text),rr_dispatch_private.broker_mail_route_refresh_targets(uuid,uuid[]),
  public.rr_broker_auto_route_context(uuid,uuid,text,text,int),public.rr_broker_mail_route_store(uuid,text,text,jsonb,text),
  public.rr_broker_mail_route_refresh_targets(uuid,uuid[]) to service_role;
-- Manual route mutation is no longer offered.
revoke execute on function rr_dispatch_private.broker_mail_routes_save(uuid,uuid,text,text,uuid,jsonb),
  public.rr_broker_mail_routes_save(uuid,uuid,text,text,uuid,jsonb) from service_role;
notify pgrst,'reload schema';
commit;
