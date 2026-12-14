-- External driver-name replies require the complete current source message.
-- Old extracted clauses do not establish proof and remain in manual review.
begin;
set local lock_timeout='4s';
alter table rr_dispatch_private.broker_operational_review add column name_request_body text
 check(name_request_body is null or length(name_request_body) between 1 and 300);

create function rr_dispatch_private.driver_name_only_body(p_body text)
returns text language sql immutable security invoker set search_path='' as $fn$
 with normalized as (
  select btrim(regexp_replace(replace(p_body,'’',''''),'[[:space:]]+',' ','g')) body
  where p_body is not null and length(p_body) between 1 and 24000
 )
 select body from normalized where length(body)<=300 and rr_dispatch_private.is_driver_name_request(body)
$fn$;

-- Six-argument overload accepts the full bounded source. Existing five-argument
-- callers remain compatible, but cannot populate whole-message authorization.
create function rr_dispatch_private.broker_operational_record(
 p_lease uuid,p_load_id uuid,p_message_id text,p_items jsonb,p_error text,p_body text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); saved boolean;
begin
 if office is null or (p_error is null and (p_body is null or length(p_body)>24000)) then return false;end if;
 saved:=rr_dispatch_private.broker_operational_record(p_lease,p_load_id,p_message_id,p_items,p_error);
 if saved and p_error is null then
  update rr_dispatch_private.broker_operational_review set name_request_body=rr_dispatch_private.driver_name_only_body(p_body)
   where owner_id=office and load_id=p_load_id and message_id=p_message_id;
 end if;
 return saved;
end $fn$;
create function public.rr_broker_operational_record(
 p_lease uuid,p_load_id uuid,p_message_id text,p_items jsonb,p_error text,p_body text)
returns boolean language sql security invoker set search_path='' as $fn$
 select rr_dispatch_private.broker_operational_record(p_lease,p_load_id,p_message_id,p_items,p_error,p_body)
$fn$;
revoke all on function rr_dispatch_private.driver_name_only_body(text),
 rr_dispatch_private.broker_operational_record(uuid,uuid,text,jsonb,text,text),
 public.rr_broker_operational_record(uuid,uuid,text,jsonb,text,text) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_operational_record(uuid,uuid,text,jsonb,text,text),
 public.rr_broker_operational_record(uuid,uuid,text,jsonb,text,text) to service_role;

create or replace function rr_dispatch_private.proactive_candidates(p_owner uuid,p_now timestamptz)
returns table(kind text,load_id uuid,operator_id uuid,driver_id uuid,source_key text,stop_key text,message_id text,
 recipient text,load_number text,action text,driver_name text)
language sql stable security invoker set search_path='' as $fn$
with active as materialized (
 select l.id,l.operator_id,o.driver_user_id,lower(u.email) driver_email,o.driver_name,
   l.load_number,lower(btrim(coalesce(l.broker_rules->>'brokerEmail',''))) broker_email,
   l.status,greatest(coalesce(l.workflow_route_changed_at,'-infinity'::timestamptz),
       coalesce(o.arrival_driver_changed_at,'-infinity'::timestamptz)) current_since
 from public.rr_lease_loads l
 join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner and o.company_archived_at is null
 join auth.users u on u.id=o.driver_user_id
 where l.load_type='FREIGHT' and l.cancelled_at is null and l.status in ('assigned','picked_up')
   and l.load_number~'^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$' and l.load_number !~* '^TEST[-_]'
   and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and u.deleted_at is null
   and coalesce(u.banned_until<=p_now,true)
   and lower(u.email)~'^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$'
), current_stops as materialized (
 select a.*,s->>'key' sk,s->>'kind' phase,p.checked_in_at,p.handled_at,p.broker_ok_at,
 rr_lease_private.terminal_stop_rules(l,s) rules
 from active a join public.rr_lease_loads l on l.id=a.id
 join lateral rr_lease_private.route_stops(l) s on s->>'kind' in ('pickup','delivery')
 join rr_lease_private.terminal_stop_progress p on p.load_id=a.id and p.stop_key=s->>'key'
 where p.checked_in_at>=a.current_since and p.checked_in_at between p_now-interval '24 hours' and p_now
 and (s->>'kind'='pickup' or a.status='picked_up')
 and not exists(select 1 from rr_lease_private.driver_stop_completions c where c.load_id=a.id and c.stop_key=s->>'key' and c.done_at between a.current_since and p_now)
), candidates as (
 select 'requirement_reminder'::text kind,a.id load_id,a.operator_id,a.driver_user_id driver_id,
   encode(extensions.digest('requirement:'||r.id::text,'sha256'),'hex') source_key,a.sk stop_key,r.message_id,
   a.driver_email recipient,a.load_number,r.action_text action,null::text driver_name
 from current_stops a
 join rr_dispatch_private.broker_driver_requirements r on r.owner_id=p_owner and r.load_id=a.id and r.stop_key=a.sk
   and r.phase=a.phase and r.operator_id=a.operator_id and r.driver_id=a.driver_user_id
 join rr_dispatch_private.broker_driver_auto_settings s on s.owner_id=p_owner and s.enabled
 where r.mail_status='accepted' and r.provider_id is not null and r.driver_confirmed_at is null
   and r.claimed_at is not null and greatest(r.claimed_at,a.checked_in_at)<=p_now-interval '15 minutes'
   and r.created_at>=greatest(s.enabled_at,a.current_since)
   and r.source_received_at>=greatest(s.enabled_at,a.current_since,p_now-interval '24 hours')
 union all
 select case when a.phase='pickup' then 'pickup_progress' else 'delivery_progress' end,a.id,a.operator_id,a.driver_user_id,
   encode(extensions.digest(jsonb_build_array('progress',a.sk,a.driver_user_id,a.handled_at)::text,'sha256'),'hex'),
   a.sk,null::text,a.driver_email,a.load_number,null::text,null::text
 from current_stops a join rr_dispatch_private.broker_driver_auto_settings s on s.owner_id=p_owner and s.enabled
 where a.handled_at>=greatest(a.checked_in_at,a.current_since,s.enabled_at,p_now-interval '24 hours')
   and a.handled_at<=p_now-interval '15 minutes'
   and (coalesce(a.rules->>'awaitBrokerOk','false')<>'true' or
        (a.broker_ok_at>=a.handled_at and a.broker_ok_at<=p_now-interval '15 minutes'))
 union all
 select 'broker_driver_name',a.id,a.operator_id,a.driver_user_id,
   encode(extensions.digest(jsonb_build_array('broker-name',a.driver_user_id,a.broker_email,a.driver_name)::text,'sha256'),'hex'),
   null::text,m.message_id,a.broker_email,a.load_number,null::text,a.driver_name
 from active a join rr_dispatch_private.broker_name_reply_settings s on s.owner_id=p_owner and s.enabled
 join rr_dispatch_private.broker_operational_review m on m.owner_id=p_owner and m.load_id=a.id
 join rr_dispatch_private.broker_watch_messages w on w.owner_id=m.owner_id and w.load_id=m.load_id and w.message_id=m.message_id
 where m.analyzed_at is not null and m.error_code is null and w.sender_matched and not w.has_attachments
   and lower(m.sender)=a.broker_email and lower(w.sender)=a.broker_email and m.received_at=w.received_at
   and m.received_at between greatest(s.enabled_at,a.current_since,p_now-interval '24 hours') and p_now
   and a.broker_email~'^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$'
   and a.broker_email not in ('docs@nartaexpress.com','nartaexpress@hotmail.com',a.driver_email)
   and split_part(a.broker_email,'@',1) !~ '^(chain|no[._-]?reply|notifications?|support)'
   and char_length(btrim(a.driver_name)) between 2 and 100
   and a.driver_name~'^[[:alpha:]][[:alpha:] .''-]*$'
   -- Extraction is intentionally lossy and cannot authorize external mail.
   -- This proof exists only after an exact whole uniqueBody source read.
   and rr_dispatch_private.driver_name_only_body(m.name_request_body) is not null
   -- A later or simultaneous broker message can supersede this request even
   -- when its text has no recognized operational category. Fail closed.
   and not exists(select 1 from rr_dispatch_private.broker_operational_review newer
     where newer.owner_id=m.owner_id and newer.load_id=m.load_id and lower(newer.sender)=a.broker_email
       and newer.message_id<>m.message_id and newer.received_at>=m.received_at)
   and not exists(select 1 from rr_dispatch_private.broker_watch_messages newer
     where newer.owner_id=m.owner_id and newer.load_id=m.load_id and lower(newer.sender)=a.broker_email
       and newer.message_id<>m.message_id and newer.received_at>=m.received_at)
)
select distinct on(c.load_id,c.source_key) c.*
from candidates c
order by c.load_id,c.source_key,c.message_id
$fn$;

notify pgrst,'reload schema';
commit;
