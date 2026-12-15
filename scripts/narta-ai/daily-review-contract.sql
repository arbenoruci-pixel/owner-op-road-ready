-- psql -X -v ON_ERROR_STOP=1 -f scripts/narta-ai/daily-review-contract.sql
-- Fresh disposable cluster only. Includes all verified-alert tests.
\ir verified-alerts-contract.sql
alter table rr_ai_private.reservations add column calls int,add column charged_micros bigint,add column local_day date;
alter table rr_dispatch_private.broker_requirement_memory add column reviewed_at timestamptz;
alter table rr_dispatch_private.rate_mail_files add column id uuid,add column sha256 text,add column byte_size bigint;
create table rr_dispatch_private.rate_mail_preflight(owner_id uuid,file_id uuid,status text,eligible boolean);
-- Eligibility is separately covered by the broker recovery SQL contract.
create function rr_dispatch_private.rate_retryable(p rr_dispatch_private.rate_mail_preflight)
returns boolean language sql stable as $$select p.eligible$$;
create table rr_lease_private.company_auto_invoice_jobs(owner_id uuid,status text,load_id uuid,packet_claim_id uuid,claimed_at timestamptz);
\ir ../../supabase/migrations/20261215032831_narta_daily_review.sql
begin;
create function pg_temp.expect(ok boolean, detail text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Daily review failure: %',detail;end if;end $$;
select pg_temp.expect(exists(select from cron.jobs where name='rr-narta-daily-review' and spec='10 6 * * *'
 and command='select rr_ai_private.daily_review_tick()'),'nightly job registered');
select pg_temp.expect(not has_function_privilege('anon','public.rr_company_daily_review()','execute')
 and not has_function_privilege('authenticated','rr_ai_private.daily_review_tick()','execute')
 and not has_function_privilege('authenticated','rr_ai_private.daily_review_metrics(uuid,date,timestamptz)','execute')
 and not has_table_privilege('authenticated','rr_ai_private.daily_reviews','select')
 and not has_table_privilege('service_role','rr_ai_private.daily_reviews','update'),'privilege boundary');
do $$
declare
 office uuid:='00000000-0000-4000-8000-000000000001';
 other uuid:='00000000-0000-4000-8000-000000000002';
 lid uuid:='00000000-0000-4000-8000-000000000100';
 claim uuid:=gen_random_uuid(); pdf uuid:=gen_random_uuid(); pdf2 uuid:=gen_random_uuid();
 stamp timestamptz:='2026-11-02 07:30:00Z';
 day_ date:='2026-11-01';
 x jsonb;
begin
 insert into rr_ai_private.reservations(owner_id,calls,local_day,created_at,settled_at,charged_micros) values
 (office,2,day_,stamp-interval '5 hours',stamp-interval '4 hours',3123),
 (office,1,day_,stamp-interval '5 hours',null,400000),
 (other,2,day_,stamp-interval '5 hours',stamp-interval '4 hours',19234);
 insert into rr_dispatch_private.broker_requirement_memory values
  (office,'2026-11-01 04:59:59Z'),(office,'2026-11-01 05:00Z'),(office,'2026-11-02 05:59:59Z'),(office,'2026-11-02 06:00Z'),
  (office,'2026-03-08 05:59:59Z'),(office,'2026-03-08 06:00Z'),(office,'2026-03-09 04:59:59Z'),(office,'2026-03-09 05:00Z');
 insert into rr_dispatch_private.rate_mail_files(owner_id,id,byte_size) values (office,pdf,500),(office,pdf2,510);
 insert into rr_dispatch_private.rate_mail_preflight values (office,pdf,'failed',true),(office,pdf2,'failed',false);
 insert into rr_lease_private.company_packet_attempts(claim_id,load_id,owner_id,status) values(claim,lid,office,'accepted');
 insert into rr_lease_private.company_auto_invoice_jobs values
 (office,'review',lid,claim,null),(office,'sending',gen_random_uuid(),null,stamp-interval '6 minutes'),
 (office,'sending',gen_random_uuid(),null,stamp-interval '1 minute'),(other,'held',gen_random_uuid(),null,null);
 insert into rr_dispatch_private.broker_driver_requirements(id,owner_id,load_id,created_at,mail_status) values
 (gen_random_uuid(),office,lid,stamp-interval '3 hours','queued'),(gen_random_uuid(),office,lid,stamp-interval '5 minutes','queued');
 insert into rr_ai_private.ops_history(case_id,owner_id,episode,transition,rule_code,rule_version,observed_at)
 select id,office,n,'opened','bol_unlinked','ops-v1',stamp-interval '5 hours'
 from (select id from rr_ai_private.ops_cases where owner_id=office limit 1) c cross join generate_series(40,41) n;
 x:=rr_ai_private.daily_review_metrics(office,day_,stamp);
 perform pg_temp.expect(x @> '{"accountedCalls":2,"pendingCalls":1,"estimatedMicros":3123,"patternsReviewed":2,
   "snapshot":{"failedPdfs":1,"retryingPdfs":1,"reviewInvoices":1,"reviewMail":1}}','owner, queue, DST and usage counts');
 perform pg_temp.expect((x#>>'{frequent,0,count}')::int>=2,'repeat detection');
 perform pg_temp.expect(rr_ai_private.daily_review_metrics(office,'2026-03-08',stamp)->>'patternsReviewed'='2','short DST day');
 -- Carry earlier issues forward independently of today's opens, and never
 -- count a stale case as a current failure or a verified recovery.
 update rr_ai_private.ops_cases set last_seen=stamp-interval '1 day' where owner_id=office and state='open';
 update rr_ai_private.ops_scan_state set last_scan=stamp-interval '2 minutes' where owner_id=office;
 update rr_ai_private.ops_cases set last_seen=stamp-interval '2 minutes'
   where owner_id=office and state='open' and rule_code='bol_unlinked';
 x:=rr_ai_private.daily_review_metrics(office,day_,stamp);
 perform pg_temp.expect(x @> '{"snapshot":{"openOperations":1}}'
   and (x#>>'{snapshot,uncheckedOperations}')::int>0,'open and unchecked cases are distinct');
 update public.rr_lease_loads set cancelled_at=stamp where id=lid;
 perform pg_temp.expect(rr_ai_private.daily_review_metrics(office,day_,stamp)
   @> '{"snapshot":{"openOperations":0,"uncheckedOperations":0}}','cancelled cases excluded');
 update public.rr_lease_loads set cancelled_at=null where id=lid;
 perform pg_temp.expect(rr_ai_private.daily_review_tick()=1,'one archive for overlapping scopes');
 perform pg_temp.expect(rr_ai_private.daily_review_tick()=0,'idempotent rerun');
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select pg_temp.expect(public.rr_company_daily_review()#>>'{yesterday,day}'=
 ((statement_timestamp() at time zone 'America/Chicago')::date-1)::text,'owner archive');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
select pg_temp.expect(public.rr_company_daily_review()->'yesterday'='null'::jsonb,'cross-office archive excluded');
reset role;
create or replace function rr_dispatch_private.layout_owner(p_write boolean) returns uuid language sql stable as $$
 select '00000000-0000-4000-8000-000000000001'::uuid$$;
set local role authenticated;
do $$ begin
 perform public.rr_company_daily_review();
 raise exception 'Non-owner saw an owner report';
exception when insufficient_privilege then null;end $$;
rollback;
