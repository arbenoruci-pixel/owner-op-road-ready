-- Read-only office triage. A saved match never grants permission to send.
-- The dispatch worker still re-reads the thread and validates the current booking.
create or replace function rr_ai_private.myload_dispatch(l public.rr_lease_loads)
returns jsonb language sql stable security invoker set search_path='' as $dispatch$
with trip as materialized (
  select o.carrier_user_id as owner_id,
    greatest(o.arrival_driver_changed_at,($1).workflow_route_changed_at,'-infinity'::timestamptz) as current_since,
    rr_lease_private.product_return_open(($1).id) as open_return,
    coalesce((rr_lease_private.lumper_rate_snapshot(($1).id)->>'paid_cents')::bigint,0) as lumper,
    rr_lease_private.lumper_current_approval(($1).id) is not null as approved,
    exists (select from rr_lease_private.current_company_billing b where b.load_id=($1).id
      and b.carrier_user_id=o.carrier_user_id and b.status in ('invoiced','paid','received')) as billed,
    exists (select from rr_lease_private.current_company_billing b where b.load_id=($1).id
      and b.carrier_user_id=o.carrier_user_id and b.status='paid') as paid
  from public.rr_lease_operators o
  where o.id=($1).operator_id and o.company_archived_at is null
    and ($1).load_type='FREIGHT' and ($1).status in ('assigned','picked_up','delivered','closed')
    and ($1).cancelled_at is null and ($1).load_number !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
    and coalesce(($1).broker_rules->>'testOnly','false')<>'true'
    and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=($1).id)
), evidence as materialized (
  select t.*,
    (($1).status in ('assigned','picked_up') and ($1).actual_delivery_date is null and not t.billed)
      or exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=($1).id
        and g.checked_in_at>=t.current_since and not exists(select from rr_lease_private.driver_stop_completions d
          where d.load_id=g.load_id and d.stop_key=g.stop_key and d.done_at>=g.checked_in_at)) as driving,
    (select count(*) from rr_dispatch_private.broker_mail_holds h where h.load_id=($1).id
       and h.owner_id=t.owner_id and h.handled_at is null) as held,
    (select count(*) from rr_dispatch_private.broker_document_followups f where f.load_id=($1).id
       and f.owner_id=t.owner_id and f.status in ('unknown','held')) as followups,
    (select q.status from rr_lease_private.lumper_rate_requests q
       join public.rr_lease_documents d on d.load_id=q.load_id and d.id=q.original_rate_id
       where q.load_id=($1).id and q.changed_at>=t.current_since and d.is_current and d.is_ready
       order by q.changed_at desc,q.id desc limit 1) as request,
    exists(select from public.rr_lease_documents d
       join public.rr_lease_mail_events e on e.load_id=d.load_id and e.document_id=d.id
         and e.carrier_user_id=t.owner_id and e.sha256=d.sha256
       where d.load_id=($1).id and d.is_current and d.is_ready and d.kind='ratecon' and d.revision>1
         and e.verified_for_billing and e.rejected_at is null and e.evidence ~* '\mlayover\M') as filed_layover,
    exists(select from public.rr_lease_documents d where d.load_id=($1).id and d.kind='ratecon'
       and d.revision>1 and d.is_current and d.is_ready and not exists(
         select from public.rr_lease_mail_events e where e.load_id=d.load_id and e.document_id=d.id
         and e.carrier_user_id=t.owner_id and e.sha256=d.sha256 and e.rejected_at is null and e.verified_for_billing
       )) as revision_pending
  from trip t
), needed as materialized (
  select e.*, e.driving or e.open_return or e.held+e.followups>0 or (e.lumper>0 and not e.approved and not e.billed) as needs_route
  from evidence e
), context as materialized (
  select n.*,case when needs_route then rr_dispatch_private.broker_auto_context(($1).id) end as ctx,
    case when driving then (select min(d.notify_at) from rr_lease_private.detention_stops(($1).id,null) d
      where d.contacted_at is null and d.original_at>=n.current_since and d.notify_at<=now()+interval '15 minutes') end as notice
  from needed n
), reply as materialized (
  select c.*,r.route_reason,r.source_conversation,r.updated_at,r.settings#>'{pod,thread}' as th,
    c.ctx->>'brokerEmail' as broker,rr_dispatch_private.broker_email_scope(c.ctx->>'brokerEmail') as domain,
    r.settings#>>'{pod,mode}' as mode,
    r.settings->'pod'=r.settings->'pickup_arrival' and r.settings->'pod'=r.settings->'pickup_documents'
      and r.settings->'pod'=r.settings->'delivery_arrival' as uniform_route
  from context c left join rr_dispatch_private.broker_mail_routes r on r.load_id=($1).id
    and r.owner_id=c.owner_id and r.load_number=($1).load_number and r.broker_email=c.ctx->>'brokerEmail'
), checked as (
  select r.*,case when not needs_route then 'na'
    when domain is null or ctx->>'ownerId' is distinct from owner_id::text
      or rr_dispatch_private.broker_watch_owner() is distinct from owner_id then 'review'
    when route_reason='no_matching_thread' or updated_at is null then 'missing'
    when route_reason='unverified_team' then 'unverified'
    when route_reason is not null or updated_at<greatest(current_since,now()-interval '30 minutes')
      or mode is distinct from 'thread' or uniform_route is not true then 'review'
    when jsonb_typeof(th->'to') is distinct from 'array' or jsonb_typeof(th->'cc') is distinct from 'array' then 'review'
    when nullif(source_conversation,'')=th->>'conversationId'
      and nullif(th->>'messageId','') is not null and nullif(th->>'internetMessageId','') is not null
      and rr_ai_private.ops_time(th->>'receivedAt') between (ctx->>'notBefore')::timestamptz and now()
      and (lower(($1).load_number)=any(regexp_split_to_array(lower(th->>'subject'),'[^a-z0-9._/-]+'))
        or (th->>'source'='active_exchange' and ctx->>'mailAlias' is not null
          and (th->>'subject') ~ ('(^|[^A-Za-z0-9._/-])'||(ctx->>'mailAlias')||'($|[^A-Za-z0-9._/-])')
          and ((th->'to')||(th->'cc')) ? ('team'||left(($1).load_number,2)||'@triplettransport.com')
          and not exists(select from jsonb_array_elements_text((th->'to')||(th->'cc')) x(a) where a ~ '^team[0-9]+@triplettransport[.]com$' and a<>('team'||left(($1).load_number,2)||'@triplettransport.com'))
          and th->>'sender'<>'chaintracking@triplettransport.com'))
      and jsonb_array_length(th->'to')>0 and jsonb_array_length((th->'to')||(th->'cc')) between 1 and 7
      and ((th->'to')||(th->'cc')) ? broker
      and ((((th->'to')||(th->'cc')) ? (th->>'sender') and rr_dispatch_private.broker_email_scope(th->>'sender')=domain)
        or (th->>'source'='iel_signed' and th->>'sender'='do-not-reply@intxlog.io' and domain='intxlog.com'
          and broker ~ '^team[a-z0-9._-]+@intxlog[.]com$' and ($1).load_number ~ '^[0-9]{5,12}$'
          and th->>'subject'='Re: IEL PO '||($1).load_number||' - Rate Confirmation Signed'
          and th->>'internetMessageId' ~* '^<[a-z0-9._+-]+@intxlog[.]io>$'
          and th->'to'=jsonb_build_array(broker)))
      and (select count(distinct a) from jsonb_array_elements_text((th->'to')||(th->'cc')) x(a))=jsonb_array_length((th->'to')||(th->'cc'))
      and not exists(select from jsonb_array_elements_text((th->'to')||(th->'cc')) x(a)
        where (rr_dispatch_private.broker_email_scope(a) is distinct from domain and not coalesce(
          th->>'source'='active_exchange' and a=ctx->>'driverEmail' and (th->'cc') ? a,false))
          or a ~* '^(do[._-]?not[._-]?reply|no[._-]?reply|mailer-daemon|postmaster|billing|accounting|claims|tracking)@'
          or a in ('nartaexpress@hotmail.com','docs@nartaexpress.com')) then 'matched'
    else 'review' end as route
  from reply r
), decisions as (
  select c.*,
    -- Broker excerpts prompt review only. Do not turn quoted terms into a charge.
    inbox.detention, inbox.layover
  from checked c cross join lateral (
    select bool_or(item->>'quote' ~* '\mdetention\M') as detention, bool_or(item->>'quote' ~* '\mlayover\M') as layover
    from rr_dispatch_private.broker_operational_review a
    join rr_dispatch_private.broker_watch_messages w on w.owner_id=a.owner_id and w.load_id=a.load_id
      and w.message_id=a.message_id and w.sender_matched and w.sender=a.sender and w.received_at=a.received_at
    cross join lateral jsonb_array_elements(a.items) item
    where a.owner_id=c.owner_id and a.load_id=($1).id and a.analyzed_at is not null
      and not c.paid and a.received_at between greatest(c.current_since,now()-interval '7 days') and now()
      and not rr_dispatch_private.broker_quote_is_noise(item->>'quote')
      and item->>'quote' ~* '\m(layover|detention)\M'
      and item->>'quote' ~* '\m(denied|approved|declined|rejected|requested|request|confirmed|revised|send|agreed|refused)\M'
      and not exists(select from jsonb_array_elements(coalesce(($1).steps,'[]')) s where (s->'brokerRequirementReview'->'messageIds') ? a.message_id)
  ) inbox
)
select jsonb_build_object(
  'route',route,'holds',held+followups,'detentionAt',notice,'lumperCents',lumper,
  'detention',case when notice is not null then 'due' when detention then 'review' else 'na' end,
  'layover',case when filed_layover then 'recorded' when layover or open_return then 'review' else 'na' end,
  'revisedRate',case when approved then 'approved' when revision_pending and not billed then 'review'
    when lumper>0 and request in ('accepted','sending','pending','retry') then 'pending'
    when lumper>0 then 'review' when filed_layover then 'approved' else 'na' end,
  'actions',to_jsonb(array_remove(array[
    case when held>0 then 'Review held broker email before sending' end,
    case when followups>0 then 'Verify prior document delivery before a retry' end,
    case route when 'unverified' then 'Verify Reply All recipients'
      when 'missing' then 'Confirm the booking email thread'
      when 'review' then 'Check the broker thread and team' end,
    case when notice is not null then 'Confirm detention notice with the broker'
      when detention then 'Review the broker’s detention response' end,
    case when not filed_layover and (layover or open_return) then 'Check layover terms and supporting evidence' end,
    case when revision_pending and not billed and not approved then 'Verify the revised rate confirmation'
      when lumper>0 and not approved and billed then 'Reconcile the carrier lumper with the existing invoice'
      when lumper>0 and not approved and request='accepted' then 'Match the revised rate to the lumper receipt'
      when lumper>0 and not approved and coalesce(request,'review')='review' then 'Verify lumper reimbursement and revised rate' end
  ]::text[],null)))
from decisions
$dispatch$;
revoke all on function rr_ai_private.myload_dispatch(public.rr_lease_loads) from public,anon,authenticated;
