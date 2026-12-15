-- Rate confirmation recovery runs within the existing leased, bounded worker.
-- Deploy the verified Outlook reader first. No emails, assignments, historical
-- repairs or immediate reprocessing are triggered by applying this migration.
begin;
set local lock_timeout='4s';

alter table rr_dispatch_private.rate_mail_preflight add column error_code text
 check (error_code in ('rate_mail_invalid_pdf','rate_mail_incomplete','rate_mail_changed',
  'rate_mail_size','rate_preflight_size','graph_throttled','rate_mail_unavailable',
  'invalid_mail_identity','intake_unavailable'));

-- A completed new failure always has a code. Existing failures have no code
-- and may be rechecked exactly once in the first week after their last check.
create function rr_dispatch_private.rate_retryable(p rr_dispatch_private.rate_mail_preflight)
returns boolean language sql stable security invoker set search_path='' as $fn$
 select (p.status='retry' and p.attempts<3)
     or (p.status='failed' and p.attempts=3 and p.error_code is null
         and p.checked_at between statement_timestamp()-interval '7 days' and statement_timestamp())
$fn$;
revoke all on function rr_dispatch_private.rate_retryable(rr_dispatch_private.rate_mail_preflight)
 from public,anon,authenticated,service_role;

create or replace function rr_dispatch_private.rate_preflight_pending(p_lease uuid)
returns jsonb language sql stable security definer set search_path='' as $fn$
 select coalesce(jsonb_agg(to_jsonb(x)),'[]') from (
  select f.id,f.message_id as "messageId",f.attachment_id as "attachmentId",f.name,f.byte_size as size
  from rr_dispatch_private.rate_mail_files f join rr_dispatch_private.rate_mail_messages m using(owner_id,message_id)
  left join rr_dispatch_private.rate_mail_preflight p on p.file_id=f.id and p.owner_id=f.owner_id
  where f.owner_id=rr_dispatch_private.rate_mail_lease(p_lease) and f.sha256 is null and f.filed_document_id is null
    and f.byte_size<=4194304 and (p.file_id is null or (rr_dispatch_private.rate_retryable(p)
        and coalesce(p.next_attempt,p.checked_at)<=clock_timestamp()))
  order by m.received_at,f.id limit 2) x
$fn$;
create or replace function rr_dispatch_private.rate_preflight_record(p_lease uuid,p_id uuid,p_sha text,p_error text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); f rr_dispatch_private.rate_mail_files; m record; status_ text;
 previous_ rr_dispatch_private.rate_mail_preflight; reason_ text;
begin
 if office is null then return false;end if;
 select * into f from rr_dispatch_private.rate_mail_files where id=p_id and owner_id=office for update;
 if not found or f.byte_size>4194304 then return false;end if;
 if f.filed_document_id is not null or f.sha256 is not null then return true;end if;
 -- The parent file lock serializes worker results with interactive checks.
 -- A repeated lease response cannot consume the next retry or revive a failure.
 select * into previous_ from rr_dispatch_private.rate_mail_preflight where file_id=p_id;
 if found then
  if previous_.owner_id<>office then return false;end if;
  if not rr_dispatch_private.rate_retryable(previous_)
   or coalesce(previous_.next_attempt,previous_.checked_at)>clock_timestamp() then return true;end if;
 end if;
 if p_error is not null then
  if p_sha is not null then return false;end if;
  reason_:=case when p_error in ('rate_mail_invalid_pdf','rate_mail_incomplete','rate_mail_changed',
   'rate_mail_size','rate_preflight_size','graph_throttled','rate_mail_unavailable',
   'invalid_mail_identity') then p_error else 'intake_unavailable' end;
  insert into rr_dispatch_private.rate_mail_preflight as q(file_id,owner_id,status,next_attempt,error_code)
  values(p_id,office,'retry',clock_timestamp()+interval '30 minutes',reason_)
  on conflict(file_id) do update set attempts=q.attempts+1,status=case when q.attempts>=2 then 'failed' else 'retry' end,
    next_attempt=case when q.attempts<2 then excluded.next_attempt end,
    checked_at=clock_timestamp(),error_code=excluded.error_code;
  return true;
 end if;
 if coalesce(p_sha,'')!~'^[a-f0-9]{64}$' then return false;end if;
 select * into m from rr_dispatch_private.rate_exact_document(office,p_sha);
 status_:=case when m.document_id is not null then 'duplicate_filed' when m.match_count>0 then 'ambiguous' else 'ready_for_reader' end;
 update rr_dispatch_private.rate_mail_files set sha256=p_sha,filed_document_id=m.document_id where id=f.id;
 insert into rr_dispatch_private.rate_mail_preflight as q(file_id,owner_id,status,next_attempt)
 values(p_id,office,status_,null) on conflict(file_id) do update set status=excluded.status,attempts=q.attempts+1,next_attempt=null,error_code=null,checked_at=clock_timestamp();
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
 -- A manual verification closes a failed check even when the automatic
 -- retry count was exhausted. Reopening unchanged results is idempotent.
 insert into rr_dispatch_private.rate_mail_preflight as q(file_id,owner_id,status,next_attempt)
 values(p_id,p_actor,case when m.document_id is not null then 'duplicate_filed'
   when m.match_count>0 then 'ambiguous' else 'ready_for_reader' end,null)
 on conflict(file_id) do update set status=excluded.status,attempts=q.attempts+1,
    next_attempt=null,error_code=null,checked_at=clock_timestamp()
 where q.owner_id=p_actor and q.status is distinct from excluded.status;
 return jsonb_build_object('status',case when m.document_id is not null then 'filed' when m.match_count>0 then 'ambiguous' else 'pending' end,'loadNumber',case when m.document_id is not null then m.load_number end);
end $fn$;

create or replace function rr_dispatch_private.intake_learning_status()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); cfg rr_dispatch_private.firstline_receipt_control; rows_ jsonb; preflight jsonb;
begin
 if office is null or office is distinct from auth.uid() then raise insufficient_privilege;end if;
 select * into cfg from rr_dispatch_private.firstline_receipt_control where owner_id=office;
 select coalesce(jsonb_agg(to_jsonb(q) order by q."receivedAt" desc),'[]') into rows_ from (
 select e.invoice_number as "invoiceNumber",e.received_at as "receivedAt",e.web_link as "webLink",m.load_number as "loadNumber",m.load_id as "loadId",m.operator_id as "operatorId",
  -- Preserve the review status. A timestamp explains the opt-in boundary,
  -- but cannot establish who sent the original or prove payment.
  m.invoice_number||':'||m.revision::text as "sourceKey",
  coalesce(cfg.auto_confirm_exact and e.received_at<cfg.enabled_at and e.applied_at is null
    and not m.already_ack and m.auth_pass and m.exact_load and nullif(e.parent_id,'') is not null
    and e.invoice_number='NEX-'||e.load_hint,false) as "beforeAuto",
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
 with checks as materialized (
  select f.id,f.name,f.byte_size,f.filed_document_id,f.sha256,p.status,p.checked_at,p.error_code,
    case when p.status in ('failed','retry') and f.filed_document_id is null and f.sha256 is null then
      case when f.byte_size<=4194304 and rr_dispatch_private.rate_retryable(p) then 'retrying' else 'failed' end
    end as issue
  from rr_dispatch_private.rate_mail_files f left join rr_dispatch_private.rate_mail_preflight p
    on p.file_id=f.id and p.owner_id=f.owner_id where f.owner_id=office
 )
 select jsonb_build_object('readyForReader',count(*) filter(where status='ready_for_reader' and filed_document_id is null),
  'duplicateFiled',count(*) filter(where status='duplicate_filed'),
  'ambiguous',count(*) filter(where status='ambiguous' and filed_document_id is null),
  'failed',count(*) filter(where issue='failed'),'retrying',count(*) filter(where issue='retrying'),
  'largeManual',count(*) filter(where byte_size>4194304 and filed_document_id is null and sha256 is null),
  'issues',(select coalesce(jsonb_agg(to_jsonb(t) order by t.issue,t."checkedAt" desc,t.id),'[]') from (
    select id,name,issue,error_code as "errorCode",checked_at as "checkedAt"
    from checks where issue is not null order by issue,checked_at desc,id limit 10) t))
 into preflight from checks;
 return jsonb_build_object('autoConfirmExact',coalesce(cfg.auto_confirm_exact,false),'lastChecked',cfg.last_success,'checkedThrough',cfg.checked_through,
 'error',cfg.error_code,'receipts',rows_,'ratePreflight',preflight,'enabled',coalesce(office=rr_dispatch_private.broker_watch_owner(),false));
end $fn$;

-- CREATE OR REPLACE preserves the previously restricted service and owner
-- grants. The new helper and private table have no client grants.
notify pgrst,'reload schema';
commit;
