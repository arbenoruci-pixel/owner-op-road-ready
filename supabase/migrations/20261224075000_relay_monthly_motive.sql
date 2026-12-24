-- Monthly Motive service for enrolled Relay operators. Enrollment is private
-- company data and is not seeded by this migration. No historical recalculation.
begin;
set local lock_timeout='4s';

create table rr_lease_private.relay_monthly_motive (
  operator_id uuid primary key references public.rr_lease_operators(id),
  first_month date not null check (extract(day from first_month)=1),
  monthly_cents bigint not null check (monthly_cents between 1 and 100000000),
  authorization_reference text not null check (length(btrim(authorization_reference))>0)
);
alter table rr_lease_private.relay_monthly_motive enable row level security;
revoke all on rr_lease_private.relay_monthly_motive from public,anon,authenticated,service_role;

-- An invoice can have many PDF revisions, but only one quote. The unique
-- index also guards against two different weeks racing for the same month.
create unique index relay_motive_once_per_month
  on rr_lease_private.relay_weeks (operator_id,(quote->>'motiveMonth'))
  where quote->>'motiveMonth' is not null;

create function rr_lease_private.relay_is_motive_charge(item jsonb, price bigint)
returns boolean language sql immutable set search_path='' as $$
  select item->>'kind'<>'credit' and (item->>'amountCents')::bigint=price and
    (item->>'kind'='eld' or
      concat_ws(' ',item->>'description',item->>'reference') ~*
        '(^|[^a-z])(motive|keep[ ._-]*truckin|e[ ._-]*l[ ._-]*d)([^a-z]|$)')
$$;

-- NULL keeps other operators and pre-enrollment weeks on existing terms.
-- Zero means that a saved check already contains the charge for this month.
-- A preview alone never consumes a month. Week starts and upload dates
-- can fall in different months than the scheduled payday.
create function rr_lease_private.relay_motive_due(op uuid, payday date)
returns bigint language sql stable set search_path='' as $$
  select case when exists (
    select from rr_lease_private.relay_weeks w
    left join rr_lease_private.relay_draft_cost_revisions r
      on r.operator_id=w.operator_id and r.report_id=w.report_id and r.draft_id=w.draft_id
    where w.operator_id=s.operator_id
      and left(w.quote->>'payDate',7)=to_char(payday,'YYYY-MM')
      and (w.quote->>'motiveMonth' is not null or (w.quote->>'eldCents')::bigint>0
        or exists (select from jsonb_array_elements(r.extras) x
          where rr_lease_private.relay_is_motive_charge(x,s.monthly_cents)))
  ) then 0::bigint else s.monthly_cents end
  from rr_lease_private.relay_monthly_motive s where s.operator_id=op and payday>=s.first_month
$$;
revoke all on function rr_lease_private.relay_motive_due(uuid,date),
  rr_lease_private.relay_is_motive_charge(jsonb,bigint) from public,anon,authenticated,service_role;

CREATE OR REPLACE FUNCTION public.rr_company_relay_quote(p_operator_id uuid, p_invoice text, p_start date, p_gross bigint, p_sha256 text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  o public.rr_lease_operators; a rr_lease_private.relay_recovery_authorizations;
  previous rr_lease_private.relay_weeks; report uuid; draft uuid; proof uuid; expected uuid;
  fee bigint; insurance bigint; eld bigint; available bigint; opening bigint:=0; rec bigint:=0;
  motive_due bigint;
  history jsonb:='[]'; model jsonb; sat date:=p_start+6; carrier text;
  review constant jsonb:='{"status":"review","message":"Review the existing report, dates and settlement history before importing this week."}';
  hold constant jsonb:='{"status":"review","message":"Check the original duplicate payment and current balance before preparing another draft."}';
begin
  select * into o from public.rr_lease_operators where id=p_operator_id and carrier_user_id=auth.uid()
    and workspace_kind='leased' and company_archived_at is null;
  if not found or not exists(select from public.rr_lease_wallet_documents where operator_id=p_operator_id
    and slot_key like 'relay.statement.%' and is_ready and is_current)
    then raise exception 'Carrier owner and existing Relay driver required' using errcode='42501'; end if;
  if p_invoice is null or p_invoice !~ '^[A-Z0-9][A-Z0-9-]{0,79}$' or p_start is null or extract(isodow from p_start)<>7
    or p_start not between date '2000-01-01' and date '2099-12-31' or p_gross is null or p_gross not between 1 and 100000000000
    or p_sha256 is null or p_sha256 !~ '^[a-f0-9]{64}$' then raise exception 'Invalid Relay report' using errcode='22023'; end if;
  select company_name into carrier from public.rr_lease_operators where carrier_user_id=auth.uid()
    and workspace_kind='carrier' and company_archived_at is null;
  if nullif(trim(carrier),'') is null then return review; end if;
  select id into report from public.rr_lease_wallet_documents where operator_id=o.id and is_current and is_ready
    and slot_key='relay.statement.'||lower(p_invoice);
  select id into draft from public.rr_lease_wallet_documents where operator_id=o.id and is_current and is_ready
    and slot_key='settlement.'||sat||'.'||lower(p_invoice);
  select * into previous from rr_lease_private.relay_weeks where operator_id=o.id and invoice_id=p_invoice;
  if previous.operator_id is not null and (previous.workbook_sha<>p_sha256 or previous.period_start<>p_start
      or (previous.quote->>'grossCents')::bigint is distinct from p_gross
      or previous.report_id is distinct from report or previous.draft_id is distinct from draft) then return review; end if;
  if report is not null and draft is not null then
    return jsonb_build_object('status','existing','reportId',report,'draftId',draft,'carrierName',carrier,'driverName',o.driver_name);
  end if;
  -- A different invoice for the same week, an unfinished pair, or a backfill
  -- could repeat charges. Require a reconciliation rather than overwriting it.
  if report is not null or draft is not null or exists(select from public.rr_lease_wallet_documents f
    join public.rr_lease_operators x on x.id=f.operator_id where x.carrier_user_id=auth.uid() and f.is_current and
      (f.slot_key='relay.statement.'||lower(p_invoice) or (x.id=o.id and (
       (f.slot_key like 'settlement.%' and (split_part(f.slot_key,'.',2)>=sat::text or split_part(f.slot_key,'.',3)=lower(p_invoice)))
       or (f.slot_key like 'relay.statement.%' and not exists(select from public.rr_lease_wallet_documents d
         where d.operator_id=o.id and d.is_current and d.slot_key like 'settlement.%' and split_part(d.slot_key,'.',3)=split_part(f.slot_key,'.',3)))))))
    or exists(select from public.rr_lease_settlements where operator_id=o.id and week_start=p_start+1)
    or exists(select from rr_lease_private.relay_weeks where operator_id=o.id and (period_start>=p_start or workbook_sha=p_sha256))
    then return review; end if;
  if sat>=(now() at time zone 'America/Chicago')::date then
    return jsonb_build_object('status','review','message','This Relay week closes at midnight Saturday night in Chicago.'); end if;
  if o.share_bps is null or o.pay_weekday is null then return review; end if;
  select coalesce(sum(weekly_cents) filter(where kind='insurance'),0),coalesce(sum(weekly_cents) filter(where kind='eld'),0)
    into insurance,eld from rr_lease_private.weekly_cost_schedules where operator_id=o.id and paid_by='carrier'
    and first_week<=p_start+1 and (last_week is null or last_week>=p_start+1);
  motive_due:=rr_lease_private.relay_motive_due(o.id,sat+1+o.pay_weekday);
  if motive_due is not null then
    if eld<>0 then
      return jsonb_build_object('status','review','message','Check overlapping weekly ELD and monthly Motive charges.');
    end if;
    eld:=motive_due;
  end if;
  fee:=round(p_gross::numeric*(10000-o.share_bps)/10000)::bigint;
  available:=p_gross-fee-insurance-eld;
  select * into a from rr_lease_private.relay_recovery_authorizations where operator_id=o.id;
  if exists(select from public.rr_lease_wallet_documents where operator_id=o.id and is_current
      and slot_key like 'reconciliation.duplicate.%' and slot_key is distinct from 'reconciliation.duplicate.'||lower(a.invoice_id))
    then return hold; end if;
  if a.operator_id is not null then
    select id into proof from public.rr_lease_wallet_documents where operator_id=o.id and is_ready and is_current
      and slot_key='reconciliation.duplicate.'||lower(a.invoice_id);
    select recovery_id into expected from rr_lease_private.relay_weeks where operator_id=o.id and recovery_id is not null
      and quote->>'recoveryInvoiceId'=a.invoice_id order by period_start desc limit 1;
    if proof is distinct from coalesce(expected,a.source_id) or sat<=a.period_end then return hold; end if;
    select a.opening_cents-coalesce(sum((quote->>'recoveryCents')::bigint),0),
      coalesce(jsonb_agg(jsonb_build_object('invoiceId',invoice_id,'periodStart',period_start,'periodEnd',period_start+6,
        'recoveryCents',(quote->>'recoveryCents')::bigint) order by period_start),'[]')
    into opening,history from rr_lease_private.relay_weeks where operator_id=o.id and recovery_id is not null
      and quote->>'recoveryInvoiceId'=a.invoice_id;
    if opening<0 or (opening>0 and exists(select from public.rr_lease_wallet_documents f where f.operator_id=o.id
      and f.is_current and f.slot_key like 'settlement.%' and split_part(f.slot_key,'.',2)>a.period_end::text
      and not exists(select from rr_lease_private.relay_weeks w where w.operator_id=o.id and w.draft_id=f.id))) then return hold; end if;
    rec:=least(greatest(available,0),opening);
  end if;
  model:=jsonb_build_object('status','preview','operatorId',o.id,'driverName',o.driver_name,'companyName',o.company_name,
    'carrierName',carrier,'payDate',sat+1+o.pay_weekday,'invoiceId',p_invoice,'periodStart',p_start,'periodEnd',sat,
    'grossCents',p_gross,'workbookSha',p_sha256,'feeBps',10000-o.share_bps,'feeCents',fee,
    'insuranceCents',insurance,'eldCents',eld,'recoveryOpeningCents',opening,'recoveryCents',rec,'recoveryRemainingCents',opening-rec,
    'recoveryInvoiceId',a.invoice_id,'recoveryPeriodStart',a.period_end-6,'recoveryPeriodEnd',a.period_end,
    'recoveryAuthorizedOn',a.authorized_on,'recoveryAuthorizedBy',a.authorized_by,'recoveryHistory',history,
    'recoveryProof',proof,'netCents',available-rec);
  if motive_due>0 then
    model:=model||jsonb_build_object('motiveMonth',to_char(sat+1+o.pay_weekday,'YYYY-MM'));
  end if;
  return model||jsonb_build_object('stamp',encode(sha256(convert_to(model::text,'UTF8')),'hex'));
end $function$;

CREATE OR REPLACE FUNCTION rr_lease_private.save_relay_draft_costs(p_actor uuid, p_operator_id uuid, p_report_id uuid, p_draft_id uuid, p_revision integer, p_stamp text, p_request_id uuid, p_extras jsonb, p_pdf text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare o public.rr_lease_operators; current_model jsonb; items jsonb; request_hash text;
  prior rr_lease_private.relay_draft_cost_revisions; net bigint; next_revision integer; bytes bytea;
  doc uuid; digest text; part integer; day date; label text;
begin
  select * into o from public.rr_lease_operators where id=p_operator_id and workspace_kind='leased'
    and company_archived_at is null and rr_lease_private.relay_cost_actor_access(carrier_user_id,p_actor);
  if not found then raise exception 'Company draft access required' using errcode='42501'; end if;
  -- This is the same carrier row locked by the import and membership routines.
  perform from public.rr_lease_operators where workspace_kind='carrier' and carrier_user_id=o.carrier_user_id for update;
  if not found then raise exception 'Company draft access required' using errcode='42501'; end if;
  perform from public.rr_lease_operators where id=o.id for update;
  if not rr_lease_private.relay_cost_actor_access(o.carrier_user_id,p_actor) then
    raise exception 'Company draft access required' using errcode='42501'; end if;
  perform from rr_lease_private.relay_weeks where operator_id=o.id and report_id=p_report_id for update;
  current_model:=rr_lease_private.relay_draft_cost_context(o.id,p_report_id,p_actor);
  if (current_model->>'editable')::boolean is not true then raise exception 'locked' using errcode='55000'; end if;
  if p_request_id is null or p_draft_id is null or p_revision is null or p_revision<0
    or p_stamp is null or p_stamp !~ '^[a-f0-9]{64}$' then raise exception 'Invalid draft request' using errcode='22023'; end if;
  items:=rr_lease_private.relay_cost_items(p_extras);
  -- Applies on both preview and commit, including later checks in the month.
  if exists (
    select from rr_lease_private.relay_monthly_motive s
    cross join lateral jsonb_array_elements(items) x
    where s.operator_id=o.id and (current_model#>>'{quote,payDate}')::date>=s.first_month
      and rr_lease_private.relay_is_motive_charge(x,s.monthly_cents)
  ) then raise exception 'duplicate' using errcode='23505'; end if;
  request_hash:=rr_lease_private.relay_cost_request_hash(o.id,p_report_id,p_draft_id,p_revision,p_stamp,p_request_id,items);
  select * into prior from rr_lease_private.relay_draft_cost_revisions where operator_id=o.id and request_id=p_request_id;
  if found then
    if prior.request_hash<>request_hash then raise exception 'duplicate' using errcode='23505'; end if;
    if prior.draft_id::text<>current_model->>'draftId' then raise exception 'stale' using errcode='40001'; end if;
    return current_model||jsonb_build_object('status','existing');
  end if;
  if p_draft_id::text<>current_model->>'draftId' or p_revision<>(current_model->>'revision')::integer
    or p_stamp<>current_model->>'stamp' then raise exception 'stale' using errcode='40001'; end if;
  if items=current_model->'extras' then return current_model||jsonb_build_object('status','existing'); end if;
  if exists(select from jsonb_array_elements(items) proposed join (
      select distinct on(report_id) report_id,extras from rr_lease_private.relay_draft_cost_revisions
      where operator_id=o.id and report_id<>p_report_id order by report_id,revision desc
    ) other_week on true cross join lateral jsonb_array_elements(other_week.extras) other_item
    where proposed->>'id'=other_item->>'id' or (proposed->>'reference'<>'' and lower(proposed->>'reference')=lower(other_item->>'reference')))
    then raise exception 'duplicate' using errcode='23505'; end if;
  select (current_model#>>'{base,netCents}')::bigint+coalesce(sum(case when x->>'kind'='credit' then 1 else -1 end*(x->>'amountCents')::bigint),0)
    into net from jsonb_array_elements(items) x;
  -- A preview holds no state. The final save repeats every check under the locks.
  if p_pdf is null then return current_model||jsonb_build_object('status','preview','extras',items,'netCents',net,'requestHash',request_hash); end if;
  if length(p_pdf)>5592408 then raise exception 'PDF too large' using errcode='22023'; end if;
  bytes:=decode(p_pdf,'base64');
  if octet_length(bytes) not between 20 and 4194304 or substring(bytes from 1 for 5)<>convert_to('%PDF-','UTF8')
    or position(convert_to('%%EOF','UTF8') in substring(bytes from greatest(1,octet_length(bytes)-63)))=0 then
    raise exception 'Invalid draft PDF' using errcode='22023'; end if;
  next_revision:=p_revision+1; digest:=encode(sha256(bytes),'hex');
  day:=greatest((now() at time zone 'America/Chicago')::date,(current_model->>'draftIssuedOn')::date);
  label:=to_char((current_model->>'periodStart')::date,'Mon FMDD, YYYY')||' – '||to_char((current_model->>'periodEnd')::date,'Mon FMDD, YYYY');
  doc:=public.rr_lease_wallet_begin(o.id,current_model->>'draftSlot','other','Draft | '||label||' · '||
    case when net<0 then '-$' else '$' end||to_char(abs(net)::numeric/100,'FM99,999,999,990.00')||' net',
    'Amazon-Settlement-Draft-'||(current_model->>'periodEnd')||'.pdf','application/pdf',octet_length(bytes),digest,
    'relay-costs:'||o.id||':'||p_report_id||':'||p_request_id,
    'One-time draft costs confirmed by company member '||p_actor||'. Original report '||p_report_id||' SHA-256 '||
      (current_model#>>'{report,sha256}')||'. Revision '||next_revision,day,null,p_draft_id);
  for part in 0..((octet_length(bytes)-1)/49152) loop
    perform public.rr_lease_wallet_put_chunk(doc,part,translate(encode(substring(bytes from part*49152+1 for 49152),'base64'),E'\n\r',''));
  end loop;
  perform public.rr_lease_wallet_finish(doc);
  if not exists(select from public.rr_lease_wallet_documents where id=doc and operator_id=o.id and is_current and is_ready
    and sha256=digest and replaces=p_draft_id) then raise exception 'Draft replacement not verified'; end if;
  insert into rr_lease_private.relay_draft_cost_revisions(operator_id,report_id,revision,previous_draft_id,draft_id,
    request_id,request_hash,actor,extras,net_cents) values(o.id,p_report_id,next_revision,p_draft_id,doc,p_request_id,request_hash,p_actor,items,net);
  -- Keep the import's exact source quote and recovery allocation. Only its live draft pointer moves.
  update rr_lease_private.relay_weeks set draft_id=doc where operator_id=o.id and report_id=p_report_id and draft_id=p_draft_id;
  if not found then raise exception 'stale' using errcode='40001'; end if;
  return rr_lease_private.relay_draft_cost_context(o.id,p_report_id,p_actor)||jsonb_build_object('status','saved');
end $function$;

commit;
