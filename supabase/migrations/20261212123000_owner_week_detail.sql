-- Read-only Narta own-truck week details. The same Monday–Sunday Chicago
-- period as owner-operator settlements, with NO owner-operator commission on
-- the carrier's own truck. Nothing here modifies load status, HOS or pay.
begin;
set local lock_timeout='4s';

create function public.rr_lease_owner_week_detail(p_operator_id uuid, p_week date)
returns jsonb language plpgsql stable security definer
set search_path='' set "TimeZone" to 'UTC'
as $$
declare
  truck_gross bigint:=0;
  truck_expenses bigint:=0;
  completed jsonb:='[]'::jsonb;
  costs jsonb:='[]'::jsonb;
  pending jsonb:='[]'::jsonb;
  receipts jsonb:='[]'::jsonb;
begin
  if auth.uid() is null or not exists(
    select 1 from public.rr_lease_operators o
    where o.id=p_operator_id and o.workspace_kind='carrier'
      and o.carrier_user_id=auth.uid() and o.company_archived_at is null
  ) then
    raise exception 'Only the owner can review own-truck accounting'
      using errcode='42501';
  end if;
  if p_week is null or not isfinite(p_week)
      or extract(isodow from p_week)<>1
      or p_week not between date '2000-01-03' and date '2099-12-31'
  then
    raise exception 'Select a Chicago Monday for truck accounting'
      using errcode='22023';
  end if;

  with period_loads as (
    select l.*,
      coalesce(l.actual_delivery_date,
        (l.cancelled_at at time zone 'America/Chicago')::date) as service_date
    from public.rr_lease_loads l
    where l.operator_id=p_operator_id
      and (l.actual_delivery_date is not null or l.cancelled_at is not null)
      and (l.load_type='TONU' or l.status in ('delivered','closed'))
  ), verified as (
    select * from period_loads l
    where l.service_date>=p_week and l.service_date<p_week+7
      and rr_lease_private.phase1_load_eligible(l.id)
      and l.gross_cents is not null
  )
  select coalesce(sum(l.gross_cents),0)::bigint,
    coalesce(jsonb_agg(jsonb_build_object(
      'id',l.id,'load_number',l.load_number,'broker_name',l.broker_name,
      'pickup_address',l.pickup_address,'delivery_address',l.delivery_address,
      'service_date',l.service_date,'gross_cents',l.gross_cents,
      'load_type',l.load_type,'status',l.status
    ) order by l.service_date desc,l.id desc),'[]'::jsonb)
    into truck_gross,completed from verified l;

  select coalesce(sum(e.amount_cents),0)::bigint,
    coalesce(jsonb_agg(jsonb_build_object(
      'id',e.id,'date',e.purchased_on,'kind',e.kind,
      'amount_cents',e.amount_cents,'description',e.description,
      'wallet_document_id',e.wallet_document_id,
      'reference',e.evidence_reference,
      'reverses_id',e.reverses_id
    ) order by e.purchased_on desc,e.id desc),'[]'::jsonb)
    into truck_expenses,costs
  from public.rr_lease_owner_expenses e
  where e.operator_id=p_operator_id
    and e.purchased_on>=p_week and e.purchased_on<p_week+7;

  -- Operational work only. An assigned or in-transit load can never be
  -- promoted to recognized revenue without the existing verification rules.
  select coalesce(jsonb_agg(jsonb_build_object(
    'id',l.id,'load_number',l.load_number,'broker_name',l.broker_name,
    'pickup_address',l.pickup_address,'delivery_address',l.delivery_address,
    'gross_cents',l.gross_cents,'status',l.status,
    'stage',case
      when l.actual_delivery_date is not null then 'needs_review'
      when l.status='picked_up' or exists(
        select 1 from rr_lease_private.route_stops(l) as st(stop)
        join rr_lease_private.driver_stop_completions c
          on c.load_id=l.id and c.stop_key=st.stop->>'key'
        where st.stop->>'kind'='pickup' and c.done_at is not null
      ) then 'in_transit'
      else 'assigned' end
  ) order by l.updated_at desc,l.id desc),'[]'::jsonb)
  into pending
  from public.rr_lease_loads l
  where l.operator_id=p_operator_id and l.load_type='FREIGHT'
    and l.cancelled_at is null
    and l.status in ('assigned','picked_up','delivered','closed')
    and (
      (l.actual_delivery_date>=p_week and l.actual_delivery_date<p_week+7
       and not rr_lease_private.phase1_load_eligible(l.id))
      or (l.actual_delivery_date is null and (
        (l.updated_at at time zone 'America/Chicago')::date>=p_week
          and (l.updated_at at time zone 'America/Chicago')::date<p_week+7
        or (p_week=date_trunc('week',current_timestamp at time zone 'America/Chicago')::date
            and l.status in ('assigned','picked_up'))
      ))
    )
    and btrim(l.load_number) !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)';

  select coalesce(jsonb_agg(jsonb_build_object(
    'id',d.id,'title',d.title,'issued_on',d.issued_on,
    'recorded',exists(
      select 1 from public.rr_lease_owner_expenses e
      where e.operator_id=p_operator_id and e.wallet_document_id=d.id
    )
  ) order by d.issued_on desc,d.id desc),'[]'::jsonb)
  into receipts
  from public.rr_lease_wallet_documents d
  where d.operator_id=p_operator_id
    and d.category='fuel_receipt'
    and d.is_current and d.is_ready
    and d.issued_on>=p_week and d.issued_on<p_week+7;

  return jsonb_build_object(
    'operator_id',p_operator_id,'week_start',p_week,'gross_cents',truck_gross,
    'expense_cents',truck_expenses,'margin_cents',truck_gross-truck_expenses,
    'verified_loads',completed,'expenses',costs,
    'pending_loads',pending,'fuel_receipts',receipts,
    'fee_bps',0,'source','carrier_own_truck',
    'recorded_costs_only',true
  );
end;
$$;
revoke all on function public.rr_lease_owner_week_detail(uuid,date)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_lease_owner_week_detail(uuid,date)
  to authenticated;
commit;