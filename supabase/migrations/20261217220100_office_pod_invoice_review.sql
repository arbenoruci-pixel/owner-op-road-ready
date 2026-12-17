-- Office-filed originals participate in invoice review without creating an email outbox record.
begin;
set local lock_timeout='4s';
create function public.rr_company_confirm_office_pod(p_load_id uuid,p_document_id uuid,p_sha256 text,p_delivery integer,p_total integer,p_previous_document_id uuid default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare trip public.rr_lease_loads; d public.rr_lease_documents;
begin
 trip:=rr_lease_private.company_review_trip(p_load_id,p_total);
 if p_delivery is null or p_delivery not between 1 and p_total then raise exception 'Check delivery number';end if;
 select * into d from public.rr_lease_documents where id=p_document_id and load_id=trip.id and kind='pod'
   and is_ready and is_current and sha256=p_sha256 for share;
 if not found or not public.rr_lease_original_ready(d.id) then raise exception 'Current original POD required';end if;
 if exists(select from public.rr_lease_mail_events where document_id=d.id) then
   raise exception 'Use the existing evidence review workflow';end if;
 if p_delivery=p_total and trip.final_pod_id is not null and trip.final_pod_id<>d.id then
   raise exception 'A different final POD already exists';end if;
 perform rr_lease_private.step3_decide(auth.uid(),'INVOICE_OFFICE_POD',d.id,
   jsonb_build_object('loadId',trip.id,'sha256',d.sha256,'delivery',p_delivery,'total',p_total),
   'Owner reviewed the saved original POD and confirmed its delivery coverage.');
 insert into public.rr_lease_mail_events(carrier_user_id,load_id,document_id,message_id,source_kind,sha256,verified_for_billing,evidence)
 values(auth.uid(),trip.id,d.id,'chat:office-pod-review:'||d.id,'owner_upload',d.sha256,true,
   'Office review of saved original; this record does not indicate email delivery.');
 if p_delivery=p_total then update public.rr_lease_loads set final_pod_id=d.id where id=trip.id;end if;
 return public.rr_lease_pod_cover_delivery(trip.id,p_delivery,p_total,d.id,p_previous_document_id);
end;$$;
revoke all on function public.rr_company_confirm_office_pod(uuid,uuid,text,integer,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_confirm_office_pod(uuid,uuid,text,integer,integer,uuid) to authenticated;
CREATE OR REPLACE FUNCTION rr_lease_private.packet_draft(p_owner uuid, p_after_load_id uuid, p_limit integer, p_load_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
with selected as materialized (
  select dr.id draft_id,dr.delivery_total,dr.received_at,dr.updated_at draft_changed,
    l.id load_id,l.load_number,l.broker_name,l.pickup_address,l.delivery_address,l.gross_cents,
    l.actual_delivery_date,l.final_pod_id,l.status load_status,l.updated_at load_changed,
    o.driver_name,o.carrier_user_id,f.invoice_no,f.amount_cents recorded_amount,f.status factoring_status
  from rr_lease_private.pod_invoice_drafts dr join public.rr_lease_loads l on l.id=dr.load_id
  join public.rr_lease_operators o on o.id=l.operator_id and o.company_archived_at is null and o.carrier_user_id=p_owner
  join rr_lease_private.pod_workflow_carriers c on c.carrier_user_id=o.carrier_user_id
  left join public.rr_lease_factoring f on f.load_id=l.id
  where (p_after_load_id is null or l.id>p_after_load_id) and (p_load_id is null or l.id=p_load_id)
  order by l.id limit least(greatest(coalesce(p_limit,50),1),100)
), evidence as (
  select s.*,
    exists(select from public.rr_lease_documents r join public.rr_lease_mail_events m on m.document_id=r.id and m.load_id=r.load_id
      where r.load_id=s.load_id and r.kind='ratecon' and r.is_ready and r.is_current and m.sha256=r.sha256
        and m.carrier_user_id=s.carrier_user_id and m.verified_for_billing and m.rejected_at is null) rate_verified,
    exists(select from public.rr_lease_documents d join public.rr_lease_mail_events m on m.document_id=d.id and m.load_id=d.load_id
      where d.id=s.final_pod_id and d.load_id=s.load_id and d.kind='pod' and d.is_ready and d.is_current
        and m.carrier_user_id=s.carrier_user_id and m.verified_for_billing and m.sha256=d.sha256 and m.rejected_at is null
        and (m.source_kind<>'driver_upload' or exists(select from rr_lease_private.step2b_pod_decisions z where z.document_id=d.id
          and z.decision='APPROVE' and z.set_as_final))) final_verified,
    n.notifications,n.pod_count,n.pending,n.corrections,n.unmatched_pending,n.last_change,
    stops.covered,stops.assignments,stops.missing,stops.stop_blockers
  from selected s
  cross join lateral (
    select count(*) pod_count,bool_or(q.addendum) corrections,
      bool_or(not q.addendum and e.rejected_at is null and not coalesce(e.verified_for_billing,false) and d.is_current) pending,
      bool_or(not q.assigned_upload and e.rejected_at is null and not coalesce(e.verified_for_billing,false)) unmatched_pending,
      max(greatest(q.changed_at,e.approved_at,e.rejected_at)) last_change,
      jsonb_agg(jsonb_build_object('document_id',q.document_id,'status',q.status,'received_at',q.received_at,
        'reason',q.reason,'file_name',coalesce(d.file_name,a.file_name),'sha256',coalesce(d.sha256,a.sha256),
        'source_kind',coalesce(e.source_kind,'office_file'),'addendum',q.addendum,'verified_for_billing',coalesce(e.verified_for_billing,false),
        'review_status',case when q.addendum then 'CORRECTION_REVIEW' when e.rejected_at is not null then 'REJECTED'
          when e.verified_for_billing then 'APPROVED' else 'PENDING' end)
        order by q.received_at desc,q.document_id) notifications
      from (
        select document_id,load_id,carrier_user_id,status,received_at,reason,addendum,assigned_upload,changed_at
          from rr_lease_private.pod_mail_outbox where load_id=s.load_id and carrier_user_id=s.carrier_user_id
        union all
        select d0.id,d0.load_id,s.carrier_user_id,'filed',d0.created_at,null::text,false,true,d0.created_at
          from public.rr_lease_documents d0 where d0.load_id=s.load_id and d0.kind='pod' and d0.is_ready and d0.is_current
          and not exists(select from rr_lease_private.pod_mail_outbox outbox where outbox.document_id=d0.id)
      ) q
      left join public.rr_lease_documents d on d.id=q.document_id and d.load_id=q.load_id
      left join public.rr_lease_mail_events e on e.document_id=d.id and e.load_id=q.load_id
      left join rr_lease_private.pod_addenda a on a.document_id=q.document_id and a.load_id=q.load_id
      where q.load_id=s.load_id and q.carrier_user_id=s.carrier_user_id
  ) n
  cross join lateral (
    select coalesce(jsonb_agg(jsonb_build_object('delivery',t.delivery,'document_id',t.document_id)
        order by t.delivery) filter(where t.document_id is not null),'[]') covered,
      coalesce(jsonb_agg(jsonb_build_object('delivery',t.delivery,'document_id',t.recorded_document)
        order by t.delivery) filter(where t.recorded_document is not null),'[]') assignments,
      coalesce(jsonb_agg(t.delivery order by t.delivery) filter(where t.document_id is null),'[]') missing,
      coalesce(array_agg(format('Missing POD for delivery %s of %s',t.delivery,s.delivery_total) order by t.delivery)
        filter(where t.document_id is null),array[]::text[]) stop_blockers
    from (select ord delivery,latest.document_id recorded_document,case when d.id is not null and d.kind='pod' and e.verified_for_billing and e.rejected_at is null
        and e.carrier_user_id=s.carrier_user_id and (e.source_kind<>'driver_upload' or exists(
          select from rr_lease_private.step2b_pod_decisions z where z.document_id=d.id and z.decision='APPROVE')) then d.id end document_id
      from generate_series(1,s.delivery_total) ord
      left join lateral (select link.document_id from rr_lease_private.pod_delivery_links link
        where link.load_id=s.load_id and link.delivery=ord order by link.revision desc limit 1) latest on true
      left join public.rr_lease_documents d on d.id=latest.document_id and d.load_id=s.load_id and d.is_current and d.is_ready
      left join public.rr_lease_mail_events e on e.document_id=d.id and e.load_id=d.load_id and e.sha256=d.sha256
    ) t
  ) stops
), assessed as (
 select e.*,case when e.factoring_status is not null then
   case when e.corrections then array['Review the correction against the existing invoice and sent packet'] else array[]::text[] end
   else array_remove(array[
     case when e.delivery_total is null or e.delivery_total<1 then 'Confirm the number of deliveries on the rate confirmation' end,
     case when e.unmatched_pending then 'Confirm the broker and assigned load for this POD' end,
     case when not e.rate_verified then 'Verify the current rate confirmation' end,
     case when coalesce(e.gross_cents,0)<=0 then 'Confirm the broker gross on the rate confirmation' end,
     case when e.pending then 'Review the pending driver POD' end,
     case when not e.final_verified then 'Approve the final delivery POD' end,
     case when e.actual_delivery_date is null or e.load_status not in ('delivered','closed') then 'Confirm all delivery stops and the actual delivery date' end
   ],null)||e.stop_blockers end blockers from evidence e
)
select coalesce(jsonb_agg(jsonb_build_object('load_id',a.load_id,'load_number',a.load_number,'broker_name',a.broker_name,
  'driver_name',a.driver_name,'pickup_address',a.pickup_address,'delivery_address',a.delivery_address,
  'gross_cents',case when a.factoring_status is not null then a.recorded_amount when a.rate_verified and a.gross_cents>0 then a.gross_cents end,
  'draft_id',a.draft_id,'status',case when a.corrections then 'correction_review' when a.factoring_status is not null then 'factoring_recorded'
    when cardinality(a.blockers)>0 then 'pending_review' else 'ready' end,'blocking_reasons',to_jsonb(a.blockers),
  'notifications',coalesce(a.notifications,'[]'),'updated_at',greatest(a.draft_changed,a.load_changed,a.last_change),
  'received_at',a.received_at,'pod_count',a.pod_count,'invoice_number',a.invoice_no,
  'deliveries',jsonb_build_object('total',a.delivery_total,'covered',a.covered,'assignments',a.assignments,'missing',a.missing)) order by a.load_id),'[]') from assessed a
$function$;


commit;
