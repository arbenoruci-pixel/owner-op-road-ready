begin;

-- Give the assigned driver and carrier the amount and payer for this week.
-- Contract evidence and schedules for other operators stay private.
create function public.rr_lease_driver_weekly_cost_rates(p_operator_id uuid, p_week date)
returns table(kind text, weekly_cents bigint, paid_by text)
language sql stable security definer set search_path = '' as $$
  select s.kind, s.weekly_cents, s.paid_by
  from rr_lease_private.weekly_cost_schedules s
  join public.rr_lease_operators o on o.id = s.operator_id
  where s.operator_id = p_operator_id and o.workspace_kind = 'leased'
    and (select auth.uid()) in (o.carrier_user_id, o.driver_user_id)
    and extract(isodow from p_week) = 1
    and s.first_week <= p_week and (s.last_week is null or s.last_week >= p_week)
  order by s.kind;
$$;

revoke all on function public.rr_lease_driver_weekly_cost_rates(uuid,date) from public, anon, authenticated, service_role;
grant execute on function public.rr_lease_driver_weekly_cost_rates(uuid,date) to authenticated;

notify pgrst, 'reload schema';
commit;
