-- Proactive operations: one durable reminder or narrow broker-name reply per
-- verified current evidence. No changes to load workflow, documents, HOS or pay.
begin;
set local lock_timeout='4s';
create table rr_dispatch_private.broker_name_reply_settings(
 owner_id uuid primary key references auth.users(id) on delete cascade,
 enabled boolean not null default false,
 enabled_at timestamptz not null default clock_timestamp()
);
create table rr_dispatch_private.proactive_operations_mail(
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null references auth.users(id) on delete cascade,
 load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
 operator_id uuid not null references public.rr_lease_operators(id) on delete cascade,
 driver_id uuid not null references auth.users(id) on delete cascade,
 kind text not null check(kind in ('requirement_reminder','pickup_progress','delivery_progress','broker_driver_name')),
 source_key text not null check(source_key~'^[0-9a-f]{64}$'),
 stop_key text,
 message_id text,
 created_at timestamptz not null default clock_timestamp(),
 status text not null default 'queued' check(status in ('queued','submitting','accepted','unknown','failed')),
 claim_lease uuid,
 claimed_at timestamptz,
 finished_at timestamptz,
 provider_id uuid,
 unique(owner_id,load_id,source_key)
);
alter table rr_dispatch_private.broker_name_reply_settings enable row level security;
alter table rr_dispatch_private.proactive_operations_mail enable row level security;
revoke all on rr_dispatch_private.broker_name_reply_settings,rr_dispatch_private.proactive_operations_mail from public,anon,authenticated,service_role;
create index proactive_mail_pending on rr_dispatch_private.proactive_operations_mail(owner_id,created_at) where status='queued';
create index proactive_mail_recent on rr_dispatch_private.proactive_operations_mail(owner_id,claimed_at);

-- An exact, single-field request only. Broader driver information, phone,
-- truck/trailer, route changes, payments, and other requests require review.
create function rr_dispatch_private.is_driver_name_request(p_quote text)
returns boolean language sql immutable security invoker set search_path='' as $fn$
 select coalesce(lower(btrim(p_quote)) ~ '^(please )?(send|provide|confirm|share) (the )?(assigned )?driver(''s)? (full )?name[.!?]?$'
  or lower(btrim(p_quote)) ~ '^who is (the )?(assigned )?driver[?]$',false)
$fn$;

create function rr_dispatch_private.proactive_candidates(p_owner uuid,p_now timestamptz)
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
   -- Only one substantive extracted clause: do not answer a mixed request.
   and jsonb_array_length(m.items)=1
   and rr_dispatch_private.is_driver_name_request(m.items->0->>'quote')
)
select distinct on(c.load_id,c.source_key) c.*
from candidates c
order by c.load_id,c.source_key,c.message_id
$fn$;

create function rr_dispatch_private.broker_name_reply_set(p_enabled boolean)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(true);
begin
 if office is null or office is distinct from auth.uid() or p_enabled is null then return false;end if;
 if p_enabled and office is distinct from rr_dispatch_private.broker_watch_owner() then return false;end if;
 insert into rr_dispatch_private.broker_name_reply_settings as s(owner_id,enabled,enabled_at)
 values(office,p_enabled,clock_timestamp())
 on conflict(owner_id) do update set enabled=excluded.enabled,enabled_at=case when s.enabled=excluded.enabled then s.enabled_at else excluded.enabled_at end;
 return true;
end $fn$;

create function rr_dispatch_private.proactive_prepare(p_lease uuid)
returns integer language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); n integer;
begin
 if office is null then return 0;end if;
 insert into rr_dispatch_private.proactive_operations_mail(owner_id,load_id,operator_id,driver_id,kind,source_key,stop_key,message_id)
 select office,c.load_id,c.operator_id,c.driver_id,c.kind,c.source_key,c.stop_key,c.message_id
 from rr_dispatch_private.proactive_candidates(office,clock_timestamp()) c
 where not exists(select 1 from rr_dispatch_private.proactive_operations_mail q where q.owner_id=office and q.load_id=c.load_id and q.source_key=c.source_key)
 order by case c.kind when 'requirement_reminder' then 0 when 'broker_driver_name' then 1 else 2 end,c.load_id,c.source_key
 limit 40 on conflict(owner_id,load_id,source_key) do nothing;
 get diagnostics n=row_count;return n;
end $fn$;

create function rr_dispatch_private.proactive_claim(p_lease uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); item record; stamp timestamptz:=clock_timestamp();
begin
 if office is null then return null;end if;
 perform pg_advisory_xact_lock(hashtextextended('narta-proactive:'||office::text,0));
 if (select count(*) from rr_dispatch_private.proactive_operations_mail q where q.owner_id=office and q.claimed_at>=stamp-interval '24 hours')>=20 then return null;end if;
 select q.id,c.kind,c.recipient,c.load_number,c.action,c.driver_name into item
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
 return jsonb_build_object('id',item.id,'kind',item.kind,'recipient',item.recipient,'loadNumber',item.load_number,'action',item.action,'driverName',item.driver_name);
end $fn$;

create function rr_dispatch_private.proactive_finish(p_lease uuid,p_id uuid,p_status text,p_provider_id uuid)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease);
begin
 if office is null or p_status is null or p_status not in ('accepted','failed','unknown') or (p_status='accepted')<>(p_provider_id is not null) then return false;end if;
 update rr_dispatch_private.proactive_operations_mail set status=p_status,provider_id=p_provider_id,finished_at=clock_timestamp()
 where owner_id=office and id=p_id and status='submitting' and claim_lease=p_lease;
 return found;
end $fn$;

create function rr_dispatch_private.proactive_status()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); stamp timestamptz:=clock_timestamp(); enabled boolean; rows_ jsonb; pending_ bigint;
begin
 if office is null or office is distinct from auth.uid() then raise insufficient_privilege;end if;
 enabled:=coalesce(office=rr_dispatch_private.broker_watch_owner(),false);
 select count(*) into pending_ from rr_dispatch_private.proactive_candidates(office,stamp) c
 where not exists(select 1 from rr_dispatch_private.proactive_operations_mail q where q.owner_id=office and q.load_id=c.load_id and q.source_key=c.source_key and q.status<>'queued');
 select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows_ from (
 select q.id,q.kind,l.load_number as "loadNumber",q.created_at as "createdAt",
 case when q.status='submitting' and q.claimed_at<stamp-interval '3 minutes' then 'unknown'
      when q.status='queued' and not exists(select 1 from rr_dispatch_private.proactive_candidates(office,stamp) c where c.load_id=q.load_id and c.source_key=q.source_key and c.message_id is not distinct from q.message_id) then 'no_longer_eligible'
      else q.status end as status
 from rr_dispatch_private.proactive_operations_mail q join public.rr_lease_loads l on l.id=q.load_id
 join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
 where q.owner_id=office order by q.created_at desc limit 20) x;
 return jsonb_build_object('enabled',enabled,'reminders',enabled and exists(select 1 from rr_dispatch_private.broker_driver_auto_settings s where s.owner_id=office and s.enabled),
 'brokerNameReply',enabled and exists(select 1 from rr_dispatch_private.broker_name_reply_settings s where s.owner_id=office and s.enabled),
 'pending',case when enabled then pending_ else 0 end,'recent',rows_,
 'rateCandidates',(select count(*) from rr_dispatch_private.rate_mail_files f where f.owner_id=office and f.filed_document_id is null));
end $fn$;
create function public.rr_company_proactive_status() returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.proactive_status() $fn$;
create function public.rr_company_broker_name_reply_set(p_enabled boolean) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_name_reply_set(p_enabled) $fn$;
create function public.rr_proactive_prepare(p_lease uuid) returns integer language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.proactive_prepare(p_lease) $fn$;
create function public.rr_proactive_claim(p_lease uuid) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.proactive_claim(p_lease) $fn$;
create function public.rr_proactive_finish(p_lease uuid,p_id uuid,p_status text,p_provider_id uuid) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.proactive_finish(p_lease,p_id,p_status,p_provider_id) $fn$;
revoke all on function rr_dispatch_private.is_driver_name_request(text),rr_dispatch_private.proactive_candidates(uuid,timestamptz),rr_dispatch_private.broker_name_reply_set(boolean),rr_dispatch_private.proactive_prepare(uuid),rr_dispatch_private.proactive_claim(uuid),rr_dispatch_private.proactive_finish(uuid,uuid,text,uuid),rr_dispatch_private.proactive_status(),public.rr_company_proactive_status(),public.rr_company_broker_name_reply_set(boolean),public.rr_proactive_prepare(uuid),public.rr_proactive_claim(uuid),public.rr_proactive_finish(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.proactive_status(),rr_dispatch_private.broker_name_reply_set(boolean),public.rr_company_proactive_status(),public.rr_company_broker_name_reply_set(boolean) to authenticated;
grant execute on function rr_dispatch_private.proactive_prepare(uuid),rr_dispatch_private.proactive_claim(uuid),rr_dispatch_private.proactive_finish(uuid,uuid,text,uuid),public.rr_proactive_prepare(uuid),public.rr_proactive_claim(uuid),public.rr_proactive_finish(uuid,uuid,text,uuid) to service_role;
notify pgrst,'reload schema';
commit;
