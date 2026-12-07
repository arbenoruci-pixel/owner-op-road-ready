-- Relay statements use the existing Pay wallet. No settlement is marked paid.
begin;
set local lock_timeout='4s';
-- Enrol only a verified office instruction. Never derive a deduction from a filename.
create table rr_lease_private.relay_recovery_authorizations (
  operator_id uuid primary key references public.rr_lease_operators(id),
  source_id uuid not null unique, invoice_id text not null check(invoice_id ~ '^[A-Z0-9][A-Z0-9-]{0,79}$'),
  period_end date not null check(extract(isodow from period_end)=6),
  opening_cents bigint not null check(opening_cents between 1 and 100000000000),
  authorized_on date not null, authorized_by text not null check(length(trim(authorized_by))>0),
  foreign key(operator_id,source_id) references public.rr_lease_wallet_documents(operator_id,id)
);
create table rr_lease_private.relay_weeks (
  operator_id uuid not null references public.rr_lease_operators(id),
  invoice_id text not null, period_start date not null, workbook_sha text not null,
  report_id uuid not null, draft_id uuid not null, recovery_id uuid,
  quote jsonb not null, confirmed_by uuid not null, saved_at timestamptz not null default clock_timestamp(),
  primary key(operator_id,invoice_id), unique(operator_id,period_start), unique(operator_id,workbook_sha),
  foreign key(operator_id,report_id) references public.rr_lease_wallet_documents(operator_id,id),
  foreign key(operator_id,draft_id) references public.rr_lease_wallet_documents(operator_id,id),
  foreign key(operator_id,recovery_id) references public.rr_lease_wallet_documents(operator_id,id)
);
alter table rr_lease_private.relay_weeks enable row level security;
alter table rr_lease_private.relay_recovery_authorizations enable row level security;
revoke all on rr_lease_private.relay_weeks,rr_lease_private.relay_recovery_authorizations from public,anon,authenticated,service_role;

create function public.rr_company_relay_quote(p_operator_id uuid,p_invoice text,p_start date,p_gross bigint,p_sha256 text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  o public.rr_lease_operators; a rr_lease_private.relay_recovery_authorizations;
  previous rr_lease_private.relay_weeks; report uuid; draft uuid; proof uuid; expected uuid;
  fee bigint; insurance bigint; eld bigint; available bigint; opening bigint:=0; rec bigint:=0;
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
  return model||jsonb_build_object('stamp',encode(sha256(convert_to(model::text,'UTF8')),'hex'));
end $$;

create function rr_lease_private.relay_pdf(p_operator uuid,p_slot text,p_title text,p_filename text,p_day date,
    p_data text,p_hash text,p_replaces uuid default null)
returns uuid language plpgsql set search_path='' as $$
declare content bytea; doc uuid; digest text; part integer;
begin
  if p_data is null or length(p_data)>5592408 then raise exception 'Missing or oversized PDF'; end if;
  content:=decode(p_data,'base64');
  if octet_length(content) not between 20 and 4194304 or substring(content from 1 for 5)<>convert_to('%PDF-','UTF8')
    or position(convert_to('%%EOF','UTF8') in substring(content from greatest(1,octet_length(content)-63)))=0
    then raise exception 'Invalid Relay PDF'; end if;
  digest:=encode(sha256(content),'hex');
  doc:=public.rr_lease_wallet_begin(p_operator,p_slot,'other',p_title,p_filename,'application/pdf',octet_length(content),digest,
    'relay:'||p_operator||':'||p_slot||':'||p_hash,'Carrier owner verified driver assignment. Workbook SHA-256 '||p_hash,
    p_day,null,p_replaces);
  for part in 0..((octet_length(content)-1)/49152) loop
    perform public.rr_lease_wallet_put_chunk(doc,part,translate(encode(substring(content from 49152*part+1 for 49152),'base64'),E'\n\r',''));
  end loop;
  perform public.rr_lease_wallet_finish(doc);
  if not exists(select from public.rr_lease_wallet_documents where id=doc and is_current and is_ready and sha256=digest)
    then raise exception 'Could not verify saved Relay document'; end if;
  return doc;
end $$;

create function public.rr_company_relay_save(p_operator_id uuid,p_invoice text,p_start date,p_gross bigint,p_sha256 text,
    p_stamp text,p_confirmed boolean,p_recovery_confirmed boolean,p_report text,p_draft text,p_recovery text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); q jsonb; sat date:=p_start+6; label text; net bigint; remaining bigint;
  rd uuid; sd uuid; rec uuid; today date:=(now() at time zone 'America/Chicago')::date;
begin
  if actor is null then raise exception 'Sign in required' using errcode='42501'; end if;
  perform rr_lease_private.step2c_lock_carrier(actor);
  perform from public.rr_lease_operators where id=p_operator_id and carrier_user_id=actor for update;
  if not found then raise exception 'Carrier owner required' using errcode='42501'; end if;
  q:=public.rr_company_relay_quote(p_operator_id,p_invoice,p_start,p_gross,p_sha256);
  if q->>'status'<>'preview' then return q; end if;
  if p_confirmed is not true or p_stamp is distinct from q->>'stamp' or
    ((q->>'recoveryCents')::bigint>0 and p_recovery_confirmed is not true) then
    return jsonb_build_object('status','review','message','Refresh the report and confirm the current amounts.'); end if;
  net:=(q->>'netCents')::bigint;
  label:=to_char(p_start,'Mon FMDD, YYYY')||' – '||to_char(sat,'Mon FMDD, YYYY');
  rd:=rr_lease_private.relay_pdf(p_operator_id,'relay.statement.'||lower(p_invoice),label||' · $'||
    to_char(p_gross::numeric/100,'FM99,999,999,990.00')||' gross','Amazon-Relay-'||p_invoice||'.pdf',today,p_report,p_sha256);
  sd:=rr_lease_private.relay_pdf(p_operator_id,'settlement.'||sat||'.'||lower(p_invoice),'Draft | '||label||' · '||
    case when net<0 then '-$' else '$' end||to_char(abs(net)::numeric/100,'FM99,999,999,990.00')||' net',
    'Amazon-Settlement-Draft-'||sat||'.pdf',today,p_draft,p_sha256);
  if (q->>'recoveryCents')::bigint>0 then
    remaining:=(q->>'recoveryRemainingCents')::bigint;
    rec:=rr_lease_private.relay_pdf(p_operator_id,'reconciliation.duplicate.'||lower(q->>'recoveryInvoiceId'),
      case when remaining>0 then 'Pending deduction' else 'Allocated in drafts' end||' · Duplicate settlement payment · $'||
      to_char(remaining::numeric/100,'FM99,999,999,990.00'),'Duplicate-payment-balance-'||sat||'.pdf',
      today,p_recovery,p_sha256,(q->>'recoveryProof')::uuid);
  end if;
  insert into rr_lease_private.relay_weeks(operator_id,invoice_id,period_start,workbook_sha,report_id,draft_id,recovery_id,quote,confirmed_by)
    values(p_operator_id,p_invoice,p_start,p_sha256,rd,sd,rec,q,actor);
  return jsonb_build_object('status','saved','draftId',sd,'reportId',rd);
end $$;
revoke all on function rr_lease_private.relay_pdf(uuid,text,text,text,date,text,text,uuid) from public,anon,authenticated,service_role;
revoke all on function public.rr_company_relay_quote(uuid,text,date,bigint,text),
  public.rr_company_relay_save(uuid,text,date,bigint,text,text,boolean,boolean,text,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_relay_quote(uuid,text,date,bigint,text),
  public.rr_company_relay_save(uuid,text,date,bigint,text,text,boolean,boolean,text,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
