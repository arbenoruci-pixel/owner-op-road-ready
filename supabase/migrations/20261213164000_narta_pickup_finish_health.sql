-- Add the verified pickup-Finish health observation without changing existing business workflows.
begin;
set local lock_timeout='4s';

-- Observe an accepted, complete pickup email while the same current stop
-- remains unfinished. This is advisory; never complete a stop or send mail.
create function rr_ai_private.health_pickup_finish_observations(p_owner uuid,p_now timestamptz)
returns table(module text,source_id uuid,load_id uuid,reason text,proof text)
language sql stable security invoker set search_path='' as $fn$
  select 'pickup_finish'::text,p.id,p.load_id,
    case when c.done_at is null and l.status in ('assigned','picked_up')
      and greatest(p.changed_at,case when rules.value->>'awaitBrokerOk'='true' then g.broker_ok_at else p.changed_at end)<=p_now-interval '15 minutes'
      then 'finish_pending_after_mail' end,
    case when c.done_at>=p.changed_at and c.done_at<=p_now
      and (rules.value->>'awaitBrokerOk'<>'true' or c.done_at>=g.broker_ok_at)
      then 'existing_pickup_completion' end
  from rr_lease_private.pickup_mail_packets p
  join public.rr_lease_loads l on l.id=p.load_id
  join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner
  join lateral rr_lease_private.route_stops(l) s on s->>'key'=p.stop_key and s->>'kind'='pickup'
  cross join lateral (select rr_lease_private.terminal_stop_rules(l,s) as value) rules
  join rr_lease_private.terminal_stop_progress g on g.load_id=p.load_id and g.stop_key=p.stop_key
  left join rr_lease_private.driver_stop_completions c on c.load_id=p.load_id and c.stop_key=p.stop_key
  where o.company_archived_at is null and l.load_type='FREIGHT' and l.cancelled_at is null
    and l.load_number !~* '^TEST[-_]' and p.source='app' and p.status='accepted'
    and p.sent_parts>0 and p.sent_parts=cardinality(p.part_ends) and cardinality(p.document_ids)>0
    and g.checked_in_at<=g.handled_at and g.handled_at<=p.changed_at and p.changed_at<=p_now
    and (l.workflow_route_changed_at is null or g.handled_at>=l.workflow_route_changed_at)
    and (rules.value->>'awaitBrokerOk'<>'true' or (g.broker_ok_at is not null and g.broker_ok_at>=g.handled_at))
    and (p.changed_at>=p_now-interval '14 days' or exists(
      select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='pickup_finish'
        and h.source_id=p.id and h.state='open'))
$fn$;
revoke all on function rr_ai_private.health_pickup_finish_observations(uuid,timestamptz) from public,anon,authenticated,service_role;

create or replace function rr_ai_private.health_observations(p_owner uuid,p_now timestamptz)
returns table(module text,source_id uuid,load_id uuid,reason text,proof text)
language sql stable security invoker set search_path='' as $fn$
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
         when r.provider_status='delivered' and r.bounced_at is null then 'provider_delivered' end proof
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

commit;
