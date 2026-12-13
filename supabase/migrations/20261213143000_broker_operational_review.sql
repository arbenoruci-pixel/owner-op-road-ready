-- Automatic broker evidence intake, independent of driver/logbook/billing writes.
begin;
set local lock_timeout='4s';
create table rr_dispatch_private.broker_operational_review(
  owner_id uuid not null references auth.users(id) on delete cascade,
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  message_id text not null check(length(message_id) between 1 and 2048),
  sender text not null check(length(sender) between 1 and 320),
  received_at timestamptz not null,
  items jsonb not null default '[]' check(jsonb_typeof(items)='array'),
  analyzed_at timestamptz, attempts integer not null default 0,
  next_attempt timestamptz not null default clock_timestamp(), error_code text,
  primary key(owner_id,load_id,message_id)
);
create index broker_operational_pending on rr_dispatch_private.broker_operational_review(owner_id,next_attempt,received_at) where analyzed_at is null;
alter table rr_dispatch_private.broker_operational_review enable row level security;
revoke all on rr_dispatch_private.broker_operational_review from public,anon,authenticated,service_role;

create function rr_dispatch_private.broker_operational_queue(p_lease uuid,p_matches jsonb)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease);
begin
  if office is null then return null;end if;
  if jsonb_typeof(p_matches) is distinct from 'array' or jsonb_array_length(p_matches)>300 or octet_length(p_matches::text)>1000000 then raise exception 'Invalid review input';end if;
  insert into rr_dispatch_private.broker_operational_review(owner_id,load_id,message_id,sender,received_at)
    select office,l.id,m->>'messageId',lower(m->>'sender'),(m->>'receivedAt')::timestamptz
    from jsonb_array_elements(p_matches) m join public.rr_lease_loads l on l.id::text=m->>'loadId'
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
    where o.company_archived_at is null and l.cancelled_at is null and l.load_type='FREIGHT'
      and (l.status in ('assigned','picked_up') or (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days'))
      and l.load_number !~* '^TEST[-_]' and coalesce(length(m->>'messageId'),0) between 1 and 2048
      and coalesce(length(m->>'sender'),0) between 1 and 320
      and (m->'senderMatched'='true'::jsonb or (lower(m->>'sender')='noreply@truckertools.com' and m->>'subject'~*'load track'))
      and lower(m->>'sender') not in ('docs@nartaexpress.com','nartaexpress@hotmail.com')
      and nullif(m->>'receivedAt','') is not null
    on conflict do nothing;
  insert into rr_dispatch_private.broker_operational_review(owner_id,load_id,message_id,sender,received_at)
    select office,m.load_id,m.message_id,m.sender,m.received_at
    from rr_dispatch_private.broker_watch_messages m join public.rr_lease_loads l on l.id=m.load_id
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
    where m.owner_id=office and m.received_at>clock_timestamp()-interval '48 hours'
      and (m.sender_matched or (m.sender='noreply@truckertools.com' and m.subject~*'load track'))
      and o.company_archived_at is null and l.cancelled_at is null and l.load_type='FREIGHT'
      and (l.status in ('assigned','picked_up') or (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days'))
    on conflict do nothing;
  return (select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) from (
    select a.load_id as "loadId",a.message_id as "messageId",a.sender,l.load_number as "loadNumber",
      coalesce(nullif(l.broker_rules->>'brokerEmail',''),(select min(s->>'brokerEmail') from jsonb_array_elements(coalesce(l.steps,'[]')) s where lower(s->>'title')='broker contact'),'') as "brokerEmail"
    from rr_dispatch_private.broker_operational_review a join public.rr_lease_loads l on l.id=a.load_id
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
    where a.owner_id=office and a.analyzed_at is null and a.attempts<3 and a.next_attempt<=clock_timestamp()
      and o.company_archived_at is null and l.cancelled_at is null
      and (l.status in ('assigned','picked_up') or (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days'))
    order by a.received_at desc,a.message_id limit 8
  ) x);
end $fn$;

create function rr_dispatch_private.broker_operational_record(p_lease uuid,p_load_id uuid,p_message_id text,p_items jsonb,p_error text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease);
begin
  if office is null then return false;end if;
  if p_error is not null then
    if p_error !~ '^[a-z0-9_]{1,60}$' then raise exception 'Invalid error';end if;
    update rr_dispatch_private.broker_operational_review set attempts=attempts+1,error_code=p_error,next_attempt=clock_timestamp()+interval '15 minutes'
      where owner_id=office and load_id=p_load_id and message_id=p_message_id and analyzed_at is null;
    return found;
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items)>12 or octet_length(p_items::text)>24000 or exists(
    select from jsonb_array_elements(p_items) i where coalesce(length(i->>'quote'),0) not between 4 and 500
      or coalesce(i->>'key','')!~'^[0-9a-f]{64}$' or coalesce(i->>'origin','') not in ('local','learned','ai','unclassified')
      or coalesce(i->>'category','?') not in ('','pickup_ref','appointment','tracking','driver_hours','truck_photos','pre_cool','temperature','count_check','securement','loaded_documents','scale','updates','delay','delivery','pod','lumper','detention','fee','billing','dispatch','other')
      or (i->>'origin'='unclassified')<>(i->>'category'='')
      or (select count(*) from jsonb_object_keys(i))<>4
  ) then raise exception 'Invalid review evidence';end if;
  update rr_dispatch_private.broker_operational_review set items=p_items,analyzed_at=clock_timestamp(),error_code=null
    where owner_id=office and load_id=p_load_id and message_id=p_message_id and analyzed_at is null;
  return found;
end $fn$;

create function rr_dispatch_private.broker_operational_memory(p_lease uuid,p_keys text[])
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease);
begin
  if office is null or p_keys is null or cardinality(p_keys)>120 or exists(select from unnest(p_keys) k where k !~ '^[0-9a-f]{64}$' or k is null) then return null;end if;
  return coalesce((select jsonb_object_agg(pattern_key,category) from rr_dispatch_private.broker_requirement_memory where owner_id=office and pattern_key=any(p_keys)),'{}');
end $fn$;

create function rr_dispatch_private.broker_operational_inbox()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false);
begin
  if office is distinct from auth.uid() then raise exception 'Office owner required' using errcode='42501';end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x."receivedAt" desc) from (
    select distinct on (a.load_id,lower(i->>'quote')) a.load_id as "loadId",l.load_number as "loadNumber",l.operator_id as "operatorId",o.driver_name as "driverName",
      a.message_id as "messageId",a.sender,a.received_at as "receivedAt",i->>'quote' as quote,i->>'key' as key,
      i->>'category' as category,i->>'origin' as origin
    from rr_dispatch_private.broker_operational_review a join public.rr_lease_loads l on l.id=a.load_id
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
    cross join lateral jsonb_array_elements(a.items) i
    where a.owner_id=office and a.analyzed_at is not null and a.received_at>clock_timestamp()-interval '7 days'
      and o.company_archived_at is null and l.cancelled_at is null and
      not exists(select from jsonb_array_elements(coalesce(l.steps,'[]')) s where (s->'brokerRequirementReview'->'messageIds') ? a.message_id)
    order by a.load_id,lower(i->>'quote'),a.received_at desc
  ) x),'[]');
end $fn$;

-- The scheduled Edge worker has no Vercel model credential. This one-use,
-- hash-bound capability lets the existing project's AI Gateway classify a
-- normalized batch without sharing a service key or mailbox credential.
create table rr_dispatch_private.broker_operational_ai_tickets(
  ticket_hash bytea primary key,owner_id uuid not null,lease_id uuid not null,
  payload_hash text not null check(payload_hash~'^[a-f0-9]{64}$'),expires_at timestamptz not null
);
alter table rr_dispatch_private.broker_operational_ai_tickets enable row level security;
revoke all on rr_dispatch_private.broker_operational_ai_tickets from public,anon,authenticated,service_role;
create function rr_dispatch_private.broker_operational_ai_issue(p_lease uuid,p_hash text)
returns text language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); ticket text; day_ date:=(clock_timestamp() at time zone 'UTC')::date;
begin
  if office is null or coalesce(p_hash,'')!~'^[a-f0-9]{64}$' then return null;end if;
  -- Local rules and memory keep running with the paid provider paused.
  if to_regclass('rr_ai_private.control') is null then return null;end if;
  if not exists(select 1 from rr_ai_private.control c where c.owner_id=office and c.enabled) then return null;end if;
  if exists(select from rr_dispatch_private.broker_requirement_ai_budget where owner_id=office and budget_day=day_ and attempts>=3) then return null;end if;
  delete from rr_dispatch_private.broker_operational_ai_tickets where expires_at<=clock_timestamp();
  ticket:=encode(extensions.gen_random_bytes(32),'hex');
  insert into rr_dispatch_private.broker_operational_ai_tickets values(extensions.digest(ticket,'sha256'),office,p_lease,p_hash,clock_timestamp()+interval '60 seconds');
  return ticket;
end $fn$;
create function rr_dispatch_private.broker_operational_ai_consume(p_ticket text,p_hash text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid; day_ date:=(clock_timestamp() at time zone 'UTC')::date;
begin
  if coalesce(p_ticket,'')!~'^[a-f0-9]{64}$' or coalesce(p_hash,'')!~'^[a-f0-9]{64}$' then return false;end if;
  delete from rr_dispatch_private.broker_operational_ai_tickets t
    where t.ticket_hash=extensions.digest(p_ticket,'sha256') and t.payload_hash=p_hash and t.expires_at>clock_timestamp()
      and t.owner_id=rr_dispatch_private.rate_mail_lease(t.lease_id)
    returning t.owner_id into office;
  if office is null then return false;end if;
  insert into rr_dispatch_private.broker_requirement_ai_budget as b(owner_id,budget_day,attempts)
    values(office,day_,1) on conflict(owner_id,budget_day) do update set attempts=b.attempts+1 where b.attempts<3;
  return found;
end $fn$;
create function public.rr_broker_operational_queue(p_lease uuid,p_matches jsonb) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_operational_queue(p_lease,p_matches) $fn$;
create function public.rr_broker_operational_record(p_lease uuid,p_load_id uuid,p_message_id text,p_items jsonb,p_error text) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_operational_record(p_lease,p_load_id,p_message_id,p_items,p_error) $fn$;
create function public.rr_broker_operational_memory(p_lease uuid,p_keys text[]) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_operational_memory(p_lease,p_keys) $fn$;
create function public.rr_company_broker_operational_inbox() returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_operational_inbox() $fn$;
create function public.rr_broker_operational_ai_issue(p_lease uuid,p_hash text) returns text language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_operational_ai_issue(p_lease,p_hash) $fn$;
-- Public entry point returns only a boolean. No schema usage, private records,
-- or service credentials are granted to anonymous callers.
create function public.rr_broker_operational_ai_consume(p_ticket text,p_hash text) returns boolean language sql security definer set search_path='' as $fn$ select rr_dispatch_private.broker_operational_ai_consume(p_ticket,p_hash) $fn$;
revoke all on function rr_dispatch_private.broker_operational_queue(uuid,jsonb),rr_dispatch_private.broker_operational_record(uuid,uuid,text,jsonb,text),rr_dispatch_private.broker_operational_memory(uuid,text[]),rr_dispatch_private.broker_operational_inbox(),rr_dispatch_private.broker_operational_ai_issue(uuid,text),rr_dispatch_private.broker_operational_ai_consume(text,text),public.rr_broker_operational_queue(uuid,jsonb),public.rr_broker_operational_record(uuid,uuid,text,jsonb,text),public.rr_broker_operational_memory(uuid,text[]),public.rr_company_broker_operational_inbox(),public.rr_broker_operational_ai_issue(uuid,text),public.rr_broker_operational_ai_consume(text,text) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_operational_queue(uuid,jsonb),rr_dispatch_private.broker_operational_record(uuid,uuid,text,jsonb,text),rr_dispatch_private.broker_operational_memory(uuid,text[]),rr_dispatch_private.broker_operational_ai_issue(uuid,text),public.rr_broker_operational_queue(uuid,jsonb),public.rr_broker_operational_record(uuid,uuid,text,jsonb,text),public.rr_broker_operational_memory(uuid,text[]),public.rr_broker_operational_ai_issue(uuid,text) to service_role;
grant execute on function rr_dispatch_private.broker_operational_inbox(),public.rr_company_broker_operational_inbox() to authenticated;
grant execute on function public.rr_broker_operational_ai_consume(text,text) to anon,authenticated;


create or replace function rr_dispatch_private.broker_watch_claim(p_ticket text)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.broker_watch_owner(); stamp timestamptz:=clock_timestamp();
  state_ rr_dispatch_private.broker_watch_state; lease_ uuid:=gen_random_uuid(); through_ timestamptz; loads_ jsonb;
begin
  if office is null or coalesce(p_ticket,'')!~'^[a-f0-9]{64}$' then return null;end if;
  select * into state_ from rr_dispatch_private.broker_watch_state where owner_id=office and ticket_expires>stamp
    and ticket_hash=extensions.digest(p_ticket,'sha256') and (lease_until is null or lease_until<=stamp) for update;
  if not found then return null;end if;
  through_:=least(stamp,state_.checked_through+interval '1 day');
  update rr_dispatch_private.broker_watch_state set ticket_hash=null,ticket_expires=null,lease_id=lease_,
    lease_until=stamp+interval '3 minutes',window_end=through_ where owner_id=office;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into loads_ from (
    select l.id,l.load_number as number,coalesce(nullif(l.broker_rules->>'brokerEmail',''),
      (select case when count(distinct s->>'brokerEmail')=1 then min(s->>'brokerEmail') end
       from jsonb_array_elements(coalesce(l.steps,'[]'::jsonb)) s where lower(s->>'title')='broker contact'),
      '') as "brokerEmail"
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where o.carrier_user_id=office and o.company_archived_at is null and l.load_type='FREIGHT'
      and l.cancelled_at is null and (l.status in ('assigned','picked_up') or (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days')) and l.load_number !~* '^TEST[-_]'
    order by (l.status in ('assigned','picked_up')) desc,l.updated_at desc limit 61
  ) x;
  return jsonb_build_object('lease',lease_,'from',state_.checked_through-interval '5 minutes','through',through_,'loads',loads_,
    'rateFrom',case when state_.rate_intake_started then state_.checked_through-interval '5 minutes'
      else least(state_.checked_through-interval '5 minutes',stamp-interval '1 day') end);
end $fn$;
create or replace function rr_dispatch_private.broker_watch_finish(p_lease uuid,p_matches jsonb,p_error text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.broker_watch_owner(); state_ rr_dispatch_private.broker_watch_state; m jsonb; lid uuid;
begin
  if office is null or p_lease is null then return false;end if;
  select * into state_ from rr_dispatch_private.broker_watch_state where owner_id=office and lease_id=p_lease and lease_until>clock_timestamp() for update;
  if not found then return false;end if;
  if p_error is null then
    if jsonb_typeof(p_matches) is distinct from 'array' or jsonb_array_length(p_matches)>300 or octet_length(p_matches::text)>1000000 then
      raise exception 'Invalid broker watch result.';
    end if;
    for m in select value from jsonb_array_elements(p_matches) loop
      if coalesce(m->>'loadId','')!~'^[a-f0-9-]{36}$' or coalesce(length(m->>'messageId'),0) not between 1 and 2048
        or coalesce(length(m->>'sender'),0) not between 1 and 320 or coalesce(length(m->>'subject'),301)>300
        or jsonb_typeof(m->'senderMatched') is distinct from 'boolean' or jsonb_typeof(m->'hasAttachments') is distinct from 'boolean'
        then raise exception 'Invalid broker message metadata.';end if;
      lid:=(m->>'loadId')::uuid;
      insert into rr_dispatch_private.broker_watch_messages(owner_id,load_id,message_id,subject,sender,received_at,sender_matched,has_attachments)
        select office,l.id,m->>'messageId',m->>'subject',m->>'sender',(m->>'receivedAt')::timestamptz,
          (m->>'senderMatched')::boolean,(m->>'hasAttachments')::boolean
        from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
        where l.id=lid and (l.status in ('assigned','picked_up') or (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days')) and l.cancelled_at is null and o.company_archived_at is null
        on conflict do nothing;
    end loop;
    update rr_dispatch_private.broker_watch_state set checked_through=state_.window_end,last_success=clock_timestamp(),
      error_code=null,next_run=date_bin(interval '15 minutes',clock_timestamp(),'2000-01-01'::timestamptz)+coalesce(rr_dispatch_private.broker_watch_delay(office,clock_timestamp()),interval '30 minutes'),lease_id=null,lease_until=null,window_end=null where owner_id=office;
  else
    if p_error!~'^[a-z0-9_]{1,60}$' then raise exception 'Invalid broker watch error.';end if;
    update rr_dispatch_private.broker_watch_state set error_code=p_error,next_run=clock_timestamp()+interval '15 minutes',
      lease_id=null,lease_until=null,window_end=null where owner_id=office;
  end if;
  return true;
end $fn$;
notify pgrst,'reload schema';
commit;
