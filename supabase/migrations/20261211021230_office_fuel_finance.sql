-- Only corroborated, carrier-paid methods are eligible for automatic bookkeeping.
-- Each assignment is private, dated and tied to original evidence for that operator.
begin;
set local lock_timeout='4s';

create table rr_lease_private.office_fuel_payers (
  carrier_user_id uuid not null references auth.users(id),
  operator_id uuid not null references public.rr_lease_operators(id),
  brand text not null check (brand in ('MASTERCARD','VISA','AMEX','DISCOVER')),
  last4 text not null check (last4~'^[0-9]{4}$'),
  valid_from date not null check (isfinite(valid_from)),
  valid_until date check (valid_until >= valid_from and isfinite(valid_until)),
  evidence_document_id uuid not null,
  foreign key(operator_id,evidence_document_id) references public.rr_lease_wallet_documents(operator_id,id),
  primary key (carrier_user_id,operator_id,brand,last4,valid_from)
);
alter table rr_lease_private.office_fuel_payers enable row level security;
revoke all on rr_lease_private.office_fuel_payers from public,anon,authenticated,service_role;

create function rr_lease_private.office_fuel_finance(p_carrier uuid,p_operator uuid,p_document uuid,p_receipt jsonb)
returns text language plpgsql security invoker set search_path='' as $$
declare
  ref text := lower(btrim(p_receipt->>'reference'));
  purchased date;
  cents bigint;
  wallet public.rr_lease_wallet_documents;
  op public.rr_lease_operators;
  reserved rr_lease_private.shared_fuel_references;
  settlement public.rr_lease_settlements;
  assigned_week date;
  new_entry uuid;
  receipt_brand text := upper(p_receipt#>>'{paymentMethod,brand}');
  receipt_last4 text := p_receipt#>>'{paymentMethod,last4}';
begin
  if p_carrier is null or rr_lease_private.office_fuel_carrier() is distinct from p_carrier
    or coalesce(ref,'')!~'^mudflap:t[0-9]{1,32}$'
    or coalesce(p_receipt->>'issuedOn','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or coalesce(p_receipt->>'amountCents','')!~'^[1-9][0-9]{0,11}$' then return 'review'; end if;
  purchased := (p_receipt->>'issuedOn')::date;
  cents := (p_receipt->>'amountCents')::bigint;
  if cents>100000000000 or purchased>(clock_timestamp() at time zone 'Pacific/Kiritimati')::date then return 'review'; end if;

  select * into op from public.rr_lease_operators where id=p_operator and carrier_user_id=p_carrier
    and company_archived_at is null for update;
  if not found then return 'conflict'; end if;
  select * into wallet from public.rr_lease_wallet_documents where id=p_document and operator_id=p_operator
    and category='fuel_receipt' and is_ready and is_current and issued_on=purchased and slot_key=ref;
  if not found then return 'conflict'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_carrier::text||':'||ref,0));
  select * into reserved from rr_lease_private.shared_fuel_references
    where carrier_user_id=p_carrier and reference=ref;
  if op.workspace_kind='leased' then
    select week_start into assigned_week from rr_lease_private.freight_fuel_deferrals
      where receipt_id=p_document and operator_id=p_operator and purchased_on=purchased;
    assigned_week := coalesce(assigned_week,date_trunc('week',purchased::timestamp)::date);
    select * into settlement from public.rr_lease_settlements
      where operator_id=p_operator and week_start=assigned_week for update;
  end if;
  -- Legacy rows can already have an owner-approved payer. Recognize a matching
  -- charge without touching historical weeks, including explicitly deferred ones.
  if reserved.entry_id is not null then
    if op.workspace_kind='carrier' and reserved.ledger='rr_lease_owner_expenses' and exists (
      select from public.rr_lease_owner_expenses e where e.id=reserved.entry_id and e.operator_id=p_operator
        and e.wallet_document_id=p_document and e.kind='fuel' and e.amount_cents=cents and e.purchased_on=purchased
        and e.reverses_id is null and lower(btrim(e.evidence_reference))=ref
    ) then return 'existing'; end if;
    if op.workspace_kind='leased' and reserved.ledger='rr_lease_adjustments' and exists (
      select from public.rr_lease_adjustments a where a.id=reserved.entry_id and a.operator_id=p_operator
        and a.settlement_id=settlement.id and a.wallet_document_id=p_document and a.kind='fuel'
        and lower(btrim(a.evidence_reference))=ref and a.intake_status in ('DRAFT','POSTED')
        and a.paid_by='carrier' and a.amount_cents=-cents
    ) then return 'existing'; end if;
    return 'conflict';
  end if;
  if exists(select from public.rr_lease_owner_expenses e where e.wallet_document_id=p_document)
    or exists(select from public.rr_lease_adjustments a where a.wallet_document_id=p_document)
    then return 'conflict'; end if;
  if (select count(*) from rr_lease_private.office_fuel_payers m
        join public.rr_lease_wallet_documents d on d.id=m.evidence_document_id and d.operator_id=m.operator_id
       where m.carrier_user_id=p_carrier and m.operator_id=p_operator and m.brand=receipt_brand and m.last4=receipt_last4
         and purchased>=m.valid_from and (m.valid_until is null or purchased<=m.valid_until)
         and d.category='fuel_receipt' and d.is_current and d.is_ready
     ) <> 1 then return 'review'; end if;

  if op.workspace_kind='carrier' then
    new_entry := public.rr_lease_record_owner_expense(p_operator,purchased,'fuel',cents,wallet.title,ref,p_document);
  elsif op.workspace_kind='leased' then
    if settlement.id is null or settlement.status<>'draft' or exists (
        select from rr_lease_private.freight_week_deliveries where operator_id=p_operator and week_start=assigned_week
      ) then return 'review'; end if;
    insert into public.rr_lease_adjustments
      (operator_id,settlement_id,kind,paid_by,amount_cents,description,evidence_reference,wallet_document_id,intake_status)
    values(p_operator,settlement.id,'fuel','carrier',-cents,wallet.title,ref,p_document,'DRAFT')
    returning id into new_entry;
  else return 'review';
  end if;

  if not exists(select from rr_lease_private.shared_fuel_references where carrier_user_id=p_carrier
    and reference=ref and entry_id=new_entry and ledger=case when op.workspace_kind='carrier'
      then 'rr_lease_owner_expenses' else 'rr_lease_adjustments' end) then
    raise exception 'Fuel ledger reference readback failed';
  end if;
  return 'booked';
exception
  when unique_violation then return 'conflict';
  when raise_exception or check_violation or foreign_key_violation or datetime_field_overflow
    or invalid_datetime_format then return 'review';
end $$;

revoke all on function rr_lease_private.office_fuel_finance(uuid,uuid,uuid,jsonb)
  from public,anon,authenticated,service_role;
commit;
