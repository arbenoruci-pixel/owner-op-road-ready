-- Owner confirmation of the calendar date on an existing delivery proof.
-- This is independent of final POD approval, load completion and allocation.
begin;
set local lock_timeout='4s';

create table rr_lease_private.delivery_date_reviews (
  load_id uuid primary key references public.rr_lease_loads(id),
  operator_id uuid not null references public.rr_lease_operators(id),
  actor uuid not null,
  reviewed_at timestamptz not null default clock_timestamp(),
  load_version timestamptz not null,
  proof_id uuid not null references public.rr_lease_documents(id),
  actual_delivery_date date not null,
  stop_number integer not null,
  suggested_date date not null,
  source text not null check(source in ('stop','pod'))
);
alter table rr_lease_private.delivery_date_reviews enable row level security;
revoke all on rr_lease_private.delivery_date_reviews from public,anon,authenticated,service_role;

create function public.rr_company_delivery_date_review(
  p_operator_id uuid,p_load_id uuid,p_date date default null,p_version timestamptz default null,p_proof_id uuid default null
) returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor_id uuid:=auth.uid(); writing boolean:=p_date is not null;
  l public.rr_lease_loads; workspace text; billing jsonb; reason text;
  stop_ record; total integer:=0; final_number integer; missing integer;
  ids uuid[]:='{}'; completed timestamptz; first_pod timestamptz; previous_day date;
  suggested date; source_ text; locked date; paid date; recorded date; week_count integer;
begin
  if num_nonnulls(p_date,p_version,p_proof_id) not in (0,3) then
    raise exception 'Confirm the date and final delivery file together.' using errcode='22023';
  end if;
  -- Same owner lock as saving or recording payment for a freight week.
  if writing then perform rr_lease_private.step2c_lock_carrier(actor_id); end if;
  select o.workspace_kind into workspace from public.rr_lease_operators o
    where o.id=p_operator_id and o.carrier_user_id=actor_id and o.company_archived_at is null
      and o.workspace_kind in ('leased','carrier') for share;
  if not found then raise exception 'Carrier owner required.' using errcode='42501'; end if;
  if writing then
    select * into l from public.rr_lease_loads where id=p_load_id and operator_id=p_operator_id for update;
  else
    select * into l from public.rr_lease_loads where id=p_load_id and operator_id=p_operator_id;
  end if;
  if not found then raise exception 'Load unavailable.' using errcode='42501'; end if;
  if writing and l.actual_delivery_date is not null and l.actual_delivery_date=p_date and exists(
    select from rr_lease_private.delivery_date_reviews a where a.load_id=l.id and a.operator_id=l.operator_id
      and a.actor=actor_id and a.load_version=p_version and a.proof_id=p_proof_id and a.actual_delivery_date=p_date
  ) then
    writing:=false; -- Idempotent retry of a response lost after commit.
  end if;
  if writing then
    if l.updated_at is distinct from p_version or l.actual_delivery_date is not null then
      raise exception 'This load changed. Refresh before confirming.' using errcode='40001';
    end if;
    if not isfinite(p_date) or p_date not between date '2000-01-01' and (now() at time zone 'America/Chicago')::date then
      raise exception 'Choose a valid delivery date through today in Chicago.' using errcode='22023';
    end if;
    perform 1 from rr_lease_private.driver_stop_pods where load_id=l.id for share;
    perform 1 from rr_lease_private.driver_stop_completions where load_id=l.id for share;
    perform 1 from public.rr_lease_documents where load_id=l.id and kind='pod' for share;
    perform 1 from public.rr_lease_mail_events where load_id=l.id for share;
  end if;

  -- Delivery numbers, not the latest upload across the trip, determine the
  -- final stop. A late rescan never moves the original attachment date.
  for stop_ in
    select (s->>'number')::int n,c.done_at,p.attached,p.proofs
    from rr_lease_private.route_stops(l) s
    left join rr_lease_private.driver_stop_completions c on c.load_id=l.id and c.stop_key=s->>'key'
    cross join lateral (
      select min(x.attached_at) attached,array_agg(d.id order by x.attached_at,d.id) proofs
      from rr_lease_private.driver_stop_pods x
      join public.rr_lease_documents d on d.id=x.document_id and d.load_id=x.load_id
      where x.load_id=l.id and x.stop_key=s->>'key' and d.kind='pod' and d.is_current and d.is_ready
        and not exists(select from public.rr_lease_mail_events m where m.document_id=d.id and m.rejected_at is not null)
    ) p
    where s->>'kind'='delivery' order by n
  loop
    total:=total+1;
    previous_day:=greatest(previous_day,(completed at time zone 'America/Chicago')::date);
    final_number:=stop_.n; completed:=stop_.done_at; first_pod:=stop_.attached;
    ids:=coalesce(stop_.proofs,'{}');
    if first_pod is null then missing:=coalesce(missing,final_number); end if;
  end loop;
  suggested:=(coalesce(completed,first_pod) at time zone 'America/Chicago')::date;
  source_:=case when completed is not null then 'stop' when first_pod is not null then 'pod' end;
  billing:=public.rr_company_billing_status(array[l.id])->0;
  if l.status not in ('assigned','picked_up') or l.cancelled_at is not null
    or l.billing_channel is distinct from 'FIRSTLINE_FACTORED' or l.load_type is distinct from 'FREIGHT' then
    reason:='Only an active FirstLine freight load can use this review.';
  elsif l.settlement_id is not null or exists(select from public.rr_lease_ledger_entries e
    where e.load_id=l.id or (e.source_kind='LEGACY_LOAD' and e.source_id=l.id)) then
    reason:='This load already has a settlement or ledger entry. Review it in accounting.';
  elsif exists(select from public.rr_lease_factoring f where f.load_id=l.id)
    or exists(select from rr_lease_private.company_packet_attempts a where a.load_id=l.id and a.status in ('sending','review')) then
    reason:='Review the open factoring record before confirming this delivery.';
  elsif coalesce(billing->>'status','') not in ('invoiced','paid') then
    reason:='Confirm the invoice status before reviewing this date.';
  elsif l.pod_received_at is null or total=0 then
    reason:='A delivery stop and a recorded POD receipt are required.';
  elsif missing is not null then
    reason:=format('Check the missing or rejected POD for delivery %s of %s.',missing,total);
  end if;

  if workspace='leased' then
    -- An office payment may already cover a load whose formal ledger is still
    -- in draft. Honor that snapshot without editing its evidence or allocation.
    select count(distinct w.week_start),min(w.week_start),min(w.week_start) filter(where w.is_paid),
      min(w.delivery_date) filter(where w.is_paid)
    into week_count,locked,paid,recorded from (
      select p.week_start,true is_paid,(trip->>'delivery_date')::date delivery_date
      from public.rr_lease_freight_payments p cross join lateral jsonb_array_elements(p.reviewed_week->'loads') trip
      where p.operator_id=l.operator_id and trip->>'id'=l.id::text
      union all
      select d.week_start,false,null::date from rr_lease_private.freight_current_weeks d
      where d.operator_id=l.operator_id and d.snapshot->'loads' @> jsonb_build_array(jsonb_build_object('id',l.id))
    ) w;
    locked:=coalesce(locked,date_trunc('week',suggested::timestamp)::date);
    if writing then
      perform 1 from public.rr_lease_settlements where operator_id=l.operator_id and week_start=locked for share;
    end if;
    if week_count>1 then
      reason:=coalesce(reason,'This load appears in multiple settlement weeks. Review it in accounting.');
    elsif paid is null and (exists(select from public.rr_lease_freight_payments p where p.operator_id=l.operator_id and p.week_start=locked)
      or exists(select from public.rr_lease_settlements st where st.operator_id=l.operator_id and st.week_start=locked and st.status in ('issued','paid'))) then
      reason:=coalesce(reason,'That settlement week is already locked. Review this load in accounting.');
    end if;
  end if;
  if writing then
    if reason is not null then raise exception '%',reason using errcode='22023'; end if;
    if not (p_proof_id=any(ids)) then
      raise exception 'Select a current POD for the final delivery.' using errcode='40001';
    end if;
    if p_date<previous_day then
      raise exception 'The final delivery cannot precede an earlier completed delivery.' using errcode='22023';
    end if;
    if locked is not null and p_date not between locked and locked+6 then
      raise exception 'Keep this load in the week of %. A different week requires accounting review.',locked using errcode='22023';
    end if;
    insert into rr_lease_private.delivery_date_reviews(load_id,operator_id,actor,load_version,proof_id,
      actual_delivery_date,stop_number,suggested_date,source)
      values(l.id,l.operator_id,actor_id,l.updated_at,p_proof_id,p_date,final_number,suggested,source_);
    -- Existing load guard stamps updated_at. Do not touch status or final_pod_id.
    update public.rr_lease_loads set actual_delivery_date=p_date where id=l.id returning * into l;
  end if;
  return jsonb_build_object('operator_id',l.operator_id,'load_id',l.id,'version',l.updated_at,
    'actual_delivery_date',l.actual_delivery_date,'suggested_date',suggested,'source',source_,
    'final_pod_ids',ids,'stop_number',final_number,'stop_count',total,'locked_week',locked,
    'paid_week',paid,'recorded_date',recorded,'blocked_reason',reason);
end $$;
revoke all on function public.rr_company_delivery_date_review(uuid,uuid,date,timestamptz,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_delivery_date_review(uuid,uuid,date,timestamptz,uuid) to authenticated;
notify pgrst,'reload schema';
commit;
