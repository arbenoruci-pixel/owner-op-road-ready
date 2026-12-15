-- Apply once the FirstLine submission-proof migration is installed.
-- These are read-only readers. The next normal scan writes only its own
-- verified recoveries, using the existing episode and evidence keys.
-- Keep both the old and new body fingerprints so reruns are safe and
-- a newer version of any reader cannot silently be overwritten.
begin;
set local lock_timeout='4s';
set local search_path='';
do $guard$
begin
  if not exists(select 1 from pg_catalog.pg_proc
     where oid='rr_ai_private.ops_snapshot_data(uuid,timestamptz)'::regprocedure
       and md5(prosrc) in ('05f28452e4a1ba545b689e159cdd96d1','1be3498dbb34b6c71e7a76f05f73358a')) then
    raise exception 'Review changed function before applying: rr_ai_private.ops_snapshot_data(uuid,timestamptz)';
  end if;
  if not exists(select 1 from pg_catalog.pg_proc
     where oid='rr_ai_private.ops_evaluate(jsonb,timestamptz)'::regprocedure
       and md5(prosrc) in ('8a5e06c4559924abd9fda192cc9e2d99','75a4816541c5bba17eedd4668210da5f')) then
    raise exception 'Review changed function before applying: rr_ai_private.ops_evaluate(jsonb,timestamptz)';
  end if;
  if not exists(select 1 from pg_catalog.pg_proc
     where oid='rr_ai_private.health_observations(uuid,timestamptz)'::regprocedure
       and md5(prosrc) in ('663dccb391e75587782ad017d49b9cca','63001f5315f5a7e0e6de177aa2a2c9e7')) then
    raise exception 'Review changed function before applying: rr_ai_private.health_observations(uuid,timestamptz)';
  end if;
end
$guard$;

create or replace function rr_ai_private.ops_snapshot_data(p_owner uuid,p_now timestamptz)
returns jsonb language sql stable set search_path='' set jit='off' as $fn$
 with scope as materialized (select * from rr_ai_private.ops_scope(p_owner,p_now)),
 mine as materialized (select id from scope order by (status in ('assigned','picked_up')) desc,updated_at desc nulls last,id limit 200),
 loads as (
  select l.id,l.operator_id,l.load_number,l.broker_name,o.driver_name,l.status,l.updated_at,l.gross_cents,
    d.docs,rt.stops,rt.truncated,
    -- Historical ETA only. All of these facts must describe the same
    -- load and current assignment. Actual driver times stay independent.
    case when l.status in ('assigned','picked_up')
       and l.actual_delivery_date < (p_now at time zone 'America/Chicago')::date
       and l.pod_received_at between epoch.current_since and p_now
       and not rt.truncated and rt.every_drop_proven
       and exists(select 1 from rr_lease_private.current_company_billing b
         where b.load_id=l.id and b.carrier_user_id=p_owner and b.status in ('invoiced','paid')
           and b.amount_cents>0 and nullif(btrim(b.invoice_number),'') is not null
           and b.invoiced_at between greatest(l.pod_received_at,epoch.current_since,rt.all_drops_proven_at) and p_now
           and (b.invoiced_at at time zone 'America/Chicago')::date>=l.actual_delivery_date)
      then l.actual_delivery_date end as proven_delivery_date,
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
    coalesce(max(t.ord)>30,false) truncated,
    coalesce(bool_and(t.first_pod_at is not null)
      filter(where t.fact->>'kind'='delivery'),false) every_drop_proven,
    -- The first valid attachment at the last drop to supply evidence
    -- sets the earliest qualifying invoice time. Later pages do not move it.
    max(t.first_pod_at) filter(where t.fact->>'kind'='delivery') all_drops_proven_at
   from (
    select s.ord,pod.first_pod_at,jsonb_build_object('key',s.stop->>'key','workflowVersion',epoch.workflow_version,'kind',s.stop->>'kind','site',left(coalesce(nullif(s.stop->>'place',''),s.stop->>'address',''),220),
      'appointment',rr_ai_private.ops_time(s.stop->>'at'),
      'checkedInAt',case when g.checked_in_at between epoch.current_since and p_now then g.checked_in_at end,
      'handledAt',case when g.handled_at between epoch.current_since and p_now and g.checked_in_at>=epoch.current_since and g.handled_at>=g.checked_in_at then g.handled_at end,
      'doneAt',case when c.done_at between epoch.current_since and p_now then c.done_at end,
      'clearanceRequired',coalesce(rr_lease_private.terminal_stop_rules(l,s.stop)->>'awaitBrokerOk','false')='true',
      'clearanceAt',case when g.broker_ok_at between g.handled_at and p_now and g.handled_at>=epoch.current_since and g.checked_in_at>=epoch.current_since then g.broker_ok_at end,
      'bolLinked',exists(select 1 from rr_lease_private.pickup_effective_filings x join public.rr_lease_documents z on z.id=x.document_id and z.load_id=l.id
        -- Stop filings have their own effective classification. Their
        -- immutable originals do not use the replaceable-file current flag.
        where s.stop->>'kind'='pickup' and x.stop_key=s.stop->>'key'
          and x.attachment_kind='bol' and z.is_ready
          and not exists(select 1 from public.rr_lease_mail_events m
            where m.load_id=l.id and m.document_id=z.id and m.rejected_at is not null)
        and x.filed_at between epoch.current_since and p_now),
      'podLinked',pod.first_pod_at is not null
     ) fact
    from rr_lease_private.route_stops(l) with ordinality s(stop,ord)
    cross join lateral (
      select min(x.attached_at) first_pod_at
      from rr_lease_private.driver_stop_pods x join public.rr_lease_documents z on z.id=x.document_id and z.load_id=l.id
      where x.load_id=l.id and x.stop_key=s.stop->>'key' and z.is_ready and z.is_current
        and z.kind='pod' and x.attached_at between epoch.current_since and p_now
        and not exists(select 1 from public.rr_lease_mail_events m
          where m.load_id=l.id and m.document_id=z.id and m.rejected_at is not null)
    ) pod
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
 'provenDeliveryDate',proven_delivery_date,'status',status,'updatedAt',updated_at,'grossCents',gross_cents,'docs',docs,'stops',stops,'routeTruncated',truncated,
 'billing',billing,'payout',payout,'lumperCents',coalesce((lumper->>'paid_cents')::bigint,0),'lumperApproved',revised is not null,
 'detention',detention,'requirements',requirements,'mailCount',mail_count,'temperatureReports',conflicts)
 order by (status in ('assigned','picked_up')) desc,updated_at desc nulls last,id),'[]'::jsonb)) from loads
$fn$;

create or replace function rr_ai_private.ops_evaluate(p_data jsonb,p_now timestamptz)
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
 ), appointment_stops as (
   -- A receipt after the appointment can retire its ETA alert. It cannot
   -- stand in for check-in, clearance, stop completion or driver payment.
   select s.*,(s.active and s.kind='delivery' and s.pod and s.appt<p_now
       and not coalesce((s.l->>'routeTruncated')::boolean,false)
       and (s.appt at time zone 'America/Chicago')::date <= (s.l->>'provenDeliveryDate')::date
       and (s.l->>'provenDeliveryDate')::date < (p_now at time zone 'America/Chicago')::date
      ) as superseded
   from stops s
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
     case when checkin is not null or done is not null or superseded then 'clear'
      when active and appt is not null and appt<=p_now+interval '45 minutes'
       and exists(select 1 from next_stop n where n.lid=s.lid and n.sk=s.sk) then 'issue' else 'unknown' end,
     case when checkin is not null then 'exact_stop_checkin' when done is not null then 'exact_stop_completion'
       when superseded then 'delivered_invoiced_with_stop_pods' end,appt,null::bigint
   from appointment_stops s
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

create or replace function rr_ai_private.health_observations(p_owner uuid,p_now timestamptz)
returns table(module text,source_id uuid,load_id uuid,reason text,proof text)
language sql stable security invoker set search_path='' set jit='off' as $fn$
with mine as materialized (
  select l.id from public.rr_lease_loads l
  join public.rr_lease_operators o on o.id=l.operator_id
  where o.carrier_user_id=p_owner and o.company_archived_at is null
    and l.load_type='FREIGHT' and l.cancelled_at is null and l.load_number !~* '^TEST[-_]'
), confirmed_resends as materialized (
  select d.previous_claim_id,d.load_id,max(r.changed_at) delivered_at
  from rr_lease_private.company_invoice_resend_drafts d
  join mine m on m.id=d.load_id
  join public.rr_lease_factoring f on f.load_id=d.load_id and f.claim_id=d.claim_id and f.status in ('sent','funded')
  join rr_lease_private.company_resend_invoice_receipts r on r.load_id=d.load_id and r.claim_id=d.claim_id
  where d.owner_id=p_owner and d.previous_claim_id is not null and d.status='sent' and r.provider_status='delivered'
  group by d.previous_claim_id,d.load_id
), bounces as materialized (
  select b.claim_id,b.load_id,max(b.received_at) bounced_at
  from rr_lease_private.company_invoice_bounce_evidence b join mine m on m.id=b.load_id
  group by b.claim_id,b.load_id
), invoices as materialized (
  select r.claim_id,r.load_id,r.provider_status,r.submitted_at,r.changed_at,b.bounced_at
  from rr_lease_private.company_resend_invoice_receipts r join mine m on m.id=r.load_id
  left join bounces b on b.claim_id=r.claim_id and b.load_id=r.load_id
  union all
  select b.claim_id,b.load_id,null::text,null::timestamptz,null::timestamptz,b.bounced_at
  from bounces b where not exists(select 1 from rr_lease_private.company_resend_invoice_receipts r where r.claim_id=b.claim_id and r.load_id=b.load_id)
), candidates as (
  select 'invoice_delivery'::text module,r.claim_id source_id,r.load_id,
    case when r.bounced_at is not null then 'bounce_recorded'
         when r.provider_status in ('delayed','bounced','complained') then r.provider_status
         when r.provider_status='submitted' and r.submitted_at<p_now-interval '2 hours' then 'awaiting_provider' end reason,
    case when exists(select 1 from confirmed_resends x where x.previous_claim_id=r.claim_id and x.load_id=r.load_id
            and x.delivered_at>greatest(r.bounced_at,r.changed_at)) then 'linked_resend_delivered'
         when r.provider_status='delivered' and r.bounced_at is null then 'provider_delivered'
         -- The accepted company packet may have been resubmitted under
         -- the same claim. Only the exact applied, authenticated receipt
         -- supersedes an older alert. A recognized email alone cannot.
         when r.provider_status in ('submitted','delivered') and exists(
           select 1 from rr_lease_private.company_packet_attempts a
           -- Tie the accepted claim itself to billing, even if a different
           -- attempt has the same invoice number, revision and packet hash.
           join rr_lease_private.current_company_billing cb on cb.load_id=a.load_id and cb.carrier_user_id=a.owner_id
             and cb.invoice_number=a.invoice_number and cb.revision=a.billing_revision+1
             and cb.sent_reference in ('Outlook accepted '||a.claim_id,'Owner verified in Sent Items '||a.claim_id)
           join rr_dispatch_private.firstline_receipt_evidence e on e.owner_id=a.owner_id
             and e.applied_load_id=a.load_id and e.invoice_number=a.invoice_number
             and e.applied_source_revision=a.billing_revision+1
             and e.submission_sha256=a.packet_sha256
           where a.owner_id=p_owner and a.claim_id=r.claim_id and a.load_id=r.load_id and a.status='accepted'
             and e.auth_pass and e.status='recognized' and e.submission_transport='domain'
             and e.applied_at between e.received_at and p_now
             -- An asynchronous delivery confirmation does not supersede
             -- a verified reply. A new submission, bounce or dispute does.
             and r.changed_at between r.submitted_at and p_now
             and e.received_at>r.submitted_at
             and (r.bounced_at is null or r.bounced_at<r.submitted_at)
             and (r.provider_status='delivered' or e.received_at>r.changed_at)
             and rr_dispatch_private.firstline_submission_matches(p_owner,e.message_id,a.load_id,e.applied_source_revision)
             and not exists(select 1 from public.rr_lease_audit_events x
               where x.entity_type='load' and x.entity_id=a.load_id
                 and x.event_type in ('COMPANY_PACKET_BOUNCED','COMPANY_PACKET_DELIVERY_DISPUTED')
                 and x.after_data->>'invoice'=a.invoice_number
                 and x.after_data->>'billingRevision'=e.applied_source_revision::text
                 and x.created_at>=e.received_at)
         ) then 'verified_firstline_packet_receipt' end proof
  from invoices r
  where greatest(r.changed_at,r.bounced_at)>=p_now-interval '30 days'
    or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='invoice_delivery' and h.source_id=r.claim_id and h.state='open')
  union all
  select 'pickup_mail',r.id,r.load_id,
    case when r.status in ('review','retry') then r.status when r.status in ('preparing','sending') and r.changed_at<p_now-interval '15 minutes' then 'stale_submission' end,
    case when r.status='accepted' then 'existing_packet_accepted' end
  from rr_lease_private.pickup_mail_packets r join mine m on m.id=r.load_id
  where r.source='app' and (r.changed_at>=p_now-interval '14 days' or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='pickup_mail' and h.source_id=r.id and h.state='open'))
  union all
  select 'pod_mail',r.document_id,r.load_id,
    case when r.status in ('review','retry') then r.status when r.status in ('pending','processing','sending') and r.changed_at<p_now-interval '15 minutes' then 'stale_submission' end,
    case when r.status='accepted' then 'existing_notice_accepted' end
  from rr_lease_private.pod_mail_outbox r join mine m on m.id=r.load_id
  where r.carrier_user_id=p_owner and (r.changed_at>=p_now-interval '14 days' or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='pod_mail' and h.source_id=r.document_id and h.state='open'))
  union all
  select 'broker_arrival',r.id,r.load_id,
    case when r.broker_status in ('missing','review','retry') then r.broker_status when r.broker_status in ('pending','processing','sending') and r.arrived_at<p_now-interval '15 minutes' then 'stale_submission' end,
    case when r.broker_status='accepted' then 'existing_arrival_accepted' end
  from rr_lease_private.driver_stop_arrivals r join mine m on m.id=r.load_id
  where r.carrier_user_id=p_owner and (r.arrived_at>=p_now-interval '14 days' or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='broker_arrival' and h.source_id=r.id and h.state='open'))
  union all
  select 'lumper_request',r.id,r.load_id,
    case when r.status in ('review','retry') then r.status when r.status in ('pending','sending') and r.changed_at<p_now-interval '15 minutes' then 'stale_submission' end,
    case when r.status='accepted' then 'existing_rate_request_accepted' end
  from rr_lease_private.lumper_rate_requests r join mine m on m.id=r.load_id
  where r.changed_at>=p_now-interval '14 days' or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='lumper_request' and h.source_id=r.id and h.state='open')
  union all
  select n.module,n.source_id,n.load_id,n.reason,n.proof from rr_ai_private.health_driver_notice_observations(p_owner,p_now) n
  union all
  select n.module,n.source_id,n.load_id,n.reason,n.proof from rr_ai_private.health_pickup_finish_observations(p_owner,p_now) n
  union all
  select 'ai_usage',r.id,null::uuid,
    case when r.settled_at is null and r.created_at<p_now-interval '10 minutes' then 'usage_unverified' end,
    case when r.settled_at is not null then 'usage_reconciled' end
  from rr_ai_private.reservations r
  where r.owner_id=p_owner and (r.created_at>=p_now-interval '35 days' or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='ai_usage' and h.source_id=r.id and h.state='open'))
  union all
  select 'broker_watch',p_owner,null::uuid,
    case when w.error_code is not null then 'mailbox_error'
         when w.last_success is null or w.next_run<p_now-interval '30 minutes' then 'checkpoint_stale' end,
    case when w.error_code is null and w.last_success is not null and w.next_run>=p_now-interval '30 minutes'
      and w.last_success>coalesce((select h.first_seen from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='broker_watch' and h.source_id=p_owner and h.state='open'),'-infinity'::timestamptz) then 'new_mailbox_checkpoint' end
  from rr_dispatch_private.broker_watch_state w
  where w.owner_id=p_owner and exists(select 1 from rr_dispatch_private.broker_watch_authorization a where a.owner_id=p_owner)
)
select distinct on (c.module,c.source_id) c.module,c.source_id,c.load_id,
  case when c.proof is null then c.reason end,c.proof
from candidates c
where c.source_id is not null and (c.reason is not null or c.proof is not null)
order by c.module,c.source_id,(c.proof is not null) desc,c.reason,c.proof
$fn$;

revoke all on function rr_ai_private.ops_snapshot_data(uuid,timestamptz),
  rr_ai_private.ops_evaluate(jsonb,timestamptz),
  rr_ai_private.health_observations(uuid,timestamptz)
  from public,anon,authenticated,service_role;
commit;
