-- Private nightly snapshots. Store counts and rule labels only. No model,
-- outbound mail, operational edits or changes to the existing scanner schedule.
begin;
set local lock_timeout='4s';

create table rr_ai_private.daily_reviews(
 owner_id uuid not null references auth.users(id) on delete cascade,
 local_day date not null,
 report jsonb not null,
 primary key(owner_id,local_day)
);
alter table rr_ai_private.daily_reviews enable row level security;
revoke all on rr_ai_private.daily_reviews from public,anon,authenticated,service_role;

-- Use consecutive local midnights, including the 23 and 25 hour days. Mutable
-- queues are a snapshot at capture time, separate from dated event counts.
create function rr_ai_private.daily_review_metrics(p_owner uuid,p_day date,p_at timestamptz)
returns jsonb language sql stable security invoker set search_path='' set jit='off' as $fn$
 with bounds as (
   select p_day::timestamp at time zone 'America/Chicago' as lo,
     least((p_day+1)::timestamp at time zone 'America/Chicago',p_at) as hi
 ), history as materialized (
   select transition,rule_code,rule_version,proof from rr_ai_private.ops_history h,bounds
    where h.owner_id=p_owner and h.observed_at>=lo and h.observed_at<hi
 ), frequent as (
   select c.label,count(*) as n from history h
    join rr_ai_private.ops_catalog() c on c.code=h.rule_code and c.version=h.rule_version
    where h.transition='opened' group by c.label having count(*)>=2
    order by n desc,c.label limit 3
 ), usage_totals as (
   select coalesce(sum(calls) filter(where settled_at<=p_at),0) as accounted,
     coalesce(sum(calls) filter(where settled_at is null or settled_at>p_at),0) as pending,
     coalesce(sum(charged_micros) filter(where settled_at<=p_at),0) as estimated
   from rr_ai_private.reservations where owner_id=p_owner and local_day=p_day and created_at<p_at
 ), pdf_queue as (
   select count(*) filter(where (f.byte_size<=4194304 and rr_dispatch_private.rate_retryable(p)) is not true) as failures,
     count(*) filter(where f.byte_size<=4194304 and rr_dispatch_private.rate_retryable(p)) as retries
   from rr_dispatch_private.rate_mail_preflight p
   join rr_dispatch_private.rate_mail_files f on f.id=p.file_id and f.owner_id=p.owner_id
   where p.status in ('failed','retry') and p.owner_id=p_owner and f.filed_document_id is null and f.sha256 is null
 )
 select jsonb_build_object(
   'day',p_day,'capturedAt',p_at,
   'accountedCalls',u.accounted,'pendingCalls',u.pending,'estimatedMicros',u.estimated,
   'opened',(select count(*) from history where transition='opened'),
   'recovered',(select count(*) from history where transition='recovered' and proof is not null),
   'frequent',coalesce((select jsonb_agg(jsonb_build_object('label',label,'count',n) order by n desc,label) from frequent),'[]'::jsonb),
   'systemRecoveries',(select count(*) from rr_ai_private.health_recoveries
     where owner_id=p_owner and verified_at>=lo and verified_at<hi),
   'patternsReviewed',(select count(*) from rr_dispatch_private.broker_requirement_memory
     where owner_id=p_owner and reviewed_at>=lo and reviewed_at<hi),
   'tasksAdded',(select count(*) from rr_dispatch_private.broker_driver_requirements
     where owner_id=p_owner and created_at>=lo and created_at<hi),
   'tasksConfirmed',(select count(*) from rr_dispatch_private.broker_driver_requirements
     where owner_id=p_owner and driver_confirmed_at>=lo and driver_confirmed_at<hi),
   'receiptsApplied',(select count(*) from rr_dispatch_private.firstline_receipt_evidence
     where owner_id=p_owner and applied_at>=lo and applied_at<hi),
   'snapshot',jsonb_build_object(
     'scanAt',s.last_scan,'loads',s.loads_checked,'checks',s.observations,'limited',s.truncated,
     'openOperations',o.current_count,'uncheckedOperations',o.unchecked_count,
     'failedPdfs',q.failures,'retryingPdfs',q.retries,
     'reviewMail',(select count(*) from rr_ai_private.health_driver_notice_observations(p_owner,p_at)
       where reason is not null),
     'reviewInvoices',(select count(*) from rr_lease_private.company_auto_invoice_jobs j
       left join rr_lease_private.company_packet_attempts a on a.claim_id=j.packet_claim_id
         and a.owner_id=j.owner_id and a.load_id=j.load_id
       where j.owner_id=p_owner and a.status is distinct from 'accepted'
         and (j.status in ('held','review') or (j.status='sending' and j.claimed_at<p_at-interval '5 minutes'))),
     'openHealth',(select count(*) from rr_ai_private.health_cases where owner_id=p_owner and state='open')
   )
 ) from bounds cross join usage_totals u cross join pdf_queue q
 left join rr_ai_private.ops_scan_state s on s.owner_id=p_owner
 -- Open alerts can predate this day. Separate the last scan's matches from
 -- older cases without fresh evidence, using the scanner's own load scope.
 cross join lateral (
   select count(*) filter(where c.last_seen=s.last_scan) as current_count,
     count(*) filter(where c.last_seen is distinct from s.last_scan) as unchecked_count
   from rr_ai_private.ops_cases c
   join rr_ai_private.ops_scope(p_owner,p_at) l on l.id=c.load_id and l.operator_id=c.operator_id
   where c.owner_id=p_owner and c.state='open'
 ) o
$fn$;

-- Independently scheduled, so a report failure cannot interrupt operations.
-- The same date can run twice without replacing the original observations.
create function rr_ai_private.daily_review_tick()
returns integer language plpgsql security definer set search_path='' set jit='off' as $fn$
declare
 stamp timestamptz:=statement_timestamp();
 target date:=(stamp at time zone 'America/Chicago')::date-1;
 total integer;
begin
 insert into rr_ai_private.daily_reviews(owner_id,local_day,report)
 select t.owner_id,target,rr_ai_private.daily_review_metrics(t.owner_id,target,stamp)
 from (select owner_id from rr_ai_private.control union select owner_id from rr_ai_private.ops_scan_state) t
 where not exists(select 1 from rr_ai_private.daily_reviews r where r.owner_id=t.owner_id and r.local_day=target)
 on conflict(owner_id,local_day) do nothing;
 get diagnostics total=row_count;
 delete from rr_ai_private.daily_reviews where local_day<=target-30;
 return total;
end $fn$;

create function rr_ai_private.daily_review_status()
returns jsonb language plpgsql security definer set search_path='' set jit='off' as $fn$
declare
 office uuid:=rr_dispatch_private.layout_owner(false);
 stamp timestamptz:=statement_timestamp();
 today date:=(stamp at time zone 'America/Chicago')::date;
begin
 if office is null or office is distinct from auth.uid() then
   raise insufficient_privilege using message='Company owner required';
 end if;
 return jsonb_build_object(
   'today',rr_ai_private.daily_review_metrics(office,today,stamp),
   'yesterday',(select r.report from rr_ai_private.daily_reviews r
     where r.owner_id=office and r.local_day=today-1));
end $fn$;

create function public.rr_company_daily_review()
returns jsonb language sql security invoker set search_path='' as $fn$
 select rr_ai_private.daily_review_status()
$fn$;
revoke all on function rr_ai_private.daily_review_metrics(uuid,date,timestamptz),
 rr_ai_private.daily_review_tick(),rr_ai_private.daily_review_status(),public.rr_company_daily_review()
 from public,anon,authenticated,service_role;
grant execute on function rr_ai_private.daily_review_status(),public.rr_company_daily_review() to authenticated;
-- 06:10 UTC is always after Chicago midnight, including DST.
select cron.schedule('rr-narta-daily-review','10 6 * * *','select rr_ai_private.daily_review_tick()');
notify pgrst,'reload schema';
commit;
