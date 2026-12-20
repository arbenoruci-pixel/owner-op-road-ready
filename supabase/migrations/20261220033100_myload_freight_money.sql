-- Only called with an owner-scoped row by the office RPC. Never make this an API.
create or replace function rr_ai_private.myload_money(l public.rr_lease_loads)
returns jsonb language sql stable security invoker set search_path = ''
as $money$
with scoped as (
  select x.id, x.operator_id, x.settlement_id, x.gross_cents, x.operator_share_cents,
         x.share_bps, o.carrier_user_id as owner_id, o.workspace_kind = 'leased' as leased,
         x.billing_channel, b.status as bill, b.paid_at, b.revision, b.source,
         b.received_at, b.receipt_reference,
         f.status as factor, f.funded_at, f.funding_reference,
         coalesce(f.invoice_no,b.invoice_number) as invoice,
         coalesce(f.amount_cents,b.amount_cents) as face,
         coalesce(case when f.status in ('sent','funded') and nullif(btrim(f.sent_reference),'') is not null
                       then f.sent_at end,b.invoiced_at) as issued,
         f.load_id is not null and b.status in ('paid','invoiced')
           and (f.invoice_no is distinct from b.invoice_number or f.amount_cents is distinct from b.amount_cents) as conflict
    from public.rr_lease_loads x
    join public.rr_lease_operators o on o.id=x.operator_id and o.company_archived_at is null
    left join rr_lease_private.current_company_billing b on b.load_id=x.id and b.carrier_user_id=o.carrier_user_id
    left join public.rr_lease_factoring f on f.load_id=x.id
   where x.id=($1).id and x.operator_id=($1).operator_id
), evidence as (
  select s.*,
         case when s.issued is not null then s.face end as invoiced,
         case when s.factor='funded' and s.funded_at between s.issued and now()
                   and nullif(btrim(s.funding_reference),'') is not null then s.face end as direct_funding,
         a.funding, a.fees, a.adjustments, a.pending, a.problem, a.has_fees,
         coalesce(r.outcome,case when s.received_at between s.issued and now()
                   and nullif(btrim(s.receipt_reference),'') is not null then 'COMPANY_PACKET_RECEIVED' end) as delivery,
         st.status as week_status, st.week_start, st.payment_amount_cents as week_paid,
         pr.receipts, pr.paid_week, pr.receipt_amount, pr.frozen_terms,
         coalesce(cp.paid_expenses,0) as packet_costs, coalesce(lu.paid,0) as lumper,
         le.driver_share, le.freight, le.unresolved, le.other
    from scoped s
    left join lateral (
      select sum(e.amount_cents) filter(where e.event_type='FUNDING' and e.review_status='VERIFIED'
                                        and e.amount_cents>0) as funding,
             sum(abs(e.amount_cents)) filter(where e.event_type='FEE' and e.review_status='VERIFIED') as fees,
             bool_or(e.event_type='FEE' and e.review_status='VERIFIED') as has_fees,
             sum(case e.event_type when 'CREDIT' then abs(e.amount_cents) else -abs(e.amount_cents) end)
               filter(where e.event_type in ('CREDIT','DEBIT') and e.review_status='VERIFIED') as adjustments,
             bool_or(e.review_status='PENDING_PROOF' and e.event_type='FUNDING' and e.amount_cents>0) as pending,
             bool_or((e.event_type='REJECTION' or (e.event_type='FUNDING' and e.amount_cents<=0))
               or (e.event_type='REVERSAL' and (e.reverses_id is null or exists (
                    select 1 from public.rr_lease_factoring_events original
                     where original.id=e.reverses_id and original.carrier_user_id=s.owner_id
                       and original.load_id=s.id and original.operator_id=s.operator_id
                       and original.event_type='FUNDING')))
               or (e.review_status='PENDING_PROOF' and e.event_type in ('REVERSAL','DEBIT','CREDIT','FEE'))) as problem
        from public.rr_lease_factoring_events e
       where e.load_id=s.id and e.operator_id=s.operator_id and e.carrier_user_id=s.owner_id
         and upper(btrim(e.invoice_reference))=upper(btrim(s.invoice))
         and e.event_at between s.issued and now() and e.review_status<>'CANCELLED_BY_FACTOR'
         and not exists (select 1 from public.rr_lease_factoring_events rev
                          where rev.reverses_id=e.id and rev.carrier_user_id=s.owner_id
                            and rev.review_status='VERIFIED' and rev.event_type='REVERSAL' and rev.event_at<=now())
    ) a on true
    left join lateral (
      select evt.event_type as outcome from public.rr_lease_audit_events evt
       where evt.operator_id=s.operator_id and evt.entity_id=s.id and evt.entity_type='load'
         and evt.event_type in ('COMPANY_PACKET_RECEIVED','COMPANY_PACKET_BOUNCED','COMPANY_PACKET_DELIVERY_DISPUTED')
         and evt.after_data->>'invoice'=s.invoice and evt.after_data->>'billingRevision'=s.revision::text
         and evt.created_at between s.issued and now()
       order by evt.created_at desc,evt.id desc limit 1
    ) r on true
    left join public.rr_lease_settlements st on st.id=s.settlement_id and st.operator_id=s.operator_id
    -- Older paid weeks are immutable receipts, even if base settlement_id was left blank.
    left join lateral (
      select count(*) as receipts, min(p.week_start) as paid_week, min(p.payment_amount_cents) as receipt_amount,
             bool_and(t->>'gross_cents'=s.gross_cents::text and t->>'share_bps'=s.share_bps::text) as frozen_terms
        from public.rr_lease_freight_payments p
        cross join lateral jsonb_array_elements(p.reviewed_week->'loads') t
       where p.operator_id=s.operator_id and t->>'id'=s.id::text and p.paid_at<=now()
    ) pr on s.leased
    -- Only the matching accepted packet, excluding broker-paid documents. Never add
    -- the same lumper twice through the packet and stop-report paths.
    left join lateral (
      select sum((t->>'cents')::bigint) as paid_expenses
        from (select p.receipts from rr_lease_private.company_packet_attempts p
               where p.load_id=s.id and p.owner_id=s.owner_id and p.status='accepted'
                 and p.invoice_number=s.invoice and p.total_cents=s.face and p.gross_cents=s.gross_cents
               order by p.finished_at desc nulls last,p.claim_id desc limit 1) packet
        cross join lateral jsonb_array_elements(packet.receipts) t
       where t->>'payer'='carrier' and t->>'cents' ~ '^[0-9]{1,12}$'
    ) cp on true
    left join lateral (
      select sum(z.amount_cents) as paid from rr_lease_private.delivery_lumper_reports z
       where z.load_id=s.id and z.payer='carrier'
    ) lu on true
    left join lateral (
      select sum(k.driver_effect_cents) filter(where k.status='POSTED' and k.entry_type in
                ('FREIGHT','FSC','DETENTION','LAYOVER','TONU')) as driver_share,
             sum(k.amount_cents) filter(where k.status='POSTED' and k.entry_type in
                ('FREIGHT','FSC','DETENTION','LAYOVER','TONU')) as freight,
             bool_or(k.status in ('HELD','DRAFT') or k.settlement_id is distinct from s.settlement_id) as unresolved,
             bool_or(k.entry_type not in ('FREIGHT','FSC','DETENTION','LAYOVER','TONU')) as other
        from public.rr_lease_ledger_entries k
       where k.operator_id=s.operator_id and k.load_id=s.id and k.status<>'VOID'
    ) le on true
), calculated as (
  select e.*, coalesce(funding,direct_funding) as funded,
         greatest(packet_costs,lumper) as expenses,
         case when not leased then 0
              when receipts=1 and frozen_terms and driver_share is null then operator_share_cents
              when freight=gross_cents then driver_share end as share,
         case when not leased then 'na'
              when receipts>1 or (receipts=1 and (frozen_terms is not true or
                   (week_start is not null and week_start<>paid_week) or
                   (week_status='paid' and week_paid<>receipt_amount))) or unresolved
                   or (settlement_id is not null and week_status is null) then 'review'
              when receipts=1 or week_status='paid' then 'paid'
              when week_status in ('draft','issued') then 'draft' else 'unsettled' end as driver
    from evidence e
), classified as (
  select c.*,
         case when conflict or problem or factor='uncertain' or (factor='funded' and direct_funding is null)
                   or (packet_costs>0 and packet_costs<lumper)
                   or (funded is not null and (funded<>invoiced or pending))
                   or (paid_at is not null and paid_at>now()) then 'review'
              when (pending and bill='paid') or (issued is not null and (invoiced is null or invoiced<=0 or issued>now())) then 'review'
              when funded=invoiced and funded>0 then 'paid'
              when bill='paid' and paid_at is not null then 'manual_paid'
              when delivery in ('COMPANY_PACKET_BOUNCED','COMPANY_PACKET_DELIVERY_DISPUTED') then 'review'
              when pending or factor='sending' then 'processing'
              when issued is null then 'none'
              when invoiced is null then 'review'
              when delivery='COMPANY_PACKET_RECEIVED' then 'received' else 'submitted' end as payment,
         expenses + coalesce(fees,0) + coalesce(share,0) as costs
    from calculated c
), totals as (
  select h.*,
         -- Recorded contribution only. No guess at diesel, weekly overhead or fees.
         case when payment not in ('none','review') and invoiced>0 and gross_cents>0
               and share is not null and driver<>'review' and other is not true
               and invoiced in (gross_cents,gross_cents+expenses)
              then invoiced-costs+coalesce(adjustments,0) end as margin
    from classified h
)
select jsonb_build_object(
  'payment',payment,'source',case when funded is not null then 'funding' when bill='paid' then 'manual'
                                  when factor is not null then 'factoring' else coalesce(source,'none') end,
  'invoiceNumber',invoice,'invoiceCents',invoiced,'fundedCents',funded,'differenceCents',invoiced-funded,
  'feeCents',fees,'adjustmentCents',adjustments,'lumperCents',lumper,'receiptCostCents',expenses,
  'driverPay',driver,'driverWeek',coalesce(paid_week,week_start),'driverShareCents',share,
  -- Owner expenses are weekly, not load-specific. A per-load view cannot certify complete costs.
  'costCents',costs,'missingCosts',true,'costsPending',coalesce(unresolved or other,false) or share is null
      or (billing_channel='FIRSTLINE_FACTORED' and has_fees is not true) or not leased,
  'profitCents',case when leased or expenses>0 then margin end,'marginCents',margin,'profitBasis',case when margin is not null and (leased or expenses>0) then 'recorded_margin' end
) from totals
$money$;
revoke all on function rr_ai_private.myload_money(public.rr_lease_loads) from public,anon,authenticated;

-- Owner allocations complete a per-trip cost breakdown. Never post a second
-- weekly expense, factoring event, driver deduction or payment.
create table rr_ai_private.myload_allocations (
 load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
 owner_id uuid not null, operator_id uuid not null,
 revision integer not null check(revision>0),
 basis text not null, fuel_cents bigint not null, toll_cents bigint not null,
 extra_cents bigint not null, fee_cents bigint not null, recorded_at timestamptz not null default now(),
 primary key(load_id,owner_id,revision),
 check (least(fuel_cents,toll_cents,extra_cents,fee_cents)>=0 and greatest(fuel_cents,toll_cents,extra_cents,fee_cents)<=100000000)
);
alter table rr_ai_private.myload_allocations enable row level security;
revoke all on rr_ai_private.myload_allocations from public,anon,authenticated;

create or replace function rr_ai_private.myload_finance(l public.rr_lease_loads)
returns jsonb language sql stable security invoker set search_path='' as $finance$
 with input as materialized (
   select rr_ai_private.myload_money($1) m,o.carrier_user_id owner_id
   from public.rr_lease_operators o where o.id=($1).operator_id and o.company_archived_at is null
 ), snapshot as (
   select m,md5(jsonb_build_array(($1).id,($1).operator_id,($1).load_number,($1).gross_cents,
     m->'invoiceNumber',m->'invoiceCents',m->'driverShareCents',m->'feeCents',m->'adjustmentCents',
     m->'receiptCostCents',m->'marginCents')::text) signature,owner_id from input
 ), calc as (
   select s.*,a.*,coalesce(a.basis=signature and m->>'marginCents' is not null and a.operator_id=($1).operator_id,false) ok,
     a.fuel_cents+a.toll_cents+a.extra_cents+a.fee_cents added
   from snapshot s left join lateral (
     select v.* from rr_ai_private.myload_allocations v where v.load_id=($1).id and v.owner_id=s.owner_id
     order by v.revision desc limit 1
   ) a on true
 )
 select m || jsonb_build_object('basis',signature,'version',coalesce(revision,0),'costsStale',revision is not null and not ok)
   || case when ok then jsonb_build_object(
      'allocation',jsonb_build_object('fuel',fuel_cents,'tolls',toll_cents,'other',extra_cents,'fee',fee_cents),
      'missingCosts',false,'costsPending',false,'costCents',(m->>'costCents')::bigint+added,
      'profitCents',(m->>'marginCents')::bigint-added,'profitBasis','owner_costs')
   else '{}'::jsonb end from calc
$finance$;
revoke all on function rr_ai_private.myload_finance(public.rr_lease_loads) from public,anon,authenticated;

create or replace function rr_ai_private.myload_save_costs(p_load uuid,p_basis text,p_version integer,
 p_fuel bigint,p_tolls bigint,p_other bigint,p_fee bigint)
returns integer language plpgsql security definer set search_path='' set jit=off as $save$
declare office uuid:=rr_dispatch_private.layout_owner(false); l public.rr_lease_loads; m jsonb;
begin
 if office is null or auth.uid() is distinct from office then raise insufficient_privilege using message='Owner required';end if;
 select x.* into l from public.rr_lease_loads x join public.rr_lease_operators o on o.id=x.operator_id
   and o.company_archived_at is null and o.carrier_user_id=office
 where x.id=p_load and x.load_type='FREIGHT' and x.billing_channel='FIRSTLINE_FACTORED'
   and x.status in ('assigned','picked_up','delivered','closed') and x.cancelled_at is null
   and x.load_number !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
   and coalesce(x.broker_rules->>'testOnly','false')<>'true'
   and not exists(select 1 from rr_lease_private.ratecon_test_loads t where t.load_id=x.id)
 for update of x;
 if not found then raise exception 'Trip unavailable';end if;
 m:=rr_ai_private.myload_finance(l);
 if m->>'basis' is distinct from p_basis or p_basis is null or (m->>'version')::integer is distinct from p_version
   or m->>'marginCents' is null or (m->>'feeCents' is not null and p_fee<>0)
 then raise exception 'Refresh the trip before allocating costs';end if;
 insert into rr_ai_private.myload_allocations(load_id,owner_id,operator_id,revision,basis,fuel_cents,toll_cents,extra_cents,fee_cents)
 values(l.id,office,l.operator_id,p_version+1,p_basis,p_fuel,p_tolls,p_other,p_fee);
 return p_version+1;
end $save$;
create or replace function public.rr_company_myload_save_costs(p_load uuid,p_basis text,p_version integer,
 p_fuel bigint,p_tolls bigint,p_other bigint,p_fee bigint)
returns integer language sql security invoker set search_path='' as $$
 select rr_ai_private.myload_save_costs($1,$2,$3,$4,$5,$6,$7)
$$;
revoke all on function rr_ai_private.myload_save_costs(uuid,text,integer,bigint,bigint,bigint,bigint),
 public.rr_company_myload_save_costs(uuid,text,integer,bigint,bigint,bigint,bigint) from public,anon,authenticated;
grant execute on function rr_ai_private.myload_save_costs(uuid,text,integer,bigint,bigint,bigint,bigint),
 public.rr_company_myload_save_costs(uuid,text,integer,bigint,bigint,bigint,bigint) to authenticated;
