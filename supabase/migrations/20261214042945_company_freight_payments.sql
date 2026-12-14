-- A payment the owner already made is separate from approval of fuel, PODs
-- and invoice evidence. Preserve the exact reviewed office week until those
-- entries reconcile. Only issued statements have a canonical ledger snapshot.
begin;
set local lock_timeout='4s';

create table public.rr_lease_freight_payments (
  operator_id uuid not null references public.rr_lease_operators(id),
  week_start date not null check(extract(isodow from week_start)=1),
  paid_at timestamptz not null,
  payment_amount_cents bigint not null check(payment_amount_cents>0),
  payment_reference text not null check(length(payment_reference) between 3 and 120),
  recorded_by uuid not null,
  recorded_at timestamptz not null default clock_timestamp(),
  reviewed_week jsonb not null,
  primary key(operator_id,week_start),
  check(isfinite(paid_at) and paid_at<=recorded_at)
);
alter table public.rr_lease_freight_payments enable row level security;
revoke all on public.rr_lease_freight_payments from public,anon,authenticated,service_role;
-- Same row visibility as settlements, without exposing the reference or evidence.
create policy freight_payment_read on public.rr_lease_freight_payments for select to authenticated
  using(exists(select from public.rr_lease_operators o where o.id=rr_lease_freight_payments.operator_id));
grant select(operator_id,week_start,paid_at,payment_amount_cents) on public.rr_lease_freight_payments to authenticated;

-- Keep all existing load/receipt selection and hashes in one place. Existing
-- save and share functions already reject weeks that are no longer drafts.
alter function public.rr_company_freight_week(uuid,date) set schema rr_lease_private;
revoke all on function rr_lease_private.rr_company_freight_week(uuid,date) from public,anon,authenticated,service_role;
create function public.rr_company_freight_week(p_operator_id uuid,p_week date)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
declare w jsonb; receipt public.rr_lease_freight_payments;
begin
  w:=rr_lease_private.rr_company_freight_week(p_operator_id,p_week);
  select * into receipt from public.rr_lease_freight_payments where operator_id=p_operator_id and week_start=p_week;
  if not found then return w; end if;
  -- Keep the paid week's amounts and documents stable if a later import changes the working draft.
  return receipt.reviewed_week||jsonb_build_object('status','paid','recorded_payment',jsonb_build_object(
    'operator_id',p_operator_id,'week_start',p_week,'status','paid','paid_at',receipt.paid_at,
    'payment_amount_cents',receipt.payment_amount_cents));
end $$;

-- Recompute the office total from the locked server sources, never a client
-- breakdown. Posted components replace the estimate, receipt costs enter once,
-- and fee-free reimbursements keep their full driver effect.
create function rr_lease_private.freight_payment_net(w jsonb)
returns bigint language plpgsql immutable set search_path='' as $$
declare
  week_ date:=(w->>'week_start')::date; net bigint:=0; trip jsonb; item jsonb;
  gross bigint; share integer; comp record; kind_ text; scheduled bigint; booked bigint;
begin
  if jsonb_array_length(w->'loads')=0 or exists(
    select from jsonb_array_elements(w->'ledger') e where e->>'status' not in ('POSTED','DRAFT')
      or e->>'settlement_id' is distinct from w->>'settlement_id'
      or (e->>'entry_type' in ('FREIGHT','FSC','DETENTION','LAYOVER','TONU','LUMPER_REIMBURSEMENT')
        and not exists(select from jsonb_array_elements(w->'loads') l where l->>'id'=e->>'load_id'))
  ) then raise exception 'Review the load list and held entries first.' using errcode='22023'; end if;
  for trip in select value from jsonb_array_elements(w->'loads') loop
    gross:=(trip->>'gross_cents')::bigint;
    share:=(trip->>'share_bps')::integer;
    if gross is null or gross<=0 or share is null or share not between 7000 and 10000
      or trip->>'delivery_date' is null or (trip->>'delivery_date')::date not between week_ and week_+6
      or trip->>'prior_week' is not null
      or (trip->>'settlement_id' is not null and trip->>'settlement_id' is distinct from w->>'settlement_id')
      or (trip->>'all_stops_done' is distinct from 'true'
          and not (trip->>'status' in ('delivered','closed') and trip->>'actual_delivery_date' is not null))
      then raise exception 'Check the delivery dates and driver allocation.' using errcode='22023'; end if;
    select count(*) n, count(distinct e->>'entry_type') types,
      sum((e->>'amount_cents')::bigint) total, sum((e->>'driver_effect_cents')::bigint) effect,
      bool_and((e->>'amount_cents')::bigint>=0 and case when e->>'entry_type'='LUMPER_REIMBURSEMENT'
        then (e->>'driver_effect_cents')::bigint=(e->>'amount_cents')::bigint
        else (e->>'fee_bps')::integer=10000-share and
          (e->>'driver_effect_cents')::bigint=round((e->>'amount_cents')::numeric*share/10000) end) valid
      into comp from jsonb_array_elements(w->'ledger') e where e->>'load_id'=trip->>'id'
       and e->>'entry_type' in ('FREIGHT','FSC','DETENTION','LAYOVER','TONU','LUMPER_REIMBURSEMENT');
    if comp.n>0 then
      if comp.n<>comp.types or comp.total is distinct from gross or comp.valid is distinct from true then
        raise exception 'Reconcile the load charges before recording payment.' using errcode='22023';
      end if;
      net:=net+comp.effect;
    else
      if trip->>'settlement_id' is not null or
         (trip->>'ledger_mode'='ITEMIZED' and (trip->>'pod_complete' is distinct from 'true'
          or coalesce(trip->>'billing_status','') not in ('invoiced','paid'))) then
        raise exception 'Verify missing freight charges.' using errcode='22023';
      end if;
      net:=net+round(gross::numeric*share/10000)::bigint;
    end if;
  end loop;

  if exists(select from jsonb_array_elements(w->'receipts') r
    where r->>'is_ready' is distinct from 'true' or r->>'is_current' is distinct from 'true'
       or (r->>'issued_on')::date is null
       or (case when r->>'deferred_to' is not null then (r->>'deferred_to')::date<>week_
            or (r->>'issued_on')::date not between week_-7 and week_-1
            else (r->>'issued_on')::date not between week_ and week_+6 end)
       or not exists(select from jsonb_array_elements(w->'ledger') e
         where e->>'source_wallet_document_id'=r->>'id' and e->>'entry_type' in ('FUEL','CREDIT','REVERSAL')))
    or exists(select from jsonb_array_elements(w->'ledger') e where e->>'entry_type'='FUEL'
      and (e->>'driver_effect_cents')::bigint<=0 and not exists(
        select from jsonb_array_elements(w->'receipts') r where r->>'id'=e->>'source_wallet_document_id'))
    or exists(select from jsonb_array_elements(w->'ledger') e where e->>'entry_type'='FUEL'
      and (e->>'driver_effect_cents')::bigint<=0 group by e->>'source_wallet_document_id' having count(*)>1)
    or exists(select from jsonb_array_elements(w->'reviews') r where r->>'outcome'='deferred'
      or (r->>'outcome'='none' and exists(select from jsonb_array_elements(w->'ledger') e
           where e->>'entry_type'=upper(r->>'kind') and (e->>'driver_effect_cents')::bigint<0)))
    then raise exception 'Check the receipts and cost reviews.' using errcode='22023'; end if;
  select net+coalesce(sum((e->>'driver_effect_cents')::bigint),0) into net
    from jsonb_array_elements(w->'ledger') e where e->>'entry_type' not in
      ('FREIGHT','FSC','DETENTION','LAYOVER','TONU','LUMPER_REIMBURSEMENT');
  foreach kind_ in array array['insurance','eld'] loop
    select case when r->>'paid_by'='operator' then 0 else (r->>'weekly_cents')::bigint end into scheduled
      from jsonb_array_elements(w->'schedules') r where r->>'kind'=kind_;
    select -(e->>'driver_effect_cents')::bigint into booked from jsonb_array_elements(w->'ledger') e
      where e->>'entry_type'=upper(kind_) and (e->>'driver_effect_cents')::bigint<=0 and e->>'reversal_of_id' is null;
    if booked is null then net:=net-coalesce(scheduled,0);
    elsif scheduled is not null and scheduled<>booked then
      raise exception 'Reconcile the weekly costs.' using errcode='22023';
    end if;
  end loop;
  for item in select value from jsonb_array_elements(w->'extras') loop
    if exists(select from jsonb_array_elements(w->'ledger') e
      where lower(btrim(e->>'source_reference'))=lower(btrim(item->>'reference'))) then
      raise exception 'Review duplicate deductions.' using errcode='22023';
    end if;
    net:=net+(case when item->>'kind'='credit' then 1 else -1 end)*(item->>'amount_cents')::bigint;
  end loop;
  return net;
end $$;
revoke all on function rr_lease_private.freight_payment_net(jsonb) from public,anon,authenticated,service_role;

create function public.rr_company_record_freight_payment(
  p_operator_id uuid,p_week date,p_revision integer,p_source_hash text,
  p_net_cents bigint,p_confirmed boolean)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare
  actor uuid:=auth.uid(); s public.rr_lease_settlements; w jsonb; net bigint;
  receipt public.rr_lease_freight_payments; today date:=(clock_timestamp() at time zone 'America/Chicago')::date;
  ref text; payment_time timestamptz;
begin
  if actor is null then raise exception 'Owner required.' using errcode='42501'; end if;
  perform rr_lease_private.step2c_lock_carrier(actor);
  perform 1 from public.rr_lease_operators where id=p_operator_id and carrier_user_id=actor
    and workspace_kind='leased' and company_archived_at is null for update;
  if not found then raise exception 'Owner required.' using errcode='42501'; end if;
  if p_confirmed is distinct from true or p_net_cents is null or p_net_cents<=0
    or p_week is null or not isfinite(p_week) or p_week>today then
    raise exception 'Confirm a positive payment for an existing week.' using errcode='22023';
  end if;
  select * into s from public.rr_lease_settlements where operator_id=p_operator_id and week_start=p_week for update;
  select * into receipt from public.rr_lease_freight_payments where operator_id=p_operator_id and week_start=p_week;
  if found then
    -- Exact retries are safe even after a lost response. Never overwrite details.
    if receipt.recorded_by is distinct from actor
       or receipt.payment_amount_cents is distinct from p_net_cents
       or receipt.reviewed_week->>'source_hash' is distinct from p_source_hash
       or (receipt.reviewed_week->>'revision')::int is distinct from p_revision then
      raise exception 'Payment already recorded.' using errcode='23505';
    end if;
  else
    w:=public.rr_company_freight_week(p_operator_id,p_week);
    if w->>'eligible' is distinct from 'true' then raise exception 'Freight week required.' using errcode='42501'; end if;
    if s.status='paid' then
      raise exception 'Payment already recorded.' using errcode='23505';
    end if;
    if p_source_hash is distinct from w->>'source_hash' or p_revision is distinct from (w->>'revision')::int then
      raise exception 'Refresh the updated week.' using errcode='40001';
    end if;
    -- A POD fallback can later receive a different service date. A source
    -- must never support two paid weeks, even when the first had no saved PDF.
    if exists(
      select from public.rr_lease_freight_payments prior
      cross join lateral jsonb_array_elements(w->'loads') trip
      where prior.operator_id=p_operator_id and prior.week_start<>p_week
        and prior.reviewed_week->'loads' @> jsonb_build_array(jsonb_build_object('id',trip->>'id'))
    ) then raise exception 'A load was already paid in another week.' using errcode='22023'; end if;
    if s.status='issued' then
      select net_cents into net from public.rr_lease_settlement_snapshots where settlement_id=s.id and operator_id=p_operator_id;
    elsif w->>'status'='draft' and p_week+7<=today and not exists(
      select from public.rr_lease_settlement_snapshots where settlement_id=s.id) then
      net:=rr_lease_private.freight_payment_net(w);
    else
      raise exception 'Choose a closed week or an issued statement.' using errcode='22023';
    end if;
    if net is distinct from p_net_cents then
      raise exception 'The payment must match the full statement amount.' using errcode='22023';
    end if;
    -- The owner attests to an existing payment. Only the time of the owner's
    -- confirmation is known. Do not fabricate a bank date or bank reference.
    payment_time:=clock_timestamp();
    ref:='Owner confirmed in MyLoad · week of '||p_week::text||' · no bank reference';
    insert into public.rr_lease_freight_payments(operator_id,week_start,paid_at,payment_amount_cents,
      payment_reference,recorded_by,reviewed_week)
    values(p_operator_id,p_week,payment_time,net,ref,actor,w) returning * into receipt;
    if s.status='issued' then
      update public.rr_lease_settlements set status='paid',paid_at=payment_time,payment_amount_cents=net,
        payment_reference=ref where id=s.id and status='issued';
      if not found then raise exception 'Refresh the updated week.' using errcode='40001'; end if;
    end if;
  end if;
  return jsonb_build_object('operator_id',receipt.operator_id,'week_start',receipt.week_start,'status','paid',
    'payment_amount_cents',receipt.payment_amount_cents,'paid_at',receipt.paid_at);
end $$;

-- A later accounting issuance still has to pass every existing evidence guard.
-- Reconcile only against an identical locked amount. Never issue from this trigger.
create function rr_lease_private.match_freight_payment()
returns trigger language plpgsql security definer set search_path='' as $$
declare receipt public.rr_lease_freight_payments;
begin
  select * into receipt from public.rr_lease_freight_payments
    where operator_id=new.operator_id and week_start=new.week_start;
  if not found then return new; end if;
  if new.status='issued' and old.status='draft' then
    if not exists(select from public.rr_lease_settlement_snapshots where settlement_id=new.id
      and operator_id=new.operator_id and net_cents=receipt.payment_amount_cents) then
      raise exception 'Reconcile the issued total with the recorded payment.' using errcode='22023';
    end if;
    update public.rr_lease_settlements set status='paid',paid_at=receipt.paid_at,
      payment_amount_cents=receipt.payment_amount_cents,payment_reference=receipt.payment_reference
      where id=new.id and status='issued';
  elsif new.status='paid' and row(new.paid_at,new.payment_amount_cents,new.payment_reference)
    is distinct from row(receipt.paid_at,receipt.payment_amount_cents,receipt.payment_reference) then
    raise exception 'Payment details must match the owner receipt.' using errcode='22023';
  end if;
  return new;
end $$;
revoke all on function rr_lease_private.match_freight_payment() from public,anon,authenticated,service_role;
create trigger rr_freight_payment_match after update of status on public.rr_lease_settlements
  for each row when (new.status in ('issued','paid') and new.status is distinct from old.status)
  execute function rr_lease_private.match_freight_payment();
revoke all on function public.rr_company_freight_week(uuid,date),
  public.rr_company_record_freight_payment(uuid,date,integer,text,bigint,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_company_freight_week(uuid,date),
  public.rr_company_record_freight_payment(uuid,date,integer,text,bigint,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
