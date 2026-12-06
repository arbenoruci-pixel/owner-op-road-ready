-- Only the Narta owner may authorize dispatch. An Outlook acceptance is
-- submission evidence, never payment evidence or a change to driver earnings.
begin;
set local lock_timeout='4s';

create table rr_lease_private.company_packet_attempts (
  claim_id uuid primary key default gen_random_uuid(),
  load_id uuid not null references public.rr_lease_loads(id),
  owner_id uuid not null,
  invoice_number text not null,
  billing_revision int not null check(billing_revision>=0),
  gross_cents bigint not null check(gross_cents>0),
  freight_cents bigint not null check(freight_cents>0),
  total_cents bigint not null check(total_cents>=freight_cents),
  extra_cents bigint generated always as (total_cents-freight_cents) stored,
  packet_sha256 text not null check(packet_sha256 ~ '^[0-9a-f]{64}$'),
  sources jsonb not null,
  receipts jsonb not null,
  status text not null default 'sending' check(status in ('sending','accepted','retry','review')),
  claimed_at timestamptz not null default clock_timestamp(),
  reconciled_by uuid,
  reconciliation_reference text,
  finished_at timestamptz
);
alter table rr_lease_private.company_packet_attempts enable row level security;
revoke all on rr_lease_private.company_packet_attempts from public,anon,authenticated,service_role;
create unique index packet_reserved_load on rr_lease_private.company_packet_attempts(load_id) where status<>'retry';
create unique index packet_reserved_invoice on rr_lease_private.company_packet_attempts(owner_id,upper(invoice_number)) where status<>'retry';
create index packet_by_load on rr_lease_private.company_packet_attempts(load_id,claimed_at desc);

-- Reuse the installed projection, including the rate, POD decision, correction
-- and delivery coverage checks. The worker has a service JWT, so bind the
-- server-verified owner directly instead of impersonating a user's session.
do $install$
declare body text;
begin
  select prosrc into strict body from pg_proc where oid='public.rr_lease_pod_invoice_drafts(uuid,integer,uuid)'::regprocedure;
  if md5(body)<>'e62a8bd3e02b079727eee0ecf44360ae' then raise exception 'Review changed POD draft source'; end if;
  body:=replace(body,'rr_lease_private.company_access(o.carrier_user_id,auth.uid())','o.carrier_user_id=p_owner');
  execute format('create function rr_lease_private.packet_draft(p_owner uuid,p_after_load_id uuid,p_limit int,p_load_id uuid)
    returns jsonb language sql stable security invoker set search_path='''' as %L',body);
end $install$;
revoke all on function rr_lease_private.packet_draft(uuid,uuid,int,uuid) from public,anon,authenticated,service_role;

create function public.rr_company_packet_status(p_load_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare owner_id_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404'; job rr_lease_private.company_packet_attempts;
begin
  if not exists(select from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=owner_id_ and o.company_archived_at is null
      and rr_lease_private.company_access(owner_id_,auth.uid())) then return '{"status":"denied"}'; end if;
  select * into job from rr_lease_private.company_packet_attempts where load_id=p_load_id and owner_id=owner_id_
    order by (status<>'retry') desc,claimed_at desc limit 1;
  return jsonb_build_object('owner',auth.uid()=owner_id_,'total_cents',job.total_cents,
    'claim_id',case when auth.uid()=owner_id_ and (job.status='review' or
      (job.status='sending' and job.claimed_at<=now()-interval '5 minutes')) then job.claim_id end,'status',
    case when job.status='sending' and job.claimed_at<=now()-interval '5 minutes' then 'review' else coalesce(job.status,'none') end);
end $$;
revoke all on function public.rr_company_packet_status(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_packet_status(uuid) to authenticated;

-- The first source must be the single current rate confirmation. Then every
-- distinct covered POD must be present, followed only by identified receipts.
create function rr_lease_private.packet_sources_ok(trip public.rr_lease_loads,owner_id_ uuid,draft jsonb,packet jsonb)
returns boolean language plpgsql stable set search_path='' as $$
declare
  src jsonb; rec jsonb; docs jsonb:=packet->'sources'; fees jsonb:=packet->'receipts';
  proof_ids text[]; source_ids text[]; source_hashes text[]; refs text[]:='{}'; ids text[]:='{}';
  doc public.rr_lease_documents; rev int; checked int:=0; ref text; extras bigint:=0;
begin
  if jsonb_typeof(docs) is distinct from 'array' or jsonb_typeof(fees) is distinct from 'array'
    or jsonb_array_length(docs)<2 or (draft#>>'{deliveries,total}')::int is distinct from
       (select count(*)::int from rr_lease_private.route_stops(trip) s where s->>'kind'='delivery')
    or draft#>>'{deliveries,covered,-1,document_id}' is distinct from trip.final_pod_id::text
    or (select count(*) from public.rr_lease_documents where load_id=trip.id and kind='ratecon' and is_current)<>1
    then return false; end if;
  select array_agg(distinct s->>'document_id') into proof_ids from jsonb_array_elements(draft#>'{deliveries,covered}') s;
  select array_agg(s->>'id'), array_agg(s->>'sha256') into source_ids,source_hashes from jsonb_array_elements(docs) s;
  if proof_ids is null or not proof_ids<@source_ids or cardinality(source_ids)<>(select count(distinct x) from unnest(source_ids) x)
    or cardinality(source_hashes)<>(select count(distinct x) from unnest(source_hashes) x) then return false; end if;

  for rec in select * from jsonb_array_elements(fees) loop
    if coalesce(rec->>'docId','')='' or not (rec->>'docId'=any(source_ids)) or rec->>'docId'=any(ids)
      or not coalesce((rec->>'payer'='broker' and rec->>'treatment'='records') or
        (rec->>'payer'='carrier' and rec->>'treatment' in ('included','reimburse')),false)
      or coalesce(rec->>'cents','') !~ '^[1-9][0-9]{0,10}$' then return false; end if;
    ids:=array_append(ids,rec->>'docId');
    ref:=regexp_replace(upper(coalesce(rec->>'reference','')),'[^A-Z0-9]','','g');
    if ref<>'' then
      if ref=any(refs) then return false; end if;
      refs:=array_append(refs,ref);
    end if;
    if rec->>'treatment'='reimburse' then
      extras:=extras+(rec->>'cents')::bigint;
      -- Serialised on the same owner lock as the claim below.
      if exists(select from rr_lease_private.company_packet_attempts a
        cross join lateral jsonb_array_elements(a.receipts) r
        cross join lateral jsonb_array_elements(a.sources) s
        where a.owner_id=owner_id_ and a.status<>'retry' and r->>'treatment'='reimburse'
          and s->>'id'=r->>'docId' and (s->>'sha256'=source_hashes[array_position(source_ids,rec->>'docId')]
            or (ref<>'' and regexp_replace(upper(r->>'reference'),'[^A-Z0-9]','','g')=ref))) then return false; end if;
    end if;
  end loop;
  if (packet->>'totalCents')::bigint is distinct from (packet->>'freightCents')::bigint+extras then return false; end if;

  for src in select * from jsonb_array_elements(docs) loop
    checked:=checked+1;
    if (src->>'sha256') !~ '^[0-9a-f]{64}$' or coalesce(src->>'revision','') !~ '^(0|[1-9][0-9]{0,8})$' then return false; end if;
    if src->>'id' ~ '^local-[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' then
      if checked<=1+cardinality(proof_ids) or src->>'revision'<>'0' or not (src->>'id'=any(ids)) then return false; end if;
      continue;
    end if;
    select d.* into doc from public.rr_lease_documents d where d.load_id=trip.id and d.id=(src->>'id')::uuid
      and d.is_ready and d.is_current and d.sha256=src->>'sha256';
    if not found then return false; end if;
    if checked=1 then
      if doc.kind<>'ratecon' or src->>'id'=any(ids) then return false; end if;
    elsif checked<=1+cardinality(proof_ids) then
      if doc.kind<>'pod' or not (src->>'id'=any(proof_ids)) or not exists(
        select from jsonb_array_elements(draft->'notifications') n where n->>'document_id'=src->>'id'
        and n->>'sha256'=doc.sha256 and n->>'review_status'='APPROVED'
        and n->>'verified_for_billing'='true' and n->>'addendum'='false') then return false; end if;
    elsif doc.kind not in ('supporting','expense') or not (src->>'id'=any(ids)) then return false; end if;
    select coalesce(max(revision),0) into rev from rr_lease_private.company_scan_versions v
      where v.document_id=doc.id and v.original_sha256=doc.sha256 and v.carrier_user_id=owner_id_ and v.load_id=trip.id;
    if (src->>'revision')::int<>rev then return false; end if;
  end loop;
  return true;
end $$;
revoke all on function rr_lease_private.packet_sources_ok(public.rr_lease_loads,uuid,jsonb,jsonb) from public,anon,authenticated,service_role;

create function public.rr_company_packet_claim(p_actor uuid,p_load_id uuid,p_packet jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  owner_id_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  trip public.rr_lease_loads; inv text; draft jsonb; active rr_lease_private.company_packet_attempts;
  claim uuid; current_row rr_lease_private.company_billing_events;
begin
  if p_actor is distinct from owner_id_ then return '{"status":"denied"}'; end if;
  perform rr_lease_private.step2c_lock_carrier(owner_id_);
  select l.* into trip from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=owner_id_ and o.company_archived_at is null for update of l for share of o;
  if not found then return '{"status":"denied"}'; end if;
  select * into active from rr_lease_private.company_packet_attempts where load_id=trip.id and status<>'retry';
  if found then return jsonb_build_object('status',case when active.status='sending' and
     active.claimed_at<=now()-interval '5 minutes' then 'review' else active.status end); end if;
  inv:='NEX-'||trip.load_number;
  if trip.status not in ('delivered','closed') or trip.cancelled_at is not null or trip.actual_delivery_date is null
    or trip.actual_delivery_date>(now() at time zone 'America/Chicago')::date
    or trip.load_type is distinct from 'FREIGHT' or trip.billing_channel is distinct from 'FIRSTLINE_FACTORED'
    or nullif(btrim(trip.broker_name),'') is null or coalesce(trip.load_number,'')!~'^[A-Za-z0-9._-]{1,60}$'
    or trip.load_number ~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
    or (p_packet->>'number') is distinct from inv
    or (p_packet->>'date') is distinct from to_char(now() at time zone 'America/Chicago','YYYY-MM-DD')
    or coalesce(p_packet->>'sha256','') !~ '^[0-9a-f]{64}$' or coalesce(trip.gross_cents,0)<=0
    or p_packet->>'grossCents' is distinct from trip.gross_cents::text
    or coalesce(p_packet->>'freightCents','') !~ '^[1-9][0-9]{0,11}$'
    or coalesce(p_packet->>'totalCents','') !~ '^[1-9][0-9]{0,11}$' then return '{"status":"stale"}'; end if;
  perform pg_advisory_xact_lock(hashtextextended(owner_id_::text||':invoice:'||upper(inv),0));
  select * into current_row from rr_lease_private.current_company_billing where load_id=trip.id;
  if coalesce(current_row.status,'none')<>'none' or current_row.invoice_number is not null
    or exists(select from rr_lease_private.current_company_billing b
      where b.carrier_user_id=owner_id_ and upper(b.invoice_number)=upper(inv))
    or exists(select from public.rr_lease_factoring f join public.rr_lease_loads l on l.id=f.load_id
      join public.rr_lease_operators o on o.id=l.operator_id where o.carrier_user_id=owner_id_
       and (f.load_id=trip.id or upper(f.invoice_no)=upper(inv)))
    or exists(select from public.rr_lease_documents d where d.load_id=trip.id and d.kind='invoice' and d.is_current)
    or exists(select from rr_lease_private.company_packet_attempts a where a.owner_id=owner_id_
      and upper(a.invoice_number)=upper(inv) and a.status<>'retry') then return '{"status":"invoiced"}'; end if;
  if coalesce(current_row.revision,0)::text is distinct from p_packet->>'revision'
    or (current_row.amount_cents is not null and current_row.amount_cents<>trip.gross_cents)
    or exists(select from rr_lease_private.invoice_requests where load_id=trip.id and status='sending')
    or exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=trip.id
      and not exists(select from rr_lease_private.driver_stop_completions c
        where c.load_id=trip.id and c.stop_key=g.stop_key and c.done_at is not null))
    or (select md5(prosrc) from pg_proc where oid=to_regprocedure('public.rr_lease_pod_invoice_drafts(uuid,integer,uuid)'))
       is distinct from 'e62a8bd3e02b079727eee0ecf44360ae' then return '{"status":"stale"}'; end if;
  draft:=rr_lease_private.packet_draft(owner_id_,null,1,trip.id)->0;
  if draft->>'status' is distinct from 'ready' or draft->>'gross_cents' is distinct from trip.gross_cents::text
    or draft->'blocking_reasons' is distinct from '[]'::jsonb
    or rr_lease_private.packet_sources_ok(trip,owner_id_,draft,p_packet) is not true then return '{"status":"stale"}'; end if;
  insert into rr_lease_private.company_packet_attempts(load_id,owner_id,invoice_number,billing_revision,
    gross_cents,freight_cents,total_cents,packet_sha256,sources,receipts)
  values(trip.id,owner_id_,inv,coalesce(current_row.revision,0),trip.gross_cents,
    (p_packet->>'freightCents')::bigint,(p_packet->>'totalCents')::bigint,p_packet->>'sha256',p_packet->'sources',p_packet->'receipts')
  returning claim_id into claim;
  return jsonb_build_object('status','claimed','claim_id',claim,'load_number',trip.load_number,'invoice_number',inv);
exception when invalid_text_representation or numeric_value_out_of_range then return '{"status":"stale"}';
end $$;

-- The existing requests and factoring claims already lock the trip first and
-- the invoice number second. Reserve both while the provider outcome is unknown.
create function rr_lease_private.guard_packet_reservation()
returns trigger language plpgsql security definer set search_path='' as $$
declare reserved rr_lease_private.company_packet_attempts; actor uuid; number_ text;
begin
  if tg_table_name='company_billing_events' then
    actor:=new.carrier_user_id; number_:=new.invoice_number;
  elsif tg_table_name='rr_lease_factoring' then
    select o.carrier_user_id into actor from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id where l.id=new.load_id;
    number_:=new.invoice_no;
  end if;
  select * into reserved from rr_lease_private.company_packet_attempts a where a.status<>'retry' and
    (a.load_id=new.load_id or (a.owner_id=actor and upper(a.invoice_number)=upper(number_))) limit 1;
  if not found then return new; end if;
  if tg_table_name='company_billing_events' and reserved.status='accepted' and reserved.load_id=new.load_id
      and reserved.owner_id=actor and reserved.invoice_number=number_ then
    if new.amount_cents=reserved.total_cents and new.status in ('invoiced','paid') then return new; end if;
  end if;
  raise exception 'An invoice is already submitted or needs reconciliation.' using errcode='40001';
end $$;
revoke all on function rr_lease_private.guard_packet_reservation() from public,anon,authenticated,service_role;
create trigger rr_packet_reserved_billing before insert on rr_lease_private.company_billing_events
  for each row execute function rr_lease_private.guard_packet_reservation();
create trigger rr_packet_reserved_claim before insert on public.rr_lease_factoring
  for each row execute function rr_lease_private.guard_packet_reservation();
create trigger rr_packet_reserved_request before insert or update of claim_id on rr_lease_private.invoice_requests
  for each row execute function rr_lease_private.guard_packet_reservation();

-- A receipt belongs only to its invoice. Keep gross/settlement math unchanged
-- and require a funding amount matching the actual submitted invoice.
do $billing$
declare fn regprocedure; body text; revised text;
begin
  fn:='public.rr_company_billing_status(uuid[])'::regprocedure;
  select prosrc into strict body from pg_proc where oid=fn;
  if md5(body)<>'2e900d9c0460beeb54a099a7247b5eb6' then raise exception 'Review changed billing status definition'; end if;
  revised:=replace(body,'s.*,coalesce(b.revision,0) revision','s.*,a.total_cents invoice_total_cents,a.gross_cents packet_gross,coalesce(b.revision,0) revision');
  revised:=replace(revised,'left join public.rr_lease_factoring f on f.load_id=s.id',
    'left join public.rr_lease_factoring f on f.load_id=s.id
     left join rr_lease_private.company_packet_attempts a on a.load_id=s.id and a.owner_id=s.carrier_user_id
       and a.status=''accepted'' and a.invoice_number=b.invoice_number and a.total_cents=b.amount_cents and f.load_id is null');
  revised:=replace(revised,'''load_id'',id,''revision'',revision','''load_id'',id,''invoice_total_cents'',invoice_total_cents,''revision'',revision');
  revised:=replace(revised,'(amount_cents is null or amount_cents=gross_cents)',
    '(case when invoice_total_cents is not null then packet_gross=gross_cents else amount_cents is null or amount_cents=gross_cents end)');
  execute replace(pg_get_functiondef(fn),body,revised);
  fn:='public.rr_company_mark_billing(uuid,text,integer,text)'::regprocedure;
  select prosrc into strict body from pg_proc where oid=fn;
  if md5(body)<>'50f21c18361842729f5e51341ff8b4cb' then raise exception 'Review changed billing transitions'; end if;
  revised:=replace(body,'p_status,inv,trip.gross_cents,submitted',
    'p_status,inv,coalesce((current_row->>''invoice_total_cents'')::bigint,trip.gross_cents),submitted');
  execute replace(pg_get_functiondef(fn),body,revised);
end $billing$;

-- Only a definitive refusal permits a fresh claim. Timeouts and ambiguous
-- responses stay reserved until the owner verifies the original in Sent Items.
create function rr_lease_private.finish_packet(p_load_id uuid,p_claim_id uuid,p_status text,p_reference text)
returns boolean language plpgsql set search_path='' as $$
declare
  owner_id_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  job rr_lease_private.company_packet_attempts;
  at_ timestamptz;
begin
  if p_status is null or p_status not in ('accepted','retry','review') then return false; end if;
  perform rr_lease_private.step2c_lock_carrier(owner_id_);
  perform 1 from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=owner_id_ and (p_reference is null or o.company_archived_at is null)
    for update of l for share of o;
  if not found then return false; end if;
  select * into job from rr_lease_private.company_packet_attempts
    where claim_id=p_claim_id and load_id=p_load_id and owner_id=owner_id_ for update;
  if not found then return false; end if;
  if p_reference is null then
    if job.status<>'sending' then return false; end if;
  elsif auth.uid() is distinct from owner_id_ or length(btrim(p_reference)) not between 8 and 500
    or p_status='review' or not (job.status='review' or
      (job.status='sending' and job.claimed_at<=now()-interval '5 minutes')) then return false;
  end if;
  at_:=clock_timestamp();
  update rr_lease_private.company_packet_attempts set status=p_status,finished_at=at_,
    reconciled_by=case when p_reference is not null then owner_id_ end,reconciliation_reference=p_reference
    where claim_id=job.claim_id;
  if p_status='accepted' then
    insert into rr_lease_private.company_billing_events(load_id,revision,carrier_user_id,actor,status,invoice_number,
      amount_cents,invoiced_at,source,sent_reference)
    values(job.load_id,job.billing_revision+1,owner_id_,owner_id_,'invoiced',job.invoice_number,job.total_cents,at_,
      'outlook',case when p_reference is null then 'Outlook accepted ' else 'Owner verified in Sent Items ' end||job.claim_id::text);
  end if;
  return true;
end $$;
revoke all on function rr_lease_private.finish_packet(uuid,uuid,text,text) from public,anon,authenticated,service_role;

create function public.rr_company_packet_finish(p_load_id uuid,p_claim_id uuid,p_status text)
returns boolean language sql security definer set search_path='' as $$
  select rr_lease_private.finish_packet(p_load_id,p_claim_id,p_status,null);
$$;
revoke all on function public.rr_company_packet_claim(uuid,uuid,jsonb),public.rr_company_packet_finish(uuid,uuid,text)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_company_packet_claim(uuid,uuid,jsonb),public.rr_company_packet_finish(uuid,uuid,text)
  to service_role;

create function public.rr_company_packet_reconcile(p_load_id uuid,p_claim_id uuid,p_sent boolean,p_reference text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid
    or p_sent is null or p_reference is null then return false; end if;
  return rr_lease_private.finish_packet(p_load_id,p_claim_id,case when p_sent then 'accepted' else 'retry' end,btrim(p_reference));
end $$;
revoke all on function public.rr_company_packet_reconcile(uuid,uuid,boolean,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_packet_reconcile(uuid,uuid,boolean,text) to authenticated;
notify pgrst,'reload schema';
commit;
