-- Learned email/RateCon patterns use the existing leased Outlook worker.
-- No paid inference, new load assignment, invoice generation, external mail
-- or Paid status. Exact FirstLine receipt promotion is a separate owner opt-in.
begin;
set local lock_timeout='4s';
create table rr_dispatch_private.firstline_receipt_control(
 owner_id uuid primary key references auth.users(id) on delete cascade,
 auto_confirm_exact boolean not null default false,
 enabled_at timestamptz,
 checked_through timestamptz,last_success timestamptz,error_code text
);
create table rr_dispatch_private.firstline_receipt_evidence(
 owner_id uuid not null references auth.users(id) on delete cascade,
 message_id text not null check(length(message_id) between 1 and 2048),
 invoice_number text not null check(invoice_number~'^NEX-[A-Za-z0-9._-]{1,60}$'),
 subject text not null check(length(subject) between 1 and 300),
 received_at timestamptz not null,
 status text not null default 'queued' check(status in ('queued','recognized','rejected','read_failed')),
 attempts integer not null default 0,next_attempt timestamptz not null default clock_timestamp(),
 parent_id text,receipt_id text,load_hint text,auth_pass boolean not null default false,
 web_link text,recognized_at timestamptz,applied_at timestamptz,applied_load_id uuid references public.rr_lease_loads(id) on delete set null,
 applied_source_revision integer,
 primary key(owner_id,message_id)
);
create index firstline_pending_evidence on rr_dispatch_private.firstline_receipt_evidence(owner_id,next_attempt) where status='queued';
create table rr_dispatch_private.rate_mail_preflight(
 file_id uuid primary key references rr_dispatch_private.rate_mail_files(id) on delete cascade,
 owner_id uuid not null references auth.users(id) on delete cascade,
 status text not null check(status in ('ready_for_reader','duplicate_filed','ambiguous','retry','failed')),
 attempts integer not null default 1,next_attempt timestamptz,checked_at timestamptz not null default clock_timestamp()
);
alter table rr_dispatch_private.firstline_receipt_control enable row level security;
alter table rr_dispatch_private.firstline_receipt_evidence enable row level security;
alter table rr_dispatch_private.rate_mail_preflight enable row level security;
revoke all on rr_dispatch_private.firstline_receipt_control,rr_dispatch_private.firstline_receipt_evidence,rr_dispatch_private.rate_mail_preflight from public,anon,authenticated,service_role;

create function rr_dispatch_private.firstline_subject(p_subject text)
returns text language sql immutable set search_path='' as $fn$
 select (regexp_match(coalesce(p_subject,''),'^Automatic reply: Narta Express LLC [|] Invoice (NEX-[A-Za-z0-9._-]{1,60})( [|] .{1,220})?$'))[1]
 where length(p_subject)<=300 and p_subject !~* '[[:space:][:punct:]][0-9]+[[:space:]]+of[[:space:]]+[0-9]+[[:space:]]*$'
$fn$;

-- Independent, targeted factor cursor; never re-scan the whole mailbox for a
-- historical catch-up. The original Broker Watch cursor stays authoritative.
create function rr_dispatch_private.firstline_window(p_lease uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); finish timestamptz; start_ timestamptz;
begin
 if office is null then return null;end if;
 select window_end into finish from rr_dispatch_private.broker_watch_state where owner_id=office and lease_id=p_lease;
 if finish is null then return null;end if;
 insert into rr_dispatch_private.firstline_receipt_control(owner_id) values(office) on conflict do nothing;
 select coalesce(checked_through,finish-interval '7 days') into start_ from rr_dispatch_private.firstline_receipt_control where owner_id=office;
 if finish<=start_ then return null;end if;
 return jsonb_build_object('from',start_,'through',finish);
end $fn$;
create function rr_dispatch_private.firstline_discover(p_lease uuid,p_from timestamptz,p_through timestamptz,p_messages jsonb,p_error text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); win jsonb; m jsonb;
begin
 if office is null then return false;end if;
 win:=rr_dispatch_private.firstline_window(p_lease);
 if win is null or p_from is distinct from (win->>'from')::timestamptz or p_through is distinct from (win->>'through')::timestamptz then return false;end if;
 if p_error is not null then
  if p_error!~'^[a-z0-9_]{1,60}$' then return false;end if;
  update rr_dispatch_private.firstline_receipt_control set error_code=p_error where owner_id=office;return true;
 end if;
 if jsonb_typeof(p_messages) is distinct from 'array' or jsonb_array_length(p_messages)>500 or octet_length(p_messages::text)>1000000 then return false;end if;
 for m in select value from jsonb_array_elements(p_messages) loop
  if coalesce(length(m->>'messageId'),0) not between 1 and 2048 or m->>'messageId'~'[[:space:][:cntrl:]]'
   or rr_dispatch_private.firstline_subject(m->>'subject') is distinct from m->>'invoiceNumber'
   or m->>'invoiceNumber' is null or (m->>'receivedAt')::timestamptz not between p_from and p_through then raise exception 'Invalid FirstLine metadata';end if;
  insert into rr_dispatch_private.firstline_receipt_evidence(owner_id,message_id,invoice_number,subject,received_at)
   values(office,m->>'messageId',m->>'invoiceNumber',m->>'subject',(m->>'receivedAt')::timestamptz) on conflict do nothing;
 end loop;
 update rr_dispatch_private.firstline_receipt_control set checked_through=p_through,last_success=clock_timestamp(),error_code=null where owner_id=office;
 return true;
end $fn$;
create function rr_dispatch_private.firstline_pending(p_lease uuid)
returns jsonb language sql stable security definer set search_path='' as $fn$
 select coalesce(jsonb_agg(to_jsonb(x)),'[]') from (
 select message_id as "messageId",invoice_number as "invoiceNumber",subject,received_at as "receivedAt"
 from rr_dispatch_private.firstline_receipt_evidence where owner_id=rr_dispatch_private.rate_mail_lease(p_lease)
   and status='queued' and attempts<3 and next_attempt<=clock_timestamp()
 order by received_at,message_id limit 4) x
$fn$;
-- Match only a single active company's current Outlook submission, excluding
-- other factoring channels, demos, cancelled/archived loads and other owners.
create function rr_dispatch_private.firstline_match(p_owner uuid,p_message text)
returns table(load_id uuid,operator_id uuid,load_number text,invoice_number text,revision int,source_revision int,
 sent_reference text,invoiced_at timestamptz,received_at timestamptz,exact_parent boolean,exact_load boolean,auth_pass boolean,already_ack boolean)
language sql stable set search_path='' as $fn$
 with e as (
  select * from rr_dispatch_private.firstline_receipt_evidence where owner_id=p_owner and message_id=p_message and status='recognized'
 ), candidates as (
  select l.id,l.operator_id,l.load_number,b.invoice_number,b.revision,h.revision source_revision,h.sent_reference,b.invoiced_at,e.received_at,
   coalesce(h.sent_reference=e.parent_id,false) exact_parent,coalesce(e.load_hint=l.load_number,false) exact_load,e.auth_pass,
   greatest(case when nullif(btrim(h.receipt_reference),'') is not null then h.received_at end,
      (select max(x.created_at) from public.rr_lease_audit_events x where x.entity_id=l.id and x.operator_id=l.operator_id
        and x.entity_type='load' and x.event_type='COMPANY_PACKET_RECEIVED'
        and x.after_data->>'invoice'=b.invoice_number and x.after_data->>'billingRevision'=h.revision::text)) ack_at,
   (select max(x.created_at) from public.rr_lease_audit_events x where x.entity_id=l.id and x.operator_id=l.operator_id
      and x.entity_type='load' and x.event_type in ('COMPANY_PACKET_BOUNCED','COMPANY_PACKET_DELIVERY_DISPUTED')
      and x.after_data->>'invoice'=b.invoice_number and x.after_data->>'billingRevision'=h.revision::text) dispute_at,
   count(*) over() n
  from e join rr_lease_private.current_company_billing b on b.carrier_user_id=p_owner and upper(b.invoice_number)=upper(e.invoice_number)
  join public.rr_lease_loads l on l.id=b.load_id
  join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner and o.company_archived_at is null
  join lateral (select h.* from rr_lease_private.company_billing_events h where h.load_id=b.load_id and h.carrier_user_id=p_owner
   and h.invoice_number=b.invoice_number and h.amount_cents=b.amount_cents and h.invoiced_at=b.invoiced_at
   and h.source='outlook' and h.sent_reference is not null order by h.revision desc limit 1) h on true
  where b.status='invoiced' and b.source='outlook' and b.invoiced_at<=e.received_at and l.load_type='FREIGHT'
   and l.billing_channel='FIRSTLINE_FACTORED' and l.cancelled_at is null and l.status in ('delivered','closed')
   and coalesce(l.broker_rules->>'testOnly','false')<>'true' and l.load_number !~* '^(TEST[-_]|QA[-_]|RR-POD-TEST[-_]|RR-POD-LIVE-QA[-_])'
   and not exists(select 1 from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
   and not exists(select 1 from public.rr_lease_factoring f where f.load_id=l.id)
   and (e.load_hint is null or e.load_hint=l.load_number)
   and (select count(*) from rr_lease_private.current_company_billing z where z.carrier_user_id=p_owner and upper(z.invoice_number)=upper(e.invoice_number) and z.status in ('invoiced','paid'))=1
   and not exists(select 1 from public.rr_lease_factoring f join public.rr_lease_loads fl on fl.id=f.load_id join public.rr_lease_operators fo on fo.id=fl.operator_id and fo.carrier_user_id=p_owner where upper(f.invoice_no)=upper(e.invoice_number))
   and not exists(select 1 from public.rr_lease_factoring_events ev where ev.carrier_user_id=p_owner and ev.operator_id=l.operator_id and ev.load_id=l.id and ev.event_type='FUNDING' and ev.review_status='VERIFIED' and upper(ev.invoice_reference)=upper(b.invoice_number) and ev.amount_cents=b.amount_cents and ev.amount_cents>0 and ev.event_at<=clock_timestamp() and not exists(select 1 from public.rr_lease_factoring_events rev where rev.reverses_id=ev.id and rev.event_type='REVERSAL' and rev.review_status='VERIFIED'))
 )
 select c.id,c.operator_id,c.load_number,c.invoice_number,c.revision,c.source_revision,c.sent_reference,c.invoiced_at,c.received_at,
 c.exact_parent,c.exact_load,c.auth_pass,coalesce(c.ack_at>coalesce(c.dispute_at,'-infinity'::timestamptz),false)
 from candidates c where c.n=1
$fn$;
-- Apply only the exact, authenticated parent of the current submission,
-- and only for new messages after explicit owner opt-in. No payment changes.
create function rr_dispatch_private.firstline_promote(p_owner uuid,p_message text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare e rr_dispatch_private.firstline_receipt_evidence; m record; cfg rr_dispatch_private.firstline_receipt_control;
begin
 select * into cfg from rr_dispatch_private.firstline_receipt_control where owner_id=p_owner and auto_confirm_exact for share;
 if not found then return false;end if;
 select * into e from rr_dispatch_private.firstline_receipt_evidence where owner_id=p_owner and message_id=p_message and status='recognized' for update;
 if not found or cfg.enabled_at is null or e.applied_at is not null or e.received_at<cfg.enabled_at or e.received_at>clock_timestamp() then return false;end if;
 select * into m from rr_dispatch_private.firstline_match(p_owner,p_message);
 if not found or not (m.exact_parent and m.exact_load and m.auth_pass) or m.already_ack then return false;end if;
 perform rr_lease_private.lock_company_team(p_owner);
 perform 1 from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner
  where l.id=m.load_id and o.company_archived_at is null for update of l;
 if not found then return false;end if;
 select * into m from rr_dispatch_private.firstline_match(p_owner,p_message);
 if not found or not (m.exact_parent and m.exact_load and m.auth_pass) or m.already_ack then return false;end if;
 if exists(select 1 from public.rr_lease_audit_events x where x.entity_id=m.load_id and x.operator_id=m.operator_id
    and x.entity_type='load' and x.event_type in ('COMPANY_PACKET_BOUNCED','COMPANY_PACKET_DELIVERY_DISPUTED')
    and x.after_data->>'invoice'=m.invoice_number and x.after_data->>'billingRevision'=m.source_revision::text
    and x.created_at>=e.received_at) then return false;end if;
 insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,actor_id,db_role,after_data)
 values(m.operator_id,'load',m.load_id,'COMPANY_PACKET_RECEIVED',null,current_user,
  jsonb_build_object('invoice',m.invoice_number,'billingRevision',m.source_revision,'source','firstline_mail_v1',
   'receiptMessageHash',encode(sha256(convert_to(e.receipt_id,'UTF8')),'hex'),
   'parentHash',encode(sha256(convert_to(e.parent_id,'UTF8')),'hex'),'receivedAt',e.received_at));
 update rr_dispatch_private.firstline_receipt_evidence set applied_at=clock_timestamp(),applied_load_id=m.load_id,applied_source_revision=m.source_revision where owner_id=p_owner and message_id=p_message;
 return true;
end $fn$;
create function rr_dispatch_private.firstline_record(p_lease uuid,p_message text,p_evidence jsonb,p_error text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); e rr_dispatch_private.firstline_receipt_evidence;
begin
 if office is null then return false;end if;
 select * into e from rr_dispatch_private.firstline_receipt_evidence where owner_id=office and message_id=p_message and status='queued' for update;
 if not found then return false;end if;
 if p_error is not null then
  if p_error!~'^[a-z0-9_]{1,60}$' then return false;end if;
  update rr_dispatch_private.firstline_receipt_evidence set attempts=attempts+1,next_attempt=clock_timestamp()+interval '30 minutes',
   status=case when attempts>=2 then 'read_failed' else 'queued' end where owner_id=office and message_id=p_message;
  return true;
 end if;
 if p_evidence is null or p_evidence='null'::jsonb then
  update rr_dispatch_private.firstline_receipt_evidence set status='rejected',attempts=attempts+1 where owner_id=office and message_id=p_message;return true;
 end if;
 if jsonb_typeof(p_evidence) is distinct from 'object' or octet_length(p_evidence::text)>12000
  or p_evidence->>'format' is distinct from 'firstline_ack_v1'
  or p_evidence->>'invoiceNumber' is distinct from e.invoice_number or p_evidence->>'subject' is distinct from e.subject
  or (p_evidence->>'receivedAt')::timestamptz is distinct from e.received_at
  or p_evidence->>'receiptId' is null or length(p_evidence->>'receiptId') not between 5 and 992 or p_evidence->>'receiptId' !~ '^<[^<>[:space:][:cntrl:]]+>$'
  or (p_evidence->>'parentId' is not null and (length(p_evidence->>'parentId') not between 5 and 992 or p_evidence->>'parentId' !~ '^<[^<>[:space:][:cntrl:]]+>$'))
  or (p_evidence->>'loadHint') is distinct from (regexp_match(e.subject,' [|] Load ([A-Za-z0-9._/-]{1,60})$'))[1]
  or jsonb_typeof(p_evidence->'authPass') is distinct from 'boolean'
  or (p_evidence->>'webLink' is not null and (length(p_evidence->>'webLink')>3000 or p_evidence->>'webLink' !~ '^https://outlook[.](live[.]com|office[.]com|office365[.]com)/'))
 then return false;end if;
 update rr_dispatch_private.firstline_receipt_evidence set status='recognized',attempts=attempts+1,recognized_at=clock_timestamp(),
   parent_id=p_evidence->>'parentId',receipt_id=p_evidence->>'receiptId',load_hint=p_evidence->>'loadHint',
   auth_pass=(p_evidence->>'authPass')::boolean,web_link=p_evidence->>'webLink'
 where owner_id=office and message_id=p_message;
 perform rr_dispatch_private.firstline_promote(office,p_message);
 return true;
end $fn$;

-- RateCon PDF preflight is bounded and operates on inbox metadata only.
-- A byte-identical unique current document may close a duplicate queue item.
create function rr_dispatch_private.rate_preflight_pending(p_lease uuid)
returns jsonb language sql stable security definer set search_path='' as $fn$
 select coalesce(jsonb_agg(to_jsonb(x)),'[]') from (
  select f.id,f.message_id as "messageId",f.attachment_id as "attachmentId",f.name,f.byte_size as size
  from rr_dispatch_private.rate_mail_files f join rr_dispatch_private.rate_mail_messages m using(owner_id,message_id)
  left join rr_dispatch_private.rate_mail_preflight p on p.file_id=f.id and p.owner_id=f.owner_id
  where f.owner_id=rr_dispatch_private.rate_mail_lease(p_lease) and f.sha256 is null and f.filed_document_id is null
    and f.byte_size<=4194304 and (p.file_id is null or (p.status='retry' and p.attempts<3 and p.next_attempt<=clock_timestamp()))
  order by m.received_at,f.id limit 2) x
$fn$;
create function rr_dispatch_private.rate_exact_document(p_owner uuid,p_sha text)
returns table(document_id uuid,load_number text,match_count bigint)
language sql stable set search_path='' as $fn$
 with matches as (
 select d.id,l.load_number,o.company_archived_at,l.cancelled_at,l.status,l.broker_rules,l.id load_id
 from public.rr_lease_documents d join public.rr_lease_loads l on l.id=d.load_id
 join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner
 where d.kind='ratecon' and d.is_ready and d.is_current and d.sha256=p_sha
 ), counted as (select count(*) n from matches)
 select (select id from matches m where counted.n=1 and m.company_archived_at is null and m.cancelled_at is null
    and m.status in ('assigned','picked_up','delivered','closed') and m.load_number !~* '^(TEST[-_]|QA[-_]|RR-POD-TEST[-_]|RR-POD-LIVE-QA[-_])'
    and coalesce(m.broker_rules->>'testOnly','false')<>'true'
    and not exists(select 1 from rr_lease_private.ratecon_test_loads t where t.load_id=m.load_id)),
  (select m.load_number from matches m where counted.n=1),counted.n from counted
$fn$;
create function rr_dispatch_private.rate_preflight_record(p_lease uuid,p_id uuid,p_sha text,p_error text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); f rr_dispatch_private.rate_mail_files; m record; status_ text;
begin
 if office is null then return false;end if;
 select * into f from rr_dispatch_private.rate_mail_files where id=p_id and owner_id=office for update;
 if not found or f.byte_size>4194304 then return false;end if;
 if f.filed_document_id is not null or f.sha256 is not null then return true;end if;
 if p_error is not null then
  if p_error!~'^[a-z0-9_]{1,60}$' then return false;end if;
  insert into rr_dispatch_private.rate_mail_preflight as q(file_id,owner_id,status,next_attempt)
  values(p_id,office,'retry',clock_timestamp()+interval '30 minutes')
  on conflict(file_id) do update set attempts=q.attempts+1,status=case when q.attempts>=2 then 'failed' else 'retry' end,
    next_attempt=clock_timestamp()+interval '30 minutes',checked_at=clock_timestamp();
  return true;
 end if;
 if coalesce(p_sha,'')!~'^[a-f0-9]{64}$' then return false;end if;
 select * into m from rr_dispatch_private.rate_exact_document(office,p_sha);
 status_:=case when m.document_id is not null then 'duplicate_filed' when m.match_count>0 then 'ambiguous' else 'ready_for_reader' end;
 update rr_dispatch_private.rate_mail_files set sha256=p_sha,filed_document_id=m.document_id where id=f.id;
 insert into rr_dispatch_private.rate_mail_preflight as q(file_id,owner_id,status,next_attempt)
 values(p_id,office,status_,null) on conflict(file_id) do update set status=excluded.status,attempts=q.attempts+1,next_attempt=null,checked_at=clock_timestamp();
 return true;
end $fn$;
-- The existing interactive import must honor the same unique-current checksum
-- proof. Ambiguous matches remain visible for manual review, never auto-filed.
create or replace function rr_dispatch_private.rate_mail_digest(p_actor uuid,p_id uuid,p_sha text)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare f rr_dispatch_private.rate_mail_files;m record;
begin
 if p_actor is null or p_actor is distinct from rr_dispatch_private.broker_watch_owner() or coalesce(p_sha,'')!~'^[0-9a-f]{64}$' then return null;end if;
 select * into f from rr_dispatch_private.rate_mail_files where id=p_id and owner_id=p_actor for update;
 if not found or (f.sha256 is not null and f.sha256<>p_sha) then return null;end if;
 if f.filed_document_id is not null then return jsonb_build_object('status','filed');end if;
 select * into m from rr_dispatch_private.rate_exact_document(p_actor,p_sha);
 update rr_dispatch_private.rate_mail_files set sha256=p_sha,filed_document_id=m.document_id where id=f.id;
 return jsonb_build_object('status',case when m.document_id is not null then 'filed' when m.match_count>0 then 'ambiguous' else 'pending' end,'loadNumber',case when m.document_id is not null then m.load_number end);
end $fn$;

create function rr_dispatch_private.intake_learning_status()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); cfg rr_dispatch_private.firstline_receipt_control; rows_ jsonb; preflight jsonb;
begin
 if office is null or office is distinct from auth.uid() then raise insufficient_privilege;end if;
 select * into cfg from rr_dispatch_private.firstline_receipt_control where owner_id=office;
 select coalesce(jsonb_agg(to_jsonb(q) order by q."receivedAt" desc),'[]') into rows_ from (
 select e.invoice_number as "invoiceNumber",e.received_at as "receivedAt",e.web_link as "webLink",m.load_number as "loadNumber",m.load_id as "loadId",m.operator_id as "operatorId",
  -- A prior automatic acknowledgment is history unless the same current
  -- submission still has undisputed proof. Never carry its green status into
  -- a corrected invoice, reused number or later delivery dispute.
  case when e.applied_at is not null and m.load_id=e.applied_load_id and m.source_revision=e.applied_source_revision
    and m.exact_parent and m.exact_load and m.auth_pass and m.already_ack then 'confirmed_exact'
   when e.applied_at is not null then 'historical_ack' when e.status='queued' then 'queued' when e.status='rejected' then 'review_format' when e.status='read_failed' then 'read_failed'
   when m.already_ack then 'already_recorded' when m.load_id is null then 'no_unique_current_submission'
   when m.exact_parent and m.exact_load and m.auth_pass then 'exact_review' else 'source_review' end status
 from rr_dispatch_private.firstline_receipt_evidence e left join lateral rr_dispatch_private.firstline_match(office,e.message_id) m on true
 where e.owner_id=office order by e.received_at desc,e.message_id limit 30) q;
 select jsonb_build_object('readyForReader',count(*) filter(where p.status='ready_for_reader' and f.filed_document_id is null),
 'duplicateFiled',count(*) filter(where p.status='duplicate_filed'),'ambiguous',count(*) filter(where p.status='ambiguous' and f.filed_document_id is null),
 'failed',count(*) filter(where p.status='failed'),'largeManual',count(*) filter(where f.byte_size>4194304 and f.filed_document_id is null and f.sha256 is null))
 into preflight from rr_dispatch_private.rate_mail_files f left join rr_dispatch_private.rate_mail_preflight p on p.file_id=f.id and p.owner_id=f.owner_id where f.owner_id=office;
 return jsonb_build_object('autoConfirmExact',coalesce(cfg.auto_confirm_exact,false),'lastChecked',cfg.last_success,'checkedThrough',cfg.checked_through,
 'error',cfg.error_code,'receipts',rows_,'ratePreflight',preflight,'enabled',coalesce(office=rr_dispatch_private.broker_watch_owner(),false));
end $fn$;
create function rr_dispatch_private.firstline_set_auto(p_enabled boolean)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(true);
begin
 if office is null or office is distinct from auth.uid() or p_enabled is null then return false;end if;
 if p_enabled and office is distinct from rr_dispatch_private.broker_watch_owner() then return false;end if;
 insert into rr_dispatch_private.firstline_receipt_control as c(owner_id,auto_confirm_exact,enabled_at)
 values(office,p_enabled,case when p_enabled then clock_timestamp() end)
 on conflict(owner_id) do update set auto_confirm_exact=excluded.auto_confirm_exact,enabled_at=case when c.auto_confirm_exact=excluded.auto_confirm_exact then c.enabled_at else excluded.enabled_at end;
 return true;
end $fn$;
create function public.rr_firstline_window(p_lease uuid) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.firstline_window(p_lease) $fn$;
create function public.rr_firstline_discover(p_lease uuid,p_from timestamptz,p_through timestamptz,p_messages jsonb,p_error text) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.firstline_discover(p_lease,p_from,p_through,p_messages,p_error) $fn$;
create function public.rr_firstline_pending(p_lease uuid) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.firstline_pending(p_lease) $fn$;
create function public.rr_firstline_record(p_lease uuid,p_message text,p_evidence jsonb,p_error text) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.firstline_record(p_lease,p_message,p_evidence,p_error) $fn$;
create function public.rr_rate_preflight_pending(p_lease uuid) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.rate_preflight_pending(p_lease) $fn$;
create function public.rr_rate_preflight_record(p_lease uuid,p_id uuid,p_sha text,p_error text) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.rate_preflight_record(p_lease,p_id,p_sha,p_error) $fn$;
create function public.rr_company_intake_learning_status() returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.intake_learning_status() $fn$;
create function public.rr_company_firstline_set_auto(p_enabled boolean) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.firstline_set_auto(p_enabled) $fn$;
revoke all on function rr_dispatch_private.firstline_subject(text),rr_dispatch_private.firstline_window(uuid),rr_dispatch_private.firstline_discover(uuid,timestamptz,timestamptz,jsonb,text),rr_dispatch_private.firstline_pending(uuid),
 rr_dispatch_private.firstline_match(uuid,text),rr_dispatch_private.firstline_promote(uuid,text),rr_dispatch_private.firstline_record(uuid,text,jsonb,text),
 rr_dispatch_private.rate_preflight_pending(uuid),rr_dispatch_private.rate_exact_document(uuid,text),rr_dispatch_private.rate_preflight_record(uuid,uuid,text,text),
 rr_dispatch_private.intake_learning_status(),rr_dispatch_private.firstline_set_auto(boolean),
 public.rr_firstline_window(uuid),public.rr_firstline_discover(uuid,timestamptz,timestamptz,jsonb,text),public.rr_firstline_pending(uuid),public.rr_firstline_record(uuid,text,jsonb,text),
 public.rr_rate_preflight_pending(uuid),public.rr_rate_preflight_record(uuid,uuid,text,text),public.rr_company_intake_learning_status(),public.rr_company_firstline_set_auto(boolean)
 from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.firstline_window(uuid),rr_dispatch_private.firstline_discover(uuid,timestamptz,timestamptz,jsonb,text),
 rr_dispatch_private.firstline_pending(uuid),rr_dispatch_private.firstline_record(uuid,text,jsonb,text),
 rr_dispatch_private.rate_preflight_pending(uuid),rr_dispatch_private.rate_preflight_record(uuid,uuid,text,text),
 public.rr_firstline_window(uuid),public.rr_firstline_discover(uuid,timestamptz,timestamptz,jsonb,text),public.rr_firstline_pending(uuid),public.rr_firstline_record(uuid,text,jsonb,text),
 public.rr_rate_preflight_pending(uuid),public.rr_rate_preflight_record(uuid,uuid,text,text) to service_role;
grant execute on function rr_dispatch_private.intake_learning_status(),rr_dispatch_private.firstline_set_auto(boolean),
 public.rr_company_intake_learning_status(),public.rr_company_firstline_set_auto(boolean) to authenticated;
notify pgrst,'reload schema';
commit;
