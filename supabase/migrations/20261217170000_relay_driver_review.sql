-- Relay settlement review is independent of money movement and payout status.
create table rr_lease_private.relay_review_enrollment (
  operator_id uuid primary key references public.rr_lease_operators(id),
  driver_id uuid not null,
  first_period date not null
);
create table rr_lease_private.relay_driver_confirmations (
  draft_id uuid primary key references public.rr_lease_wallet_documents(id),
  report_id uuid not null references public.rr_lease_wallet_documents(id),
  operator_id uuid not null references public.rr_lease_operators(id),
  driver_id uuid not null,
  net_cents bigint not null,
  confirmed_at timestamptz not null default clock_timestamp()
);
alter table rr_lease_private.relay_review_enrollment enable row level security;
alter table rr_lease_private.relay_driver_confirmations enable row level security;
revoke all on rr_lease_private.relay_review_enrollment, rr_lease_private.relay_driver_confirmations from public,anon,authenticated;

-- Only the assigned driver may acknowledge the exact current document and amount.
create function public.rr_relay_driver_review(p_operator_id uuid, p_draft_id uuid default null, p_net_cents bigint default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  driver uuid;
  first_day date;
  item record;
  accepted timestamptz;
  result jsonb := '[]';
begin
  if actor is null or (p_draft_id is null) <> (p_net_cents is null) then
    raise exception 'Invalid review request' using errcode='42501';
  end if;
  select o.driver_user_id,e.first_period into driver,first_day
    from public.rr_lease_operators o join rr_lease_private.relay_review_enrollment e
    on e.operator_id=o.id and e.driver_id=o.driver_user_id
    where o.id=p_operator_id and o.company_archived_at is null and o.workspace_kind='leased'
      and actor in (o.driver_user_id,o.carrier_user_id) and o.driver_user_id<>o.carrier_user_id
    for share of o,e;
  if p_draft_id is not null and actor is distinct from driver then
    raise exception 'Only the assigned driver can confirm' using errcode='42501';
  end if;
  if driver is null then return result; end if;
  for item in
    select w.report_id,d.id as draft_id,
      case when rev.draft_id is not null then rev.net_cents
           when d.id=w.draft_id and d.revision=1 then (w.quote->>'netCents')::bigint end as net
    from rr_lease_private.relay_weeks w
    join public.rr_lease_wallet_documents r on r.id=w.report_id and r.operator_id=w.operator_id
      and r.slot_key='relay.statement.'||lower(w.invoice_id) and r.is_current and r.is_ready
    join public.rr_lease_wallet_documents d on d.operator_id=w.operator_id and d.is_current and d.is_ready
      and d.slot_key='settlement.'||(w.period_start+6)||'.'||lower(w.invoice_id) and d.title like 'Draft | %'
    left join rr_lease_private.relay_draft_cost_revisions rev
      on rev.operator_id=w.operator_id and rev.report_id=w.report_id and rev.draft_id=d.id
    where w.operator_id=p_operator_id and w.period_start>=first_day
      and (p_draft_id is null or p_draft_id=d.id)
    order by w.period_start desc for share of d,r,w
  loop
    if item.net is null then continue; end if;
    if p_draft_id is not null then
      if item.net is distinct from p_net_cents then raise exception 'Refresh the settlement'; end if;
      insert into rr_lease_private.relay_driver_confirmations(draft_id,report_id,operator_id,driver_id,net_cents)
      values (item.draft_id,item.report_id,p_operator_id,actor,item.net)
      on conflict (draft_id) do nothing;
    end if;
    select c.confirmed_at into accepted from rr_lease_private.relay_driver_confirmations c
      where c.draft_id=item.draft_id and c.report_id=item.report_id and c.operator_id=p_operator_id
        and c.driver_id=driver and c.net_cents=item.net;
    if p_draft_id is not null and accepted is null then raise exception 'Refresh the settlement'; end if;
    result := result || jsonb_build_array(jsonb_build_object('draftId',item.draft_id,'reportId',item.report_id,
      'netCents',item.net,'confirmedAt',accepted,'isDriver',actor=driver));
  end loop;
  if p_draft_id is not null and jsonb_array_length(result)<>1 then raise exception 'Refresh the settlement'; end if;
  return result;
end $$;
revoke all on function public.rr_relay_driver_review(uuid,uuid,bigint) from public,anon;
grant execute on function public.rr_relay_driver_review(uuid,uuid,bigint) to authenticated;
notify pgrst, 'reload schema';
