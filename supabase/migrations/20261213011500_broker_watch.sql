-- Broker mailbox monitoring uses a separate, explicit office-owner consent.
-- The existing Outlook grant proves capability, not permission for this purpose.
begin;
set local lock_timeout='4s';
create table rr_dispatch_private.broker_watch_authorization(
  owner_id uuid primary key references auth.users(id) on delete cascade,
  mailbox text not null unique check(mailbox='nartaexpress@hotmail.com'),
  subject_id text not null,
  grant_id uuid not null,
  enabled_at timestamptz not null default clock_timestamp()
);
create table rr_dispatch_private.broker_watch_state(
  owner_id uuid primary key references auth.users(id) on delete cascade,
  checked_through timestamptz not null default clock_timestamp()-interval '1 day',
  next_run timestamptz not null default clock_timestamp(),
  last_success timestamptz, error_code text, ticket_hash bytea, ticket_expires timestamptz,
  lease_id uuid, lease_until timestamptz, window_end timestamptz
);
create table rr_dispatch_private.broker_watch_messages(
  owner_id uuid not null references auth.users(id) on delete cascade,
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  message_id text not null check(length(message_id) between 1 and 2048),
  subject text not null check(length(subject)<=300), sender text not null check(length(sender)<=320),
  received_at timestamptz not null, sender_matched boolean not null, has_attachments boolean not null,
  discovered_at timestamptz not null default clock_timestamp(),
  primary key(owner_id,load_id,message_id)
);
alter table rr_dispatch_private.broker_watch_authorization enable row level security;
alter table rr_dispatch_private.broker_watch_state enable row level security;
alter table rr_dispatch_private.broker_watch_messages enable row level security;
revoke all on rr_dispatch_private.broker_watch_authorization,rr_dispatch_private.broker_watch_state,
  rr_dispatch_private.broker_watch_messages from public,anon,authenticated,service_role;

create function rr_dispatch_private.broker_watch_owner()
returns uuid language sql stable security invoker set search_path='' as $fn$
  select a.owner_id from rr_dispatch_private.broker_watch_authorization a
  join rr_lease_private.operator_mail_sender s on s.singleton and s.sender_email=a.mailbox
    and s.grant_id=a.grant_id and s.subject_id=a.subject_id and s.invoice_drafts_consent
  join rr_lease_private.carrier_intake_mailboxes m on m.carrier_user_id=a.owner_id and m.email=a.mailbox
  join auth.users u on u.id=a.owner_id and lower(u.email)=a.mailbox and u.email_confirmed_at is not null
  where not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false)
    and to_jsonb(u)->>'deleted_at' is null
    and coalesce((to_jsonb(u)->>'banned_until')::timestamptz<=clock_timestamp(),true)
$fn$;

create function rr_dispatch_private.broker_watch_enable(p_enabled boolean)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(true);
begin
  if office<>auth.uid() or p_enabled is null then raise exception 'Office owner required.' using errcode='42501';end if;
  if not p_enabled then
    delete from rr_dispatch_private.broker_watch_authorization where owner_id=office;
    update rr_dispatch_private.broker_watch_state set lease_id=null,lease_until=null,ticket_hash=null,ticket_expires=null,window_end=null
      where owner_id=office;
    return true;
  end if;
  insert into rr_dispatch_private.broker_watch_authorization(owner_id,mailbox,subject_id,grant_id)
    select u.id,m.email,s.subject_id,s.grant_id from auth.users u
    join rr_lease_private.carrier_intake_mailboxes m on m.carrier_user_id=u.id and m.email=lower(u.email)
    join rr_lease_private.operator_mail_sender s on s.singleton and s.sender_email=m.email
    where u.id=office and u.email_confirmed_at is not null and m.email='nartaexpress@hotmail.com'
      and s.invoice_drafts_consent and s.grant_id is not null and nullif(s.subject_id,'') is not null
    on conflict(owner_id) do update set subject_id=excluded.subject_id,grant_id=excluded.grant_id,enabled_at=clock_timestamp();
  if rr_dispatch_private.broker_watch_owner() is distinct from office then return false;end if;
  insert into rr_dispatch_private.broker_watch_state(owner_id) values(office)
    on conflict(owner_id) do update set next_run=clock_timestamp();
  return true;
end $fn$;

create function rr_dispatch_private.broker_watch_status()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false);
  enabled boolean:=coalesce(rr_dispatch_private.broker_watch_owner()=office,false);
  available boolean; info rr_dispatch_private.broker_watch_state; alerts jsonb;
begin
  select exists(select from rr_lease_private.operator_mail_sender s
    join rr_lease_private.carrier_intake_mailboxes m on m.email=s.sender_email and m.carrier_user_id=office
    join auth.users u on u.id=office and lower(u.email)=m.email and u.email_confirmed_at is not null
    where s.singleton and s.sender_email='nartaexpress@hotmail.com' and s.invoice_drafts_consent and s.grant_id is not null) into available;
  select * into info from rr_dispatch_private.broker_watch_state where owner_id=office;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into alerts from (
    select l.id as "loadId",l.operator_id as "operatorId",l.load_number as "loadNumber",
      o.driver_name as "driverName",count(*) as count,max(m.received_at) as "latestAt",
      bool_or(not m.sender_matched) as "senderReview"
    from rr_dispatch_private.broker_watch_messages m join public.rr_lease_loads l on l.id=m.load_id
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office and o.company_archived_at is null
    where m.owner_id=office and l.status in ('assigned','picked_up') and l.cancelled_at is null
      and not exists(select from jsonb_array_elements(coalesce(l.steps,'[]'::jsonb)) s
        where jsonb_typeof(s->'brokerRequirementReview'->'messageIds')='array'
        and (s->'brokerRequirementReview'->'messageIds') ? m.message_id)
    group by l.id,l.operator_id,l.load_number,o.driver_name order by max(m.received_at) desc limit 60
  ) x;
  return jsonb_build_object('enabled',enabled,'available',available,'owner',office=auth.uid(),
    'lastChecked',info.last_success,'checkedThrough',info.checked_through,'error',info.error_code,'alerts',alerts);
end $fn$;

-- Conservative scheduling: unknown appointment timestamps stay on the
-- faster interval; a written window never becomes a guessed instant.
create function rr_dispatch_private.broker_watch_delay(p_owner uuid,p_stamp timestamptz)
returns interval language sql stable security invoker set search_path='' as $fn$
  select case when count(*)=0 then null
    when bool_or(l.pickup_at is null and l.status='assigned' or l.delivery_at is null
      or (l.status='assigned' and l.pickup_at between p_stamp-interval '2 hours' and p_stamp+interval '2 hours')
      or l.delivery_at between p_stamp-interval '2 hours' and p_stamp+interval '2 hours'
      or exists(select from jsonb_array_elements(coalesce(l.steps,'[]'::jsonb)) s
        where lower(s->>'kind') in ('pickup','delivery') and
          case when nullif(s->>'at','') is null then true
            when s->>'at' ~ '^20[0-9]{2}-[0-9]{2}-[0-9]{2}T' then
              (s->>'at')::timestamptz between p_stamp-interval '2 hours' and p_stamp+interval '2 hours'
            else true end))
    then interval '15 minutes' else interval '30 minutes' end
  from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
  where o.carrier_user_id=p_owner and o.company_archived_at is null and l.load_type='FREIGHT'
    and l.cancelled_at is null and l.status in ('assigned','picked_up') and l.load_number !~* '^TEST[-_]'
$fn$;

create function rr_dispatch_private.wake_broker_watch()
returns void language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.broker_watch_owner(); ticket text; stamp timestamptz:=clock_timestamp();
  delay_ interval;
begin
  if office is null then return;end if;
  delay_:=rr_dispatch_private.broker_watch_delay(office,stamp);
  if delay_ is null then return;end if;
  ticket:=encode(extensions.gen_random_bytes(32),'hex');
  update rr_dispatch_private.broker_watch_state set ticket_hash=extensions.digest(ticket,'sha256'),ticket_expires=stamp+interval '90 seconds'
    where owner_id=office and (next_run<=stamp or (error_code is null and last_success<=stamp-delay_))
      and (lease_until is null or lease_until<=stamp) and (ticket_expires is null or ticket_expires<=stamp);
  if found then
    perform net.http_post(url:='https://ghwkcgczuwctzxsxmqzx.supabase.co/functions/v1/rr-broker-watch',
      body:=jsonb_build_object('ticket',ticket),timeout_milliseconds:=100000);
  end if;
end $fn$;

create function rr_dispatch_private.broker_watch_claim(p_ticket text)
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
      and l.cancelled_at is null and l.status in ('assigned','picked_up') and l.load_number !~* '^TEST[-_]'
    order by l.updated_at desc limit 61
  ) x;
  return jsonb_build_object('lease',lease_,'from',state_.checked_through-interval '5 minutes','through',through_,'loads',loads_);
end $fn$;

-- Service-only. The manual route must verify the caller JWT first and pass the
-- authenticated owner; scheduled requests must hold the unexpired lease.
create function rr_dispatch_private.broker_watch_grant(p_actor uuid,p_lease uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.broker_watch_owner();
begin
  if office is null or (p_actor is null)=(p_lease is null) then return null;end if;
  if p_actor is not null and p_actor<>office then return null;end if;
  if p_lease is not null and not exists(select from rr_dispatch_private.broker_watch_state
    where owner_id=office and lease_id=p_lease and lease_until>clock_timestamp()) then return null;end if;
  return (select jsonb_build_object('sender',a.mailbox,'subject',a.subject_id,'revision',s.revision,'refresh',v.decrypted_secret)
    from rr_dispatch_private.broker_watch_authorization a
    join rr_lease_private.operator_mail_sender s on s.singleton and s.grant_id=a.grant_id and s.subject_id=a.subject_id
      and s.sender_email=a.mailbox and s.invoice_drafts_consent
    join vault.decrypted_secrets v on v.id=s.grant_id where a.owner_id=office);
end $fn$;

create function rr_dispatch_private.broker_watch_finish(p_lease uuid,p_matches jsonb,p_error text)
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
        where l.id=lid and l.status in ('assigned','picked_up') and l.cancelled_at is null and o.company_archived_at is null
        on conflict do nothing;
    end loop;
    update rr_dispatch_private.broker_watch_state set checked_through=state_.window_end,last_success=clock_timestamp(),
      error_code=null,next_run=clock_timestamp()+coalesce(rr_dispatch_private.broker_watch_delay(office,clock_timestamp()),interval '30 minutes'),lease_id=null,lease_until=null,window_end=null where owner_id=office;
  else
    if p_error!~'^[a-z0-9_]{1,60}$' then raise exception 'Invalid broker watch error.';end if;
    update rr_dispatch_private.broker_watch_state set error_code=p_error,next_run=clock_timestamp()+interval '15 minutes',
      lease_id=null,lease_until=null,window_end=null where owner_id=office;
  end if;
  return true;
end $fn$;

create function public.rr_company_broker_watch_enable(p_enabled boolean) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_watch_enable(p_enabled) $fn$;
create function public.rr_company_broker_watch_status() returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_watch_status() $fn$;
create function public.rr_broker_watch_claim(p_ticket text) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_watch_claim(p_ticket) $fn$;
create function public.rr_broker_watch_grant(p_actor uuid,p_lease uuid) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_watch_grant(p_actor,p_lease) $fn$;
create function public.rr_broker_watch_finish(p_lease uuid,p_matches jsonb,p_error text) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_watch_finish(p_lease,p_matches,p_error) $fn$;
revoke all on function rr_dispatch_private.broker_watch_owner(),rr_dispatch_private.broker_watch_enable(boolean),
  rr_dispatch_private.broker_watch_status(),rr_dispatch_private.broker_watch_delay(uuid,timestamptz),rr_dispatch_private.wake_broker_watch(),rr_dispatch_private.broker_watch_claim(text),
  rr_dispatch_private.broker_watch_grant(uuid,uuid),rr_dispatch_private.broker_watch_finish(uuid,jsonb,text),
  public.rr_company_broker_watch_enable(boolean),public.rr_company_broker_watch_status(),public.rr_broker_watch_claim(text),
  public.rr_broker_watch_grant(uuid,uuid),public.rr_broker_watch_finish(uuid,jsonb,text) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_watch_enable(boolean),rr_dispatch_private.broker_watch_status(),
  public.rr_company_broker_watch_enable(boolean),public.rr_company_broker_watch_status() to authenticated;
grant usage on schema rr_dispatch_private to service_role;
grant execute on function rr_dispatch_private.broker_watch_claim(text),rr_dispatch_private.broker_watch_grant(uuid,uuid),
  rr_dispatch_private.broker_watch_finish(uuid,jsonb,text),public.rr_broker_watch_claim(text),
  public.rr_broker_watch_grant(uuid,uuid),public.rr_broker_watch_finish(uuid,jsonb,text) to service_role;
-- No connection is activated merely by deploying this migration. The cron job
-- is idle until the verified office owner enables Broker Watch.
select cron.schedule('rr-broker-watch','*/15 * * * *','select rr_dispatch_private.wake_broker_watch()');
notify pgrst,'reload schema';
commit;
