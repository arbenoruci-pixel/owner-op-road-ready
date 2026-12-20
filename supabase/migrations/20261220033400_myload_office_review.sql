-- A single owner snapshot, bounded by the existing operations scan. No file contents,
-- recipients or mailbox identifiers leave the dispatcher.
create or replace function rr_ai_private.myload_checks(p_owner uuid)
returns jsonb language sql stable security invoker set search_path='' set jit=off as $review$
with scope as materialized (
  select rr_ai_private.ops_snapshot_data(p_owner, now()) as data
), cases as materialized (
  select e.load_id, e.operator_id, array_agg(distinct e.rule_code order by e.rule_code) codes
  from scope s cross join lateral rr_ai_private.ops_review_checks(p_owner,s.data,now()) e
  where e.state='issue' group by 1,2
), trips as materialized (
  select l as trip, i, c.codes, o.driver_name, o.workspace_kind, o.driver_user_id,
    rr_ai_private.myload_dispatch(l) dispatch, rr_ai_private.myload_finance(l) money,
    rr_lease_private.product_return_open(l.id) open_return,
    greatest(o.arrival_driver_changed_at,l.workflow_route_changed_at,'-infinity'::timestamptz) epoch
  from scope s cross join lateral jsonb_array_elements(s.data->'loads') i
  join public.rr_lease_loads l on l.id=(i->>'id')::uuid and l.operator_id=(i->>'operatorId')::uuid
  join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner and o.company_archived_at is null
  left join cases c on c.load_id=l.id and c.operator_id=o.id
  where l.billing_channel='FIRSTLINE_FACTORED' and l.load_type='FREIGHT' and l.cancelled_at is null
    and l.load_number !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
    and coalesce(l.broker_rules->>'testOnly','false')<>'true'
    and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
), details as (
 select t.*,
   (select jsonb_build_object('pickups',count(*) filter(where stop->>'kind'='pickup'),
     'bols',count(*) filter(where stop->>'kind'='pickup' and (stop->>'bolLinked')::boolean),
     'drops',count(*) filter(where stop->>'kind'='delivery'),
     'pods',count(*) filter(where stop->>'kind'='delivery' and (stop->>'podLinked')::boolean),
     'terminalOpen',coalesce(bool_or((stop->>'terminalWorkflow')::boolean and stop->>'doneAt' is null),false))
    from jsonb_array_elements(t.i->'stops') stop) coverage,
   exists(select 1 from rr_ai_private.current_dispatch_checks b where b.owner_id=p_owner and b.load_id=(t.trip).id
     and b.display_status in ('review','unclear','unavailable','missing_rate','budget')) bol_review,
   exists(select 1 from rr_ai_private.po_submissions s join rr_ai_private.po_notices n
      on n.load_id=s.load_id and n.stop_key=s.stop_key and n.driver_id=s.driver_id
        and n.fingerprint=extensions.digest(s.result::text,'sha256')
      where s.owner_id=p_owner and s.load_id=(t.trip).id and s.driver_id=t.driver_user_id
        and n.resolved_at is null and s.result->>'status' in ('unclear','missing')) po_review,
   exists(select 1 from public.rr_lease_mail_events m join public.rr_lease_documents d
      on d.load_id=m.load_id and m.document_id=d.id and m.sha256=d.sha256
      where d.load_id=(t.trip).id and m.carrier_user_id=p_owner and d.is_current and d.is_ready
        and d.kind in ('ratecon','pod','bol') and m.rejected_at is not null) correction,
   (exists(select from rr_lease_private.arrival_pod_mail a where a.load_id=(t.trip).id and a.changed_at>=t.epoch
       and a.status='review' and a.broker_received_at is null and not exists(
         select from rr_lease_private.arrival_pod_mail x where x.load_id=a.load_id and x.stop_key=a.stop_key
            and x.purpose=a.purpose and x.status='accepted' and x.changed_at>a.changed_at and x.document_ids @> a.document_ids))
    or exists(select from rr_lease_private.pickup_bol_mail m join public.rr_lease_documents d
       on d.id=m.document_id and d.load_id=(t.trip).id and d.is_current and d.is_ready
       where m.status='review' and m.changed_at>=t.epoch and not exists(
          select from rr_lease_private.pickup_bol_mail x where x.document_id=m.document_id and x.stop_key=m.stop_key
          and x.status='accepted' and x.changed_at>m.changed_at))
    or exists(select from rr_lease_private.driver_stop_arrivals a where a.load_id=(t.trip).id and a.carrier_user_id=p_owner
        and a.arrived_at>=t.epoch and a.broker_status in ('missing','review','failed','unknown')
        and not exists(select from rr_lease_private.driver_stop_arrivals x where x.load_id=a.load_id and x.stop_key=a.stop_key
          and x.broker_status='accepted' and x.arrived_at>=a.arrived_at))) mail_review,
   case when open_return then 'return'
        when t.money->>'invoiceCents' is not null then 'submitted'
        else coalesce(job.status,q.state,'none') end queue_state,
   case when not open_return and t.money->>'invoiceCents' is null and q.state in ('queued','waiting') then q.due end due
 from trips t
 left join rr_lease_private.final_pod_queue q on q.load_id=(t.trip).id
 left join rr_lease_private.company_auto_invoice_jobs job on job.load_id=(t.trip).id and job.owner_id=p_owner
)
select jsonb_build_object('at',now(),'truncated',(select (data->>'truncated')::boolean from scope),
 'rows',coalesce(jsonb_agg(jsonb_build_object(
   'id',(trip).id,'operatorId',(trip).operator_id,'number',(trip).load_number,'broker',(trip).broker_name,
   'driver',driver_name,'trip',i->>'status','actualDate',(trip).actual_delivery_date,'coverage',coverage,
   'docs',i->'docs','partial',i->'routeTruncated','rules',coalesce(to_jsonb(codes),'[]'::jsonb),
   'bolReview',bol_review,'poReview',po_review,'correction',correction,'mailReview',mail_review,
   'returnOpen',open_return,'queue',queue_state,'due',due,'money',money,'dispatch',dispatch
 ) order by (trip).updated_at desc,(trip).id),'[]'::jsonb)) from details
$review$;
revoke all on function rr_ai_private.myload_checks(uuid) from public,anon,authenticated;

create or replace function rr_ai_private.myload_owner_review()
returns jsonb language plpgsql security definer set search_path='' set jit=off as $$
declare office uuid:=rr_dispatch_private.layout_owner(false);
begin
 if office is null or office is distinct from auth.uid() then raise insufficient_privilege using message='Company owner required';end if;
 return rr_ai_private.myload_checks(office);
end $$;
create or replace function public.rr_company_myload_review()
returns jsonb language sql security invoker set search_path='' as $$select rr_ai_private.myload_owner_review()$$;
revoke all on function rr_ai_private.myload_owner_review(),public.rr_company_myload_review() from public,anon,authenticated;
grant execute on function rr_ai_private.myload_owner_review(),public.rr_company_myload_review() to authenticated;
notify pgrst,'reload schema';
