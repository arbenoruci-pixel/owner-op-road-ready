-- One load, authenticated carrier owner only. Read receipt/filing metadata;
-- never refresh a route, claim mail, move a document, or infer payment.
create or replace function rr_dispatch_private.company_document_status(p_load_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $fn$
declare
  office uuid := rr_dispatch_private.layout_owner(false);
  result jsonb;
begin
  if office is null or auth.uid() is distinct from office then
    raise insufficient_privilege using message='Office owner required';
  end if;
  with shipment as materialized (
    select l as freight, l.id, l.load_number,
      greatest(l.workflow_route_changed_at,o.arrival_driver_changed_at,'-infinity'::timestamptz) as since
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=office and o.company_archived_at is null
      and l.load_type='FREIGHT' and l.status in ('assigned','picked_up','delivered','closed')
      and l.cancelled_at is null and not exists (
        select 1 from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
  ), stops as materialized (
    select f.id, s.ord, s.stop->>'key' as stop_key, s.stop->>'kind' as kind,
      left(coalesce(nullif(s.stop->>'place',''),s.stop->>'address',''),120) as site,
      nullif(regexp_replace(lower(s.stop->>'address'),'[^[:alnum:]]','','g'),'') as addr,
      c.done_at, g.manually_sent_at, g.manually_sent_recipient
    from shipment f cross join lateral rr_lease_private.route_stops(f.freight) with ordinality s(stop,ord)
    left join rr_lease_private.driver_stop_completions c on c.load_id=f.id
      and c.stop_key=s.stop->>'key' and c.done_at between f.since and now()
    left join rr_lease_private.terminal_stop_progress g on g.load_id=f.id
      and g.stop_key=s.stop->>'key' and g.manually_sent_at between f.since and now()
  ), evidence as materialized (
    -- BOL originals follow the effective stop filing, not is_current.
    select b.stop_key,d.id as doc,'pickup' as kind,b.filed_at as filed,null::text as notice
    from shipment f join public.rr_lease_documents d on d.load_id=f.id and d.is_ready
    join rr_lease_private.pickup_effective_filings b on b.document_id=d.id and b.attachment_kind='bol'
    where b.filed_at between f.since and now() and not exists (
      select 1 from public.rr_lease_mail_events e where e.load_id=f.id and e.document_id=d.id and e.rejected_at is not null)
    union all
    select p.stop_key,d.id,'delivery',p.attached_at,q.status
    from shipment f join public.rr_lease_documents d on d.load_id=f.id and d.is_ready and d.is_current and d.kind='pod'
    join rr_lease_private.driver_stop_pods p on p.document_id=d.id and p.load_id=f.id
    left join rr_lease_private.pod_mail_outbox q on q.document_id=d.id and q.load_id=f.id and q.carrier_user_id=office
    where p.attached_at between f.since and now() and not exists (
      select 1 from public.rr_lease_mail_events e where e.load_id=f.id and e.document_id=d.id and e.rejected_at is not null)
  ), originals as (
    select m.id, m.load_id, m.stop_key,'pickup_documents' as event,'bol' as kind,m.status,
      m.changed_at, m.recipient, m.source,null::timestamptz as returned_at,null::timestamptz as receipt_at
    from shipment f join rr_lease_private.pickup_mail_packets m on m.load_id=f.id
    union all
    select m.id,m.load_id,m.stop_key,'pod','pod',m.status,m.changed_at,m.recipient,'app',
      m.returned_at,m.broker_received_at
    from shipment f join rr_lease_private.arrival_pod_mail m on m.load_id=f.id and m.purpose='delivery_review'
  ), history as (
    -- Keep original recipients frozen. Today's cached team is never proof of an earlier send.
    select m.kind, m.status, m.changed_at, m.recipient, m.source, m.returned_at, m.receipt_at,
      s.ord, r.route, null::text as reason
    from originals m join shipment f on f.id=m.load_id
    left join stops s on s.id=m.load_id and s.stop_key=m.stop_key
      and s.kind=case when m.kind='bol' then 'pickup' else 'delivery' end
    left join rr_dispatch_private.broker_mail_route_snapshots r on r.load_id=m.load_id
      and r.job_id=m.id and r.event=m.event and r.broker_email=lower(m.recipient) and r.load_number=f.load_number
    union all
    select j.kind, j.status, j.changed_at, j.original_recipient,'followup',null,null,null,
      case when j.status in ('claimed','accepted','unknown') then to_jsonb(j)->'route_snapshot' end, j.reason
    from shipment f join rr_dispatch_private.broker_document_followups j on j.load_id=f.id and j.owner_id=office
    union all
    select case when s.kind='pickup' then 'bol' else 'pod' end,'manual',s.manually_sent_at,
      s.manually_sent_recipient,'manual',null,null,s.ord,null,null
    from stops s where s.manually_sent_at is not null
  )
  select jsonb_build_object('loadId',f.id,'checkedAt',now(),
    'stops',coalesce((select jsonb_agg(jsonb_build_object(
      'number',s.ord,'site',s.site,'kind',s.kind,'doneAt',s.done_at,
      'sameSite',case when s.addr is not null then min_ord.n end,
      'linked',ev.n,'filedAt',ev.latest,'officePending',coalesce(ev.pending,false))
      order by s.ord)
      from stops s
      cross join lateral (select min(other.ord) as n from stops other
        where other.addr=s.addr and other.kind=s.kind) min_ord
      cross join lateral (select count(distinct e.doc) as n,max(e.filed) as latest,
        bool_or(e.notice in ('pending','processing','sending','retry','review')) as pending
        from evidence e where e.stop_key=s.stop_key and e.kind=s.kind) ev),'[]'::jsonb),
    'history',coalesce((select jsonb_agg(jsonb_build_object(
      'kind',h.kind,'status',h.status,'source',h.source,'stop',h.ord,'updatedAt',h.changed_at,
      'recipient',case when h.status<>'held' then h.recipient end,
      'teamTo',case when h.route->>'mode'='thread' then h.route#>'{thread,to}' end,
      'teamCc',case when h.route->>'mode'='thread' then h.route#>'{thread,cc}' end,
      'returnedAt',h.returned_at,'receiptAt',h.receipt_at,'reason',h.reason)
      order by h.changed_at desc,h.kind,h.ord) from history h),'[]'::jsonb))
  into result from shipment f;
  if result is null then raise insufficient_privilege using message='Load unavailable'; end if;
  return result;
end;
$fn$;

create or replace function public.rr_company_document_status(p_load_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $fn$
  select rr_dispatch_private.company_document_status(p_load_id)
$fn$;

revoke all on function rr_dispatch_private.company_document_status(uuid) from public, anon, authenticated;
revoke all on function public.rr_company_document_status(uuid) from public, anon, authenticated;
grant execute on function rr_dispatch_private.company_document_status(uuid) to authenticated;
grant execute on function public.rr_company_document_status(uuid) to authenticated;
