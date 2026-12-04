-- Owner truck earnings by the same Monday weeks as rr_lease_step3_company_summary.
-- A week with only delivery/receipt activity is visible without claiming a payout.
begin;
create function public.rr_lease_own_pay_weeks(p_operator_id uuid)
returns table (week_start date, gross_cents numeric, expense_cents numeric, margin_cents numeric,
               has_recorded_amounts boolean)
language plpgsql stable security definer set search_path='' as $$
begin
  if not exists (
    select from public.rr_lease_operators o
    where o.id=p_operator_id and o.workspace_kind='carrier' and o.carrier_user_id=auth.uid()
  ) then
    raise insufficient_privilege using message='Own truck workspace required';
  end if;

  return query
    with movements(day, gross, expense, activity) as (
      select coalesce(l.actual_delivery_date,(l.cancelled_at at time zone 'America/Chicago')::date),
             case when rr_lease_private.phase1_load_eligible(l.id) then l.gross_cents end, null::bigint,
             l.load_type='FREIGHT' and l.actual_delivery_date is not null and l.status in ('delivered','closed')
      from public.rr_lease_loads l
      where l.operator_id=p_operator_id and (l.actual_delivery_date is not null or l.cancelled_at is not null)
        and (l.load_type='TONU' or l.status in ('delivered','closed'))
      union all
      select e.purchased_on, null::bigint, e.amount_cents, true from public.rr_lease_owner_expenses e
      where e.operator_id=p_operator_id
      union all
      select d.issued_on, null::bigint, null::bigint, true from public.rr_lease_wallet_documents d
      where d.operator_id=p_operator_id and d.category='fuel_receipt'
        and d.is_ready and d.is_current and d.issued_on is not null
    ), weeks as (
      select date_trunc('week',m.day::timestamp)::date as monday,
             coalesce(sum(m.gross),0) as gross, coalesce(sum(m.expense),0) as expense,
             count(m.gross)+count(m.expense)>0 as recorded
      from movements m where m.activity or m.gross is not null group by 1
    )
    select w.monday, w.gross, w.expense, w.gross-w.expense, w.recorded from weeks w order by w.monday desc;
end $$;
revoke all on function public.rr_lease_own_pay_weeks(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_lease_own_pay_weeks(uuid) to authenticated;
commit;
