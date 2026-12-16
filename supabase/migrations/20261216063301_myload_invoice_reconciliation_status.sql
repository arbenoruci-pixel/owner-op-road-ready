-- Replace two read projections in place, retaining their existing grants.
-- No writes to billing, email, incident history, funding or settlement records.
CREATE OR REPLACE FUNCTION public.rr_company_billing_status(p_load_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result jsonb;
begin
  if cardinality(p_load_ids)>200 then raise exception 'Too many loads' using errcode='22023'; end if;
  with scope as materialized (
    select l.id,l.operator_id,o.carrier_user_id,l.gross_cents,o.company_archived_at
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=any(p_load_ids) and rr_lease_private.company_access(o.carrier_user_id,auth.uid())
      and l.billing_channel='FIRSTLINE_FACTORED' and l.load_type='FREIGHT'
      and l.cancelled_at is null and l.status in ('assigned','picked_up','delivered','closed')
  ), evidence as (
    select s.*,
      case when b.source='outlook' and b.status='invoiced' and f.load_id is null then
        case when (delivery.received_at is not null and nullif(btrim(delivery.receipt_reference),'') is not null
                    and (dispute.at is null or delivery.received_at>dispute.at))
                    or report.received then 'received'
             when report.failed then 'failed' else 'pending' end
      end as delivery_result,receipt.linked receipt_automatic,receipt.candidate_at receipt_candidate,
      a.total_cents invoice_total_cents,a.gross_cents packet_gross,coalesce(b.revision,0) revision,b.source,b.paid_at manual_paid,
      coalesce(f.invoice_no,b.invoice_number) invoice_number,
      coalesce(f.amount_cents,b.amount_cents) amount_cents,
      f.status factor_status,
      case when f.status in ('sent','funded') and nullif(btrim(f.sent_reference),'') is not null
        then f.sent_at else b.invoiced_at end invoiced_at,
      case when f.status='funded' and nullif(btrim(f.funding_reference),'') is not null
        then f.funded_at end funded_at
    from scope s
    left join rr_lease_private.current_company_billing b on b.load_id=s.id and b.carrier_user_id=s.carrier_user_id
    left join public.rr_lease_factoring f on f.load_id=s.id
     left join lateral (
       -- Restoring an invoice after undoing a manual payment retains its
       -- submission. A new send has its own timestamp and evidence revision.
       select h.revision,h.received_at,h.receipt_reference
       from rr_lease_private.company_billing_events h
       where b.source='outlook' and b.status='invoiced' and h.load_id=s.id
         and h.carrier_user_id=s.carrier_user_id and h.source='outlook'
         and h.invoice_number=b.invoice_number and h.amount_cents=b.amount_cents
         and h.invoiced_at=b.invoiced_at and h.sent_reference is not null
       order by h.revision desc limit 1
     ) delivery on true
     left join lateral (
       select max(x.created_at) at from public.rr_lease_audit_events x
       where x.entity_id=s.id and x.operator_id=s.operator_id and x.entity_type='load'
         and x.event_type='COMPANY_PACKET_DELIVERY_DISPUTED' and x.after_data->>'invoice'=b.invoice_number
         and x.after_data->>'billingRevision'=delivery.revision::text
     ) dispute on true
     left join lateral (
       select bool_or(x.event_type='COMPANY_PACKET_RECEIVED') as received,
              bool_or(x.event_type='COMPANY_PACKET_BOUNCED') as failed
       from public.rr_lease_audit_events x
       where x.entity_id=s.id and x.operator_id=s.operator_id and x.entity_type='load'
         and x.event_type in ('COMPANY_PACKET_BOUNCED','COMPANY_PACKET_RECEIVED')
         and x.after_data->>'invoice'=b.invoice_number
         and x.after_data->>'billingRevision'=delivery.revision::text
         and (dispute.at is null or x.created_at>dispute.at)
     ) report on true
     -- Only a current, unambiguous submission can be shown as an owner
     -- suggestion. Do not expose mailbox IDs, body text, URLs or addresses.
     left join lateral (
       select bool_or(e.applied_load_id=s.id and e.applied_source_revision=delivery.revision
                  and e.applied_at between e.received_at and now()
                  and fm.exact_parent and fm.already_ack) as linked,
              max(e.received_at) filter (where e.applied_at is null and not fm.already_ack) as candidate_at
         from rr_dispatch_private.firstline_receipt_evidence e
         join lateral rr_dispatch_private.firstline_match(e.owner_id,e.message_id) fm
           on fm.load_id=s.id and fm.operator_id=s.operator_id and fm.revision=b.revision
          and fm.source_revision=delivery.revision and fm.auth_pass and fm.exact_load
        where auth.uid()=s.carrier_user_id and s.company_archived_at is null
          and e.owner_id=s.carrier_user_id and b.status='invoiced' and f.load_id is null
          and e.status='recognized' and e.auth_pass and e.received_at between b.invoiced_at and now()
          and e.invoice_number=b.invoice_number and e.invoice_number='NEX-'||e.load_hint
          and e.received_at>coalesce(dispute.at,'-infinity'::timestamptz)
          and not exists(select from public.rr_lease_audit_events x where x.entity_id=s.id and x.operator_id=s.operator_id
             and x.entity_type='load' and x.event_type='COMPANY_PACKET_BOUNCED'
             and x.after_data->>'invoice'=b.invoice_number and x.after_data->>'billingRevision'=delivery.revision::text
             and x.created_at>=e.received_at)
     ) receipt on true
     left join rr_lease_private.company_packet_attempts a on a.load_id=s.id and a.owner_id=s.carrier_user_id
       and a.status='accepted' and a.invoice_number=b.invoice_number and a.total_cents=b.amount_cents and f.load_id is null
  ), matched as (
    select e.*,coalesce(e.funded_at,proof.paid_at) confirmed_at
    from evidence e left join lateral (
      select max(x.event_at) paid_at from public.rr_lease_factoring_events x
      where x.carrier_user_id=e.carrier_user_id and x.operator_id=e.operator_id and x.load_id=e.id
        and upper(btrim(x.invoice_reference))=upper(btrim(e.invoice_number))
        and x.event_type='FUNDING' and x.review_status='VERIFIED' and x.amount_cents=e.amount_cents
        and x.amount_cents>0 and x.event_at<=now()
        and not exists(select from public.rr_lease_factoring_events r where r.reverses_id=x.id
          and r.event_type='REVERSAL' and r.review_status='VERIFIED')
    ) proof on e.invoiced_at is not null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'load_id',id,'invoice_total_cents',invoice_total_cents,'revision',revision,'invoice_number',invoice_number,'invoiced_at',invoiced_at,
    -- Owner-only display data. The receipt and funding rows remain independent;
    -- neither a candidate nor an amount entered on a device changes this record.
    'reconciliation',case when carrier_user_id=auth.uid() and company_archived_at is null
       and invoiced_at is not null and amount_cents>0 then jsonb_build_object(
       'cents',amount_cents,
       'autoLinked',coalesce(delivery_result='received' and receipt_automatic,false),
       'recognizedAt',case when receipt_automatic is not true and delivery_result in ('pending','failed')
         and confirmed_at is null and manual_paid is null then receipt_candidate end,
       'fundingReview',coalesce(confirmed_at is null and manual_paid is null and exists(
         select 1 from public.rr_lease_factoring_events e
          where e.carrier_user_id=matched.carrier_user_id and e.operator_id=matched.operator_id
            and e.load_id=matched.id and e.event_type='FUNDING' and e.review_status='PENDING_PROOF'
            and e.amount_cents=matched.amount_cents and e.event_at between matched.invoiced_at and now()
            and upper(btrim(e.invoice_reference))=upper(btrim(matched.invoice_number))
            and e.reverses_id is null
            and not exists(select 1 from public.rr_lease_factoring_events rev where rev.reverses_id=e.id)
       ),false)
     ) end,
    'paid_at',coalesce(confirmed_at,manual_paid),
    'firstlineDelivery',case when confirmed_at is null and manual_paid is null then delivery_result end,
    'canConfirmDelivery',coalesce(delivery_result in ('pending','failed') and confirmed_at is null
       and manual_paid is null and company_archived_at is null and carrier_user_id=auth.uid(),false),
    'status',case when confirmed_at is not null or manual_paid is not null then 'paid'
                  when invoiced_at is not null then 'invoiced' else 'none' end,
    'source',case when confirmed_at is not null then 'funding' when manual_paid is not null then 'manual'
                  when factor_status is not null then 'factoring' else coalesce(source,'none') end,
    'can_edit',confirmed_at is null and coalesce(gross_cents,0)>0
      and (factor_status is null or (factor_status='sent' and invoiced_at is not null))
      and (case when invoice_total_cents is not null then packet_gross=gross_cents else amount_cents is null or amount_cents=gross_cents end)
  ) order by id),'[]'::jsonb) into result from matched;
  return result;
end $function$;
CREATE OR REPLACE FUNCTION rr_ai_private.company_health_status()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare office uuid:=rr_dispatch_private.layout_owner(false); h rr_ai_private.health_state; issues jsonb; learned jsonb; open_count bigint;
begin
  if office is null or office is distinct from auth.uid() then raise exception 'Company owner required' using errcode='42501';end if;
  select * into h from rr_ai_private.health_state where owner_id=office;
  select count(*) into open_count from rr_ai_private.health_cases where owner_id=office and state='open';
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into issues from (
    select c.id,c.module,c.reason,c.load_id as "loadId",l.load_number as "loadNumber",c.first_seen as "firstSeen",c.last_seen as "lastSeen",
      -- Keep the underlying health case open until the provider is verified.
      -- Acknowledged packets can move to informational status without a resend prompt.
      case when c.module='invoice_delivery' and c.reason='awaiting_provider'
        and c.last_seen>=h.last_scan then exists(
          select 1 from rr_lease_private.company_packet_attempts a
          join rr_lease_private.current_company_billing cb on cb.load_id=a.load_id and cb.carrier_user_id=a.owner_id
            and cb.status='invoiced' and cb.source='outlook' and cb.invoice_number=a.invoice_number
            and cb.amount_cents=a.total_cents and cb.revision=a.billing_revision+1
            and cb.invoiced_at=a.finished_at and cb.sent_reference in
              ('Outlook accepted '||a.claim_id,'Owner verified in Sent Items '||a.claim_id)
          join rr_lease_private.company_resend_invoice_receipts r on r.load_id=a.load_id and r.claim_id=a.claim_id
            and r.provider_status='submitted' and r.recipient='ffg@firstlinefundinggroup.com'
            and r.submitted_at between a.claimed_at and a.finished_at
          join public.rr_lease_documents doc on doc.id=a.packet_document_id and doc.load_id=a.load_id
            and doc.is_current and doc.is_ready and doc.kind='invoice' and doc.sha256=a.packet_sha256
          join public.rr_lease_audit_events x on x.entity_id=a.load_id and x.operator_id=l.operator_id
            and x.entity_type='load' and x.event_type='COMPANY_PACKET_RECEIVED'
            and x.after_data->>'invoice'=a.invoice_number and x.after_data->>'billingRevision'=cb.revision::text
            and x.created_at between a.finished_at and now()
          where a.claim_id=c.source_id and a.owner_id=office and a.load_id=c.load_id and a.status='accepted'
            and l.cancelled_at is null and exists(select from public.rr_lease_operators o
               where o.id=l.operator_id and o.carrier_user_id=office and o.company_archived_at is null)
            and not exists(select from rr_lease_private.company_invoice_bounce_evidence b
               where b.claim_id=a.claim_id and b.load_id=a.load_id)
            and not exists(select from public.rr_lease_audit_events y where y.entity_id=a.load_id and y.operator_id=l.operator_id
               and y.entity_type='load' and y.event_type in ('COMPANY_PACKET_BOUNCED','COMPANY_PACKET_DELIVERY_DISPUTED')
               and y.after_data->>'invoice'=a.invoice_number and y.after_data->>'billingRevision'=cb.revision::text)
         ) else false end as "receiptOnFile",
      (h.last_scan is not null and c.last_seen<h.last_scan) as "sourceNotRechecked",
      (select count(*) from rr_ai_private.health_recoveries r where r.owner_id=office and r.module=c.module and r.reason=c.reason) as "previousRecoveries"
    from rr_ai_private.health_cases c left join public.rr_lease_loads l on l.id=c.load_id
    where c.owner_id=office and c.state='open' order by c.last_seen desc,c.id limit 30
  ) x;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into learned from (
    select module,reason,proof,count(*) as recoveries,max(verified_at) as "lastVerifiedAt"
    from rr_ai_private.health_recoveries where owner_id=office group by module,reason,proof order by max(verified_at) desc limit 40
  ) x;
  return jsonb_build_object('lastScan',h.last_scan,'truncated',coalesce(h.truncated,false),'observations',coalesce(h.observations,0),'openCount',open_count,'issues',issues,'learned',learned,
    'verifiedRecoveries',(select count(*) from rr_ai_private.health_recoveries where owner_id=office));
end $function$;
