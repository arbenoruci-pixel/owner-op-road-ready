-- Staging only: Resend broker delivery receipts and signed webhook ledger.
-- Do not run until a verified domain and webhook signing secret are configured.
-- No logbook/HOS tables are changed.
create table if not exists rr_lease_private.resend_broker_receipts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('pickup','pod','bol')),
  job_id uuid not null,
  part integer not null default 1 check (part between 1 and 1000),
  load_id uuid not null references public.rr_lease_loads(id),
  recipient text not null,
  provider_message_id text not null unique,
  status text not null default 'submitted'
    check (status in ('submitted','delivery_delayed','delivered','bounced','failed')),
  last_detail text,
  submitted_at timestamptz not null default clock_timestamp(),
  changed_at timestamptz not null default clock_timestamp(),
  unique(kind,job_id,part)
);
create index if not exists resend_broker_receipts_load
  on rr_lease_private.resend_broker_receipts(load_id,submitted_at desc);

create table if not exists rr_lease_private.resend_broker_events (
  event_id text primary key check(length(event_id) between 5 and 200),
  provider_message_id text not null,
  recipient text not null,
  event_type text not null
    check(event_type in ('email.sent','email.delivered','email.delivery_delayed','email.bounced','email.complained')),
  payload_sha256 text not null check(length(payload_sha256)=64),
  diagnostic text,
  received_at timestamptz not null default clock_timestamp()
);
create index if not exists resend_broker_events_lookup
  on rr_lease_private.resend_broker_events(provider_message_id,received_at);

alter table rr_lease_private.resend_broker_receipts enable row level security;
alter table rr_lease_private.resend_broker_events enable row level security;
revoke all on rr_lease_private.resend_broker_receipts from public,anon,authenticated;
revoke all on rr_lease_private.resend_broker_events from public,anon,authenticated;
grant select,insert,update on rr_lease_private.resend_broker_receipts to service_role;
grant select,insert,update on rr_lease_private.resend_broker_events to service_role;

create or replace function public.rr_resend_record_submission(
  p_kind text,p_job_id uuid,p_part integer,p_provider_message_id text,p_recipient text
) returns boolean language plpgsql security definer set search_path to ''
as $$
declare
  lid uuid;
  actual_recipient text;
  saved boolean;
begin
  if p_kind not in ('pickup','pod','bol') or p_job_id is null or
     p_part not between 1 and 1000 or
     p_provider_message_id is null or length(p_provider_message_id) not between 6 and 160 or
     p_recipient is null or length(p_recipient)>254 then return false; end if;
  if p_kind='pickup' then
    select p.load_id,p.recipient into lid,actual_recipient
      from rr_lease_private.pickup_mail_packets p
      where p.id=p_job_id and p.status in ('sending','accepted')
        and p.source='app' and p.part_ends[p_part] is not null;
  elsif p_kind='pod' then
    select p.load_id,p.recipient into lid,actual_recipient
      from rr_lease_private.arrival_pod_mail p
      where p.id=p_job_id and p.status in ('sending','accepted');
    if p_part<>1 then return false; end if;
  else
    select d.load_id,p.recipient into lid,actual_recipient
      from rr_lease_private.pickup_bol_mail p
      join public.rr_lease_documents d on d.id=p.document_id
      where p.id=p_job_id and p.status in ('sending','accepted');
    if p_part<>1 then return false; end if;
  end if;
  if lid is null or actual_recipient is distinct from p_recipient then return false; end if;
  insert into rr_lease_private.resend_broker_receipts(kind,job_id,part,load_id,recipient,provider_message_id)
    values(p_kind,p_job_id,p_part,lid,p_recipient,p_provider_message_id)
    on conflict(kind,job_id,part) do update
      set changed_at=rr_lease_private.resend_broker_receipts.changed_at
      where rr_lease_private.resend_broker_receipts.provider_message_id=excluded.provider_message_id
    returning true into saved;
  -- Reconcile a signed event that arrived before the submission record.
  if saved is true then
    update rr_lease_private.resend_broker_receipts r set
       status=case e.event_type
         when 'email.delivered' then 'delivered'
         when 'email.bounced' then 'bounced'
         when 'email.complained' then 'failed'
         when 'email.delivery_delayed' then 'delivery_delayed'
         else 'submitted' end,
       last_detail=left(e.diagnostic,500),
       changed_at=e.received_at
     from (select distinct on (event_type) * from rr_lease_private.resend_broker_events
       where provider_message_id=p_provider_message_id and recipient=p_recipient
       order by event_type,received_at desc) e
     where r.kind=p_kind and r.job_id=p_job_id and r.part=p_part
       and e.event_type in ('email.delivered','email.bounced','email.complained','email.delivery_delayed')
       and (r.status='submitted' or r.status='delivery_delayed');
  end if;
  return coalesce(saved,false);
end $$;
revoke all on function public.rr_resend_record_submission(text,uuid,integer,text,text) from public,anon,authenticated;
grant execute on function public.rr_resend_record_submission(text,uuid,integer,text,text) to service_role;

create or replace function public.rr_resend_ingest_broker_event(
  p_event_id text,p_provider_message_id text,p_recipient text,p_type text,
  p_payload_sha256 text,p_diagnostic text default null
) returns boolean language plpgsql security definer set search_path to ''
as $$
declare
 inserted bool;
begin
  if p_event_id is null or length(p_event_id) not between 5 and 200 or
     p_provider_message_id is null or length(p_provider_message_id) not between 6 and 160 or
     p_recipient is null or length(p_recipient)>254 or
     p_type not in ('email.sent','email.delivered','email.delivery_delayed','email.bounced','email.complained') or
     p_payload_sha256 !~ '^[0-9a-f]{64}$' then return false; end if;
  insert into rr_lease_private.resend_broker_events(
    event_id,provider_message_id,recipient,event_type,payload_sha256,diagnostic)
    values(p_event_id,p_provider_message_id,p_recipient,p_type,p_payload_sha256,left(p_diagnostic,500))
    on conflict(event_id) do nothing returning true into inserted;
  if inserted is not true then return true; end if;
  -- A CC-bounce to Hotmail must not overwrite the broker's SMTP outcome.
  update rr_lease_private.resend_broker_receipts r
  set status=case p_type
      when 'email.delivered' then 'delivered'
      when 'email.delivery_delayed' then 'delivery_delayed'
      when 'email.bounced' then 'bounced'
      when 'email.complained' then 'failed'
      else r.status end,
      last_detail=left(p_diagnostic,500),changed_at=clock_timestamp()
  where r.provider_message_id=p_provider_message_id
    and lower(r.recipient)=lower(p_recipient)
    and (r.status in ('submitted','delivery_delayed')
      or (r.status='delivered' and p_type in ('email.bounced','email.complained')));
  return true;
end $$;
revoke all on function public.rr_resend_ingest_broker_event(text,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.rr_resend_ingest_broker_event(text,text,text,text,text,text) to service_role;
