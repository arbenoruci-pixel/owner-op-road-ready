-- Owner/driver week index. This indexes work when assigned; it does not
-- create, issue, pay, or change any settlement or logbook event.
begin;
set local lock_timeout='4s';

create function public.rr_lease_week_work_index(p_operator_id uuid)
returns jsonb
language sql
stable
security definer
set search_path=''
as $$
  with allowed as materialized (
    select o.id
      from public.rr_lease_operators o
     where o.id=p_operator_id
       and o.workspace_kind='leased'
       and o.company_archived_at is null
       and auth.uid() is not null
       and auth.uid() in (o.carrier_user_id,o.driver_user_id)
  ), work as (
    select l.id,
      coalesce(
        s.week_start,
        case when l.status in ('delivered','closed') and l.actual_delivery_date is not null
             then l.actual_delivery_date end,
        (coalesce(
          stop_events.first_pickup,
          case when stop_events.last_delivery is not null then stop_events.last_delivery end,
          ratecon.first_ratecon,
          l.pickup_at,
          l.updated_at
        ) at time zone 'America/Chicago')::date
      ) as date
      from allowed a
      join public.rr_lease_loads l on l.operator_id=a.id
      left join public.rr_lease_settlements s
        on s.id=l.settlement_id and s.operator_id=a.id
      left join lateral (
        select min(c.done_at) filter(where st.stop->>'kind'='pickup') first_pickup,
               max(c.done_at) filter(where st.stop->>'kind'='delivery') last_delivery
          from rr_lease_private.route_stops(l) as st(stop)
          join rr_lease_private.driver_stop_completions c
            on c.load_id=l.id and c.stop_key=st.stop->>'key'
      ) stop_events on true
      left join lateral (
        select min(d.created_at) as first_ratecon
          from public.rr_lease_documents d
         where d.load_id=l.id and d.kind='ratecon' and d.is_ready
      ) ratecon on true
     where l.load_type='FREIGHT'
       and l.billing_channel='FIRSTLINE_FACTORED'
       and l.cancelled_at is null
       and l.status in ('assigned','picked_up','delivered','closed')
       and btrim(l.load_number) !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
  ), fuel as (
    select d.id,coalesce(c.week_start,d.issued_on) as date
      from allowed a
      join public.rr_lease_wallet_documents d on d.operator_id=a.id
      left join rr_lease_private.freight_fuel_deferrals c
        on c.receipt_id=d.id and c.operator_id=d.operator_id
       and c.purchased_on=d.issued_on
     where d.category='fuel_receipt'
       and d.is_ready and d.is_current and d.issued_on is not null
  ), indexed as (
    select id,date from work where date is not null
    union all
    select id,date from fuel where date is not null
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'date',date)
    order by date desc,id desc),'[]'::jsonb)
  from (select id,date from indexed order by date desc,id desc limit 500) selected;
$$;
revoke all on function public.rr_lease_week_work_index(uuid)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_lease_week_work_index(uuid) to authenticated;
commit;
