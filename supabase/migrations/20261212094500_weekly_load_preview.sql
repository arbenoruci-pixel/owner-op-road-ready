-- Read-only owner/driver weekly load visibility.
-- A newly assigned load appears as pending in the applicable week, while
-- freight reaches payable totals only through existing verified delivery
-- and ledger posting. Does not write or infer any HOS/logbook event.
begin;
set local lock_timeout='4s';

create function public.rr_lease_week_load_preview(p_operator_id uuid,p_week date)
returns jsonb
language sql
stable
security definer
set search_path=''
as $$
with allowed as (
  select o.id,o.carrier_user_id,o.driver_user_id
    from public.rr_lease_operators o
    where o.id=p_operator_id and o.workspace_kind='leased'
      and o.company_archived_at is null
      and auth.uid() is not null
      and auth.uid() in (o.carrier_user_id,o.driver_user_id)
      and p_week is not null and isfinite(p_week)
      and extract(isodow from p_week)=1
      and p_week between date '2000-01-03' and date '2099-12-31'
),
tracked as (
 select l.id,l.load_number,l.broker_name,l.status,l.gross_cents,l.share_bps,
        l.pickup_address,l.delivery_address,l.pickup_at,l.updated_at,
        l.actual_delivery_date,l.settlement_id,s.week_start as settled_week,
        proof.pickup_done,proof.final_done,proof.all_deliveries_done,
        sources.first_ratecon,
        coalesce(proof.pickup_done,sources.first_ratecon,l.pickup_at,l.updated_at) as assignment_time
   from allowed o
   join public.rr_lease_loads l on l.operator_id=o.id
   left join public.rr_lease_settlements s on s.id=l.settlement_id and s.operator_id=o.id
   left join lateral (
     select min(c.done_at) filter(where stop.stop->>'kind'='pickup') as pickup_done,
       max(c.done_at) filter(where stop.stop->>'kind'='delivery') as final_done,
       coalesce(bool_and(c.done_at is not null) filter(where stop.stop->>'kind'='delivery'),false) as all_deliveries_done
     from rr_lease_private.route_stops(l) stop
     left join rr_lease_private.driver_stop_completions c
       on c.load_id=l.id and c.stop_key=stop.stop->>'key'
   ) proof on true
   left join lateral (
     select min(d.created_at) as first_ratecon
     from public.rr_lease_documents d
     where d.load_id=l.id and d.kind='ratecon' and d.is_ready
   ) sources on true
   where l.load_type='FREIGHT' and l.billing_channel='FIRSTLINE_FACTORED'
     and l.status in ('assigned','picked_up','delivered','closed')
     and l.cancelled_at is null
     and btrim(l.load_number) !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
),
week_rows as (
  select t.*,
    case when t.status in ('delivered','closed') and
                t.actual_delivery_date>=p_week and t.actual_delivery_date<p_week+7
         then 'delivered'
         when t.all_deliveries_done and t.final_done is not null then 'needs_review'
         when t.pickup_done is not null or t.status='picked_up' then 'in_transit'
         else 'assigned'
    end as week_stage
  from tracked t
  where (t.actual_delivery_date>=p_week and t.actual_delivery_date<p_week+7)
     or t.settled_week=p_week
     or (t.actual_delivery_date is null and (
       (t.assignment_time at time zone 'America/Chicago')::date>=p_week
         and (t.assignment_time at time zone 'America/Chicago')::date<p_week+7
       or (t.updated_at at time zone 'America/Chicago')::date>=p_week
         and (t.updated_at at time zone 'America/Chicago')::date<p_week+7
       or (t.pickup_at at time zone 'America/Chicago')::date>=p_week
         and (t.pickup_at at time zone 'America/Chicago')::date<p_week+7
       or (t.final_done at time zone 'America/Chicago')::date>=p_week
         and (t.final_done at time zone 'America/Chicago')::date<p_week+7
     ))
)
select coalesce(jsonb_agg(jsonb_build_object(
  'id',id,'load_number',load_number,'broker_name',broker_name,
  'pickup_address',pickup_address,'delivery_address',delivery_address,
  'status',status,'week_stage',week_stage,'gross_cents',gross_cents,
  'share_bps',share_bps,'actual_delivery_date',actual_delivery_date,
  'settlement_id',settlement_id,
  'reference_time',coalesce(final_done,pickup_done,assignment_time),
  'is_payable',week_stage='delivered' and settled_week=p_week
) order by coalesce(final_done,pickup_done,assignment_time,updated_at) desc,id desc),'[]'::jsonb)
from week_rows;
$$;

revoke all on function public.rr_lease_week_load_preview(uuid,date) from public,anon,authenticated,service_role;
grant execute on function public.rr_lease_week_load_preview(uuid,date) to authenticated;
commit;
