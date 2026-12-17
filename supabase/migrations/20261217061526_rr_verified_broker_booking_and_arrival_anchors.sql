CREATE OR REPLACE FUNCTION rr_dispatch_private.broker_auto_context(p_load_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('loadId',l.id,'loadNumber',l.load_number,
    'brokerEmail',rr_lease_private.pickup_bol_recipient(l),'ownerId',o.carrier_user_id,
     'priorArrivals',coalesce((select jsonb_agg(jsonb_build_object('id',a.id,
      'subject','Narta Express | Arrived at '||a.kind||' '||(a.stop_snapshot->>'number')||' | Load #'||l.load_number) order by a.arrived_at)
      from rr_lease_private.driver_stop_arrivals a join rr_dispatch_private.broker_mail_route_snapshots s
        on s.job_id=a.id and s.load_id=a.load_id and s.event=a.kind||'_arrival'
      where a.load_id=l.id and a.carrier_user_id=o.carrier_user_id and a.broker_status='accepted'
        and a.broker_recipient=rr_lease_private.pickup_bol_recipient(l) and s.broker_email=a.broker_recipient
        and s.load_number=l.load_number and s.route->>'mode'='broker'),'[]'::jsonb),
    'notBefore',coalesce((select min(d.created_at) from public.rr_lease_documents d
      where d.load_id=l.id and d.kind='ratecon' and d.is_ready),clock_timestamp())-interval '7 days')
  from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id and o.company_archived_at is null
  where l.id=p_load_id and l.load_type='FREIGHT' and l.cancelled_at is null
    and l.status in ('assigned','picked_up','delivered')
$function$
;

CREATE OR REPLACE FUNCTION rr_dispatch_private.broker_mail_route_store(p_load_id uuid, p_broker text, p_load_number text, p_thread jsonb, p_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
    -- A temporary mailbox failure is not new recipient evidence. Retain an already
    -- verified route for this exact owner, broker and load; never inherit another load's recipients.
    if p_reason in ('incomplete_mailbox','mailbox_unavailable','no_matching_thread','ambiguous_thread','unverified_team') then
      update rr_dispatch_private.broker_mail_routes r
        set updated_at=clock_timestamp(), route_reason=p_reason
        where r.load_id=p_load_id and r.owner_id=office and r.load_number=p_load_number
          and r.broker_email=p_broker and r.settings->'pod'->>'mode'='thread'
          and r.source_conversation is not null
          and (r.settings->'pod'->'thread'->>'receivedAt')::timestamptz >= (ctx->>'notBefore')::timestamptz;
      if found then return true;end if;
    end if;
    route_:='{"mode":"broker"}';
  else
    if p_reason is not null or jsonb_typeof(p_thread) is distinct from 'object' or octet_length(p_thread::text)>18000
      or coalesce(length(p_thread->>'messageId'),0) not between 1 and 2048
      or coalesce(length(p_thread->>'conversationId'),0) not between 1 and 2048
      or coalesce(length(p_thread->>'internetMessageId'),0) not between 5 and 300
      or coalesce(p_thread->>'internetMessageId','')!~'^<[^<>[:space:][:cntrl:]]+@[^<>[:space:][:cntrl:]]+>$'
      or coalesce(length(p_thread->>'subject'),0) not between 1 and 246 or p_thread->>'subject'!~*'^re:' or p_thread->>'subject'~'[[:cntrl:]]'
      or position(lower(p_load_number) in lower(p_thread->>'subject'))=0
      or (rr_dispatch_private.broker_email_scope(p_thread->>'sender') is distinct from scope_ and not coalesce((p_thread->>'source'='iel_signed' and p_thread->>'sender'='do-not-reply@intxlog.io'
        and scope_='intxlog.com' and p_broker ~ '^team[a-z0-9._-]+@intxlog[.]com$'
        and p_load_number ~ '^[0-9]{5,12}$' and p_thread->>'subject'='Re: IEL PO '||p_load_number||' - Rate Confirmation Signed'
        and p_thread->>'internetMessageId' ~* '^<[a-z0-9._+-]+@intxlog[.]io>$'
        and p_thread->'to'=jsonb_build_array(p_broker)) or (p_thread->>'source'='confirmed_arrival' and p_thread->>'sender'='docs@nartaexpress.com'
        and p_thread->'to'=jsonb_build_array(p_broker) and p_thread->'cc'='[]'::jsonb
        and p_thread->>'internetMessageId' ~* '^<[a-z0-9._+-]+@email[.]amazonses[.]com>$'
        and exists(select from rr_lease_private.driver_stop_arrivals a
          join rr_dispatch_private.broker_mail_route_snapshots s on s.load_id=a.load_id and s.job_id=a.id
          where a.id::text=p_thread->>'arrivalId' and a.load_id=p_load_id and a.carrier_user_id=office
            and a.broker_status='accepted' and a.broker_recipient=p_broker and s.broker_email=p_broker
            and s.load_number=p_load_number and s.route->>'mode'='broker' and s.event=a.kind||'_arrival'
            and p_thread->>'subject'='Re: Narta Express | Arrived at '||a.kind||' '||(a.stop_snapshot->>'number')||' | Load #'||p_load_number)),false))
      or p_thread->>'receivedAt' is null or (p_thread->>'receivedAt')::timestamptz > clock_timestamp()+interval '5 minutes'
      or (p_thread->>'receivedAt')::timestamptz < (ctx->>'notBefore')::timestamptz
      or jsonb_typeof(p_thread->'to') is distinct from 'array' or jsonb_typeof(p_thread->'cc') is distinct from 'array'
      then return false;end if;
    recipients:=(p_thread->'to')||(p_thread->'cc');
    if jsonb_array_length(p_thread->'to')<1 or jsonb_array_length(recipients)>7
      or exists(select from jsonb_array_elements(recipients) a where jsonb_typeof(a)<>'string'
        or rr_dispatch_private.broker_email_scope(a#>>'{}') is distinct from scope_
        or a#>>'{}' ~* '^(do[._-]?not[._-]?reply|no[._-]?reply|mailer-daemon|postmaster|billing|accounting|claims|tracking)@'
        or a#>>'{}' in ('nartaexpress@hotmail.com','docs@nartaexpress.com'))
      or (select count(distinct value) from jsonb_array_elements(recipients))<>jsonb_array_length(recipients)
      then return false;end if;
    -- Do not downgrade an established booking to a fallback or lose a corroborated team on a transient lookup failure.
    update rr_dispatch_private.broker_mail_routes r set updated_at=clock_timestamp()
    where r.load_id=p_load_id and r.owner_id=office and r.broker_email=p_broker and r.load_number=p_load_number
      and r.settings#>>'{pod,mode}'='thread' and r.source_conversation is not null
      and (r.settings#>>'{pod,thread,receivedAt}')::timestamptz >= (ctx->>'notBefore')::timestamptz
      and (p_thread->>'source'='confirmed_arrival' or
        (r.source_conversation=p_thread->>'conversationId' and p_thread->>'source'='iel_signed'
          and (r.settings#>'{pod,thread,cc}') @> (p_thread->'cc') and (r.settings#>'{pod,thread,cc}') <> p_thread->'cc'));
    if found then return true;end if;
    conversation_:=p_thread->>'conversationId';
    route_:=jsonb_build_object('mode','thread','thread',p_thread);
  end if;
  insert into rr_dispatch_private.broker_mail_routes(load_id,owner_id,load_number,broker_email,settings,route_reason,source_conversation)
    values(p_load_id,office,p_load_number,p_broker,jsonb_build_object('pickup_arrival',route_,'pickup_documents',route_,'delivery_arrival',route_,'pod',route_),p_reason,conversation_)
    on conflict(load_id) do update set owner_id=excluded.owner_id,load_number=excluded.load_number,broker_email=excluded.broker_email,
      settings=excluded.settings,route_reason=excluded.route_reason,source_conversation=excluded.source_conversation,
      updated_at=clock_timestamp(),revision=gen_random_uuid();
  return true;
end $function$
;

CREATE OR REPLACE FUNCTION rr_dispatch_private.stage_broker_import_route(p_actor uuid, p_load_number text, p_broker text, p_thread jsonb, p_reason text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare scope_ text;
begin
 scope_:=rr_dispatch_private.broker_email_scope(p_broker);
 if p_actor is null or p_actor is distinct from rr_dispatch_private.broker_watch_owner()
   or p_load_number is null or p_load_number !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$'
   or p_broker is null or p_broker is distinct from lower(p_broker) or scope_ is null
   then return false;end if;
 if p_thread is null then
   if p_reason is null or p_reason not in ('incomplete_mailbox','no_matching_thread','ambiguous_thread','unverified_team','mailbox_unavailable') then return false;end if;
 else
   if p_reason is not null or jsonb_typeof(p_thread) is distinct from 'object' or octet_length(p_thread::text)>18000
   or jsonb_typeof(p_thread->'to') is distinct from 'array' or jsonb_typeof(p_thread->'cc') is distinct from 'array'
   or position(lower(p_load_number) in lower(coalesce(p_thread->>'subject','')))=0
   or (rr_dispatch_private.broker_email_scope(p_thread->>'sender') is distinct from scope_ and not coalesce((p_thread->>'source'='iel_signed' and p_thread->>'sender'='do-not-reply@intxlog.io'
        and scope_='intxlog.com' and p_broker ~ '^team[a-z0-9._-]+@intxlog[.]com$'
        and p_load_number ~ '^[0-9]{5,12}$' and p_thread->>'subject'='Re: IEL PO '||p_load_number||' - Rate Confirmation Signed'
        and p_thread->>'internetMessageId' ~* '^<[a-z0-9._+-]+@intxlog[.]io>$'
        and p_thread->'to'=jsonb_build_array(p_broker)),false))
   or p_thread->>'receivedAt' is null
   or (p_thread->>'receivedAt')::timestamptz < clock_timestamp()-interval '7 days'
   or jsonb_array_length(p_thread->'to')<1 or jsonb_array_length((p_thread->'to')||(p_thread->'cc'))>7
   or exists(select from jsonb_array_elements((p_thread->'to')||(p_thread->'cc')) a where jsonb_typeof(a)<>'string'
       or rr_dispatch_private.broker_email_scope(a#>>'{}') is distinct from scope_
       or a#>>'{}' in ('nartaexpress@hotmail.com','docs@nartaexpress.com'))
   then return false;end if;
 end if;
 insert into rr_dispatch_private.broker_import_route_memory(owner_id,load_number,broker_email,thread,reason)
 values(p_actor,p_load_number,p_broker,p_thread,p_reason);
 return true;
end $function$
;

CREATE OR REPLACE FUNCTION rr_dispatch_private.broker_cached_snapshot_context(p_load_id uuid, p_job_id uuid, p_event text, p_recipient text, p_started_parts integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
end $function$
;

REVOKE ALL ON FUNCTION rr_dispatch_private.broker_cached_snapshot_context(uuid,uuid,text,text,integer) FROM PUBLIC,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION rr_dispatch_private.broker_auto_route_context(p_load_id uuid, p_job_id uuid, p_event text, p_recipient text, p_started_parts integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  -- Re-read headers before a fresh event, including immediately after Arrive.
  return ctx||jsonb_build_object('mode','resolve');
end $function$;

CREATE OR REPLACE FUNCTION rr_dispatch_private.broker_mail_route_snapshot(p_load_id uuid, p_job_id uuid, p_event text, p_recipient text, p_started_parts integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare ctx jsonb; route_ jsonb; old_ rr_dispatch_private.broker_mail_route_snapshots;
begin
  perform pg_advisory_xact_lock(hashtextextended('broker-route:'||p_load_id::text,0));
  ctx:=rr_dispatch_private.broker_auto_context(p_load_id);
  route_:=rr_dispatch_private.broker_cached_snapshot_context(p_load_id,p_job_id,p_event,p_recipient,p_started_parts);
  if route_->>'mode'='resolve' then raise exception 'Broker route not resolved';end if;
  select * into old_ from rr_dispatch_private.broker_mail_route_snapshots where event=p_event and job_id=p_job_id;
  if found then return old_.route;end if;
  insert into rr_dispatch_private.broker_mail_route_snapshots(event,job_id,load_id,load_number,broker_email,route)
    values(p_event,p_job_id,p_load_id,ctx->>'loadNumber',lower(p_recipient),route_);
  return route_;
end $function$
;
