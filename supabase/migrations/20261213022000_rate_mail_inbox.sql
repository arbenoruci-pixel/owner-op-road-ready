-- Read-only Outlook Rate Confirmation queue. No load, invoice, driver or
-- logbook writes. The original PDF remains in the owner's mailbox until review.
begin;
set local lock_timeout='4s';
alter table rr_dispatch_private.broker_watch_state add column rate_intake_started boolean not null default false;

create table rr_dispatch_private.rate_mail_messages(
  owner_id uuid not null references auth.users(id) on delete cascade,
  message_id text not null check(length(message_id) between 1 and 2048),
  subject text not null check(length(subject) between 1 and 300),
  sender text not null check(length(sender) between 1 and 320),
  received_at timestamptz not null,
  mode text not null check(mode in ('strong','filename')),
  discovered_at timestamptz not null default clock_timestamp(),
  scanned_at timestamptz,
  next_attempt timestamptz not null default clock_timestamp(),
  error_code text,
  primary key(owner_id,message_id)
);
create table rr_dispatch_private.rate_mail_files(
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  message_id text not null,
  attachment_id text not null check(length(attachment_id) between 1 and 2048),
  name text not null check(length(name) between 1 and 255),
  byte_size integer not null check(byte_size between 1 and 12582912),
  sha256 text check(sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  filed_document_id uuid references public.rr_lease_documents(id) on delete set null,
  foreign key(owner_id,message_id) references rr_dispatch_private.rate_mail_messages(owner_id,message_id) on delete cascade,
  unique(owner_id,message_id,attachment_id)
);
create index rate_mail_pending on rr_dispatch_private.rate_mail_messages(owner_id,next_attempt) where scanned_at is null;
create index rate_mail_unfiled on rr_dispatch_private.rate_mail_files(owner_id) where filed_document_id is null;
alter table rr_dispatch_private.rate_mail_messages enable row level security;
alter table rr_dispatch_private.rate_mail_files enable row level security;
revoke all on rr_dispatch_private.rate_mail_messages,rr_dispatch_private.rate_mail_files from public,anon,authenticated,service_role;

create function rr_dispatch_private.rate_mail_lease(p_lease uuid)
returns uuid language sql stable security invoker set search_path='' as $fn$
  select s.owner_id from rr_dispatch_private.broker_watch_state s
  where s.owner_id=rr_dispatch_private.broker_watch_owner() and s.lease_id=p_lease and s.lease_until>clock_timestamp()
$fn$;

create function rr_dispatch_private.rate_mail_discover(p_lease uuid,p_messages jsonb)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); m jsonb;
begin
  if office is null then return false;end if;
  if jsonb_typeof(p_messages) is distinct from 'array' or jsonb_array_length(p_messages)>100 or octet_length(p_messages::text)>350000 then raise exception 'Invalid intake metadata';end if;
  for m in select value from jsonb_array_elements(p_messages) loop
    if coalesce(length(m->>'messageId'),0) not between 1 and 2048 or m->>'messageId'~'[[:space:][:cntrl:]]'
      or coalesce(length(m->>'subject'),0) not between 1 and 300 or coalesce(length(m->>'sender'),0) not between 1 and 320
      or m->>'mode' not in ('strong','filename') or m->>'mode' is null or m->>'receivedAt' is null then raise exception 'Invalid candidate';end if;
    insert into rr_dispatch_private.rate_mail_messages(owner_id,message_id,subject,sender,received_at,mode)
      values(office,m->>'messageId',m->>'subject',lower(m->>'sender'),(m->>'receivedAt')::timestamptz,m->>'mode')
      on conflict(owner_id,message_id) do nothing;
  end loop;
  update rr_dispatch_private.broker_watch_state set rate_intake_started=true where owner_id=office and lease_id=p_lease;
  return found;
end $fn$;

create function rr_dispatch_private.rate_mail_pending(p_lease uuid)
returns jsonb language sql stable security definer set search_path='' as $fn$
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') from (
    select message_id as "messageId",mode from rr_dispatch_private.rate_mail_messages
    where owner_id=rr_dispatch_private.rate_mail_lease(p_lease) and scanned_at is null and next_attempt<=clock_timestamp()
    order by received_at asc,message_id limit 4
  ) x
$fn$;

create function rr_dispatch_private.rate_mail_record_files(p_lease uuid,p_message_id text,p_files jsonb,p_error text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); f jsonb;
begin
  if office is null or not exists(select from rr_dispatch_private.rate_mail_messages where owner_id=office and message_id=p_message_id and scanned_at is null) then return false;end if;
  if p_error is not null then
    if p_error!~'^[a-z0-9_]{1,60}$' then raise exception 'Invalid intake error';end if;
    update rr_dispatch_private.rate_mail_messages set error_code=p_error,next_attempt=clock_timestamp()+interval '30 minutes'
      where owner_id=office and message_id=p_message_id;
    return true;
  end if;
  if jsonb_typeof(p_files) is distinct from 'array' or jsonb_array_length(p_files)>120 or octet_length(p_files::text)>400000 then raise exception 'Invalid attachment metadata';end if;
  for f in select value from jsonb_array_elements(p_files) loop
    if coalesce(length(f->>'attachmentId'),0) not between 1 and 2048 or f->>'attachmentId'~'[[:space:][:cntrl:]]'
      or coalesce(length(f->>'name'),0) not between 1 and 255 or f->>'name'!~* '[.]pdf$' or f->>'name'~'[[:cntrl:]/\\]'
      or coalesce(f->>'size','')!~'^[1-9][0-9]{0,7}$' or (f->>'size')::int>12582912 then raise exception 'Invalid PDF attachment';end if;
    insert into rr_dispatch_private.rate_mail_files(owner_id,message_id,attachment_id,name,byte_size)
      values(office,p_message_id,f->>'attachmentId',f->>'name',(f->>'size')::int)
      on conflict(owner_id,message_id,attachment_id) do nothing;
  end loop;
  update rr_dispatch_private.rate_mail_messages set scanned_at=clock_timestamp(),error_code=null
    where owner_id=office and message_id=p_message_id;
  return found;
end $fn$;

create function rr_dispatch_private.rate_mail_inbox()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); rows_ jsonb; pending_ int; total_ int;
begin
  if office is distinct from auth.uid() then raise exception 'Office owner required' using errcode='42501';end if;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into rows_ from (
    select f.id,f.name,f.byte_size as size,m.subject,m.sender,m.received_at as "receivedAt"
    from rr_dispatch_private.rate_mail_files f join rr_dispatch_private.rate_mail_messages m using(owner_id,message_id)
    where f.owner_id=office and f.filed_document_id is null order by m.received_at desc,f.id limit 50
  ) x;
  select count(*) into pending_ from rr_dispatch_private.rate_mail_messages where owner_id=office and scanned_at is null;
  select count(*) into total_ from rr_dispatch_private.rate_mail_files where owner_id=office and filed_document_id is null;
  return jsonb_build_object('files',rows_,'pendingMessages',pending_,'total',total_,'enabled',coalesce(rr_dispatch_private.broker_watch_owner()=office,false));
end $fn$;

create function rr_dispatch_private.rate_mail_file_context(p_actor uuid,p_id uuid)
returns jsonb language sql stable security definer set search_path='' as $fn$
  select jsonb_build_object('messageId',f.message_id,'attachmentId',f.attachment_id,'name',f.name,'size',f.byte_size,
    'status',case when f.filed_document_id is null then 'pending' else 'filed' end)
  from rr_dispatch_private.rate_mail_files f where f.id=p_id and f.owner_id=p_actor and p_actor=rr_dispatch_private.broker_watch_owner()
$fn$;

create function rr_dispatch_private.rate_mail_digest(p_actor uuid,p_id uuid,p_sha text)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare f rr_dispatch_private.rate_mail_files; d uuid; number_ text;
begin
  if p_actor is null or p_actor is distinct from rr_dispatch_private.broker_watch_owner() or coalesce(p_sha,'')!~'^[0-9a-f]{64}$' then return null;end if;
  select * into f from rr_dispatch_private.rate_mail_files where id=p_id and owner_id=p_actor for update;
  if not found or (f.sha256 is not null and f.sha256<>p_sha) then return null;end if;
  select d0.id,l.load_number into d,number_ from public.rr_lease_documents d0
    join public.rr_lease_loads l on l.id=d0.load_id join public.rr_lease_operators o on o.id=l.operator_id
    where o.carrier_user_id=p_actor and d0.kind='ratecon' and d0.is_ready and d0.sha256=p_sha
    order by d0.created_at desc,d0.id limit 1;
  update rr_dispatch_private.rate_mail_files set sha256=p_sha,filed_document_id=coalesce(d,filed_document_id) where id=f.id;
  return jsonb_build_object('status',case when coalesce(d,f.filed_document_id) is null then 'pending' else 'filed' end,'loadNumber',number_);
end $fn$;

create function rr_dispatch_private.rate_mail_mark_filed(p_id uuid,p_document_id uuid)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(true);
begin
  if office is distinct from auth.uid() then return false;end if;
  update rr_dispatch_private.rate_mail_files f set filed_document_id=d.id
  from public.rr_lease_documents d join public.rr_lease_loads l on l.id=d.load_id
    join public.rr_lease_operators o on o.id=l.operator_id
  where f.id=p_id and f.owner_id=office and o.carrier_user_id=office and f.sha256=d.sha256 and d.id=p_document_id
    and d.kind='ratecon' and d.is_ready and (f.filed_document_id is null or f.filed_document_id=d.id);
  return found;
end $fn$;

create function public.rr_rate_mail_discover(p_lease uuid,p_messages jsonb) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.rate_mail_discover(p_lease,p_messages) $fn$;
create function public.rr_rate_mail_pending(p_lease uuid) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.rate_mail_pending(p_lease) $fn$;
create function public.rr_rate_mail_record_files(p_lease uuid,p_message_id text,p_files jsonb,p_error text) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.rate_mail_record_files(p_lease,p_message_id,p_files,p_error) $fn$;
create function public.rr_company_rate_mail_inbox() returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.rate_mail_inbox() $fn$;
create function public.rr_rate_mail_file_context(p_actor uuid,p_id uuid) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.rate_mail_file_context(p_actor,p_id) $fn$;
create function public.rr_rate_mail_digest(p_actor uuid,p_id uuid,p_sha text) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.rate_mail_digest(p_actor,p_id,p_sha) $fn$;
create function public.rr_company_rate_mail_mark_filed(p_id uuid,p_document_id uuid) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.rate_mail_mark_filed(p_id,p_document_id) $fn$;

revoke all on function rr_dispatch_private.rate_mail_lease(uuid),
  rr_dispatch_private.rate_mail_discover(uuid,jsonb),rr_dispatch_private.rate_mail_pending(uuid),rr_dispatch_private.rate_mail_record_files(uuid,text,jsonb,text),
  rr_dispatch_private.rate_mail_inbox(),rr_dispatch_private.rate_mail_file_context(uuid,uuid),rr_dispatch_private.rate_mail_digest(uuid,uuid,text),
  rr_dispatch_private.rate_mail_mark_filed(uuid,uuid),
  public.rr_rate_mail_discover(uuid,jsonb),public.rr_rate_mail_pending(uuid),public.rr_rate_mail_record_files(uuid,text,jsonb,text),
  public.rr_company_rate_mail_inbox(),public.rr_rate_mail_file_context(uuid,uuid),public.rr_rate_mail_digest(uuid,uuid,text),
  public.rr_company_rate_mail_mark_filed(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.rate_mail_discover(uuid,jsonb),rr_dispatch_private.rate_mail_pending(uuid),rr_dispatch_private.rate_mail_record_files(uuid,text,jsonb,text),
  rr_dispatch_private.rate_mail_file_context(uuid,uuid),rr_dispatch_private.rate_mail_digest(uuid,uuid,text),
  public.rr_rate_mail_discover(uuid,jsonb),public.rr_rate_mail_pending(uuid),public.rr_rate_mail_record_files(uuid,text,jsonb,text),
  public.rr_rate_mail_file_context(uuid,uuid),public.rr_rate_mail_digest(uuid,uuid,text) to service_role;
grant execute on function rr_dispatch_private.rate_mail_inbox(),rr_dispatch_private.rate_mail_mark_filed(uuid,uuid),
  public.rr_company_rate_mail_inbox(),public.rr_company_rate_mail_mark_filed(uuid,uuid) to authenticated;

create or replace function rr_dispatch_private.broker_watch_delay(p_owner uuid,p_stamp timestamptz)
returns interval language sql stable security invoker set search_path='' as $fn$
  select case when count(*)=0 then interval '60 minutes'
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
      and l.cancelled_at is null and l.status in ('assigned','picked_up') and l.load_number !~* '^TEST[-_]'
    order by l.updated_at desc limit 61
  ) x;
  return jsonb_build_object('lease',lease_,'from',state_.checked_through-interval '5 minutes','through',through_,'loads',loads_,
    'rateFrom',case when state_.rate_intake_started then state_.checked_through-interval '5 minutes'
      else least(state_.checked_through-interval '5 minutes',stamp-interval '1 day') end);
end $fn$;

notify pgrst,'reload schema';
commit;
