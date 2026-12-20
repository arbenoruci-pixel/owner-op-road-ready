-- Own-truck PAY only. Office records are a separate reporting basis, never
-- proof of funding or authority to settle, bill, or verify a delivery.
create or replace function rr_lease_private.own_truck_office_paid(p_operator_id uuid, p_week date)
returns table(load_id uuid, invoice_number text)
language sql stable security invoker set search_path='' set jit=off as $office$
select l.id as load_id, b.invoice_number
from public.rr_lease_operators o
join public.rr_lease_loads l on l.operator_id=o.id
join rr_lease_private.current_company_billing b on b.load_id=l.id and b.carrier_user_id=o.carrier_user_id
where o.id=p_operator_id and o.workspace_kind='carrier' and o.company_archived_at is null
  and l.load_type='FREIGHT' and l.billing_channel='FIRSTLINE_FACTORED'
  and l.status in ('assigned','picked_up','delivered','closed') and l.cancelled_at is null
  and l.actual_delivery_date <= (now() at time zone 'America/Chicago')::date
  and (p_week is null or (l.actual_delivery_date>=p_week and l.actual_delivery_date<p_week+7))
  and nullif(btrim(l.load_number),'') is not null
  and btrim(l.load_number) !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
  and coalesce(l.broker_rules->>'testOnly','false')<>'true'
  and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
  and not rr_lease_private.phase1_load_eligible(l.id)
  and not rr_lease_private.product_return_open(l.id)
  and b.status='paid' and b.source='manual' and b.actor is not null
  and l.gross_cents>0 and b.amount_cents=l.gross_cents
  and nullif(btrim(b.invoice_number),'') is not null
  and b.paid_at between b.invoiced_at and now()
  and (b.paid_at at time zone 'America/Chicago')::date>=l.actual_delivery_date
  and exists(
    select from rr_lease_private.company_billing_events issued
    where issued.load_id=l.id and issued.carrier_user_id=o.carrier_user_id
      and issued.revision<b.revision and issued.status='invoiced'
      and issued.invoice_number=b.invoice_number and issued.amount_cents=b.amount_cents
      and issued.invoiced_at=b.invoiced_at
  )
  and rr_ai_private.myload_money(l)->>'payment'='manual_paid'
  -- Never use a second load or a conflicting factor reference as support.
  and not exists(
    select from public.rr_lease_loads x join public.rr_lease_operators ox on ox.id=x.operator_id
    left join rr_lease_private.current_company_billing bx on bx.load_id=x.id
    left join public.rr_lease_factoring fx on fx.load_id=x.id
    where ox.carrier_user_id=o.carrier_user_id and x.id<>l.id
      and (upper(btrim(x.load_number))=upper(btrim(l.load_number))
        or upper(btrim(bx.invoice_number))=upper(btrim(b.invoice_number))
        or upper(btrim(fx.invoice_no))=upper(btrim(b.invoice_number)))
  )
  and exists(select from public.rr_lease_documents d where d.load_id=l.id
    and d.kind='ratecon' and d.is_current and d.is_ready)
  and not exists(
    select from public.rr_lease_documents d join public.rr_lease_mail_events m
      on m.document_id=d.id and m.load_id=d.load_id
    where d.load_id=l.id and d.kind in ('ratecon','pod') and d.is_current and m.rejected_at is not null
  )
  and not exists(select from rr_lease_private.pickup_loading pl where pl.load_id=l.id
    and pl.closed_at is null and pl.opened_by=o.carrier_user_id
    and rr_lease_private.pickup_loading_available(l,pl.stop_key))
  and not exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=l.id
    and not exists(select from rr_lease_private.driver_stop_completions c
      where c.load_id=l.id and c.stop_key=g.stop_key and c.done_at<=now()))
  -- An old delivered single-stop load may have just its final POD. Stale
  -- assigned/picked-up statuses need current proof linked at every drop.
  and (select count(*)>0 and bool_and(exists(
         select from rr_lease_private.driver_stop_pods p join public.rr_lease_documents d
           on d.id=p.document_id and d.load_id=p.load_id
         where p.load_id=l.id and p.stop_key=s->>'key' and d.kind='pod' and d.is_current and d.is_ready
           and p.attached_at between greatest(l.workflow_route_changed_at,o.arrival_driver_changed_at,'-infinity'::timestamptz) and now()
       )) or (count(*)=1 and l.status in ('delivered','closed') and exists(
         select from public.rr_lease_documents d where d.load_id=l.id and d.id=l.final_pod_id
           and d.kind='pod' and d.is_current and d.is_ready))
       from rr_lease_private.route_stops(l) s where s->>'kind'='delivery')
$office$;
revoke all on function rr_lease_private.own_truck_office_paid(uuid,date) from public,anon,authenticated;

-- Keep both signatures, permissions, verified-load eligibility and all
-- existing expense/receipt queries intact. Fail closed on upstream changes.
do $patch$
declare
  weeks regprocedure:='public.rr_lease_own_pay_weeks(uuid)'::regprocedure;
  detail regprocedure:='public.rr_lease_owner_week_detail(uuid,date)'::regprocedure;
  w text:=pg_get_functiondef(weeks);
  d text:=pg_get_functiondef(detail);
begin
  if (select md5(prosrc) from pg_proc where oid=weeks)<>'da0c334bc32b97b565d1c071f02ea78b'
    or (select md5(prosrc) from pg_proc where oid=detail)<>'d05bbdc08dc896835b6791e48bddb9f0'
  then raise exception 'Review updated own PAY projections'; end if;

  w:=replace(w,$old$select e.purchased_on, null::bigint$old$,
    $new$select l.actual_delivery_date, l.gross_cents, null::bigint, true
      from rr_lease_private.own_truck_office_paid(p_operator_id,null) office
      join public.rr_lease_loads l on l.id=office.load_id and l.operator_id=p_operator_id
      union all
      select e.purchased_on, null::bigint$new$);
  d:=replace(d,$old$truck_gross bigint:=0;$old$,
    $new$truck_gross bigint:=0;
  office_completed jsonb:='[]'::jsonb;$new$);
  d:=replace(d,$old$into truck_gross,completed from verified l;$old$,
    $new$into truck_gross,completed from verified l;

  select truck_gross+coalesce(sum(l.gross_cents),0)::bigint,
    coalesce(jsonb_agg(jsonb_build_object(
      'id',l.id,'load_number',l.load_number,'broker_name',l.broker_name,
      'pickup_address',l.pickup_address,'delivery_address',l.delivery_address,
      'service_date',l.actual_delivery_date,'gross_cents',l.gross_cents,
      'load_type',l.load_type,'status',l.status,
      'invoice_number',office.invoice_number,'basis','office_paid'
    ) order by l.actual_delivery_date desc,l.id desc),'[]'::jsonb)
    into truck_gross,office_completed
  from rr_lease_private.own_truck_office_paid(p_operator_id,p_week) office
  join public.rr_lease_loads l on l.id=office.load_id and l.operator_id=p_operator_id;$new$);
  d:=replace(d,$old$-- Operational work only. An assigned or in-transit load can never be
  -- promoted to recognized revenue without the existing verification rules.$old$,
    $new$-- Keep unresolved work visible without repeating office-paid lines.$new$);
  d:=replace(d,$old$and not rr_lease_private.phase1_load_eligible(l.id))$old$,
    $new$and not rr_lease_private.phase1_load_eligible(l.id)
       and not exists(select from jsonb_array_elements(office_completed) x where x->>'id'=l.id::text))$new$);
  d:=replace(d,$old$'verified_loads',completed,$old$,
    $new$'verified_loads',completed,'office_loads',office_completed,$new$);
  if position('own_truck_office_paid' in w)=0 or position('own_truck_office_paid' in d)=0
    or position('jsonb_array_elements(office_completed)' in d)=0 or position('office_loads' in d)=0
  then raise exception 'Missing own PAY hook'; end if;
  execute w;
  execute d;
end $patch$;
