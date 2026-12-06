-- Office estimates are separate from the posted ledger and immutable issued
-- statements. A draft never approves a POD, issues a check or records payment.
begin;
set local lock_timeout='4s';

create table rr_lease_private.freight_week_drafts (
  operator_id uuid not null references public.rr_lease_operators(id),
  week_start date not null check(extract(isodow from week_start)=1),
  revision integer not null check(revision>0),
  actor uuid not null,
  saved_at timestamptz not null default clock_timestamp(),
  source_hash text not null check(source_hash ~ '^[0-9a-f]{64}$'),
  snapshot jsonb not null,
  primary key(operator_id,week_start,revision)
);
create table rr_lease_private.freight_week_rates (
  operator_id uuid not null references public.rr_lease_operators(id),
  kind text not null check(kind in ('insurance','eld')),
  first_week date not null check(extract(isodow from first_week)=1),
  weekly_cents bigint not null check(weekly_cents between 0 and 100000000),
  primary key(operator_id,kind,first_week)
);
alter table rr_lease_private.freight_week_drafts enable row level security;
alter table rr_lease_private.freight_week_rates enable row level security;
revoke all on rr_lease_private.freight_week_drafts,rr_lease_private.freight_week_rates from public,anon,authenticated,service_role;
create view rr_lease_private.freight_current_weeks as
  select distinct on (operator_id,week_start) * from rr_lease_private.freight_week_drafts
  order by operator_id,week_start,revision desc;
revoke all on rr_lease_private.freight_current_weeks from public,anon,authenticated,service_role;

-- The only dates that establish delivery are its confirmed business date,
-- final-delivery completion, or, for a billed trip with all proofs, the first
-- usable POD attached at the final stop. No planned date, pickup or file resend.
create function public.rr_company_freight_week(p_operator_id uuid,p_week date)
returns jsonb language plpgsql stable security definer set search_path='' set timezone='UTC' as $$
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
      and (l.settlement_id=s.id or l.actual_delivery_date>=p_week and l.actual_delivery_date<p_week+7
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
  )
  select coalesce(jsonb_agg(to_jsonb(q)-'last_done'-'last_pod'-'stops_done' order by q.delivery_date,q.id),'[]')
    into trips from selected q where q.settlement_id=s.id or (q.delivery_date>=p_week and q.delivery_date<p_week+7);

  -- The ledger already mirrors legacy adjustments. Never union them again.
  select coalesce(jsonb_agg(to_jsonb(i) order by i.purchased_on,i.id),'[]') into items from (
    select e.id,e.settlement_id,e.load_id,e.source_id,e.source_kind,e.entry_type,e.amount_cents,e.fee_bps,e.paid_by,
      e.driver_effect_cents,e.carrier_effect_cents,e.status,e.description,e.source_reference,e.source_wallet_document_id,
      e.reversal_of_id,w.issued_on purchased_on
    from public.rr_lease_ledger_entries e left join public.rr_lease_wallet_documents w
      on w.id=e.source_wallet_document_id and w.operator_id=e.operator_id
    where e.operator_id=o.id and e.settlement_id=s.id and e.status<>'VOID'
  ) i;
  select coalesce(jsonb_agg(to_jsonb(w) order by w.issued_on,w.id),'[]') into docs from (
    select f.id,f.issued_on,f.title,f.file_name,f.sha256,f.is_ready,f.is_current
    from public.rr_lease_wallet_documents f
    where f.operator_id=o.id and f.category='fuel_receipt' and f.is_current and
      ((f.issued_on>=p_week and f.issued_on<p_week+7) or exists(select from public.rr_lease_ledger_entries e
        where e.operator_id=o.id and e.settlement_id=s.id and e.source_wallet_document_id=f.id and e.status<>'VOID'))
  ) w;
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
end $$;

create function public.rr_company_save_freight_week(p_operator_id uuid,p_week date,p_revision integer,
  p_source_hash text,p_extras jsonb,p_insurance_cents bigint default null,p_eld_cents bigint default null)
returns jsonb language plpgsql security definer set search_path='' set timezone='UTC' as $$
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
end $$;
revoke all on function public.rr_company_freight_week(uuid,date),
  public.rr_company_save_freight_week(uuid,date,integer,text,jsonb,bigint,bigint) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_freight_week(uuid,date),
  public.rr_company_save_freight_week(uuid,date,integer,text,jsonb,bigint,bigint) to authenticated;
notify pgrst,'reload schema';
commit;
