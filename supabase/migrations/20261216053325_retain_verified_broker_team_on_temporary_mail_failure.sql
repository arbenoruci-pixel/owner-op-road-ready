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
    if p_reason in ('incomplete_mailbox','mailbox_unavailable') then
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
end $function$
;
