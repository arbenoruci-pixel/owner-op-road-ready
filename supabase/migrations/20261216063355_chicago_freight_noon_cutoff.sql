set local lock_timeout='4s';
-- Narta leased FirstLine freight. The first new cutoff is 2026-12-21 at noon Chicago.
-- No historical data rewrite. Payroll/issue approval and Relay remain separate.
-- Preserve source dates. Never substitute email arrival, upload, or import time.
create or replace function rr_lease_private.freight_cycle_day(day_ date, at_ timestamptz)
returns date language sql stable security invoker set search_path='' as $fn$
 select case
    when day_ is null then null
    when day_ < date '2026-12-21' then date_trunc('week',day_::timestamp)::date
    when at_ is null and extract(isodow from day_)=1 then null
    when at_ is null then date_trunc('week',day_::timestamp)::date
    when not isfinite(at_) or abs((at_ at time zone 'America/Chicago')::date-day_)>1 then null
    else date_trunc('week',(at_ at time zone 'America/Chicago')-interval '12 hours')::date end
$fn$;
revoke all on function rr_lease_private.freight_cycle_day(date,timestamptz) from public, anon, authenticated;

-- The receipt's printed offset identifies its instant. Malformed or date-only
-- evidence remains unresolved, never interpreted as midnight.
create or replace function rr_lease_private.freight_receipt_instant(day_ date, stamp_ text)
returns timestamptz language plpgsql stable security invoker set search_path='' as $fn$
begin
 if left(stamp_,10) is distinct from day_::text or stamp_ !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9](Z|[+-](0[0-9]|1[0-4]):[0-5][0-9])$'
 then return null; end if;
 if stamp_::timestamptz <= now() then return stamp_::timestamptz; end if;
 return null;
exception when data_exception then return null;
end $fn$;
revoke all on function rr_lease_private.freight_receipt_instant(date,text) from public, anon, authenticated;

-- Scope: a verified Narta leased freight operator. The service day is never
-- rewritten. The final stop's clock determines which side of noon it belongs to.
create or replace function rr_lease_private.freight_cycle(op_ uuid, kind_ text, item_ uuid, day_ date)
returns date language plpgsql stable security invoker set search_path='' as $fn$
declare
 legacy date:=date_trunc('week',day_::timestamp)::date;
 event_at timestamptz; office_week date; assigned date; count_ integer;
begin
 if day_ is null or day_ < date '2026-12-21' then return legacy; end if;
 if not exists(select from public.rr_lease_operators o where o.id=op_ and o.workspace_kind='leased'
     and o.company_archived_at is null and o.carrier_user_id='adfe5868-3256-4fc4-80a3-27acb7c77404') then return legacy;end if;
 if kind_='delivery' then
   -- A Final POD processor may have supplied a synthetic completion time.
   -- A manual unload clock remains valid even in this case.
   select coalesce(g.handled_at,case when q.completed_from_pod is not true then c.done_at end) into event_at
    from public.rr_lease_loads l
    cross join lateral rr_lease_private.route_stops(l) st
    left join rr_lease_private.terminal_stop_progress g on g.load_id=l.id and g.stop_key=st->>'key'
    left join rr_lease_private.driver_stop_completions c on c.load_id=l.id and c.stop_key=st->>'key'
    left join rr_lease_private.final_pod_queue q on q.load_id=l.id
    where l.id=item_ and l.operator_id=op_ and l.billing_channel='FIRSTLINE_FACTORED'
      and l.load_type='FREIGHT' and st->>'kind'='delivery'
    order by (st->>'number')::integer desc limit 1;
   if event_at>now() then return null;end if;
 elsif kind_='fuel' then
   if not exists(select from public.rr_lease_loads l where l.operator_id=op_
     and l.billing_channel='FIRSTLINE_FACTORED' and l.load_type='FREIGHT' and l.cancelled_at is null
     and l.status in ('assigned','picked_up','delivered','closed') and btrim(l.load_number) !~* '^(TEST-|QA-|RR-POD-)')
   then return legacy;end if;
   select week_start into office_week from rr_lease_private.freight_fuel_deferrals
    where receipt_id=item_ and operator_id=op_ and purchased_on=day_;
   if found then return office_week;end if;
   select count(distinct x.t),min(x.t) into count_, event_at from (
     select rr_lease_private.freight_receipt_instant(day_,i.details->>'purchasedAt') t
      from rr_lease_private.office_fuel_items i where i.document_id=item_ and i.status in ('filed','duplicate')
   ) x;
   if count_>1 then return null;end if;
   -- Respect an existing, individually reconciled booking when the original
   -- only showed a Monday date. Never create a deduction from that date.
   if event_at is null and day_=legacy then
     select count(*),min(s.week_start) into count_,office_week
       from public.rr_lease_adjustments a join public.rr_lease_settlements s on s.id=a.settlement_id and s.operator_id=a.operator_id
       where a.operator_id=op_ and a.wallet_document_id=item_ and a.kind='fuel' and a.intake_status in ('DRAFT','POSTED');
     if count_=1 and office_week in (legacy-7,legacy) then return office_week; end if;
   end if;
 else raise exception 'Invalid freight event'; end if;
 assigned:=rr_lease_private.freight_cycle_day(day_,event_at);
 -- When the owner has already issued an early settlement, next Monday
 -- before noon is in the following open period. Explicit deferrals win.
 if day_=legacy and (assigned=legacy-7 or assigned is null) and exists(
   select from rr_lease_private.freight_early_cutoffs c
   join public.rr_lease_settlements s on s.id=c.settlement_id and s.operator_id=c.operator_id and s.week_start=c.week_start
   join public.rr_lease_settlement_snapshots snap on snap.settlement_id=c.settlement_id and snap.issued_at=c.closed_at
   where c.operator_id=op_ and c.week_start=legacy-7 and s.status in ('issued','paid')
    and c.closed_at <= now() and (c.closed_at at time zone 'America/Chicago')::date<day_)
 then return legacy;end if;
 return assigned;
end $fn$;
revoke all on function rr_lease_private.freight_cycle(uuid,text,uuid,date) from public, anon, authenticated;

-- Cutoff metadata exists only on affected new records. Preserving the legacy
-- JSON shape avoids invalidating signed drafts or stored hashes retroactively.
create or replace function rr_lease_private.freight_cycle_tag(day_ date, week_ date)
returns jsonb language sql immutable security invoker set search_path='' as $fn$
 select case when day_>=date '2026-12-21' and (week_ is null or extract(isodow from day_)=1
   or week_<>date_trunc('week',day_::timestamp)::date)
   then jsonb_build_object('cutoff_week',week_) else '{}'::jsonb end
$fn$;
revoke all on function rr_lease_private.freight_cycle_tag(date,date) from public, anon, authenticated;

-- The pre-existing service-only finalizer runs as its caller. Expose the one
-- authorized date calculation without giving service_role access to private
-- driver stop records, staff reviews, billing rules or the fuel ledger.
create or replace function rr_lease_private.freight_delivery_period(op_ uuid, item_ uuid, day_ date)
returns date language sql stable security definer set search_path='' as $fn$
 select rr_lease_private.freight_cycle(op_,'delivery',item_,day_)
 where exists(select from public.rr_lease_loads l where l.id=item_ and l.operator_id=op_
    and l.billing_channel='FIRSTLINE_FACTORED' and l.load_type='FREIGHT')
$fn$;
revoke all on function rr_lease_private.freight_delivery_period(uuid,uuid,date) from public, anon, authenticated;
grant execute on function rr_lease_private.freight_delivery_period(uuid,uuid,date) to service_role;

do $guard$ begin
 if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='rr_lease_finalize_delivery') is distinct from '2c046f1e1cff42b23684e3bc55786c1c'
 then raise exception 'Unexpected source revision for public.rr_lease_finalize_delivery'; end if;
end $guard$;
CREATE OR REPLACE FUNCTION public.rr_lease_finalize_delivery(p_load_id uuid, p_final_pod_id uuid, p_actual_delivery_date date, p_all_stops_complete boolean, p_required_docs_submitted_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_receipt_reference text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  l public.rr_lease_loads;
  s public.rr_lease_settlements;
  service_week date;
  target_week date;
  this_week date := date_trunc('week',current_timestamp at time zone 'America/Chicago')::date;
  verified_at timestamptz;
  is_leased boolean;
begin
  if p_all_stops_complete is distinct from true then raise exception 'Final delivery and every required stop must be verified'; end if;
  if p_actual_delivery_date is null or not isfinite(p_actual_delivery_date)
      or p_actual_delivery_date>(current_timestamp at time zone 'Pacific/Kiritimati')::date then
    raise exception 'A real delivery date from the final POD is required'; end if;
  if (p_required_docs_submitted_at is null)<>(nullif(btrim(p_receipt_reference),'') is null)
      or p_required_docs_submitted_at>clock_timestamp() or (p_required_docs_submitted_at is not null and not isfinite(p_required_docs_submitted_at)) then
    raise exception 'Use actual document receipt time and its source reference together'; end if;
  select * into strict l from public.rr_lease_loads where id=p_load_id for update;
  -- Older operator rows are leased. A carrier's own haul never creates a driver payable.
  select (coalesce(to_jsonb(o)->>'workspace_kind','leased')='leased') into strict is_leased
    from public.rr_lease_operators o where o.id=l.operator_id;
  if l.status in ('staging','cancelled') then raise exception 'Load cannot be allocated in this state'; end if;
  if not exists(select 1 from public.rr_lease_documents d join public.rr_lease_mail_events e on e.document_id=d.id
      where e.load_id=l.id and e.rejected_at is null and (e.source_kind<>'driver_upload' or exists(select 1 from rr_lease_private.step2b_pod_decisions z where z.document_id=d.id and z.decision='APPROVE' and z.set_as_final)) and e.sha256=d.sha256 and d.load_id=l.id and d.id=p_final_pod_id and d.kind='pod' and (d.is_current or d.id=l.final_pod_id) and d.is_ready)
      then raise exception 'Verified matched final POD original required'; end if;
  if l.actual_delivery_date is not null and l.actual_delivery_date<>p_actual_delivery_date then
    raise exception 'Actual delivery date conflicts with the recorded final POD; review evidence'; end if;

  service_week:=date_trunc('week',p_actual_delivery_date::timestamp)::date;
  if is_leased and l.billing_channel='FIRSTLINE_FACTORED' and l.load_type='FREIGHT'
     and p_actual_delivery_date>=date '2026-12-21' then
    service_week:=rr_lease_private.freight_delivery_period(l.operator_id,l.id,p_actual_delivery_date);
    if l.settlement_id is null and exists(
      select from public.rr_lease_freight_payments prior where prior.operator_id=l.operator_id
      and prior.reviewed_week->'loads' @> jsonb_build_array(jsonb_build_object('id',l.id))) then
      raise exception 'Office payment already covers this load. Reconcile the existing statement.' using errcode='22023';
    end if;
    if service_week is null and (l.settlement_id is null or l.actual_delivery_date is null) then
      raise exception 'Verify the actual final unload time in Chicago before assigning the settlement week.' using errcode='22023';
    end if;
  end if;
  if l.settlement_id is not null then
    select * into strict s from public.rr_lease_settlements where id=l.settlement_id for update;
  end if;
  -- A completed allocation is idempotent even after its statement is issued.
  if is_leased and (l.actual_delivery_date is null or s.id is null) then
    if s.id is not null and s.status<>'draft' then
      raise exception 'Review a previously issued settlement before recording a new delivery'; end if;
    target_week:=service_week;
    loop
      insert into public.rr_lease_settlements(operator_id,week_start) values(l.operator_id,target_week)
        on conflict(operator_id,week_start) do nothing;
      select * into strict s from public.rr_lease_settlements where operator_id=l.operator_id and week_start=target_week for update;
      exit when s.status='draft' and (l.billing_channel<>'FIRSTLINE_FACTORED' or l.load_type<>'FREIGHT'
        or p_actual_delivery_date<date '2026-12-21' or not exists(
        select from public.rr_lease_freight_payments fp where fp.operator_id=l.operator_id and fp.week_start=s.week_start));
      target_week:=greatest(target_week+7,this_week);
    end loop;
  end if;

  if p_required_docs_submitted_at is not null then
    insert into rr_lease_private.delivery_receipts(load_id,receipt_reference,submitted_at)
      values(l.id,btrim(p_receipt_reference),p_required_docs_submitted_at) on conflict do nothing;
    select submitted_at into strict verified_at from rr_lease_private.delivery_receipts
      where load_id=l.id and receipt_reference=btrim(p_receipt_reference);
    if verified_at<>p_required_docs_submitted_at then raise exception 'Receipt has a conflicting source timestamp'; end if;
    verified_at:=least(verified_at,l.required_docs_submitted_at);
  else verified_at:=l.required_docs_submitted_at;
  end if;
  -- A later retransmission of the same delivery paperwork never moves the payment deadline forward.
  if l.actual_delivery_date is null or l.final_pod_id is null or l.settlement_id is distinct from s.id
     or (is_leased and l.required_docs_submitted_at is distinct from verified_at) then
    update public.rr_lease_loads set actual_delivery_date=p_actual_delivery_date,final_pod_id=coalesce(final_pod_id,p_final_pod_id),
      required_docs_submitted_at=case when is_leased then verified_at end,settlement_id=s.id,status=case when status='closed' then 'closed' else 'delivered' end
      where id=l.id returning * into l;
  end if;
  return jsonb_build_object('settlement_id',s.id,'week_start',s.week_start,'service_week',service_week,
    'actual_delivery_date',l.actual_delivery_date,'required_docs_submitted_at',l.required_docs_submitted_at,
    'payment_deadline',l.payment_deadline,'catch_up',s.week_start<>service_week);
end $function$;

do $guard$ begin
 if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='rr_office_fuel_record') is distinct from '0ce9499c2c494e7bfc766648e62d2387'
 then raise exception 'Unexpected source revision for public.rr_office_fuel_record'; end if;
end $guard$;
CREATE OR REPLACE FUNCTION public.rr_office_fuel_record(p_lease_id uuid, p_receipt jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare c uuid:=rr_lease_private.require_fuel_lease(p_lease_id); op public.rr_lease_operators;
  src text:=p_receipt->>'sourceRef'; msg text:=p_receipt->>'messageId'; ref text:=lower(p_receipt->>'reference');
  driver_ text:=lower(regexp_replace(btrim(p_receipt->>'driver'),'[[:space:]]+',' ','g')); truck_ text:=p_receipt->>'truck';
  issue_ date; cents_ bigint; file_ text:=p_receipt->>'fileName'; mime_ text:=p_receipt->>'mime'; bytes_ bytea;
  sha_ text:=p_receipt->>'sha256'; evidence_ text; details_ jsonb; title_ text; problem text; result_ text; doc_id uuid;
  current_ public.rr_lease_wallet_documents; i integer; finance_ text; old_ref text;
begin
  if coalesce(src,'') !~ '^outlook:nartaexpress@hotmail[.]com:[^[:cntrl:]]+$' or length(src)>2048
    or coalesce(length(msg),0) not between 1 and 2048 or msg~'[[:cntrl:][:space:]]' then raise exception 'Invalid fuel source'; end if;
  if ref~'^t[0-9]{1,32}$' then ref:='mudflap:'||ref; end if;
  if coalesce(ref,'')!~'^mudflap:t[0-9]{1,32}$' or coalesce(p_receipt->>'amountCents','')!~'^[1-9][0-9]{0,11}$'
     or coalesce(p_receipt->>'issuedOn','')!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or coalesce(length(btrim(p_receipt->>'title')),0) not between 1 and 160
     then problem:='Purchase date, total or transaction identifier requires review.';
  else
    begin issue_:=(p_receipt->>'issuedOn')::date;
    exception when datetime_field_overflow or invalid_datetime_format then problem:='Invalid purchase date.'; end;
    cents_:=(p_receipt->>'amountCents')::bigint;
    if cents_>100000000000 or issue_>(clock_timestamp() at time zone 'Pacific/Kiritimati')::date then problem:='Invalid purchase date or amount.'; end if;
  end if;
  -- These two full-name and truck pairs are the dispatch-verified assignments.
  -- The registered record must still belong to this carrier and be active.
  select * into op from public.rr_lease_operators where carrier_user_id=c and company_archived_at is null
    and lower(regexp_replace(trim(driver_name),'[[:space:]]+',' ','g'))=driver_
    and (id='accd2c46-63e7-470d-a67b-a5c6f5108f2a' and workspace_kind='carrier' and driver_='arben oruci' and truck_='228'
      or id='0d4fe1a5-d3c7-4182-a54a-b9e9e75e156f' and workspace_kind='leased' and driver_='shkumbin hasangjekaj' and truck_='0806') for update;
  if op.id is null then problem:='Purchaser and truck do not match a verified active Narta operator.'; end if;
  if problem is null then
    if coalesce(sha_,'')!~'^[0-9a-f]{64}$' or coalesce(length(p_receipt->>'data'),0) not between 4 and 2796204
      or coalesce(file_,'')!~*'^[^/\\[:cntrl:]]{1,251}[.](pdf|json)$'
      or not (coalesce(mime_,'')='application/pdf' and lower(file_) like '%.pdf'
         or coalesce(mime_,'')='application/json' and lower(file_) like '%.json')
      then problem:='Original receipt file is missing or unsupported.';
    else
      begin bytes_:=decode(p_receipt->>'data','base64');
      exception when invalid_parameter_value or invalid_text_representation then problem:='Original receipt encoding is invalid.'; end;
      if bytes_ is null or octet_length(bytes_) not between 1 and 2097152 or encode(sha256(bytes_),'hex')<>sha_
        or (mime_='application/pdf' and substring(bytes_ from 1 for 5)<>convert_to('%PDF-','UTF8'))
        then problem:='Original file size, format or checksum could not be verified.'; end if;
    end if;
  end if;
  if problem is null then
    -- Hold other driver assignments, revised bytes and inconsistent originals.
    -- Never replace a current wallet original automatically.
    perform pg_advisory_xact_lock(hashtextextended(c::text||':'||ref,0));
    select w.* into current_ from public.rr_lease_wallet_documents w join public.rr_lease_operators o on o.id=w.operator_id
      where o.carrier_user_id=c and w.slot_key=ref and w.is_current order by w.id limit 1;
    if exists(select from public.rr_lease_wallet_documents w join public.rr_lease_operators o on o.id=w.operator_id
      where o.carrier_user_id=c and w.slot_key=ref and (w.operator_id<>op.id or (w.is_current and
        (w.category<>'fuel_receipt' or not w.is_ready or w.issued_on is distinct from issue_ or w.sha256<>sha_))))
      or exists(select from rr_lease_private.wallet_sources s join public.rr_lease_wallet_documents w on w.id=s.document_id
        where s.source_ref=src and (w.operator_id<>op.id or w.slot_key<>ref or w.sha256<>sha_))
      or exists(select from rr_lease_private.office_fuel_items where slot_key=ref and amount_cents is distinct from cents_)
      then problem:='Transaction, original or driver conflicts with existing evidence; review the correction.';
    end if;
  end if;
  if problem is not null then
    perform public.rr_office_fuel_review(p_lease_id,src,problem,msg);
    return jsonb_build_object('status','review','reason',problem);
  end if;
  evidence_:='Mudflap purchaser '||(p_receipt->>'driver')||', truck '||truck_||', '||ref||', total cents '||cents_||'.';
  details_:=jsonb_strip_nulls(jsonb_build_object('transaction',ref,'date',issue_,'cents',cents_,
    'purchasedAt',case when rr_lease_private.freight_receipt_instant(issue_,p_receipt->>'purchasedAt') is not null
        then p_receipt->>'purchasedAt' end,
    'driver',op.driver_name,'truck',truck_,'location',nullif(left(p_receipt->>'location',180),''),
    'gallons',case when p_receipt->>'gallons'~'^[0-9]{1,5}([.][0-9]{1,4})?$' then (p_receipt->>'gallons')::numeric end,
    'defGallons',case when p_receipt->>'defGallons'~'^[0-9]{1,5}([.][0-9]{1,4})?$' then (p_receipt->>'defGallons')::numeric end,
    'paymentBrand',case when upper(p_receipt#>>'{paymentMethod,brand}') in ('MASTERCARD','VISA','DISCOVER','AMEX')
      then upper(p_receipt#>>'{paymentMethod,brand}') end,
    'paymentLast4',case when p_receipt#>>'{paymentMethod,last4}'~'^[0-9]{4}$' then p_receipt#>>'{paymentMethod,last4}' end));
  title_:='Mudflap · Truck '||truck_||' · $'||to_char(cents_/100.0,'FM9999999990.00')
    ||' · '||coalesce(nullif(left(p_receipt->>'location',90),''),upper(split_part(ref,':',2)));
  -- A source or slot race with manual intake must roll back all chunks together.
  begin
    doc_id:=public.rr_lease_wallet_begin(op.id,ref,'fuel_receipt',title_,file_,mime_,
      octet_length(bytes_),sha_,src,evidence_,issue_);
    if current_.id is null then
      for i in 0..(octet_length(bytes_)-1)/49152 loop
        perform public.rr_lease_wallet_put_chunk(doc_id,i,translate(encode(substring(bytes_ from i*49152+1 for 49152),'base64'),E'\n',''));
      end loop;
      perform public.rr_lease_wallet_finish(doc_id);
    end if;
  exception when raise_exception or unique_violation or invalid_text_representation or check_violation then
    problem:='Original and current wallet evidence need reconciliation.';
    perform public.rr_office_fuel_review(p_lease_id,src,problem,msg);
    return jsonb_build_object('status','review','reason',problem);
  end;
  if not exists(select from public.rr_lease_wallet_documents where id=doc_id and is_ready and is_current and sha256=sha_)
    then raise exception 'Fuel original readback failed'; end if;
  result_:=case when current_.id is null then 'filed' else 'duplicate' end;
  insert into rr_lease_private.office_fuel_items(source_ref,message_id,status,document_id,slot_key,amount_cents,details)
    values(src,msg,result_,doc_id,ref,cents_,details_)
    on conflict(source_ref) do update set status=excluded.status,document_id=excluded.document_id,
      slot_key=excluded.slot_key,amount_cents=excluded.amount_cents,message_id=excluded.message_id,details=excluded.details,
      last_checked_at=clock_timestamp(),retry_after=null,reason=null;
  for old_ref in select source_ref from rr_lease_private.office_fuel_items
    where message_id=msg and (source_ref=src or source_ref='outlook:nartaexpress@hotmail.com:'||msg||':message') loop
    update rr_lease_private.intake_review set resolved_at=clock_timestamp(),wallet_document_id=doc_id
      where carrier_user_id=c and source_ref=rr_lease_private.fuel_review_key(old_ref)
        and (attachment_ref='native-fuel-receipt' or attachment_ref like 'native-fuel-receipt:%') and resolved_at is null;
    if old_ref<>src then update rr_lease_private.office_fuel_items set status='duplicate',document_id=doc_id,
      retry_after=null,reason=null where source_ref=old_ref; end if;
  end loop;
  insert into rr_lease_private.office_fuel_observations values(p_lease_id,msg,result_)
    on conflict(run_id,message_id) do update set status=case when rr_lease_private.office_fuel_observations.status='filed'
      then 'filed' else excluded.status end;
  -- A verified original remains in the driver's wallet when its payment
  -- cannot be reconciled. Delegate financial writes to the scoped helper.
  finance_:=rr_lease_private.office_fuel_finance(c,op.id,doc_id,p_receipt||jsonb_build_object('reference',ref));
  update rr_lease_private.office_fuel_items set finance_status=finance_,
    retry_after=case when finance_ in ('existing','booked') then null else clock_timestamp()+interval '1 day' end
    where source_ref=src;
  if finance_ in ('existing','booked') then
    update rr_lease_private.intake_review set resolved_at=clock_timestamp(),wallet_document_id=doc_id
      where carrier_user_id=c and source_ref=rr_lease_private.fuel_review_key(src)
        and (attachment_ref='native-fuel-finance' or attachment_ref like 'native-fuel-finance:%') and resolved_at is null;
  else
    perform rr_lease_private.open_fuel_review(c,src,'native-fuel-finance',case when finance_='conflict' then
      'Existing financial entry conflicts with the verified receipt. Reconcile the operator, original, date and charge.'
      when op.workspace_kind='leased' and rr_lease_private.freight_cycle(op.id,'fuel',doc_id,issue_) is null
      then 'Confirm the Monday fuel transaction time from the receipt or card record. Book it to the prior week before noon Chicago or the new week at or after noon. Verify payer first.'
      else 'Fuel original filed. Reconcile verified payer, actual amount and authorized treatment before posting.' end);
  end if;
  return jsonb_build_object('status',result_,'document_id',doc_id,'finance',finance_);
end $function$;

do $guard$ begin
 if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='rr_lease_private' and p.proname='office_fuel_finance') is distinct from 'e913a2e0776dd9e4f7ec07fa9f1ae70d'
 then raise exception 'Unexpected source revision for rr_lease_private.office_fuel_finance'; end if;
end $guard$;
CREATE OR REPLACE FUNCTION rr_lease_private.office_fuel_finance(p_carrier uuid, p_operator uuid, p_document uuid, p_receipt jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
  payer text;
  matches integer;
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
    assigned_week := coalesce(assigned_week,rr_lease_private.freight_cycle(p_operator,'fuel',p_document,purchased));
    if assigned_week is null then return 'review'; end if;
    select * into settlement from public.rr_lease_settlements
      where operator_id=p_operator and week_start=assigned_week for update;
  end if;
  -- A shared Mudflap login or a driver's name cannot establish who paid.
  -- Count *all* matching rules. Never use one stale or overlapping rule
  -- as a reason to fall back to a carrier deduction.
  select count(*),min(m.paid_by) filter(where d.category='fuel_receipt' and d.is_current and d.is_ready)
    into matches,payer
    from rr_lease_private.office_fuel_payers m
    left join public.rr_lease_wallet_documents d on d.id=m.evidence_document_id and d.operator_id=m.operator_id
   where m.carrier_user_id=p_carrier and m.operator_id=p_operator
     and m.brand=receipt_brand and m.last4=receipt_last4
     and purchased>=m.valid_from and (m.valid_until is null or purchased<=m.valid_until);
  if matches>1 or (matches=1 and payer is null) or
     (op.workspace_kind='carrier' and payer='operator') then return 'review'; end if;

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
        and (payer is null or a.paid_by=payer)
        and ((a.paid_by='carrier' and a.amount_cents=-cents)
          or (a.paid_by='operator' and a.amount_cents=cents))
    ) then return 'existing'; end if;
    return 'conflict';
  end if;
  if exists(select from public.rr_lease_owner_expenses e where e.wallet_document_id=p_document)
    or exists(select from public.rr_lease_adjustments a where a.wallet_document_id=p_document)
    then return 'conflict'; end if;
  if matches<>1 or payer is null then return 'review'; end if;

  if op.workspace_kind='carrier' then
    new_entry := public.rr_lease_record_owner_expense(p_operator,purchased,'fuel',cents,wallet.title,ref,p_document);
  elsif op.workspace_kind='leased' then
    -- The separate payment workflow can freeze a week while its underlying
    -- settlement is still a draft. Never add even a zero-effect receipt there.
    if settlement.id is null or settlement.status is distinct from 'draft'
      or exists(select from rr_lease_private.freight_week_deliveries
                where operator_id=p_operator and week_start=assigned_week)
      or exists(select from public.rr_lease_freight_payments
                where operator_id=p_operator and week_start=assigned_week)
      or exists(select from public.rr_lease_settlement_snapshots
                where settlement_id=settlement.id)
    then return 'review'; end if;
    -- The ledger projects positive operator expenses to a zero settlement
    -- effect. The original amount remains available for the driver's records.
    insert into public.rr_lease_adjustments
      (operator_id,settlement_id,kind,paid_by,amount_cents,description,evidence_reference,wallet_document_id,intake_status)
    values(p_operator,settlement.id,'fuel',payer,case when payer='operator' then cents else -cents end,
           wallet.title,ref,p_document,'DRAFT')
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
end $function$;

do $guard$ begin
 if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='rr_lease_private' and p.proname='rr_company_freight_week') is distinct from 'e9615f231a26cd641393d1b05ee7e971'
 then raise exception 'Unexpected source revision for rr_lease_private.rr_company_freight_week'; end if;
end $guard$;
CREATE OR REPLACE FUNCTION rr_lease_private.rr_company_freight_week(p_operator_id uuid, p_week date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
declare
  o public.rr_lease_operators; s public.rr_lease_settlements;
  d rr_lease_private.freight_week_drafts; eligible boolean; result jsonb;
  trips jsonb; items jsonb; docs jsonb; terms jsonb; reviews jsonb; notices jsonb:='[]';
begin
  select * into o from public.rr_lease_operators where id=p_operator_id and carrier_user_id=auth.uid()
    and workspace_kind='leased' and company_archived_at is null;
  if not found then raise exception 'Open this driver as the carrier owner.' using errcode='42501'; end if;
  if p_week is null or not isfinite(p_week) or extract(isodow from p_week)<>1 or p_week not between date '2000-01-01' and date '2099-12-31'
    then raise exception 'Choose a Monday.' using errcode='22023'; end if;
  select * into s from public.rr_lease_settlements where operator_id=o.id and week_start=p_week;
  select * into d from rr_lease_private.freight_week_drafts where operator_id=o.id and week_start=p_week order by revision desc limit 1;
  select exists(select from public.rr_lease_loads l where l.operator_id=o.id and l.billing_channel='FIRSTLINE_FACTORED'
    and l.load_type='FREIGHT' and l.status in ('assigned','picked_up','delivered','closed') and l.cancelled_at is null
    and btrim(l.load_number) !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)') and
    not exists(select from public.rr_lease_loads l where l.operator_id=o.id and l.settlement_id=s.id and l.billing_channel='AMAZON_DIRECT')
    into eligible;
  if not eligible then notices:=notices||jsonb_build_array('Use the original settlement for this driver or Relay week.'); end if;

  with candidates as materialized (
    select l.id,l.broker_name,l.load_number,l.gross_cents,l.share_bps,l.status,l.settlement_id,l.load_type,l.billing_channel,
      l.ledger_mode,l.actual_delivery_date,proof.last_done,proof.last_pod,proof.pod_complete,proof.stops_done,
      proof.proof_ids,proof.total,proof.with_proof,
      coalesce(public.rr_company_billing_status(array[l.id])->0->>'status','none') as billing_status,
      (select min(p.week_start) from rr_lease_private.freight_current_weeks p
       where p.operator_id=o.id and p.week_start<>p_week and p.snapshot->'loads' @>jsonb_build_array(jsonb_build_object('id',l.id))) as prior_week
    from public.rr_lease_loads l
    cross join lateral (
      select (array_agg(c.done_at order by (st.stop->>'number')::integer desc))[1] last_done,
        (array_agg(p.attached_at order by (st.stop->>'number')::integer desc))[1] last_pod,
        coalesce(bool_and(p.attached_at is not null),false) pod_complete,
        coalesce(bool_and(c.done_at is not null),false) stops_done,
        count(*) total,count(p.attached_at) with_proof,
        jsonb_agg(jsonb_build_array(st.stop->>'key',c.done_at,p.ids) order by st.stop->>'key') proof_ids
      from rr_lease_private.route_stops(l) as st(stop)
      left join rr_lease_private.driver_stop_completions c on c.load_id=l.id and c.stop_key=st.stop->>'key'
      left join lateral (
        select min(x.attached_at) attached_at,jsonb_agg(jsonb_build_array(f.id,f.sha256) order by x.attached_at,f.id) ids
        from rr_lease_private.driver_stop_pods x join public.rr_lease_documents f on f.id=x.document_id and f.load_id=x.load_id
        where x.load_id=l.id and x.stop_key=st.stop->>'key' and f.is_current and f.is_ready and f.kind='pod'
          and not exists(select from public.rr_lease_mail_events m where m.document_id=f.id and m.rejected_at is not null)
      ) p on true where st.stop->>'kind'='delivery'
    ) proof
    where l.operator_id=o.id and l.billing_channel='FIRSTLINE_FACTORED' and l.load_type='FREIGHT'
      and l.cancelled_at is null and l.status in ('assigned','picked_up','delivered','closed')
      and btrim(l.load_number) !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
      and (l.settlement_id=s.id or l.actual_delivery_date>=p_week and l.actual_delivery_date<=p_week+7
        or l.actual_delivery_date is null and (proof.last_done is not null or proof.pod_complete))
  ), dated as (
    select c.*, c.stops_done or (c.pod_complete and c.billing_status in ('invoiced','paid')) all_stops_done,
      coalesce(c.last_done,case when c.pod_complete and c.billing_status in ('invoiced','paid') then c.last_pod end) completed_at
    from candidates c
  ), selected as (
    select x.*,coalesce(x.actual_delivery_date,(x.completed_at at time zone 'America/Chicago')::date) delivery_date,
      case when x.actual_delivery_date is not null then 'actual' when x.last_done is not null then 'stop'
        when x.completed_at is not null then 'pod' else 'missing' end date_source
    from dated x
  ), routed as materialized (
    select t.*,case when t.delivery_date>=date '2026-12-21' and t.settlement_id is not null then (
       select sw.week_start from public.rr_lease_settlements sw where sw.id=t.settlement_id and sw.operator_id=o.id)
       else rr_lease_private.freight_cycle(o.id,'delivery',t.id,t.delivery_date) end as routed_to
    from selected t
  )
  select coalesce(jsonb_agg((to_jsonb(q)-'last_done'-'last_pod'-'stops_done'-'routed_to')
       ||rr_lease_private.freight_cycle_tag(q.delivery_date,q.routed_to) order by q.delivery_date,q.id),'[]')
    into trips from routed q
    where q.settlement_id=s.id or q.routed_to=p_week or
      (q.routed_to is null and q.delivery_date between p_week and p_week+7);

  -- The ledger already mirrors legacy adjustments. Never union them again.
  select coalesce(jsonb_agg(to_jsonb(i) order by i.purchased_on,i.id),'[]') into items from (
    select e.id,e.settlement_id,e.load_id,e.source_id,e.source_kind,e.entry_type,e.amount_cents,e.fee_bps,e.paid_by,
      e.driver_effect_cents,e.carrier_effect_cents,e.status,e.description,e.source_reference,e.source_wallet_document_id,
      e.reversal_of_id,w.issued_on purchased_on
    from public.rr_lease_ledger_entries e left join public.rr_lease_wallet_documents w
      on w.id=e.source_wallet_document_id and w.operator_id=e.operator_id
    where e.operator_id=o.id and e.settlement_id=s.id and e.status<>'VOID'
  ) i;
  with routed as materialized (
    select f.id,f.issued_on,f.title,f.file_name,f.sha256,f.is_ready,f.is_current,
      a.week_start as deferred_to,coalesce(a.week_start,rr_lease_private.freight_cycle(o.id,'fuel',f.id,f.issued_on)) as routed_to
    from public.rr_lease_wallet_documents f
    left join rr_lease_private.freight_fuel_deferrals a on a.receipt_id=f.id and a.operator_id=f.operator_id
      and a.purchased_on=f.issued_on
    where f.operator_id=o.id and f.category='fuel_receipt' and f.is_current
  )
  select coalesce(jsonb_agg((to_jsonb(w)-'routed_to') ||
    case when w.deferred_to is null then rr_lease_private.freight_cycle_tag(w.issued_on,w.routed_to)
      else '{}'::jsonb end order by w.issued_on,w.id),'[]') into docs from routed w
    where w.routed_to=p_week or (w.routed_to is null and w.issued_on between p_week and p_week+7)
      or exists(select from public.rr_lease_ledger_entries e
        where e.operator_id=o.id and e.settlement_id=s.id and e.source_wallet_document_id=w.id and e.status<>'VOID');
  select coalesce(jsonb_agg(case when t->'deferred_to'='null'::jsonb then t-'deferred_to' else t end order by n),'[]') into docs
    from jsonb_array_elements(docs) with ordinality r(t,n);
  select coalesce(jsonb_agg(jsonb_build_object('kind',r.kind,'outcome',r.outcome) order by r.kind),'[]')
    into reviews from public.rr_lease_cost_reviews r where r.settlement_id=s.id;
  -- An existing signed schedule wins. An office rate only affects these draft
  -- projections, begins on a Monday, and is never applied to another driver.
  with official as (
    select c.kind,c.paid_by,c.weekly_cents,c.first_week,c.last_week,'contract' as source
    from rr_lease_private.weekly_cost_schedules c where c.operator_id=o.id and c.first_week<=p_week
      and (c.last_week is null or c.last_week>=p_week)
  ), chosen as (
    select distinct on (r.kind) r.kind,'carrier' paid_by,r.weekly_cents,r.first_week,
      null::date last_week,'office' as source
    from rr_lease_private.freight_week_rates r
    where r.operator_id=o.id and r.first_week<=p_week and not exists(select from official a where a.kind=r.kind)
    order by r.kind,r.first_week desc
  ) select coalesce(jsonb_agg(to_jsonb(t) order by t.kind),'[]') into terms
      from (select * from official union all select * from chosen) t;
  result:=jsonb_build_object('operator_id',o.id,'driver_name',o.driver_name,'company_name',o.company_name,
    'share_bps',o.share_bps,'eligible',eligible,'week_start',p_week,'settlement_id',s.id,
    'status',coalesce(s.status,'draft'),'loads',trips,'ledger',items,'receipts',docs,'schedules',terms,
    'extras',coalesce(d.snapshot->'extras','[]'::jsonb),'reviews',reviews,'warnings',notices);
  return result||jsonb_build_object('revision',coalesce(d.revision,0),'saved_at',d.saved_at,
    'saved_hash',d.source_hash,'source_hash',encode(sha256(convert_to(result::text,'UTF8')),'hex'));
end $function$;

do $guard$ begin
 if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='rr_lease_private' and p.proname='freight_payment_net') is distinct from '1b6af72bed3e48f65237fef076a8dddb'
 then raise exception 'Unexpected source revision for rr_lease_private.freight_payment_net'; end if;
end $guard$;
CREATE OR REPLACE FUNCTION rr_lease_private.freight_payment_net(w jsonb)
 RETURNS bigint
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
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
      or trip->>'delivery_date' is null or (case when trip ? 'cutoff_week' then (trip->>'cutoff_week')::date is distinct from week_
         or (trip->>'delivery_date')::date not between week_ and week_+7
         else (trip->>'delivery_date')::date not between week_ and week_+6 end)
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
            when r ? 'cutoff_week' then (r->>'cutoff_week')::date is distinct from week_
              or (r->>'issued_on')::date not between week_ and week_+7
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
end $function$;

do $guard$ begin
 if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='rr_company_record_freight_payment') is distinct from '829c492de67fb7a3a0a360c44f435e38'
 then raise exception 'Unexpected source revision for public.rr_company_record_freight_payment'; end if;
end $guard$;
CREATE OR REPLACE FUNCTION public.rr_company_record_freight_payment(p_operator_id uuid, p_week date, p_revision integer, p_source_hash text, p_net_cents bigint, p_confirmed boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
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
    elsif w->>'status'='draft' and p_week+7<=today
      and (actor<>'adfe5868-3256-4fc4-80a3-27acb7c77404' or p_week<date '2026-12-14'
        or (clock_timestamp() at time zone 'America/Chicago') >= (p_week+7)::timestamp+interval '12 hours')
      and not exists(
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
end $function$;

do $guard$ begin
 if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='rr_company_freight_document_reviews') is distinct from '0a3d8d56208aa75543b3b94b700054d6'
 then raise exception 'Unexpected source revision for public.rr_company_freight_document_reviews'; end if;
end $guard$;
CREATE OR REPLACE FUNCTION public.rr_company_freight_document_reviews(p_operator_id uuid, p_week date, p_kind text DEFAULT NULL::text, p_document_id uuid DEFAULT NULL::uuid, p_reviewed boolean DEFAULT NULL::boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  actor uuid:=auth.uid(); w jsonb; available jsonb; result jsonb;
begin
  -- The weekly reader checks owner, active leased driver and Monday, then
  -- supplies the frozen week for owner-recorded payments or live week otherwise.
  w:=public.rr_company_freight_week(p_operator_id,p_week);
  if actor is null or w->>'eligible' is distinct from 'true'
    or (w->>'operator_id')::uuid is distinct from p_operator_id or (w->>'week_start')::date is distinct from p_week then
    raise exception 'Open this freight week as the carrier owner.' using errcode='42501';
  end if;
  if num_nonnulls(p_kind,p_document_id,p_reviewed) not in (0,3) then
    raise exception 'Choose the file, kind and review status together.' using errcode='22023';
  end if;

  -- Check current originals even for a paid snapshot. A replacement must be
  -- reviewed separately. A deferred receipt belongs to its designated week.
  select coalesce(jsonb_agg(to_jsonb(files)),'[]'::jsonb) into available from (
    select 'fuel'::text kind,f.id document_id
    from jsonb_array_elements(w->'receipts') r
    join public.rr_lease_wallet_documents f on f.id=(r->>'id')::uuid and f.operator_id=p_operator_id
    where f.category='fuel_receipt' and f.is_ready and f.is_current and f.sha256=r->>'sha256'
      and (case when r ? 'cutoff_week' then (r->>'cutoff_week')::date
         else coalesce((r->>'deferred_to')::date,date_trunc('week',f.issued_on::timestamp)::date) end)=p_week
    union all
    select d.kind,d.id
    from jsonb_array_elements(w->'loads') trip
    join public.rr_lease_loads l on l.id=(trip->>'id')::uuid and l.operator_id=p_operator_id
    join public.rr_lease_documents d on d.load_id=l.id
    where d.kind in ('ratecon','pod') and d.is_ready and d.is_current
  ) files;

  if p_reviewed is not null then
    if not available @> jsonb_build_array(jsonb_build_object('kind',p_kind,'document_id',p_document_id)) then
      raise exception 'Refresh the week and choose a current document.' using errcode='22023';
    end if;
    if p_reviewed then
      insert into rr_lease_private.freight_document_reviews(operator_id,week_start,reviewed_by,kind,document_id)
        values(p_operator_id,p_week,actor,p_kind,p_document_id) on conflict do nothing;
    else
      delete from rr_lease_private.freight_document_reviews where operator_id=p_operator_id and week_start=p_week
        and reviewed_by=actor and kind=p_kind and document_id=p_document_id;
    end if;
  end if;
  select coalesce(jsonb_agg(file order by file->>'kind',file->>'document_id'),'[]'::jsonb) into result
  from jsonb_array_elements(available) file
  join rr_lease_private.freight_document_reviews r
    on r.operator_id=p_operator_id and r.week_start=p_week and r.reviewed_by=actor
    and r.kind=file->>'kind' and r.document_id=(file->>'document_id')::uuid;
  return result;
end $function$;

do $guard$ begin
 if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='rr_company_week_delivery') is distinct from '544d1fb6b548a34246db39bd0669f1f4'
 then raise exception 'Unexpected source revision for public.rr_company_week_delivery'; end if;
end $guard$;
CREATE OR REPLACE FUNCTION public.rr_company_week_delivery(p_operator_id uuid, p_week date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
declare
  carrier constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  w jsonb; account uuid; mailbox text; previous rr_lease_private.freight_week_deliveries;
  state text; last_state text;
begin
  if auth.uid() is distinct from carrier then raise exception 'Owner required' using errcode='42501'; end if;
  w:=public.rr_company_freight_week(p_operator_id,p_week);
  select u.id,lower(u.email) into account,mailbox from public.rr_lease_operators o
    join rr_lease_private.operator_invites i on i.operator_id=o.id
    join auth.users u on u.id=o.driver_user_id and lower(u.email)=i.email
    where o.id=p_operator_id and o.carrier_user_id=carrier and o.company_archived_at is null
      and o.workspace_kind='leased' and u.id<>carrier and u.email_confirmed_at is not null
      and u.deleted_at is null and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<=now())
      and u.email ~ '^[^@[:space:],;<>]+@[^@[:space:],;<>]+[.][^@[:space:],;<>]+$';
  select * into previous from rr_lease_private.freight_week_deliveries
    where operator_id=p_operator_id and week_start=p_week order by revision desc limit 1;
  last_state:=case when previous.status='sending' and previous.updated_at<=now()-interval '5 minutes'
    then 'review' else previous.status end;
  state:=case
    when account is null or w->>'eligible' is distinct from 'true' or w->>'status' is distinct from 'draft'
      or exists(select from public.rr_lease_settlement_snapshots where operator_id=p_operator_id
        and settlement_id=(w->>'settlement_id')::uuid) then 'unavailable'
    when exists(select from jsonb_array_elements((w->'loads')||(w->'receipts')) x
       where x ? 'cutoff_week' and (x->>'cutoff_week')::date is distinct from p_week) then 'review'
    when w->>'saved_hash' is distinct from w->>'source_hash' then 'stale'
    when previous.revision=(w->>'revision')::integer and (previous.driver_id<>account or previous.email<>mailbox) then 'review'
    when previous.revision=(w->>'revision')::integer or last_state='sending' then last_state
    else 'ready' end;
  return jsonb_build_object('operator_id',p_operator_id,'week_start',p_week,'revision',w->'revision',
    'source_hash',w->>'source_hash','driver_id',account,'email',mailbox,'driver_name',w->>'driver_name',
    'status',state,'sent_revision',previous.revision,'last_status',last_state,'document_id',previous.document_id,
    'published_at',previous.published_at,'accepted_at',case when previous.status='accepted' then previous.updated_at end);
end $function$;

do $guard$ begin
 if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='rr_company_save_freight_week') is distinct from 'c334c9ef1376e0072772c2b9c50096e7'
 then raise exception 'Unexpected source revision for public.rr_company_save_freight_week'; end if;
end $guard$;
CREATE OR REPLACE FUNCTION public.rr_company_save_freight_week(p_operator_id uuid, p_week date, p_revision integer, p_source_hash text, p_extras jsonb, p_insurance_cents bigint DEFAULT NULL::bigint, p_eld_cents bigint DEFAULT NULL::bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
declare
  current_week jsonb; updated jsonb; item jsonb; clean jsonb:='[]'; ref text; seen text[]:='{}';
  k text; cents bigint; existing jsonb; stamp timestamptz; digest text; actor_id uuid:=auth.uid();
begin
  perform rr_lease_private.step2c_lock_carrier(actor_id);
  perform 1 from public.rr_lease_operators where id=p_operator_id and carrier_user_id=actor_id
    and workspace_kind='leased' and company_archived_at is null for update;
  if not found then raise exception 'Open this driver as the carrier owner.' using errcode='42501'; end if;
  -- Serialize against issuance, the legacy allocation path and concurrent phones.
  perform 1 from public.rr_lease_settlements where operator_id=p_operator_id and week_start=p_week for update;
  current_week:=public.rr_company_freight_week(p_operator_id,p_week);
  if current_week->>'eligible'<>'true' or current_week->>'status'<>'draft'
    or exists(select from public.rr_lease_settlement_snapshots where operator_id=p_operator_id and settlement_id=(current_week->>'settlement_id')::uuid)
    then raise exception 'This statement is locked or outside the freight workflow.' using errcode='42501'; end if;
  if p_revision is distinct from (current_week->>'revision')::integer or p_source_hash is distinct from current_week->>'source_hash'
    then raise exception 'The week changed. Refresh before saving.' using errcode='40001'; end if;
  if exists(select from jsonb_array_elements((current_week->'loads')||(current_week->'receipts')) x
       where x ? 'cutoff_week' and (x->>'cutoff_week')::date is distinct from p_week) then
    raise exception 'Verify Monday transaction or delivery times before saving this week.' using errcode='22023';
  end if;
  if exists(select from jsonb_array_elements(current_week->'loads') t where t->>'prior_week' is not null
    or (t->>'settlement_id' is not null and t->>'settlement_id' is distinct from current_week->>'settlement_id'))
    then raise exception 'A load is already assigned to another week. Review its settlement.' using errcode='23505'; end if;
  if p_extras is null or jsonb_typeof(p_extras)<>'array' or jsonb_array_length(p_extras)>100
    then raise exception 'Check the one-time items.' using errcode='22023'; end if;
  for item in select value from jsonb_array_elements(p_extras) loop
    if jsonb_typeof(item)<>'object' or coalesce(item->>'kind','') not in ('eld','drug_test','advance','other','credit')
      or jsonb_typeof(item->'amount_cents') is distinct from 'number'
      or coalesce(item->>'amount_cents','') !~ '^[1-9][0-9]{0,11}$' or (item->>'amount_cents')::numeric>100000000000
      or jsonb_typeof(item->'description') is distinct from 'string' or length(btrim(item->>'description')) not between 1 and 240
      or jsonb_typeof(item->'reference') is distinct from 'string' or length(btrim(item->>'reference')) not between 3 and 160
      or concat(item->>'reference',item->>'description') ~ '[[:cntrl:]]'
      then raise exception 'Check the amount, description and reference of each one-time item.' using errcode='22023'; end if;
    ref:=lower(regexp_replace(btrim(item->>'reference'),'[[:space:]]+',' ','g'));
    if ref=any(seen) or ref like 'mudflap:%' or ref like 'weekly/%' or
       exists(select from rr_lease_private.freight_current_weeks w cross join lateral jsonb_array_elements(w.snapshot->'extras') a
         where w.operator_id=p_operator_id and w.week_start<>p_week
           and lower(regexp_replace(btrim(a->>'reference'),'[[:space:]]+',' ','g'))=ref)
       or exists(select from public.rr_lease_ledger_entries e where e.operator_id=p_operator_id and e.status<>'VOID'
         and lower(regexp_replace(btrim(e.source_reference),'[[:space:]]+',' ','g'))=ref)
       then raise exception 'This reference is reserved or already counted. Check the original entry.' using errcode='23505'; end if;
    seen:=array_append(seen,ref);
    clean:=clean||jsonb_build_array(jsonb_build_object('kind',item->>'kind','reference',btrim(item->>'reference'),
      'description',btrim(item->>'description'),'amount_cents',(item->>'amount_cents')::bigint));
  end loop;

  for k,cents in select * from (values('insurance',p_insurance_cents),('eld',p_eld_cents)) as rates(kind,amount) loop
    if cents is null then continue; end if;
    if cents not between 0 and 100000000 then raise exception 'Check the weekly amount.' using errcode='22023'; end if;
    select a into existing from jsonb_array_elements(current_week->'schedules') a where a->>'kind'=k;
    if coalesce((existing->>'weekly_cents')::bigint,0)=cents then continue; end if;
    if existing->>'source'='contract' then raise exception 'An authorized rate already covers this week.' using errcode='22023'; end if;
    if exists(select from public.rr_lease_settlements z where z.operator_id=p_operator_id and z.week_start>p_week and z.status in ('issued','paid')
      and not exists(select from rr_lease_private.freight_week_rates r where r.operator_id=p_operator_id and r.kind=k
        and r.first_week>p_week and r.first_week<=z.week_start))
      then raise exception 'A later statement is locked. Choose a new effective week.' using errcode='22023'; end if;
    insert into rr_lease_private.freight_week_rates(operator_id,kind,first_week,weekly_cents) values(p_operator_id,k,p_week,cents)
      on conflict(operator_id,kind,first_week) do update set weekly_cents=excluded.weekly_cents;
  end loop;
  updated:=public.rr_company_freight_week(p_operator_id,p_week)-array['revision','source_hash','saved_at','saved_hash'];
  if (updated-'schedules') is distinct from (current_week-array['revision','source_hash','saved_at','saved_hash','schedules'])
    then raise exception 'Sources changed during review. Refresh before saving.' using errcode='40001'; end if;
  updated:=jsonb_set(updated,'{extras}',clean);
  digest:=encode(sha256(convert_to(updated::text,'UTF8')),'hex');
  if digest=current_week->>'saved_hash' then return current_week; end if;
  insert into rr_lease_private.freight_week_drafts(operator_id,week_start,revision,actor,source_hash,snapshot)
    values(p_operator_id,p_week,p_revision+1,actor_id,digest,updated) returning saved_at into stamp;
  return updated||jsonb_build_object('revision',p_revision+1,'saved_at',stamp,'saved_hash',digest,'source_hash',digest);
end $function$;

do $guard$ begin
 if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='rr_company_delivery_date_review') is distinct from '80c9fb288896637f1f18ef9fa2919fd3'
 then raise exception 'Unexpected source revision for public.rr_company_delivery_date_review'; end if;
end $guard$;
CREATE OR REPLACE FUNCTION public.rr_company_delivery_date_review(p_operator_id uuid, p_load_id uuid, p_date date DEFAULT NULL::date, p_version timestamp with time zone DEFAULT NULL::timestamp with time zone, p_proof_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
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
    locked:=coalesce(locked,rr_lease_private.freight_cycle(l.operator_id,'delivery',l.id,suggested));
    if locked is null and suggested is not null then
      reason:=coalesce(reason,'Review the actual final unload time with accounting before assigning this Monday to a pay week.');
    end if;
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
    if locked is not null and rr_lease_private.freight_cycle(l.operator_id,'delivery',l.id,p_date) is distinct from locked then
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
end $function$;

do $guard$ begin
 if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='rr_lease_week_work_index') is distinct from '65039acf3909ed1a017ce3db41a9af03'
 then raise exception 'Unexpected source revision for public.rr_lease_week_work_index'; end if;
end $guard$;
CREATE OR REPLACE FUNCTION public.rr_lease_week_work_index(p_operator_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
             then case when l.actual_delivery_date>=date '2026-12-21' and extract(isodow from l.actual_delivery_date)=1
            then coalesce(rr_lease_private.freight_cycle(a.id,'delivery',l.id,l.actual_delivery_date),l.actual_delivery_date)
            else l.actual_delivery_date end end,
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
    select d.id,coalesce(c.week_start,case when d.issued_on>=date '2026-12-21' and extract(isodow from d.issued_on)=1
          then rr_lease_private.freight_cycle(a.id,'fuel',d.id,d.issued_on) end,d.issued_on) as date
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
$function$;

do $guard$ begin
 if (select md5(p.prosrc) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
     where n.nspname='public' and p.proname='rr_lease_week_load_preview') is distinct from '10f252586e921bc91852b06e456a3662'
 then raise exception 'Unexpected source revision for public.rr_lease_week_load_preview'; end if;
end $guard$;
CREATE OR REPLACE FUNCTION public.rr_lease_week_load_preview(p_operator_id uuid, p_week date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
routed as (
 select t.*,coalesce(case when t.actual_delivery_date>=date '2026-12-21' then t.settled_week end,rr_lease_private.freight_cycle(p_operator_id,'delivery',t.id,t.actual_delivery_date)) as cycle
 from tracked t
),
week_rows as (
  select t.*,
    case when t.status in ('delivered','closed') and
                t.actual_delivery_date is not null and t.cycle=p_week
         then 'delivered'
         when t.all_deliveries_done and t.final_done is not null then 'needs_review'
         when t.pickup_done is not null or t.status='picked_up' then 'in_transit'
         else 'assigned'
    end as week_stage
  from routed t
  where t.cycle=p_week or (t.cycle is null and t.actual_delivery_date between p_week and p_week+7)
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
$function$;


-- Run after the migration, using a migration owner. No table edits.
do $test$
declare
  item record;
begin
  for item in select * from (values
    ('2026-12-14'::date,null::timestamptz,'2026-12-14'::date),
    ('2026-12-20',null,'2026-12-14'),
    ('2026-12-21',null,null),
    ('2026-12-21','2026-12-21T17:59:59.999999Z','2026-12-14'),
    ('2026-12-21','2026-12-21T18:00:00Z','2026-12-21'),
    ('2026-12-21','2026-12-21T13:01:00-05','2026-12-21'),
    ('2026-12-22',null,'2026-12-21'),
    ('2027-03-15','2027-03-15T16:59:59Z','2027-03-08'),
    ('2027-03-15','2027-03-15T17:00:00Z','2027-03-15'),
    ('2027-11-08','2027-11-08T17:59:59Z','2027-11-01'),
    ('2027-11-08','2027-11-08T18:00:00Z','2027-11-08')
  ) t(day_,event_,expected) loop
    if rr_lease_private.freight_cycle_day(item.day_,item.event_) is distinct from item.expected then
      raise exception 'Freight cutoff mismatch on % with %',item.day_,item.event_;
    end if;
  end loop;
  if rr_lease_private.freight_receipt_instant('2026-11-30','2026-11-30T12:00:00') is not null
     or rr_lease_private.freight_receipt_instant('2026-11-30','2026-12-01T12:00:00Z') is not null then
    raise exception 'Reject ambiguous receipt clocks';
  end if;
end $test$;
