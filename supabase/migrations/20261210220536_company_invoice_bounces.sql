-- Match actual invoice delivery failures, then prepare an unsent original copy.
-- All provider access stays in the worker. Tickets carry no service credentials.
begin;
set local lock_timeout='4s';

create table rr_lease_private.company_invoice_bounce_transport (
  singleton boolean primary key default true check(singleton),
  owner_id uuid not null default 'adfe5868-3256-4fc4-80a3-27acb7c77404'
    check(owner_id='adfe5868-3256-4fc4-80a3-27acb7c77404'),
  ticket_hash bytea,ticket_expires_at timestamptz,last_wake_at timestamptz,last_wake_error_at timestamptz
);
insert into rr_lease_private.company_invoice_bounce_transport(singleton) values(true);
alter table rr_lease_private.company_invoice_bounce_transport enable row level security;
revoke all on rr_lease_private.company_invoice_bounce_transport from public,anon,authenticated,service_role;

create table rr_lease_private.company_invoice_bounce_jobs (
  claim_id uuid primary key references rr_lease_private.company_packet_attempts(claim_id),
  available_at timestamptz not null default now(),
  lease_id uuid,lease_until timestamptz,last_checked_at timestamptz,
  errors integer not null default 0 check(errors between 0 and 8),
  halted boolean not null default false,
  monitored_draft_claim_id uuid references rr_lease_private.company_invoice_resend_drafts(claim_id),
  recovery_message_id text
);
alter table rr_lease_private.company_invoice_bounce_jobs enable row level security;
revoke all on rr_lease_private.company_invoice_bounce_jobs from public,anon,authenticated,service_role;

create table rr_lease_private.company_invoice_bounce_evidence (
  ndr_message_id text primary key check(length(ndr_message_id) between 5 and 1000),
  ndr_id text not null check(length(ndr_id) between 1 and 2048),
  claim_id uuid not null references rr_lease_private.company_packet_attempts(claim_id),
  load_id uuid not null references public.rr_lease_loads(id),
  billing_revision integer not null,
  original_message_id text not null unique check(length(original_message_id) between 5 and 1000),
  sent_id text not null check(length(sent_id) between 1 and 2048),
  sent_at timestamptz not null,received_at timestamptz not null,
  previous_claim_id uuid references rr_lease_private.company_invoice_resend_drafts(claim_id),
  status text not null default 'pending' check(status in ('pending','ready','review')),
  recorded_at timestamptz not null default clock_timestamp(),
  check(received_at>=sent_at-interval '1 second')
);
alter table rr_lease_private.company_invoice_bounce_evidence enable row level security;
revoke all on rr_lease_private.company_invoice_bounce_evidence from public,anon,authenticated,service_role;

-- Only current unpaid archived invoices participate. A later receipt suspends
-- monitoring; an explicit owner dispute establishes a new evidence cutoff.
create view rr_lease_private.company_invoice_bounce_candidates as
with candidates as (
  select a.claim_id,a.owner_id,a.load_id,a.packet_document_id document_id,a.packet_sha256 sha256,
    a.invoice_number,a.finished_at accepted_at,b.revision,d.byte_size,o.id operator_id,
    evidence.revision evidence_revision,
    greatest(evidence.received_at,report.receipt_at) receipt_at,report.dispute_at,
    greatest(evidence.received_at,report.receipt_at,report.dispute_at) cutoff_at,
    draft.claim_id draft_claim_id,draft.graph_id draft_graph_id,draft.status draft_status,draft.created_at draft_created_at
  from rr_lease_private.company_packet_attempts a
  join rr_lease_private.current_company_billing b on b.load_id=a.load_id and b.carrier_user_id=a.owner_id
    and b.status='invoiced' and b.source='outlook' and b.invoice_number=a.invoice_number and b.amount_cents=a.total_cents
  join public.rr_lease_loads l on l.id=a.load_id
  join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=a.owner_id and o.company_archived_at is null
  join public.rr_lease_documents d on d.id=a.packet_document_id and d.load_id=a.load_id and d.is_current and d.is_ready
  join lateral (
    select h.revision,h.received_at from rr_lease_private.company_billing_events h
    where h.load_id=a.load_id and h.carrier_user_id=a.owner_id and h.source='outlook'
      and h.invoice_number=b.invoice_number and h.amount_cents=b.amount_cents and h.invoiced_at=b.invoiced_at
      and h.sent_reference is not null order by h.revision desc limit 1
  ) evidence on true
  left join lateral (
    select max(x.created_at) filter(where x.event_type='COMPANY_PACKET_RECEIVED') receipt_at,
      max(x.created_at) filter(where x.event_type='COMPANY_PACKET_DELIVERY_DISPUTED') dispute_at
    from public.rr_lease_audit_events x where x.entity_id=a.load_id and x.operator_id=o.id and x.entity_type='load'
      and x.event_type in ('COMPANY_PACKET_RECEIVED','COMPANY_PACKET_DELIVERY_DISPUTED')
      and x.after_data->>'invoice'=b.invoice_number and x.after_data->>'billingRevision'=evidence.revision::text
  ) report on true
  left join lateral (
    select r.* from rr_lease_private.company_invoice_resend_drafts r
    where r.load_id=a.load_id and r.owner_id=a.owner_id and r.document_id=d.id and r.sha256=d.sha256
      and r.billing_revision=b.revision order by r.created_at desc limit 1
  ) draft on true
  where a.owner_id='adfe5868-3256-4fc4-80a3-27acb7c77404' and a.status='accepted' and a.finished_at is not null
    and greatest(a.finished_at,draft.created_at)>=now()-interval '7 days'
    and rr_lease_private.invoice_resend_context(a.owner_id,a.load_id,d.id,b.revision,a.packet_sha256)->>'status'='valid'
)
select * from candidates where receipt_at is null or dispute_at>receipt_at;
revoke all on rr_lease_private.company_invoice_bounce_candidates from public,anon,authenticated,service_role;

create function rr_lease_private.wake_company_invoice_bounces() returns void
language plpgsql security definer set search_path='' as $$
declare ticket text;
begin
  if rr_lease_private.pod_office_mail_carrier() is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
    or not exists(select from rr_lease_private.operator_mail_sender where singleton and invoice_drafts_consent)
    or not exists(select from rr_lease_private.company_invoice_bounce_candidates c
      left join rr_lease_private.company_invoice_bounce_jobs j on j.claim_id=c.claim_id
      where j.claim_id is null or ((j.lease_until is null or j.lease_until<=now()) and
        ((not j.halted and j.available_at<=now()) or j.monitored_draft_claim_id is distinct from c.draft_claim_id)))
    then return; end if;
  ticket:=encode(extensions.gen_random_bytes(32),'hex');
  update rr_lease_private.company_invoice_bounce_transport set ticket_hash=extensions.digest(ticket,'sha256'),
    ticket_expires_at=now()+interval '60 seconds',last_wake_at=now()
    where singleton and (ticket_hash is null or ticket_expires_at<=now());
  if not found then return; end if;
  perform net.http_post(url:='https://ghwkcgczuwctzxsxmqzx.supabase.co/functions/v1/rr-company-invoice-bounces',
    body:=jsonb_build_object('ticket',ticket),timeout_milliseconds:=60000);
exception when others then
  update rr_lease_private.company_invoice_bounce_transport set last_wake_error_at=now() where singleton;
end $$;

create function public.rr_company_invoice_bounces_consume_wake(p_ticket text) returns boolean
language plpgsql security definer set search_path='' as $$
begin
  if p_ticket is null or p_ticket!~'^[0-9a-f]{64}$'
    or rr_lease_private.pod_office_mail_carrier() is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
    or not exists(select from rr_lease_private.operator_mail_sender where singleton and invoice_drafts_consent) then return false; end if;
  update rr_lease_private.company_invoice_bounce_transport set ticket_hash=null,ticket_expires_at=null
    where singleton and ticket_expires_at>now() and ticket_hash=extensions.digest(p_ticket,'sha256');
  return found;
end $$;

create function public.rr_company_invoice_bounce_claim() returns jsonb
language plpgsql security definer set search_path='' as $$
declare selected_ uuid; lease_ uuid; result_ jsonb;
begin
  if rr_lease_private.pod_office_mail_carrier() is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
    or not exists(select from rr_lease_private.operator_mail_sender where singleton and invoice_drafts_consent) then return null; end if;
  insert into rr_lease_private.company_invoice_bounce_jobs(claim_id,monitored_draft_claim_id)
    select c.claim_id,c.draft_claim_id from rr_lease_private.company_invoice_bounce_candidates c
      where not exists(select from rr_lease_private.company_invoice_bounce_jobs j where j.claim_id=c.claim_id)
      order by c.accepted_at limit 20 on conflict do nothing;
  -- Adopt a copy created by this very recovery even if the worker lost its
  -- finish response. Keep its evidence pointer, errors and Retry-After intact.
  update rr_lease_private.company_invoice_bounce_jobs j set monitored_draft_claim_id=c.draft_claim_id
    from rr_lease_private.company_invoice_bounce_candidates c,
      rr_lease_private.company_invoice_bounce_evidence e,rr_lease_private.company_invoice_resend_drafts r
    where c.claim_id=j.claim_id and j.monitored_draft_claim_id is distinct from c.draft_claim_id
      and e.ndr_message_id=j.recovery_message_id and e.status='pending' and r.claim_id=c.draft_claim_id
      and r.previous_claim_id is not distinct from e.previous_claim_id and r.created_at>=e.recorded_at-interval '1 second'
      and (j.lease_until is null or j.lease_until<=clock_timestamp());
  -- A genuinely new explicit resend is a fresh bounded watch generation.
  update rr_lease_private.company_invoice_bounce_jobs j set monitored_draft_claim_id=c.draft_claim_id,
    halted=false,errors=0,recovery_message_id=null,available_at=clock_timestamp(),lease_id=null,lease_until=null
    from rr_lease_private.company_invoice_bounce_candidates c where c.claim_id=j.claim_id
      and j.monitored_draft_claim_id is distinct from c.draft_claim_id
      and (j.lease_until is null or j.lease_until<=clock_timestamp());
  select j.claim_id into selected_ from rr_lease_private.company_invoice_bounce_jobs j
    join rr_lease_private.company_invoice_bounce_candidates c on c.claim_id=j.claim_id
    where not j.halted and j.available_at<=clock_timestamp() and (j.lease_until is null or j.lease_until<=clock_timestamp())
    order by j.available_at,c.accepted_at limit 1 for update of j skip locked;
  if not found then return null; end if;
  lease_:=gen_random_uuid();
  update rr_lease_private.company_invoice_bounce_jobs set lease_id=lease_,lease_until=clock_timestamp()+interval '3 minutes'
    where claim_id=selected_;
  select to_jsonb(c)||jsonb_build_object('lease_id',lease_,'recovery',case when e.status='pending' then
      jsonb_build_object('previousClaimId',e.previous_claim_id) end) into result_
    from rr_lease_private.company_invoice_bounce_candidates c
    join rr_lease_private.company_invoice_bounce_jobs j on j.claim_id=c.claim_id
    left join rr_lease_private.company_invoice_bounce_evidence e on e.ndr_message_id=j.recovery_message_id
    where c.claim_id=selected_;
  return result_;
end $$;

create function public.rr_company_invoice_bounce_record(p_claim_id uuid,p_lease_id uuid,p_ndr_id text,
  p_ndr_message_id text,p_original_message_id text,p_sent_id text,p_sent_at timestamptz,p_received_at timestamptz,
  p_previous_claim_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare c record; existing_ rr_lease_private.company_invoice_bounce_evidence;
begin
  if coalesce(length(p_ndr_id),0) not between 1 and 2048 or coalesce(length(p_sent_id),0) not between 1 and 2048
    or p_ndr_id ~ '[[:cntrl:][:space:]]' or p_sent_id ~ '[[:cntrl:][:space:]]'
    or coalesce(length(p_ndr_message_id),0) not between 5 and 992
    or coalesce(length(p_original_message_id),0) not between 5 and 992
    or coalesce(p_ndr_message_id,'')!~'^<[^<>[:space:][:cntrl:]]+>$'
    or coalesce(p_original_message_id,'')!~'^<[^<>[:space:][:cntrl:]]+>$'
    or p_ndr_message_id=p_original_message_id or p_sent_at is null or p_received_at is null
    or not isfinite(p_sent_at) or not isfinite(p_received_at) or p_received_at<p_sent_at-interval '1 second'
    or p_received_at>clock_timestamp()+interval '5 minutes' then return '{"status":"invalid"}'; end if;
  perform rr_lease_private.step2c_lock_carrier('adfe5868-3256-4fc4-80a3-27acb7c77404');
  perform 1 from public.rr_lease_loads l join rr_lease_private.company_packet_attempts a on a.load_id=l.id
    where a.claim_id=p_claim_id for update of l;
  select candidate.* into c from rr_lease_private.company_invoice_bounce_candidates candidate
    join rr_lease_private.company_invoice_bounce_jobs j on j.claim_id=candidate.claim_id
    where candidate.claim_id=p_claim_id and j.lease_id=p_lease_id and j.lease_until>clock_timestamp() and not j.halted
    for update of j;
  if not found or (c.cutoff_at is not null and p_received_at<=c.cutoff_at) then return '{"status":"stale"}'; end if;
  if p_previous_claim_id is null then
    if abs(extract(epoch from p_sent_at-c.accepted_at))>120
      or (c.draft_graph_id is not null and c.draft_created_at>p_sent_at) then return '{"status":"stale"}'; end if;
  elsif c.draft_claim_id is distinct from p_previous_claim_id or c.draft_graph_id is distinct from p_sent_id
    or c.draft_status<>'sent' or p_sent_at<c.draft_created_at-interval '1 second' then return '{"status":"stale"}'; end if;
  select * into existing_ from rr_lease_private.company_invoice_bounce_evidence
    where ndr_message_id=p_ndr_message_id or original_message_id=p_original_message_id;
  if found then
    if existing_.claim_id<>p_claim_id or existing_.sent_id<>p_sent_id
      or existing_.original_message_id<>p_original_message_id or existing_.sent_at<>p_sent_at then return '{"status":"stale"}'; end if;
    return jsonb_build_object('status',case when existing_.status='pending' then 'matched' else 'handled' end,
      'previousClaimId',existing_.previous_claim_id);
  end if;
  insert into rr_lease_private.company_invoice_bounce_evidence(ndr_message_id,ndr_id,claim_id,load_id,billing_revision,
    original_message_id,sent_id,sent_at,received_at,previous_claim_id)
    values(p_ndr_message_id,p_ndr_id,p_claim_id,c.load_id,c.evidence_revision,p_original_message_id,p_sent_id,
      p_sent_at,p_received_at,p_previous_claim_id);
  insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,actor_id,db_role,after_data)
    values(c.operator_id,'load',c.load_id,'COMPANY_PACKET_BOUNCED',null,current_user,
      jsonb_build_object('billingRevision',c.evidence_revision,'invoice',c.invoice_number,
        'provider','outlook','ndrMessageId',p_ndr_message_id,'originalMessageId',p_original_message_id,
        'failureAt',p_received_at,'verifiedOriginalSha256',c.sha256));
  update rr_lease_private.company_invoice_bounce_jobs set recovery_message_id=p_ndr_message_id where claim_id=p_claim_id;
  return jsonb_build_object('status','matched','previousClaimId',p_previous_claim_id);
end $$;

create function public.rr_company_invoice_bounce_finish(p_claim_id uuid,p_lease_id uuid,p_outcome text,p_retry_after integer default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare j rr_lease_private.company_invoice_bounce_jobs; failed_ boolean; delay_ int; observed_ uuid;
begin
  if p_outcome is null or p_outcome not in ('checked','ready','retry','review')
    or (p_retry_after is not null and p_retry_after not between 1 and 86400) then return false; end if;
  select * into j from rr_lease_private.company_invoice_bounce_jobs where claim_id=p_claim_id and lease_id=p_lease_id
    and lease_until>clock_timestamp() for update;
  if not found then return false; end if;
  failed_:=p_outcome in ('retry','review');
  delay_:=case when p_outcome='retry' then greatest(120,coalesce(p_retry_after,120*(2^least(j.errors,6))::int)) else 120 end;
  select r.claim_id into observed_ from rr_lease_private.company_invoice_bounce_evidence e
    join rr_lease_private.company_invoice_resend_drafts r on r.load_id=e.load_id
      and r.owner_id='adfe5868-3256-4fc4-80a3-27acb7c77404'
      and r.previous_claim_id is not distinct from e.previous_claim_id and r.created_at>=e.recorded_at-interval '1 second'
    where e.ndr_message_id=j.recovery_message_id order by r.created_at desc limit 1;
  if j.recovery_message_id is not null and p_outcome in ('ready','review') then
    update rr_lease_private.company_invoice_bounce_evidence set status=p_outcome where ndr_message_id=j.recovery_message_id;
  end if;
  update rr_lease_private.company_invoice_bounce_jobs set lease_id=null,lease_until=null,last_checked_at=clock_timestamp(),
    available_at=clock_timestamp()+make_interval(secs=>delay_),errors=case when failed_ then least(8,j.errors+1) else 0 end,
    halted=p_outcome='review' or (failed_ and j.errors>=7),
    monitored_draft_claim_id=coalesce(observed_,monitored_draft_claim_id),
    recovery_message_id=case when p_outcome in ('ready','review') then null else recovery_message_id end
    where claim_id=p_claim_id;
  return true;
end $$;

-- This is a verified snapshot, not permission to send. Opening/refreshing an
-- expired draft uses the existing provider verification endpoint again.
create function public.rr_company_invoice_resend_ready(p_load_ids uuid[]) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare result_ jsonb;
begin
  if auth.uid() is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return '[]'; end if;
  if cardinality(p_load_ids)>200 then raise exception 'Too many loads' using errcode='22023'; end if;
  with latest as (
    select distinct on (r.load_id) r.* from rr_lease_private.company_invoice_resend_drafts r
      where r.load_id=any(p_load_ids) and r.owner_id=auth.uid() order by r.load_id,r.created_at desc
  ), eligible as (
    select r.*,c->>'number' invoice_number,
      r.status='ready' and r.checked_at>now()-interval '5 minutes' and r.checked_at<=now()
        and r.web_link ~ '^https://(outlook\.live\.com|outlook\.office\.com|outlook\.office365\.com)/' ready
    from latest r cross join lateral rr_lease_private.invoice_resend_context(r.owner_id,r.load_id,r.document_id,
      r.billing_revision,r.sha256) c where c->>'status'='valid'
  )
  select coalesce(jsonb_agg(jsonb_build_object('load_id',load_id,'status',case when ready then 'ready'
      when status='preparing' then 'preparing' else 'review' end,'webLink',case when ready then web_link end,
    'attachmentCount',case when ready then 1 end,'checkedAt',checked_at,'invoice_number',invoice_number,
    'documentId',document_id,'sha256',sha256,'revision',billing_revision)),'[]') into result_ from eligible;
  return result_;
end $$;
revoke all on function rr_lease_private.wake_company_invoice_bounces(),public.rr_company_invoice_bounces_consume_wake(text),
  public.rr_company_invoice_bounce_claim(),public.rr_company_invoice_bounce_record(uuid,uuid,text,text,text,text,timestamptz,timestamptz,uuid),
  public.rr_company_invoice_bounce_finish(uuid,uuid,text,integer),public.rr_company_invoice_resend_ready(uuid[])
  from public,anon,authenticated,service_role;
grant execute on function public.rr_company_invoice_bounces_consume_wake(text),public.rr_company_invoice_bounce_claim(),
  public.rr_company_invoice_bounce_record(uuid,uuid,text,text,text,text,timestamptz,timestamptz,uuid),
  public.rr_company_invoice_bounce_finish(uuid,uuid,text,integer) to service_role;
grant execute on function public.rr_company_invoice_resend_ready(uuid[]) to authenticated;

do $$ begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.schedule('rr-company-invoice-bounces','*/2 * * * *','select rr_lease_private.wake_company_invoice_bounces()');
  end if;
end $$;
notify pgrst,'reload schema';
commit;
