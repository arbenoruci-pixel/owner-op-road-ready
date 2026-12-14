-- NARTA digital twin, versioned shadow observations, and evidence-only learning.
-- No writes to loads, documents, driver wizard, HOS, billing, settlements or email.
begin;
set local lock_timeout='4s';
create table rr_ai_private.ops_scan_state(
 owner_id uuid primary key references auth.users(id) on delete cascade,
 last_scan timestamptz not null, loads_checked integer not null, observations integer not null,
 truncated boolean not null, rule_version text not null
);
create table rr_ai_private.ops_cases(
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null references auth.users(id) on delete cascade,
 load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
 operator_id uuid not null references public.rr_lease_operators(id) on delete cascade,
 rule_code text not null, rule_version text not null, source_key text not null,
 stop_key text, state text not null check(state in ('open','verified_recovered')),
 episode integer not null default 1 check(episode>0),
 first_seen timestamptz not null,last_seen timestamptz not null,recovered_at timestamptz,
 proof text, deadline timestamptz, amount_cents bigint,
 unique(owner_id,load_id,operator_id,rule_code,rule_version,source_key),
 check((state='verified_recovered')=(recovered_at is not null and proof is not null))
);
create index ops_cases_owner on rr_ai_private.ops_cases(owner_id,state,last_seen desc);
create table rr_ai_private.ops_history(
 case_id uuid not null references rr_ai_private.ops_cases(id) on delete cascade,
 owner_id uuid not null references auth.users(id) on delete cascade,
 episode integer not null, transition text not null check(transition in ('opened','recovered')),
 rule_code text not null, rule_version text not null, observed_at timestamptz not null, proof text,
 primary key(case_id,episode,transition)
);
create index ops_history_owner on rr_ai_private.ops_history(owner_id,observed_at desc);
create table rr_ai_private.ops_rule_reviews(
 owner_id uuid not null references auth.users(id) on delete cascade,
 rule_code text not null, rule_version text not null,
 decision text not null check(decision in ('approved_shadow','rejected')),
 reviewed_at timestamptz not null default clock_timestamp(),
 primary key(owner_id,rule_code,rule_version)
);
alter table rr_ai_private.ops_scan_state enable row level security;
alter table rr_ai_private.ops_cases enable row level security;
alter table rr_ai_private.ops_history enable row level security;
alter table rr_ai_private.ops_rule_reviews enable row level security;
revoke all on rr_ai_private.ops_scan_state,rr_ai_private.ops_cases,rr_ai_private.ops_history,rr_ai_private.ops_rule_reviews from public,anon,authenticated,service_role;

create function rr_ai_private.ops_catalog()
returns table(code text,version text,area text,priority integer,label text)
language sql immutable set search_path='' as $fn$
 select v.code,'ops-v1',v.area,v.priority,v.label from (values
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
$fn$;

-- Strict offset-bearing timestamps only. Never interpret an appointment in
-- the server timezone when the source timezone is missing.
create function rr_ai_private.ops_time(p_value text)
returns timestamptz language plpgsql immutable set search_path='' as $fn$
begin
 if p_value is null or p_value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}:[0-9]{2}([.][0-9]{1,6})?([Zz]|[+-][0-9]{2}:[0-9]{2})$' then return null;end if;
 return p_value::timestamptz;
exception when datetime_field_overflow or invalid_datetime_format then return null;
end $fn$;
create function rr_ai_private.ops_scope(p_owner uuid,p_now timestamptz)
returns setof public.rr_lease_loads language sql stable set search_path='' as $fn$
 select l.* from public.rr_lease_loads l
 join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner and o.company_archived_at is null
 where l.load_type='FREIGHT' and l.cancelled_at is null
 and l.status in ('assigned','picked_up','delivered','closed')
 and (l.status in ('assigned','picked_up') or l.updated_at>=p_now-interval '90 days'
      or exists(select 1 from rr_lease_private.current_company_billing b where b.load_id=l.id and b.carrier_user_id=p_owner and b.status='invoiced')
      or (o.workspace_kind='leased' and l.payment_deadline<(p_now at time zone 'America/Chicago')::date
        and not exists(select 1 from public.rr_lease_settlements s join public.rr_lease_settlement_snapshots n
          on n.settlement_id=s.id and n.operator_id=s.operator_id
          where s.id=l.settlement_id and s.operator_id=l.operator_id and s.status='paid'
            and s.paid_at between n.issued_at and p_now and nullif(btrim(s.payment_reference),'') is not null
            and s.payment_amount_cents=n.net_cents)))
 and coalesce(l.broker_rules->>'testOnly','false')<>'true'
 and l.load_number !~* '^(TEST[-_]|QA[-_]|RR-POD-TEST[-_]|RR-POD-LIVE-QA[-_])'
 and not exists(select 1 from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
 order by (l.status in ('assigned','picked_up')) desc,l.updated_at desc nulls last,l.id limit 201
$fn$;

-- Read the current billing submission and its exact source revision. A
-- transport acceptance, recipient acknowledgment and verified funding are
-- separate proofs. No billing status is written by this engine.
create function rr_ai_private.ops_billing(p_owner uuid,p_load public.rr_lease_loads,p_now timestamptz)
returns jsonb language sql stable set search_path='' set jit='off' as $fn$
 with b as (
  select b0.* from rr_lease_private.current_company_billing b0 where b0.load_id=(p_load).id and b0.carrier_user_id=p_owner
 ), f as (
  select f0.* from public.rr_lease_factoring f0 where f0.load_id=(p_load).id
 ), src as (
  select h.* from rr_lease_private.company_billing_events h join b on h.load_id=b.load_id and h.carrier_user_id=b.carrier_user_id
  and h.invoice_number=b.invoice_number and h.amount_cents=b.amount_cents and h.invoiced_at=b.invoiced_at
  where h.source='outlook' and h.sent_reference is not null order by h.revision desc limit 1
 ), notices as (
  select max(x.created_at) filter(where x.event_type='COMPANY_PACKET_RECEIVED') ack,
         max(x.created_at) filter(where x.event_type='COMPANY_PACKET_DELIVERY_DISPUTED') disputed,
         max(x.created_at) filter(where x.event_type='COMPANY_PACKET_BOUNCED') bounced
  from public.rr_lease_audit_events x join src on x.entity_id=src.load_id
  where x.operator_id=(p_load).operator_id and x.entity_type='load'
    and x.event_type in ('COMPANY_PACKET_RECEIVED','COMPANY_PACKET_DELIVERY_DISPUTED','COMPANY_PACKET_BOUNCED')
    and x.after_data->>'invoice'=src.invoice_number and x.after_data->>'billingRevision'=src.revision::text and x.created_at<=p_now
 ), facts as (
  select b.status b_status,b.invoice_number,b.amount_cents,b.invoiced_at,b.paid_at,b.source,b.revision,
    f.status f_status,f.invoice_no,f.amount_cents f_amount,
    case when f.status in ('sent','funded') and nullif(btrim(f.sent_reference),'') is not null and f.sent_at<=p_now then f.sent_at end f_sent,
    case when f.status='funded' and nullif(btrim(f.funding_reference),'') is not null and f.funded_at<=p_now then f.funded_at end f_paid,
    case when src.received_at<=p_now and nullif(btrim(src.receipt_reference),'') is not null and src.received_at>=src.invoiced_at then src.received_at end source_ack,
    n.ack,n.disputed,n.bounced,src.revision source_revision
   from (select 1) seed left join b on true left join f on true left join src on true cross join notices n
 ), proof as (
  select t.*,greatest(t.f_paid,(
   select max(e.event_at) from public.rr_lease_factoring_events e
   where e.carrier_user_id=p_owner and e.operator_id=(p_load).operator_id and e.load_id=(p_load).id
    and upper(btrim(e.invoice_reference))=upper(btrim(coalesce(t.invoice_no,t.invoice_number)))
    and e.event_type='FUNDING' and e.review_status='VERIFIED' and e.amount_cents=coalesce(t.f_amount,t.amount_cents)
    and e.amount_cents>0 and e.event_at<=p_now and not exists(select 1 from public.rr_lease_factoring_events rev
       where rev.reverses_id=e.id and rev.event_type='REVERSAL' and rev.review_status='VERIFIED')
  )) funded,
  greatest(t.f_sent,case when t.b_status in ('invoiced','paid') and t.invoiced_at<=p_now then t.invoiced_at end) submitted,
  greatest(t.source_ack,t.ack) acknowledged
  from facts t
 )
 select jsonb_build_object('channel',(p_load).billing_channel,'revision',coalesce(revision,0),'invoiceNumber',coalesce(invoice_no,invoice_number),
 'amountCents',coalesce(f_amount,amount_cents,(p_load).gross_cents),
 'submittedAt',submitted,'paidAt',coalesce(funded,case when b_status='paid' and paid_at<=p_now then paid_at end),
 'fundingVerified',funded is not null,'manualPaid',funded is null and b_status='paid' and paid_at<=p_now,
 'acknowledgedAt',case when f_status is null and acknowledged is not null and acknowledged>coalesce(greatest(disputed,bounced),'-infinity'::timestamptz) then acknowledged end,
 'needsFirstLineAck',(p_load).billing_channel='FIRSTLINE_FACTORED' and f_status is null and source='outlook' and b_status='invoiced' and source_revision is not null,
 'deliveryDisputed',coalesce(greatest(disputed,bounced)>=coalesce(acknowledged,'-infinity'::timestamptz),false),
 'providerDelivered',exists(select 1 from rr_lease_private.company_resend_invoice_receipts r join rr_lease_private.company_packet_attempts a on a.claim_id=r.claim_id and a.load_id=r.load_id
      where a.owner_id=p_owner and a.load_id=(p_load).id and a.invoice_number=coalesce(proof.invoice_no,proof.invoice_number)
      and a.total_cents=coalesce(proof.f_amount,proof.amount_cents) and r.provider_status='delivered' and r.changed_at<=p_now
      and r.changed_at>=proof.submitted),
  'state',case when funded is not null then 'funded_verified' when b_status='paid' and paid_at<=p_now then 'paid_recorded'
   when submitted is not null then 'submitted' when f_status is not null then 'claim_pending' else 'not_submitted' end)
 from proof
$fn$;

-- The statutory/lease receipt clock is the driver's payout deadline, not a
-- broker or factor receivable due date. A factor deposit never settles driver pay.
-- Weekly net is deliberately not allocated to an individual load for display.
create function rr_ai_private.ops_driver_payout(p_owner uuid,p_load public.rr_lease_loads,p_now timestamptz)
returns jsonb language sql stable set search_path='' as $fn$
 select jsonb_build_object('applicable',o.workspace_kind='leased','deadline',(p_load).payment_deadline,
   'settlementId',s.id,'paidAt',case when s.status='paid' and s.paid_at<=p_now
      and s.paid_at>=n.issued_at and nullif(btrim(s.payment_reference),'') is not null
      and s.payment_amount_cents=n.net_cents then s.paid_at end)
 from public.rr_lease_operators o
 left join public.rr_lease_settlements s on s.id=(p_load).settlement_id and s.operator_id=(p_load).operator_id
 left join public.rr_lease_settlement_snapshots n on n.settlement_id=s.id and n.operator_id=s.operator_id
 where o.id=(p_load).operator_id and o.carrier_user_id=p_owner
$fn$;

-- Explicit Fahrenheit conflict in the same source excerpt only. This is a
-- reported discrepancy, not authority to choose a reefer setting.
create function rr_ai_private.ops_temperature_conflict(p_quote text)
returns boolean language sql immutable set search_path='' as $fn$
 with parsed as (select regexp_match(coalesce(p_quote,''),'\m(rc|rate[[:space:]]+con(firmation)?)\M[^0-9\n-]{0,24}(-?[0-9]{1,3})[[:space:]]*°?[[:space:]]*f\M','i') rc,
 regexp_match(coalesce(p_quote,''),'\mbol\M[^0-9\n-]{0,24}(-?[0-9]{1,3})[[:space:]]*°?[[:space:]]*f\M','i') bol)
 select coalesce(rc[3]::int<>bol[1]::int,false) from parsed
$fn$;

create function rr_ai_private.ops_snapshot_data(p_owner uuid,p_now timestamptz)
returns jsonb language sql stable set search_path='' set jit='off' as $fn$
 with scope as materialized (select * from rr_ai_private.ops_scope(p_owner,p_now)),
 mine as materialized (select id from scope order by (status in ('assigned','picked_up')) desc,updated_at desc nulls last,id limit 200),
 loads as (
  select l.id,l.operator_id,l.load_number,l.broker_name,o.driver_name,l.status,l.updated_at,l.gross_cents,
    d.docs,rt.stops,rt.truncated,
    rr_ai_private.ops_billing(p_owner,l,p_now) billing,
    rr_ai_private.ops_driver_payout(p_owner,l,p_now) payout,
    rr_lease_private.lumper_rate_snapshot(l.id) lumper,
    rr_lease_private.lumper_current_approval(l.id) revised,
    detention.rows detention,req.rows requirements,mail.total mail_count,mail.conflicts
  from mine m0 join public.rr_lease_loads l on l.id=m0.id join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner
  cross join lateral (select greatest(coalesce(l.workflow_route_changed_at,'-infinity'::timestamptz),
    coalesce(o.arrival_driver_changed_at,'-infinity'::timestamptz)) current_since,
    md5(jsonb_build_array(extract(epoch from l.workflow_route_changed_at),extract(epoch from o.arrival_driver_changed_at))::text) workflow_version) epoch
  cross join lateral (
   select jsonb_build_object('ratecon',count(*) filter(where kind='ratecon' and is_ready and is_current),
     'invoice',count(*) filter(where kind='invoice' and is_ready and is_current),
     'pod',count(*) filter(where kind='pod' and is_ready and is_current),
     'pending',count(*) filter(where not is_ready and is_current)) docs
   from public.rr_lease_documents d where d.load_id=l.id
  ) d
  cross join lateral (
   select coalesce(jsonb_agg(t.fact order by t.ord) filter(where t.ord<=30),'[]'::jsonb) stops,
    coalesce(max(t.ord)>30,false) truncated
   from (
    select s.ord,jsonb_build_object('key',s.stop->>'key','workflowVersion',epoch.workflow_version,'kind',s.stop->>'kind','site',left(coalesce(nullif(s.stop->>'place',''),s.stop->>'address',''),220),
      'appointment',rr_ai_private.ops_time(s.stop->>'at'),
      'checkedInAt',case when g.checked_in_at between epoch.current_since and p_now then g.checked_in_at end,
      'handledAt',case when g.handled_at between epoch.current_since and p_now and g.checked_in_at>=epoch.current_since and g.handled_at>=g.checked_in_at then g.handled_at end,
      'doneAt',case when c.done_at between epoch.current_since and p_now then c.done_at end,
      'clearanceRequired',coalesce(rr_lease_private.terminal_stop_rules(l,s.stop)->>'awaitBrokerOk','false')='true',
      'clearanceAt',case when g.broker_ok_at between g.handled_at and p_now and g.handled_at>=epoch.current_since and g.checked_in_at>=epoch.current_since then g.broker_ok_at end,
      'bolLinked',exists(select 1 from rr_lease_private.pickup_effective_filings x join public.rr_lease_documents z on z.id=x.document_id and z.load_id=l.id
        where x.stop_key=s.stop->>'key' and x.attachment_kind='bol' and z.is_ready and z.is_current
        and x.filed_at between epoch.current_since and p_now),
      'podLinked',exists(select 1 from rr_lease_private.driver_stop_pods x join public.rr_lease_documents z on z.id=x.document_id and z.load_id=l.id
        where x.load_id=l.id and x.stop_key=s.stop->>'key' and z.is_ready and z.is_current
        and x.attached_at between epoch.current_since and p_now)
     ) fact
    from rr_lease_private.route_stops(l) with ordinality s(stop,ord)
    left join rr_lease_private.terminal_stop_progress g on g.load_id=l.id and g.stop_key=s.stop->>'key'
    left join rr_lease_private.driver_stop_completions c on c.load_id=l.id and c.stop_key=s.stop->>'key'
    order by s.ord limit 31
   ) t
  ) rt
  cross join lateral (
   select coalesce(jsonb_agg(jsonb_build_object('id',x.arrival_id,'stopKey',x.stop_key,'notifyAt',x.notify_at,'contactedAt',x.contacted_at,
     'brokerRule',x.broker_rule,'checkInAt',x.check_in_at) order by x.notify_at),'[]'::jsonb) rows
   from rr_lease_private.detention_stops(l.id,null::uuid) x where x.operator_id=l.operator_id
  ) detention
  cross join lateral (
   select coalesce(jsonb_agg(jsonb_build_object('id',r.id,'stopKey',r.stop_key,'phase',r.phase,'createdAt',r.created_at,'confirmedAt',r.driver_confirmed_at,
     'sourceAt',r.source_received_at,'acceptedAt',r.claimed_at) order by r.created_at desc),'[]'::jsonb) rows
   from (select x.* from rr_dispatch_private.broker_driver_requirements x where x.owner_id=p_owner and x.load_id=l.id and x.operator_id=l.operator_id
      and x.driver_id=o.driver_user_id and x.mail_status='accepted' and x.provider_id is not null
      and x.source_received_at>=greatest(coalesce(o.arrival_driver_changed_at,'-infinity'),coalesce(l.workflow_route_changed_at,'-infinity'))
      and x.created_at<=p_now order by x.created_at desc limit 100) r
  ) req
  cross join lateral (
   select count(*) total,
     coalesce(jsonb_agg(jsonb_build_object('messageId',m.message_id,'key',i->>'key','receivedAt',m.received_at)
        order by m.received_at desc) filter(where i->>'category' in ('temperature','pre_cool') and rr_ai_private.ops_temperature_conflict(i->>'quote')),'[]'::jsonb) conflicts
   from rr_dispatch_private.broker_operational_review m cross join lateral jsonb_array_elements(m.items) i
   where m.owner_id=p_owner and m.load_id=l.id and m.analyzed_at is not null and m.error_code is null
    and m.received_at between greatest(p_now-interval '24 hours',coalesce(l.workflow_route_changed_at,'-infinity'),coalesce(o.arrival_driver_changed_at,'-infinity')) and p_now
    and m.sender not in ('docs@nartaexpress.com','nartaexpress@hotmail.com')
  ) mail
 )
 select jsonb_build_object('observedAt',p_now,'truncated',(select count(*)>200 from scope) or coalesce(bool_or(truncated),false),
 'loads',coalesce(jsonb_agg(jsonb_build_object('id',id,'operatorId',operator_id,'number',load_number,'broker',broker_name,'driver',driver_name,
 'status',status,'updatedAt',updated_at,'grossCents',gross_cents,'docs',docs,'stops',stops,'routeTruncated',truncated,
 'billing',billing,'payout',payout,'lumperCents',coalesce((lumper->>'paid_cents')::bigint,0),'lumperApproved',revised is not null,
 'detention',detention,'requirements',requirements,'mailCount',mail_count,'temperatureReports',conflicts)
 order by (status in ('assigned','picked_up')) desc,updated_at desc nulls last,id),'[]'::jsonb)) from loads
$fn$;

-- Disable JIT only inside the bounded operations readers: deeply nested JSON
-- plans otherwise spend seconds compiling a small operational snapshot.
-- The evaluator accepts only the private, server-built snapshot. It never
-- runs SQL from a document or acts on a model-generated command.
create function rr_ai_private.ops_evaluate(p_data jsonb,p_now timestamptz)
returns table(load_id uuid,operator_id uuid,rule_code text,source_key text,stop_key text,
 state text,proof text,deadline timestamptz,amount_cents bigint)
language sql stable set search_path='' set jit='off' as $fn$
 with loads as materialized (
   select (l->>'id')::uuid lid,(l->>'operatorId')::uuid oid,l,
    l->>'status' in ('assigned','picked_up') active,
    l->>'status' in ('delivered','closed') completed,
    l->'billing' b,l->'payout' payout,
    coalesce((l->'docs'->>'ratecon')::int,0) rate_count
   from jsonb_array_elements(p_data->'loads') l
 ), stops as materialized (
   select l.*,s.stop,s.ord,s.stop->>'key' sk,(s.stop->>'key')||':'||coalesce(s.stop->>'workflowVersion','initial') stop_source,s.stop->>'kind' kind,
    (s.stop->>'appointment')::timestamptz appt,(s.stop->>'checkedInAt')::timestamptz checkin,
    (s.stop->>'handledAt')::timestamptz handled,(s.stop->>'doneAt')::timestamptz done,
    (s.stop->>'clearanceAt')::timestamptz cleared,
    coalesce((s.stop->>'clearanceRequired')::boolean,false) clearance_required,
    coalesce((s.stop->>'bolLinked')::boolean,false) bol,
    coalesce((s.stop->>'podLinked')::boolean,false) pod
   from loads l cross join lateral jsonb_array_elements(l.l->'stops') with ordinality s(stop,ord)
 ), next_stop as (
   select distinct on(lid) lid,sk from stops s
    where s.active and s.done is null and not coalesce((s.l->>'routeTruncated')::boolean,false)
     and not (s.l->>'status'='picked_up' and s.kind='pickup'
       and (select count(*) from stops x where x.lid=s.lid and x.kind='pickup')=1)
    order by lid,ord
 ), observations as (
   select lid,oid,'ratecon_missing'::text code,'load'::text source,null::text sk,
     case when rate_count>0 then 'clear' when active or completed then 'issue' else 'unknown' end state,
     case when rate_count>0 then 'current_ready_ratecon' end proof,null::timestamptz deadline,null::bigint amount
   from loads
   union all
   select lid,oid,'appointment_review',stop_source,sk,
     case when checkin is not null or done is not null then 'clear'
      when active and appt is not null and appt<=p_now+interval '45 minutes'
       and exists(select 1 from next_stop n where n.lid=s.lid and n.sk=s.sk) then 'issue' else 'unknown' end,
     case when checkin is not null then 'exact_stop_checkin' when done is not null then 'exact_stop_completion' end,appt,null::bigint
   from stops s
   union all
   select lid,oid,'stop_finish_pending',stop_source,sk,
     case when done is not null then 'clear' when active and handled<=p_now-interval '15 minutes'
       and (not clearance_required or cleared<=p_now-interval '15 minutes') then 'issue' else 'unknown' end,
     case when done is not null then 'exact_stop_completion' end,handled+interval '15 minutes',null::bigint
   from stops
   union all
   select lid,oid,'clearance_pending',stop_source,sk,
     case when cleared is not null then 'clear' when active and clearance_required and handled<=p_now-interval '15 minutes' and done is null then 'issue' else 'unknown' end,
     case when cleared is not null then 'exact_stop_clearance' end,handled+interval '15 minutes',null::bigint
   from stops where clearance_required
   union all
   select lid,oid,'bol_unlinked',stop_source,sk,
     case when bol then 'clear' when done is not null or handled<=p_now-interval '15 minutes' then 'issue' else 'unknown' end,
     case when bol then 'current_stop_bol' end,null::timestamptz,null::bigint
   from stops where kind='pickup'
   union all
   select lid,oid,'pod_unlinked',stop_source,sk,
     case when pod then 'clear' when done is not null or handled<=p_now-interval '15 minutes' then 'issue' else 'unknown' end,
     case when pod then 'current_stop_pod' end,null::timestamptz,null::bigint
   from stops where kind='delivery'
   union all
   select l.lid,l.oid,'detention_contact',x->>'id',x->>'stopKey',
     case when (x->>'contactedAt')::timestamptz<=p_now then 'clear'
      when l.active and (x->>'notifyAt')::timestamptz<=p_now+interval '15 minutes' then 'issue' else 'unknown' end,
     case when (x->>'contactedAt')::timestamptz<=p_now then 'recorded_broker_contact' end,
     (x->>'notifyAt')::timestamptz,null::bigint
   from loads l cross join lateral jsonb_array_elements(l.l->'detention') x
   union all
   select l.lid,l.oid,'broker_task_unconfirmed',x->>'id',x->>'stopKey',
     case when (x->>'confirmedAt')::timestamptz<=p_now then 'clear'
      when l.active and exists(select 1 from stops s where s.lid=l.lid and s.sk=x->>'stopKey'
        and s.kind=x->>'phase' and s.done is null and s.checkin is not null
        and greatest(s.checkin,(x->>'acceptedAt')::timestamptz)<=p_now-interval '15 minutes')
      and x->>'acceptedAt' is not null then 'issue' else 'unknown' end,
     case when (x->>'confirmedAt')::timestamptz<=p_now then 'driver_reported_confirmation' end,
     (x->>'acceptedAt')::timestamptz+interval '15 minutes',null::bigint
   from loads l cross join lateral jsonb_array_elements(l.l->'requirements') x
   union all
   select lid,oid,'lumper_unapproved','load',null::text,
    case when coalesce((l->>'lumperApproved')::boolean,false) then 'clear'
      when coalesce((l->>'lumperCents')::bigint,0)>0 then 'issue' else 'unknown' end,
    case when coalesce((l->>'lumperApproved')::boolean,false) then 'current_lumper_manifest_approved' end,
    null::timestamptz,case when (l->>'lumperCents')::bigint>0 then (l->>'lumperCents')::bigint end
   from loads
   union all
   select lid,oid,'invoice_not_submitted','load',null::text,
    case when b->>'submittedAt' is not null then 'clear'
      when completed and b->>'state'='not_submitted' then 'issue' else 'unknown' end,
    case when b->>'submittedAt' is not null then 'recorded_submission' end,
    null::timestamptz,case when (b->>'amountCents')::bigint>0 then (b->>'amountCents')::bigint end
   from loads where b->>'channel'='FIRSTLINE_FACTORED'
   union all
   select lid,oid,'factor_receipt_pending',coalesce(b->>'invoiceNumber','')||':'||coalesce(b->>'revision','0'),null::text,
    case when b->>'acknowledgedAt' is not null then 'clear'
     when coalesce((b->>'needsFirstLineAck')::boolean,false) and b->>'paidAt' is null
       and ((b->>'submittedAt')::timestamptz<=p_now-interval '2 hours' or coalesce((b->>'deliveryDisputed')::boolean,false))
       then 'issue' else 'unknown' end,
    case when b->>'acknowledgedAt' is not null then 'firstline_acknowledgment' end,
    (b->>'submittedAt')::timestamptz+interval '2 hours',null::bigint
   from loads where b->>'channel'='FIRSTLINE_FACTORED' and b->>'invoiceNumber' is not null
   union all
   select lid,oid,'payment_deadline','driver-payout:'||coalesce(payout->>'deadline',''),null::text,
    case when payout->>'paidAt' is not null then 'clear'
      when (payout->>'deadline')::date<(p_now at time zone 'America/Chicago')::date then 'issue' else 'unknown' end,
    case when payout->>'paidAt' is not null then 'verified_driver_settlement_payment' end,
    (payout->>'deadline')::date::timestamp at time zone 'America/Chicago',null::bigint
   from loads where coalesce((payout->>'applicable')::boolean,false) and payout->>'deadline' is not null
   union all
   select l.lid,l.oid,'temperature_conflict',md5(coalesce(x->>'messageId','')||':'||coalesce(x->>'key','')),null::text,
    'issue',null::text,null::timestamptz,null::bigint
   from loads l cross join lateral jsonb_array_elements(l.l->'temperatureReports') x where l.active
 )
 select distinct on(lid,oid,code,source) lid,oid,code,source,sk,state,proof,deadline,amount
 from observations where source is not null and state in ('issue','clear') and (state='issue' or proof is not null)
 order by lid,oid,code,source,(state='clear') desc
$fn$;

-- Retrospective opportunities use actual recorded timestamps, not imaginary
-- outcomes or claims that a reminder would have changed driver behavior.
create function rr_ai_private.ops_insights(p_data jsonb)
returns jsonb language sql stable set search_path='' set jit='off' as $fn$
 with loads as materialized (
   select l,l->>'broker' broker,l->'billing' b from jsonb_array_elements(p_data->'loads') l
 ), stops as materialized (
   select l.broker,s->>'site' site,s->>'kind' kind,
     (s->>'appointment')::timestamptz appointment,(s->>'checkedInAt')::timestamptz checkin,
     (s->>'handledAt')::timestamptz handled,(s->>'doneAt')::timestamptz done
   from loads l cross join lateral jsonb_array_elements(l.l->'stops') s
 ), dwell as (
   select site,kind,count(*) n,round(avg(extract(epoch from done-checkin)/60),1) minutes
   from stops where nullif(site,'') is not null and checkin is not null and done>=checkin and done<=checkin+interval '48 hours'
   group by site,kind order by count(*) desc,site,kind limit 12
 ), broker as (
   select broker,count(*) n,round(avg(extract(epoch from (b->>'paidAt')::timestamptz-(b->>'submittedAt')::timestamptz)/86400),1) days
   from loads where nullif(broker,'') is not null and coalesce((b->>'fundingVerified')::boolean,false)
     and b->>'submittedAt' is not null and (b->>'paidAt')::timestamptz>=(b->>'submittedAt')::timestamptz
   group by broker order by count(*) desc,broker limit 12
 )
 select jsonb_build_object('completedStopSamples',(select count(*) from stops where checkin is not null and done>=checkin),
 'finishReminderOpportunities',(select count(*) from stops where handled is not null and done>=handled+interval '15 minutes'),
 'appointmentAfterScheduledSamples',(select count(*) from stops where appointment is not null and checkin>appointment),
 'warehouseDwell',coalesce((select jsonb_agg(to_jsonb(dwell)) from dwell),'[]'::jsonb),
 'brokerFunding',coalesce((select jsonb_agg(to_jsonb(broker)) from broker),'[]'::jsonb))
$fn$;

create function rr_ai_private.ops_scan(p_owner uuid)
returns boolean language plpgsql security definer set search_path='' set jit='off' as $fn$
declare stamp timestamptz:=clock_timestamp(); data jsonb; x record; old rr_ai_private.ops_cases; new_id uuid;
 observed integer:=0; clipped boolean:=false;
begin
 if p_owner is null or not exists(select 1 from auth.users u where u.id=p_owner and u.email_confirmed_at is not null
   and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false) and to_jsonb(u)->>'deleted_at' is null
   and coalesce((to_jsonb(u)->>'banned_until')::timestamptz<=stamp,true)) then return false;end if;
 if not pg_try_advisory_xact_lock(hashtextextended('narta-ops-shadow:'||p_owner::text,0)) then return false;end if;
 data:=rr_ai_private.ops_snapshot_data(p_owner,stamp);
 clipped:=coalesce((data->>'truncated')::boolean,false);
 for x in select e.*,c.version from rr_ai_private.ops_evaluate(data,stamp) e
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
end $fn$;
create function rr_ai_private.ops_tick()
returns integer language plpgsql security definer set search_path='' set jit='off' as $fn$
declare who uuid;n integer:=0;
begin
 for who in select owner_id from rr_ai_private.control union select owner_id from rr_ai_private.ops_scan_state loop
  if rr_ai_private.ops_scan(who) then n:=n+1;end if;
 end loop;
 return n;
end $fn$;

create function rr_ai_private.ops_review(p_code text,p_version text,p_decision text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false);
begin
 if office is null or office is distinct from auth.uid() or p_decision is null or p_decision not in ('approved_shadow','rejected')
  or not exists(select 1 from rr_ai_private.ops_catalog() c where c.code=p_code and c.version=p_version) then return false;end if;
 if p_decision='approved_shadow' and not exists(select 1 from rr_ai_private.ops_history h
   where h.owner_id=office and h.rule_code=p_code and h.rule_version=p_version and h.transition='recovered' and h.proof is not null) then return false;end if;
 insert into rr_ai_private.ops_rule_reviews(owner_id,rule_code,rule_version,decision)
 values(office,p_code,p_version,p_decision)
 on conflict(owner_id,rule_code,rule_version) do update set decision=excluded.decision,reviewed_at=clock_timestamp();
 return true;
end $fn$;
create function rr_ai_private.ops_status()
returns jsonb language plpgsql security definer set search_path='' set jit='off' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); stamp timestamptz:=clock_timestamp(); data jsonb; found_cases jsonb; catalog jsonb; scan rr_ai_private.ops_scan_state;
 issue_count bigint; history jsonb; stale_count bigint;
begin
 if office is null or office is distinct from auth.uid() then raise insufficient_privilege using message='Company owner required';end if;
 data:=rr_ai_private.ops_snapshot_data(office,stamp);
 select * into scan from rr_ai_private.ops_scan_state where owner_id=office;
 with issues as materialized (
  select e.*,c.area,c.label,c.priority,c.version
  from rr_ai_private.ops_evaluate(data,stamp) e join rr_ai_private.ops_catalog() c on c.code=e.rule_code where e.state='issue'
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
 select count(*) into stale_count from rr_ai_private.ops_cases c where c.owner_id=office and c.state='open' and c.last_seen<scan.last_scan;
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
 'rules',catalog,'history',history,'staleOpenCases',stale_count,'insights',rr_ai_private.ops_insights(data),
 'learning',jsonb_build_object('rateLayouts',(select count(*) from rr_dispatch_private.rate_layouts where owner_id=office),
 'brokerPatterns',(select count(*) from rr_dispatch_private.broker_requirement_memory where owner_id=office),
 'systemRecoveries',(select count(*) from rr_ai_private.health_recoveries where owner_id=office),
 'pendingRatePDFs',(select count(*) from rr_dispatch_private.rate_mail_files where owner_id=office and filed_document_id is null)));
end $fn$;
create function rr_ai_private.ops_refresh()
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false);
begin
 if office is null or office is distinct from auth.uid() then return false;end if;
 return rr_ai_private.ops_scan(office);
end $fn$;
create function public.rr_company_ops_status() returns jsonb language sql security invoker set search_path='' as $fn$ select rr_ai_private.ops_status() $fn$;
create function public.rr_company_ops_refresh() returns boolean language sql security invoker set search_path='' as $fn$ select rr_ai_private.ops_refresh() $fn$;
create function public.rr_company_ops_review(p_code text,p_version text,p_decision text) returns boolean language sql security invoker set search_path='' as $fn$ select rr_ai_private.ops_review(p_code,p_version,p_decision) $fn$;
revoke all on function rr_ai_private.ops_catalog(),rr_ai_private.ops_time(text),rr_ai_private.ops_scope(uuid,timestamptz),
 rr_ai_private.ops_billing(uuid,public.rr_lease_loads,timestamptz),rr_ai_private.ops_driver_payout(uuid,public.rr_lease_loads,timestamptz),rr_ai_private.ops_temperature_conflict(text),
 rr_ai_private.ops_snapshot_data(uuid,timestamptz),rr_ai_private.ops_evaluate(jsonb,timestamptz),rr_ai_private.ops_insights(jsonb),
 rr_ai_private.ops_scan(uuid),rr_ai_private.ops_tick(),rr_ai_private.ops_review(text,text,text),rr_ai_private.ops_status(),rr_ai_private.ops_refresh(),
 public.rr_company_ops_status(),public.rr_company_ops_refresh(),public.rr_company_ops_review(text,text,text) from public,anon,authenticated,service_role;
grant execute on function rr_ai_private.ops_status(),rr_ai_private.ops_refresh(),rr_ai_private.ops_review(text,text,text),
 public.rr_company_ops_status(),public.rr_company_ops_refresh(),public.rr_company_ops_review(text,text,text) to authenticated;
select cron.schedule('rr-narta-operations-shadow','5,20,35,50 * * * *','select rr_ai_private.ops_tick()');
notify pgrst,'reload schema';
commit;
