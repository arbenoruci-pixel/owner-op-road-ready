-- Extend the existing private office view and 15-minute observation loop.
-- No delivery, billing, settlement, approval or notification mutations.
set local lock_timeout='4s';
set local search_path='';
do $guard$
begin
 if not exists(select from pg_catalog.pg_proc where oid='rr_ai_private.ops_catalog()'::regprocedure
     and md5(prosrc) in ('5d15f89ad4875b865d2472450edae5c8','9dd4f976e346da5bc6b54d6bac319aa7')) then
   raise exception 'Review changed operations function before updating: ops_catalog';
 end if;
 if not exists(select from pg_catalog.pg_proc where oid='rr_ai_private.ops_scan(uuid)'::regprocedure
     and md5(prosrc) in ('7bc8f2addbf5e877eabf9254b07f0229','e0ee40aaebfdac050d53503746e5ad9a')) then
   raise exception 'Review changed operations function before updating: ops_scan';
 end if;
 if not exists(select from pg_catalog.pg_proc where oid='rr_ai_private.ops_status()'::regprocedure
     and md5(prosrc) in ('59595530224aa10d53567fbca4d643f1','fd8a4ad9829a6aa06029809427949c5c')) then
   raise exception 'Review changed operations function before updating: ops_status';
 end if;
end
$guard$;

-- Current dispatch and billing evidence remain independent. The existing
-- 15-minute scan and the owner view use the same additional checks. Neither
-- the mail claim nor the driver workflow calls this function.
create or replace function rr_ai_private.ops_review_checks(p_owner uuid,p_data jsonb,p_now timestamptz)
returns table(load_id uuid,operator_id uuid,rule_code text,source_key text,stop_key text,
 state text,proof text,deadline timestamptz,amount_cents bigint)
language sql stable security invoker set search_path='' set jit='off' as $ops$
 with evidence as materialized (select * from rr_ai_private.ops_evaluate(p_data,p_now)),
 scoped as materialized (
   select (j->>'id')::uuid lid,(j->>'operatorId')::uuid oid,j->>'status' status,
     j->'billing' bill,j->'stops' stops
   from jsonb_array_elements(p_data->'loads') j
 )
 select * from evidence
 union all
 select lid,oid,'active_billed',
   'billing:'||md5(jsonb_build_array(bill->>'invoiceNumber',extract(epoch from (bill->>'submittedAt')::timestamptz))::text),
   null::text,
   case when status in ('assigned','picked_up') then 'issue' else 'clear' end,
   case when status in ('delivered','closed') then 'same_invoice_nonactive_load' end,
   null::timestamptz,null::bigint
 from scoped where status in ('assigned','picked_up','delivered','closed')
   and bill->>'state' in ('submitted','paid_recorded','funded_verified')
   and nullif(btrim(bill->>'invoiceNumber'),'') is not null
   and (bill->>'submittedAt')::timestamptz<=p_now
 union all
 -- Once a stop ends, its live timer disappears. Only a subsequent recorded
 -- contact on the same arrival and assignment can close the original case.
 select c.load_id,c.operator_id,c.rule_code,c.source_key,c.stop_key,'clear',
        'recorded_broker_contact',c.deadline,null::bigint
 from rr_ai_private.ops_cases c
 join scoped s on s.lid=c.load_id and s.oid=c.operator_id
 join public.rr_lease_loads l on l.id=c.load_id and l.operator_id=c.operator_id
 join public.rr_lease_operators o on o.id=c.operator_id and o.carrier_user_id=p_owner
 join rr_lease_private.driver_stop_arrivals a on a.load_id=c.load_id
    and a.id::text=c.source_key and a.carrier_user_id=p_owner and a.stop_key=c.stop_key
    and a.actor=case o.workspace_kind when 'leased' then o.driver_user_id when 'carrier' then o.carrier_user_id end
 join rr_lease_private.detention_stop_updates u on u.arrival_id=a.id
 where c.owner_id=p_owner and c.rule_code='detention_contact' and c.rule_version='ops-v1' and c.state='open'
   and a.arrived_at between greatest(coalesce(l.workflow_route_changed_at,'-infinity'),
     coalesce(o.arrival_driver_changed_at,'-infinity')) and c.first_seen
   and u.contacted_at between greatest(c.first_seen,a.arrived_at,u.check_in_at) and p_now
   and exists(select from jsonb_array_elements(s.stops) stop where stop->>'key'=c.stop_key and stop->>'kind'=a.kind)
   and not exists(select from evidence e where e.load_id=c.load_id and e.operator_id=c.operator_id
     and e.rule_code=c.rule_code and e.source_key=c.source_key)
$ops$;
revoke all on function rr_ai_private.ops_review_checks(uuid,jsonb,timestamptz) from public,anon,authenticated,service_role;

-- Owner-only evidence for the dashboard. A filename, a timer, an email,
-- or a cancelled load is a review lead only. No amount is parsed from text.
create or replace function rr_ai_private.ops_extras(p_owner uuid,p_data jsonb,p_now timestamptz)
returns jsonb language sql stable security invoker set search_path='' set jit='off' as $ops$
 with cancellations as materialized (
   select l.id,l.operator_id,l.load_number,l.load_type,l.gross_cents,l.tonu_confirmation_id,l.cancelled_at
   from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
   where o.carrier_user_id=p_owner and o.company_archived_at is null
    and l.status='cancelled' and l.cancelled_at between p_now-interval '90 days' and p_now
    and l.load_type in ('FREIGHT','TONU') and coalesce(l.broker_rules->>'testOnly','false')<>'true'
    and l.load_number !~* '^(TEST[-_]|QA[-_]|RR-POD-TEST[-_]|RR-POD-LIVE-QA[-_])'
    and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
   order by l.cancelled_at desc,l.id limit 51
 ), scoped as materialized (
   select l.id,l.operator_id,l.load_number,j
   from jsonb_array_elements(p_data->'loads') j
   join public.rr_lease_loads l on l.id=(j->>'id')::uuid and l.operator_id=(j->>'operatorId')::uuid
   join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner and o.company_archived_at is null
 ), docs as materialized (
   select d.id,d.load_id,d.created_at,
    case when d.file_name ~* '(^|[^a-z])(parking|gate[ _-]?fee|port[ _-]?fee)([^a-z]|$)' then 'parking'
      when d.file_name ~* '(^|[^a-z])tonu([^a-z]|$)' then 'tonu'
      when d.file_name ~* '(^|[^a-z])detention([^a-z]|$)' then 'detention' end category
   from scoped s join public.rr_lease_documents d on d.load_id=s.id
   where d.kind='supporting' and d.is_ready and d.is_current and d.created_at<=p_now
    and not exists(select from public.rr_lease_mail_events m where m.load_id=s.id and m.document_id=d.id and m.rejected_at is not null)
 ), approved as materialized (
   select e.load_id,e.entry_type,e.source_document_id,e.amount_cents,e.created_at
   from scoped s join public.rr_lease_ledger_entries e on e.operator_id=s.operator_id and e.load_id=s.id
   where e.status='POSTED' and e.entry_type in ('DETENTION','CREDIT') and e.amount_cents>0
     and e.approved_by is not null and e.created_at<=p_now
     and not exists(select from public.rr_lease_ledger_entries r where r.reversal_of_id=e.id
       and r.status='POSTED' and r.entry_type='REVERSAL')
 ), lines as (
   select s.id,s.operator_id,s.load_number,'lumper'::text kind,r.stop_key,
      case when (s.j->>'lumperApproved')::boolean then 'rate_approved'
        when q.status='accepted' and q.provider_id is not null and q.changed_at between r.reported_at and p_now then 'requested'
        when q.status='accepted' and q.changed_at<=p_now then 'request_recorded'
        when q.status in ('sending','review','accepted') then 'check_submission'
        else 'check_request' end stage,
      r.amount_cents::bigint amount_cents,coalesce(q.changed_at,r.reported_at) seen_at
   from scoped s join rr_lease_private.delivery_lumper_reports r on r.load_id=s.id and r.payer='carrier'
   left join rr_lease_private.lumper_rate_requests q on q.load_id=s.id and q.stop_key=r.stop_key
   where r.reported_at<=p_now and r.amount_cents>0
   union all
   select s.id,s.operator_id,s.load_number,d.category,null,
       case when a.n=1 then 'ledger_credit' else 'check_document' end,
       case when a.n=1 then a.cents end,d.created_at
   from scoped s join docs d on d.load_id=s.id and d.category in ('parking','tonu','detention')
   cross join lateral (
     select count(*) n,max(amount_cents) cents from approved a
     where d.category='parking' and a.entry_type='CREDIT' and a.load_id=s.id and a.source_document_id=d.id
   ) a
   where not (d.category='detention' and exists(select from approved e where e.load_id=s.id
      and e.entry_type='DETENTION' and e.source_document_id=d.id))
   union all
   select s.id,s.operator_id,s.load_number,'detention',null,'ledger_posted',a.amount_cents,a.created_at
   from scoped s join approved a on a.load_id=s.id and a.entry_type='DETENTION'
   union all
   select s.id,s.operator_id,s.load_number,'detention',c.stop_key,
      case when c.state='verified_recovered' and c.proof='recorded_broker_contact' then 'contact_recorded'
        else 'check_contact' end,null,coalesce(c.recovered_at,c.last_seen)
   from scoped s join rr_ai_private.ops_cases c on c.owner_id=p_owner and c.load_id=s.id and c.operator_id=s.operator_id
   where c.rule_code='detention_contact' and c.rule_version='ops-v1' and c.last_seen>=p_now-interval '30 days'
     and s.j->'billing'->>'submittedAt' is null
     and exists(select from jsonb_array_elements(s.j->'stops') st where st->>'key'=c.stop_key and st->>'doneAt' is not null)
   union all
   select s.id,s.operator_id,s.load_number,'tonu',null,
      case when t.confirmed then 'tonu_confirmed' else 'check_cancellation' end,
      case when t.confirmed then s.gross_cents end,s.cancelled_at
   from (select * from cancellations order by cancelled_at desc,id limit 50) s
   cross join lateral (select s.load_type='TONU' and s.gross_cents>0 and exists(
     select from public.rr_lease_documents d join public.rr_lease_mail_events m on m.load_id=d.load_id and m.document_id=d.id
       and m.sha256=d.sha256 and m.carrier_user_id=p_owner and m.verified_for_billing and m.rejected_at is null
     join rr_lease_private.step3_decisions dec on dec.carrier_user_id=p_owner and dec.entity_id=s.id and dec.kind='OTR_TONU'
       and dec.payload->'request'->>'amount'=s.gross_cents::text and dec.payload->'request'->>'document'=d.id::text
       and dec.payload->>'sha256'=d.sha256
     where d.id=s.tonu_confirmation_id and d.load_id=s.id and d.kind='supporting' and d.is_current and d.is_ready
    ) confirmed) t
 ), ranked as materialized (
   select *,row_number() over(order by stage in ('rate_approved','ledger_credit','ledger_posted','tonu_confirmed'),
     seen_at desc nulls last,id,kind,stop_key) as rn from lines
 )
 select jsonb_build_object('limited',(select count(*)>50 from cancellations) or exists(select from ranked where rn>150),
    'items',coalesce((select jsonb_agg(jsonb_build_object('load_id',id,'operator_id',operator_id,'loadNumber',load_number,
      'kind',kind,'stage',stage,'stop_key',stop_key,'amount_cents',amount_cents,'observed_at',seen_at)
      order by rn) from ranked where rn<=150),'[]'::jsonb))
$ops$;
revoke all on function rr_ai_private.ops_extras(uuid,jsonb,timestamptz) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION rr_ai_private.ops_catalog()
 RETURNS TABLE(code text, version text, area text, priority integer, label text)
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
 select v.code,'ops-v1',v.area,v.priority,v.label from (values
 ('active_billed','workflow',2,'Billed load still marked active'),
 ('ratecon_missing','contract',2,'Rate confirmation evidence missing'),
 ('temperature_conflict','contract',1,'Reported temperature conflict'),
 ('appointment_review','prediction',1,'Upcoming or overdue appointment · verify ETA'),
 ('detention_contact','penalty',1,'Detention notice needs review'),
 ('broker_task_unconfirmed','dispatch',1,'Broker task confirmation pending'),
 ('clearance_pending','penalty',1,'Broker clearance pending'),
 ('stop_finish_pending','workflow',2,'Stop completion pending'),
 ('bol_unlinked','documents',2,'No current stop-linked BOL'),
 ('pod_unlinked','documents',2,'No current stop-linked POD'),
 ('lumper_unapproved','money',1,'Carrier-paid lumper needs revised-rate approval'),
 ('invoice_not_submitted','money',2,'Completed freight without recorded invoice submission'),
 ('factor_receipt_pending','invoice',2,'FirstLine acknowledgment not yet verified'),
 ('payment_deadline','payable',2,'Driver payout deadline passed')
 ) v(code,area,priority,label)
$function$;

CREATE OR REPLACE FUNCTION rr_ai_private.ops_scan(p_owner uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
declare stamp timestamptz:=clock_timestamp(); data jsonb; x record; old rr_ai_private.ops_cases; new_id uuid;
 observed integer:=0; clipped boolean:=false;
begin
 if p_owner is null or not exists(select 1 from auth.users u where u.id=p_owner and u.email_confirmed_at is not null
   and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false) and to_jsonb(u)->>'deleted_at' is null
   and coalesce((to_jsonb(u)->>'banned_until')::timestamptz<=stamp,true)) then return false;end if;
 if not pg_try_advisory_xact_lock(hashtextextended('narta-ops-shadow:'||p_owner::text,0)) then return false;end if;
 data:=rr_ai_private.ops_snapshot_data(p_owner,stamp);
 clipped:=coalesce((data->>'truncated')::boolean,false);
 for x in select e.*,c.version from rr_ai_private.ops_review_checks(p_owner,data,stamp) e
   join rr_ai_private.ops_catalog() c on c.code=e.rule_code
   order by (e.state='issue') desc,c.priority,e.load_id,e.source_key limit 3001
 loop
  observed:=observed+1;
  if observed>3000 then clipped:=true;exit;end if;
  select * into old from rr_ai_private.ops_cases q where q.owner_id=p_owner and q.load_id=x.load_id and q.operator_id=x.operator_id
    and q.rule_code=x.rule_code and q.rule_version=x.version and q.source_key=x.source_key;
  if x.state='issue' then
    if old.id is null or old.state='verified_recovered' then
     insert into rr_ai_private.ops_cases as q(owner_id,load_id,operator_id,rule_code,rule_version,source_key,stop_key,state,first_seen,last_seen,deadline,amount_cents)
      values(p_owner,x.load_id,x.operator_id,x.rule_code,x.version,x.source_key,x.stop_key,'open',stamp,stamp,x.deadline,x.amount_cents)
      on conflict(owner_id,load_id,operator_id,rule_code,rule_version,source_key) do update set state='open',episode=q.episode+1,
       first_seen=stamp,last_seen=stamp,recovered_at=null,proof=null,deadline=excluded.deadline,amount_cents=excluded.amount_cents
      returning id,episode into old.id,old.episode;
     insert into rr_ai_private.ops_history(case_id,owner_id,episode,transition,rule_code,rule_version,observed_at)
      values(old.id,p_owner,old.episode,'opened',x.rule_code,x.version,stamp) on conflict do nothing;
    else
     update rr_ai_private.ops_cases set last_seen=stamp,deadline=x.deadline,amount_cents=x.amount_cents where id=old.id;
    end if;
  elsif x.state='clear' and x.proof is not null and old.id is not null then
    if old.state='open' and old.first_seen<stamp then
     insert into rr_ai_private.ops_history(case_id,owner_id,episode,transition,rule_code,rule_version,observed_at,proof)
       values(old.id,p_owner,old.episode,'recovered',x.rule_code,x.version,stamp,x.proof) on conflict do nothing;
     update rr_ai_private.ops_cases set state='verified_recovered',last_seen=stamp,recovered_at=stamp,proof=x.proof where id=old.id;
    elsif old.state='verified_recovered' then
     update rr_ai_private.ops_cases set last_seen=stamp where id=old.id;
    end if;
  end if;
 end loop;
 -- Unobserved cases remain unresolved. No recovery is inferred from absence,
 -- cancellation, reassignment, stale source records or bounded coverage.
 insert into rr_ai_private.ops_scan_state(owner_id,last_scan,loads_checked,observations,truncated,rule_version)
  values(p_owner,stamp,jsonb_array_length(data->'loads'),least(observed,3000),clipped,'ops-v1')
  on conflict(owner_id) do update set last_scan=excluded.last_scan,loads_checked=excluded.loads_checked,
   observations=excluded.observations,truncated=excluded.truncated,rule_version=excluded.rule_version;
 return true;
end $function$;

CREATE OR REPLACE FUNCTION rr_ai_private.ops_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
declare office uuid:=rr_dispatch_private.layout_owner(false); stamp timestamptz:=clock_timestamp(); data jsonb; found_cases jsonb; catalog jsonb; scan rr_ai_private.ops_scan_state;
 issue_count bigint; history jsonb; stale_count bigint; pending jsonb;
begin
 if office is null or office is distinct from auth.uid() then raise insufficient_privilege using message='Company owner required';end if;
 data:=rr_ai_private.ops_snapshot_data(office,stamp);
 select * into scan from rr_ai_private.ops_scan_state where owner_id=office;
 with issues as materialized (
  select e.*,c.area,c.label,c.priority,c.version,x.first_seen,x.last_seen
  from rr_ai_private.ops_review_checks(office,data,stamp) e join rr_ai_private.ops_catalog() c on c.code=e.rule_code
  left join rr_ai_private.ops_cases x on x.owner_id=office and x.load_id=e.load_id and x.operator_id=e.operator_id
    and x.rule_code=e.rule_code and x.rule_version=c.version and x.source_key=e.source_key and x.state='open'
  where e.state='issue'
 )
 select (select count(*) from issues),coalesce((select jsonb_agg(to_jsonb(q) order by q.priority,q.deadline nulls last,q.load_id,q.source_key)
  from (select i.*, ql.item->>'number' as "loadNumber",ql.item->>'driver' as "driverName"
    from issues i join lateral (select item from jsonb_array_elements(data->'loads') item where item->>'id'=i.load_id::text) ql on true
    order by i.priority,i.deadline nulls last,i.load_id,i.source_key limit 200) q),'[]'::jsonb)
 into issue_count,found_cases;
 select coalesce(jsonb_agg(to_jsonb(q) order by q.priority,q.code),'[]'::jsonb) into catalog from (
  select c.*,r.decision,r.reviewed_at,
   (select count(*) from rr_ai_private.ops_history h where h.owner_id=office and h.rule_code=c.code and h.rule_version=c.version and h.transition='opened') as "observedCases",
   (select count(*) from rr_ai_private.ops_history h where h.owner_id=office and h.rule_code=c.code and h.rule_version=c.version and h.transition='recovered') as "verifiedRecoveries"
  from rr_ai_private.ops_catalog() c left join rr_ai_private.ops_rule_reviews r on r.owner_id=office and r.rule_code=c.code and r.rule_version=c.version
 ) q;
 -- Prior cases stay out of the live queue until their evidence recurs.
 -- Missing scope or a stale scan is never recorded as a recovery.
 with prior as materialized (
   select c.id,c.rule_code,c.rule_version as version,c.source_key,c.stop_key,c.load_id,c.operator_id,
     c.first_seen,c.last_seen,l.load_number as "loadNumber",cat.label
   from rr_ai_private.ops_cases c
   join public.rr_lease_loads l on l.id=c.load_id and l.operator_id=c.operator_id
   join public.rr_lease_operators o on o.id=c.operator_id and o.carrier_user_id=office and o.company_archived_at is null
   left join rr_ai_private.ops_catalog() cat on cat.code=c.rule_code and cat.version=c.rule_version
   where c.owner_id=office and c.state='open' and c.last_seen<scan.last_scan
 )
 select (select count(*) from prior),coalesce((select jsonb_agg(to_jsonb(q) order by q.last_seen desc,q.id)
   from (select * from prior order by last_seen desc,id limit 100) q),'[]'::jsonb) into stale_count,pending;
 select coalesce(jsonb_agg(to_jsonb(q) order by q.observed_at desc),'[]'::jsonb) into history from (
  select h.case_id,h.episode,h.transition,h.rule_code,h.rule_version,h.observed_at,h.proof,l.load_number as "loadNumber"
  from rr_ai_private.ops_history h join rr_ai_private.ops_cases c on c.id=h.case_id and c.owner_id=office
  join public.rr_lease_loads l on l.id=c.load_id and l.operator_id=c.operator_id
  join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
  where h.owner_id=office order by h.observed_at desc,h.case_id limit 50
 ) q;
 return jsonb_build_object('mode','shadow','observedAt',stamp,'lastScan',scan.last_scan,'scanTruncated',coalesce(scan.truncated,false),
 'coverageTruncated',coalesce((data->>'truncated')::boolean,false),'loadsChecked',jsonb_array_length(data->'loads'),'issuesCount',issue_count,
 'issuesTruncated',issue_count>200,'issues',found_cases,
 'loads',coalesce((select jsonb_agg(l order by ord) from jsonb_array_elements(data->'loads') with ordinality q(l,ord) where ord<=40),'[]'::jsonb),
 'rules',catalog,'history',history,'staleOpenCases',stale_count,'priorCases',pending,'extras',rr_ai_private.ops_extras(office,data,stamp),'insights',rr_ai_private.ops_insights(data),
 'learning',jsonb_build_object('rateLayouts',(select count(*) from rr_dispatch_private.rate_layouts where owner_id=office),
 'brokerPatterns',(select count(*) from rr_dispatch_private.broker_requirement_memory where owner_id=office),
 'systemRecoveries',(select count(*) from rr_ai_private.health_recoveries where owner_id=office),
 'pendingRatePDFs',(select count(*) from rr_dispatch_private.rate_mail_files where owner_id=office and filed_document_id is null)));
end $function$;
-- Replacement keeps existing grants. Reassert least privilege on all readers.
revoke all on function rr_ai_private.ops_catalog(),rr_ai_private.ops_scan(uuid),rr_ai_private.ops_status()
  from public,anon,authenticated,service_role;
grant execute on function rr_ai_private.ops_status() to authenticated;
