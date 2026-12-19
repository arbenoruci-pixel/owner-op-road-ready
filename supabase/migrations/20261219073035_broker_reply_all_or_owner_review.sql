-- One immutable decision per attempted operational send. No attachments, body or
-- addresses from the broker conversation are copied into an alert.
create table rr_dispatch_private.broker_mail_holds (
  job_id uuid not null, event text not null check (event in
    ('pickup_arrival','delivery_arrival','pickup_documents','pod')),
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  owner_id uuid not null, label text not null, reason text not null, load_number text not null,
  created_at timestamptz not null default clock_timestamp(), handled_at timestamptz,
  notice_status text not null default 'pending' check(notice_status in ('pending','sending','submitted','review')),
  attempts integer not null default 0, due_at timestamptz not null default clock_timestamp(),
  claim_id uuid, provider_id uuid, primary key(job_id,event)
);
alter table rr_dispatch_private.broker_mail_holds enable row level security;
revoke all on rr_dispatch_private.broker_mail_holds from public,anon,authenticated,service_role;
create index broker_mail_holds_load on rr_dispatch_private.broker_mail_holds(load_id);
create index broker_mail_holds_pending on rr_dispatch_private.broker_mail_holds(owner_id,due_at)
  where handled_at is null;

create function rr_dispatch_private.broker_hold_record(p_load_id uuid,p_job_id uuid,p_event text,p_label text,p_reason text)
returns boolean language plpgsql security definer set search_path='' as $$
declare office uuid; num text;
begin
  if p_job_id is null or p_event is null or p_event not in ('pickup_arrival','delivery_arrival','pickup_documents','pod')
    then return false;end if;
  select o.carrier_user_id,l.load_number into office,num from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id=l.operator_id and o.company_archived_at is null
    join rr_lease_private.carrier_intake_mailboxes m on m.carrier_user_id=o.carrier_user_id
      and m.email='nartaexpress@hotmail.com'
    where l.id=p_load_id and l.load_type='FREIGHT' and l.cancelled_at is null
      and not exists(select from rr_lease_private.ratecon_test_loads x where x.load_id=l.id)
      and l.load_number !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)';
  if office is null or num is null then return false;end if;
  perform pg_advisory_xact_lock(hashtextextended('broker-route:'||p_load_id::text,0));
  insert into rr_dispatch_private.broker_mail_holds(job_id,event,load_id,owner_id,load_number,label,reason)
  values(p_job_id,p_event,p_load_id,office,num,
    case when p_label in ('Pickup arrival','Delivery arrival','Loaded / BOL','POD','Product return',
      'Reefer photo','Lumper request','Driver name') then p_label else 'Broker update' end,
    case when p_reason in ('no_matching_thread','unverified_team','incomplete_mailbox','mailbox_unavailable',
      'ambiguous_thread','missing_contact','previous_part','routing_unavailable') then p_reason else 'routing_unavailable' end)
  on conflict(job_id,event) do nothing;
  return exists(select from rr_dispatch_private.broker_mail_holds where job_id=p_job_id and event=p_event
     and load_id=p_load_id and owner_id=office and handled_at is null);
end $$;

-- An arrival without a broker address produces no external worker job.
create function rr_dispatch_private.broker_missing_contact_notice() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  perform rr_dispatch_private.broker_hold_record(new.load_id,new.id,new.kind||'_arrival',
    case when new.kind='pickup' then 'Pickup arrival' else 'Delivery arrival' end,'missing_contact');
  return new;
exception when others then
  raise warning 'Broker address alert unavailable for arrival %',new.id;
  return new;
end $$;
revoke all on function rr_dispatch_private.broker_missing_contact_notice() from public,anon,authenticated,service_role;
create trigger broker_arrival_missing_contact after insert on rr_lease_private.driver_stop_arrivals
  for each row when (new.broker_status='missing') execute function rr_dispatch_private.broker_missing_contact_notice();

create function rr_dispatch_private.broker_hold_claim(p_job_id uuid,p_event text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare item rr_dispatch_private.broker_mail_holds;
begin
  -- A lease plus a stable provider key prevents duplicate office notices across retries.
  select h.* into item from rr_dispatch_private.broker_mail_holds h
    join rr_lease_private.carrier_intake_mailboxes m on m.carrier_user_id=h.owner_id and m.email='nartaexpress@hotmail.com'
    where h.handled_at is null and h.notice_status in ('pending','sending')
      and h.due_at<=clock_timestamp() and h.attempts<4 and h.created_at>clock_timestamp()-interval '12 hours'
      and ((p_job_id is null and p_event is null) or (h.job_id=p_job_id and h.event=p_event))
    order by h.created_at limit 1 for update of h skip locked;
  if not found then return null;end if;
  update rr_dispatch_private.broker_mail_holds set notice_status='sending',claim_id=gen_random_uuid(),
     due_at=clock_timestamp()+interval '3 minutes',attempts=attempts+1
    where job_id=item.job_id and event=item.event returning * into item;
  return jsonb_build_object('jobId',item.job_id,'event',item.event,'loadNumber',item.load_number,
     'label',item.label,'reason',item.reason,'claim',item.claim_id);
end $$;

create function rr_dispatch_private.broker_hold_finish(p_job_id uuid,p_event text,p_claim uuid,p_provider uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  update rr_dispatch_private.broker_mail_holds set claim_id=null,provider_id=p_provider,
    notice_status=case when p_provider is not null then 'submitted' when attempts>=4 then 'review' else 'pending' end,
    due_at=clock_timestamp()+interval '2 minutes'
    where job_id=p_job_id and event=p_event and claim_id=p_claim and notice_status='sending';
  return found;
end $$;

create function rr_dispatch_private.company_broker_mail_holds()
returns jsonb language plpgsql security definer set search_path='' as $$
declare office uuid:=rr_dispatch_private.layout_owner(false);
begin
  if office is distinct from auth.uid() then raise exception 'Owner required' using errcode='42501';end if;
  return coalesce((select jsonb_agg(jsonb_build_object('jobId',h.job_id,'event',h.event,'loadId',h.load_id,
    'operatorId',l.operator_id,'loadNumber',h.load_number,'label',h.label,'createdAt',h.created_at,
    'noticeStatus',case when h.notice_status<>'submitted' and (h.created_at<now()-interval '12 hours' or
      (h.attempts>=4 and h.due_at<now())) then 'review' else h.notice_status end) order by h.created_at desc)
    from rr_dispatch_private.broker_mail_holds h join public.rr_lease_loads l on l.id=h.load_id
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=h.owner_id
    where h.owner_id=office and h.handled_at is null),'[]'::jsonb);
end $$;

-- Acknowledgment only. No message is scheduled or released by this action.
create function rr_dispatch_private.company_broker_hold_done(p_job_id uuid,p_event text)
returns boolean language plpgsql security definer set search_path='' as $$
declare office uuid:=rr_dispatch_private.layout_owner(true);
begin
  if office is distinct from auth.uid() then raise exception 'Owner required' using errcode='42501';end if;
  update rr_dispatch_private.broker_mail_holds set handled_at=clock_timestamp()
    where job_id=p_job_id and event=p_event and owner_id=office and handled_at is null;
  return found;
end $$;

-- Only the exact rate confirmation just assigned by this watcher can prime a route.
create function rr_dispatch_private.broker_imported_context(p_lease uuid,p_file uuid)
returns jsonb language sql security definer set search_path='' as $$
 select rr_dispatch_private.broker_auto_context(l.id)
 from rr_dispatch_private.rate_auto a
 join rr_dispatch_private.rate_mail_files f on f.id=a.file_id and f.owner_id=a.owner_id
 join public.rr_lease_documents d on d.id=f.filed_document_id and d.kind='ratecon' and d.is_current and d.is_ready
 join public.rr_lease_loads l on l.id=d.load_id and l.status='assigned'
 join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=a.owner_id
 where a.file_id=p_file and a.state='assigned' and a.owner_id=rr_dispatch_private.rate_mail_lease(p_lease)
   and a.updated_at>clock_timestamp()-interval '5 minutes'
$$;

create function public.rr_broker_hold_record(p_load_id uuid,p_job_id uuid,p_event text,p_label text,p_reason text) returns boolean language sql security invoker set search_path='' as $$
  select rr_dispatch_private.broker_hold_record(p_load_id,p_job_id,p_event,p_label,p_reason)
$$;
revoke all on function rr_dispatch_private.broker_hold_record(uuid,uuid,text,text,text),public.rr_broker_hold_record(uuid,uuid,text,text,text) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_hold_record(uuid,uuid,text,text,text),public.rr_broker_hold_record(uuid,uuid,text,text,text) to service_role;

create function public.rr_broker_hold_claim(p_job_id uuid,p_event text) returns jsonb language sql security invoker set search_path='' as $$
  select rr_dispatch_private.broker_hold_claim(p_job_id,p_event)
$$;
revoke all on function rr_dispatch_private.broker_hold_claim(uuid,text),public.rr_broker_hold_claim(uuid,text) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_hold_claim(uuid,text),public.rr_broker_hold_claim(uuid,text) to service_role;

create function public.rr_broker_hold_finish(p_job_id uuid,p_event text,p_claim uuid,p_provider uuid) returns boolean language sql security invoker set search_path='' as $$
  select rr_dispatch_private.broker_hold_finish(p_job_id,p_event,p_claim,p_provider)
$$;
revoke all on function rr_dispatch_private.broker_hold_finish(uuid,text,uuid,uuid),public.rr_broker_hold_finish(uuid,text,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_hold_finish(uuid,text,uuid,uuid),public.rr_broker_hold_finish(uuid,text,uuid,uuid) to service_role;

create function public.rr_broker_imported_context(p_lease uuid,p_file uuid) returns jsonb language sql security invoker set search_path='' as $$
  select rr_dispatch_private.broker_imported_context(p_lease,p_file)
$$;
revoke all on function rr_dispatch_private.broker_imported_context(uuid,uuid),public.rr_broker_imported_context(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_imported_context(uuid,uuid),public.rr_broker_imported_context(uuid,uuid) to service_role;

create function public.rr_company_broker_mail_holds() returns jsonb language sql security invoker set search_path='' as $$
  select rr_dispatch_private.company_broker_mail_holds()
$$;
revoke all on function rr_dispatch_private.company_broker_mail_holds(),public.rr_company_broker_mail_holds() from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.company_broker_mail_holds(),public.rr_company_broker_mail_holds() to authenticated;

create function public.rr_company_broker_hold_done(p_job_id uuid,p_event text) returns boolean language sql security invoker set search_path='' as $$
  select rr_dispatch_private.company_broker_hold_done(p_job_id,p_event)
$$;
revoke all on function rr_dispatch_private.company_broker_hold_done(uuid,text),public.rr_company_broker_hold_done(uuid,text) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.company_broker_hold_done(uuid,text),public.rr_company_broker_hold_done(uuid,text) to authenticated;

CREATE OR REPLACE FUNCTION rr_dispatch_private.proactive_claim(p_lease uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); item record; stamp timestamptz:=clock_timestamp();
begin
 if office is null then return null;end if;
 perform pg_advisory_xact_lock(hashtextextended('narta-proactive:'||office::text,0));
 if (select count(*) from rr_dispatch_private.proactive_operations_mail q where q.owner_id=office and q.claimed_at>=stamp-interval '24 hours')>=20 then return null;end if;
 select q.id,q.load_id,c.kind,c.recipient,c.load_number,c.action,c.driver_name into item
 from rr_dispatch_private.proactive_operations_mail q
 join rr_dispatch_private.proactive_candidates(office,stamp) c on c.load_id=q.load_id and c.operator_id=q.operator_id
    and c.driver_id=q.driver_id and c.source_key=q.source_key and c.kind=q.kind
    and c.stop_key is not distinct from q.stop_key and c.message_id is not distinct from q.message_id
 where q.owner_id=office and q.status='queued' and q.created_at>=stamp-interval '24 hours'
   and not exists(select 1 from rr_dispatch_private.proactive_operations_mail recent
     where recent.owner_id=office and recent.load_id=q.load_id and recent.claimed_at>=stamp-interval '30 minutes'
       and (recent.kind='broker_driver_name')=(q.kind='broker_driver_name'))
 order by case q.kind when 'requirement_reminder' then 0 when 'broker_driver_name' then 1 else 2 end,q.created_at,q.id
 limit 1 for update of q skip locked;
 if not found then return null;end if;
 update rr_dispatch_private.proactive_operations_mail set status='submitting',claim_lease=p_lease,claimed_at=stamp where id=item.id;
 return jsonb_build_object('id',item.id,'loadId',item.load_id,'kind',item.kind,'recipient',item.recipient,'loadNumber',item.load_number,'action',item.action,'driverName',item.driver_name);
end $function$;

CREATE OR REPLACE FUNCTION rr_dispatch_private.broker_auto_context(p_load_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object('loadId',l.id,'loadNumber',l.load_number,
    'mailAlias',case when l.load_number ~ '^[0-9]{2}-[0-9]{6,12}$'
      and rr_dispatch_private.broker_email_scope(rr_lease_private.pickup_bol_recipient(l))='triplettransport.com'
      and not exists (
        select from public.rr_lease_loads other join public.rr_lease_operators op on op.id=other.operator_id
        where op.carrier_user_id=o.carrier_user_id and other.id<>l.id and other.cancelled_at is null
          and regexp_replace(other.load_number,'^[0-9]{2}-','')=substr(l.load_number,4)
          and rr_dispatch_private.broker_email_scope(rr_lease_private.pickup_bol_recipient(other))='triplettransport.com'
      ) then substr(l.load_number,4) end,
    'brokerEmail',rr_lease_private.pickup_bol_recipient(l),'ownerId',o.carrier_user_id,
    'driverEmail',(select lower(u.email) from auth.users u where o.workspace_kind='leased'
      and u.id=o.driver_user_id and u.email_confirmed_at is not null and u.deleted_at is null
      and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<=now())),
     'priorArrivals','[]'::jsonb,
    'notBefore',coalesce((select min(d.created_at) from public.rr_lease_documents d
      where d.load_id=l.id and d.kind='ratecon' and d.is_ready),clock_timestamp())-interval '7 days')
  from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id and o.company_archived_at is null
  where l.id=p_load_id and l.load_type='FREIGHT' and l.cancelled_at is null
    and (l.status in ('assigned','picked_up','delivered') or
      (l.status='closed' and exists(select from rr_lease_private.product_returns r
       where r.load_id=l.id and r.owner_id=o.carrier_user_id and r.state='preparing'
         and r.resolved_at is null and r.recipient=rr_lease_private.pickup_bol_recipient(l))))
$function$;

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
  if exists(select from rr_dispatch_private.broker_mail_holds where job_id=p_job_id and event=p_event) then
    return '{"mode":"held"}'::jsonb;
  end if;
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
  if exists(select from rr_dispatch_private.broker_mail_holds where job_id=p_job_id and event=p_event) then
    return '{"mode":"held"}'::jsonb;
  end if;
  -- Do not pin an unthreaded fallback even on a retry. Keep old snapshots for history.
  if route_->>'mode' is distinct from 'thread' or route_#>>'{thread,source}'='confirmed_arrival'
     or coalesce(route_#>>'{thread,conversationId}','')='' or coalesce(route_#>>'{thread,messageId}','')=''
     or coalesce(route_#>>'{thread,internetMessageId}','') !~ '^<[^<>[:space:]]+@[^<>[:space:]]+>$'
    then return '{"mode":"held"}'::jsonb;end if;
  select * into old_ from rr_dispatch_private.broker_mail_route_snapshots where event=p_event and job_id=p_job_id;
  if found then return old_.route;end if;
  if not exists(select from rr_dispatch_private.broker_mail_routes r where r.load_id=p_load_id
    and r.route_reason is null and r.source_conversation=route_#>>'{thread,conversationId}'
    and r.settings->p_event=route_) then return '{"mode":"held"}'::jsonb;end if;
  insert into rr_dispatch_private.broker_mail_route_snapshots(event,job_id,load_id,load_number,broker_email,route)
    values(p_event,p_job_id,p_load_id,ctx->>'loadNumber',lower(p_recipient),route_);
  return route_;
end $function$;

CREATE OR REPLACE FUNCTION rr_lease_private.stop_broker_team(p_load_id uuid, p_stop_key text, p_event text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
 actor_ uuid:=auth.uid(); l public.rr_lease_loads; direct_ text; selected_ jsonb;
 owner_ uuid; kind_ text; submitted_ boolean:=false; arr_ rr_lease_private.driver_stop_arrivals;
begin
 if actor_ is null or p_event is null or p_event not in ('arrival','finish') then return null;end if;
 select src.* into l from public.rr_lease_loads src
 join public.rr_lease_operators o on o.id=src.operator_id
 join auth.users u on u.id=actor_ and u.email_confirmed_at is not null
 where src.id=p_load_id and src.load_type='FREIGHT' and src.cancelled_at is null
 and src.status in ('assigned','picked_up','delivered') and src.load_number !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
 and o.company_archived_at is null and o.carrier_user_id=rr_dispatch_private.broker_watch_owner()
 and (o.carrier_user_id=actor_ or (o.workspace_kind='leased' and o.driver_user_id=actor_))
 and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=src.id);
 if not found then return null;end if;
 select s->>'kind' into kind_ from rr_lease_private.route_stops(l) s where s->>'key'=p_stop_key;
 if kind_ is null or kind_ not in ('pickup','delivery') then return null;end if;
 owner_:=rr_dispatch_private.broker_watch_owner();
 direct_:=rr_lease_private.pickup_bol_recipient(l);
 if direct_ is null then return jsonb_build_object('state','missing');end if;
 if p_event='arrival' then
   select * into arr_ from rr_lease_private.driver_stop_arrivals a where a.load_id=l.id and a.stop_key=p_stop_key
     and a.carrier_user_id=owner_ and a.kind=kind_ order by a.arrived_at desc limit 1;
   if found then
     if arr_.broker_status is null or arr_.broker_status='review' then return jsonb_build_object('state','unsent');end if;
     if arr_.broker_recipient is distinct from direct_ then return null;end if;
     select s.route into selected_ from rr_dispatch_private.broker_mail_route_snapshots s
      where s.load_id=l.id and s.job_id=arr_.id and s.event=kind_||'_arrival' and s.load_number=l.load_number and s.broker_email=direct_;
     submitted_:=coalesce(arr_.broker_status='accepted',false);
   end if;
 end if;
 if selected_ is null and not submitted_ then
   select r.settings->(case when p_event='arrival' then kind_||'_arrival' when kind_='delivery' then 'pod' else 'pickup_documents' end) into selected_
   from rr_dispatch_private.broker_mail_routes r where r.load_id=l.id and r.broker_email=direct_ and r.owner_id=owner_
     and r.load_number=l.load_number and r.source_conversation is not null and r.route_reason is null
     and (r.settings#>>'{pod,thread,source}') is distinct from 'confirmed_arrival';
 end if;
 return jsonb_build_object('state',case when submitted_ then 'submitted' else 'preview' end,
   'assigned',direct_,'to',coalesce(selected_#>'{thread,to}','[]'::jsonb),
   'cc',coalesce(selected_#>'{thread,cc}','[]'::jsonb),'threaded',coalesce(selected_->>'mode'='thread',false));
end $function$;
