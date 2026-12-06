begin;
set local lock_timeout='4s';

-- Office milestones for invoices sent outside the in-app claim flow.
-- Never manufacture a factoring claim, POD approval or settlement entry.
create table rr_lease_private.company_billing_events(
  load_id uuid not null references public.rr_lease_loads(id),
  revision integer not null check(revision>0),
  carrier_user_id uuid not null,
  actor uuid,
  status text not null check(status in ('none','invoiced','paid')),
  invoice_number text check(invoice_number ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$'),
  amount_cents bigint not null check(amount_cents>0),
  invoiced_at timestamptz,
  paid_at timestamptz,
  source text not null check(source in ('manual','outlook','factoring')),
  sent_reference text,
  receipt_reference text,
  received_at timestamptz,
  recorded_at timestamptz not null default clock_timestamp(),
  primary key(load_id,revision),
  check((status='none')=(invoiced_at is null) and (status='paid')=(paid_at is not null)),
  check(status<>'none' or invoice_number is null),
  check(paid_at is null or paid_at>=invoiced_at),
  check(actor is not null or (source='outlook' and status='invoiced' and nullif(btrim(sent_reference),'') is not null))
);
alter table rr_lease_private.company_billing_events enable row level security;
revoke all on rr_lease_private.company_billing_events from public,anon,authenticated,service_role;
create index rr_company_invoice_lookup on rr_lease_private.company_billing_events(carrier_user_id,upper(invoice_number));
create view rr_lease_private.current_company_billing as
 select distinct on (load_id) * from rr_lease_private.company_billing_events order by load_id,revision desc;
revoke all on rr_lease_private.current_company_billing from public,anon,authenticated,service_role;

-- A saved draft, email request or claim still in flight is not proof of submission.
-- Only verified, matched and unreversed funding can supply an automatic Paid badge.
create function public.rr_company_billing_status(p_load_ids uuid[])
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare result jsonb;
begin
  if cardinality(p_load_ids)>200 then raise exception 'Too many loads' using errcode='22023'; end if;
  with scope as materialized (
    select l.id,l.operator_id,o.carrier_user_id,l.gross_cents
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=any(p_load_ids) and rr_lease_private.company_access(o.carrier_user_id,auth.uid())
      and l.billing_channel='FIRSTLINE_FACTORED' and l.load_type='FREIGHT'
      and l.cancelled_at is null and l.status in ('assigned','picked_up','delivered','closed')
  ), evidence as (
    select s.*,coalesce(b.revision,0) revision,b.source,b.paid_at manual_paid,
      coalesce(f.invoice_no,b.invoice_number) invoice_number,
      coalesce(f.amount_cents,b.amount_cents) amount_cents,
      f.status factor_status,
      case when f.status in ('sent','funded') and nullif(btrim(f.sent_reference),'') is not null
        then f.sent_at else b.invoiced_at end invoiced_at,
      case when f.status='funded' and nullif(btrim(f.funding_reference),'') is not null
        then f.funded_at end funded_at
    from scope s
    left join rr_lease_private.current_company_billing b on b.load_id=s.id and b.carrier_user_id=s.carrier_user_id
    left join public.rr_lease_factoring f on f.load_id=s.id
  ), matched as (
    select e.*,coalesce(e.funded_at,proof.paid_at) confirmed_at
    from evidence e left join lateral (
      select max(x.event_at) paid_at from public.rr_lease_factoring_events x
      where x.carrier_user_id=e.carrier_user_id and x.operator_id=e.operator_id and x.load_id=e.id
        and upper(btrim(x.invoice_reference))=upper(btrim(e.invoice_number))
        and x.event_type='FUNDING' and x.review_status='VERIFIED' and x.amount_cents=e.amount_cents
        and x.amount_cents>0 and x.event_at<=now()
        and not exists(select from public.rr_lease_factoring_events r where r.reverses_id=x.id
          and r.event_type='REVERSAL' and r.review_status='VERIFIED')
    ) proof on e.invoiced_at is not null
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'load_id',id,'revision',revision,'invoice_number',invoice_number,'invoiced_at',invoiced_at,
    'paid_at',coalesce(confirmed_at,manual_paid),
    'status',case when confirmed_at is not null or manual_paid is not null then 'paid'
                  when invoiced_at is not null then 'invoiced' else 'none' end,
    'source',case when confirmed_at is not null then 'funding' when manual_paid is not null then 'manual'
                  when factor_status is not null then 'factoring' else coalesce(source,'none') end,
    'can_edit',confirmed_at is null and coalesce(gross_cents,0)>0
      and (factor_status is null or (factor_status='sent' and invoiced_at is not null))
      and (amount_cents is null or amount_cents=gross_cents)
  ) order by id),'[]'::jsonb) into result from matched;
  return result;
end $$;

-- Manual transitions are serialized on the trip. The revision prevents a stale
-- phone from advancing or undoing a different operator's recent decision.
create function public.rr_company_mark_billing(p_load_id uuid,p_status text,p_revision integer,p_invoice_number text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor_id uuid:=auth.uid(); owner_id uuid; trip public.rr_lease_loads; current_row jsonb;
  before_status text; inv text:=nullif(btrim(p_invoice_number),''); stamp timestamptz;
  original_source text:='manual'; submitted timestamptz; result jsonb;
begin
  select o.carrier_user_id into owner_id from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id=l.operator_id where l.id=p_load_id
      and rr_lease_private.company_access(o.carrier_user_id,actor_id);
  if not found then raise exception 'Company access required' using errcode='42501'; end if;
  perform rr_lease_private.lock_company_team(owner_id);
  select l.* into trip from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
   where l.id=p_load_id and o.carrier_user_id=owner_id for update of l;
  if not found then raise exception 'Load unavailable' using errcode='42501'; end if;
  current_row:=public.rr_company_billing_status(array[p_load_id])->0;
  if current_row is null or (current_row->>'can_edit')::boolean is not true then
    raise exception 'Billing is unavailable or locked' using errcode='42501';
  end if;
  if p_revision is distinct from (current_row->>'revision')::int then
    raise exception 'Billing changed. Refresh this load.' using errcode='40001';
  end if;
  before_status:=current_row->>'status';
  if p_status is null or not ((before_status='none' and p_status='invoiced')
    or (before_status='invoiced' and p_status='paid')
    or (current_row->>'source'='manual' and ((before_status='paid' and p_status='invoiced')
       or (before_status='invoiced' and p_status='none')))) then
    raise exception 'Unsupported billing change' using errcode='22023';
  end if;
  if inv is not null and inv !~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' then
    raise exception 'Invalid invoice number' using errcode='22023';
  end if;
  stamp:=clock_timestamp();
  if before_status='none' then
    if exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=trip.id
      and not exists(select from rr_lease_private.driver_stop_completions c
        where c.load_id=trip.id and c.stop_key=g.stop_key and c.done_at is not null)) then
      raise exception 'Complete terminal steps first';
    end if;
    if trip.status not in ('delivered','closed') and not exists (
      select from rr_lease_private.route_stops(trip) s where s->>'kind'='delivery'
    ) then raise exception 'Complete delivery first'; end if;
    if trip.status not in ('delivered','closed') and exists (
      select from rr_lease_private.route_stops(trip) s
      where s->>'kind'='delivery' and not exists (
        select from rr_lease_private.driver_stop_completions c where c.load_id=trip.id and c.stop_key=s->>'key' and c.done_at is not null
      ) and not exists (
        select from rr_lease_private.driver_stop_pods a join public.rr_lease_documents d on d.id=a.document_id and d.load_id=a.load_id
        left join public.rr_lease_mail_events m on m.document_id=d.id
        where a.load_id=trip.id and a.stop_key=s->>'key' and d.kind='pod' and d.is_current and d.is_ready and m.rejected_at is null
      )
    ) then raise exception 'Complete all deliveries first'; end if;
    if exists(select from rr_lease_private.invoice_requests where load_id=trip.id and status='sending') then
      raise exception 'Invoice request in progress. Refresh after it finishes.';
    end if;
    if inv is not null then
      perform pg_advisory_xact_lock(hashtextextended(owner_id::text||':invoice:'||upper(inv),0));
    end if;
    if inv is not null and (exists(select from rr_lease_private.current_company_billing b
       where b.carrier_user_id=owner_id and upper(b.invoice_number)=upper(inv) and b.load_id<>trip.id)
      or exists(select from public.rr_lease_factoring f join public.rr_lease_loads l on l.id=f.load_id
        join public.rr_lease_operators o on o.id=l.operator_id where o.carrier_user_id=owner_id and upper(f.invoice_no)=upper(inv))) then
      raise exception 'Invoice number already recorded on another load' using errcode='23505';
    end if;
    submitted:=stamp;
  elsif p_status='none' then
    inv:=null;
  else
    if inv is not null and inv is distinct from current_row->>'invoice_number' then
      raise exception 'Invoice changed. Refresh this load.' using errcode='40001';
    end if;
    inv:=current_row->>'invoice_number'; submitted:=(current_row->>'invoiced_at')::timestamptz;
    if before_status='paid' then
      select source into original_source from rr_lease_private.company_billing_events
        where load_id=trip.id and status='invoiced' order by revision desc limit 1;
      original_source:=coalesce(original_source,'factoring');
    end if;
  end if;
  insert into rr_lease_private.company_billing_events(load_id,revision,carrier_user_id,actor,status,invoice_number,
    amount_cents,invoiced_at,paid_at,source)
  values(trip.id,p_revision+1,owner_id,actor_id,p_status,inv,trip.gross_cents,submitted,
    case when p_status='paid' then stamp end,original_source);
  result:=public.rr_company_billing_status(array[trip.id])->0;
  if result->>'status' is distinct from p_status then raise exception 'Billing changed. Refresh.' using errcode='40001'; end if;
  return result;
end $$;

-- Preserve the invoice request's permission and delivery checks. Lock on the
-- same load for a new request so a concurrent mark cannot send a duplicate.
alter function rr_lease_private.invoice_request_context(uuid,uuid) rename to invoice_request_before_tracking;
create function rr_lease_private.invoice_request_context(p_load_id uuid,p_actor uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare original jsonb;
begin
  original:=rr_lease_private.invoice_request_before_tracking(p_load_id,p_actor);
  if original->>'status'<>'denied' and exists(select from rr_lease_private.current_company_billing b
      where b.load_id=p_load_id and b.status in ('invoiced','paid')) then
    return '{"status":"invoiced"}';
  end if;
  return original;
end $$;
revoke all on function rr_lease_private.invoice_request_context(uuid,uuid) from public,anon,authenticated,service_role;

create function rr_lease_private.guard_company_billing_send()
returns trigger language plpgsql security definer set search_path='' as $$
declare owner_id uuid;
begin
  select o.carrier_user_id into strict owner_id from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id=l.operator_id where l.id=new.load_id for update of l;
  if exists(select from rr_lease_private.current_company_billing b where b.load_id=new.load_id
      and b.status in ('invoiced','paid')) then raise exception 'Invoice already recorded'; end if;
  if tg_table_name='rr_lease_factoring' then
    perform pg_advisory_xact_lock(hashtextextended(owner_id::text||':invoice:'||upper(new.invoice_no),0));
    if exists(select from rr_lease_private.current_company_billing b where b.carrier_user_id=owner_id
       and upper(b.invoice_number)=upper(new.invoice_no)) then raise exception 'Invoice already recorded'; end if;
  end if;
  return new;
end $$;
create trigger rr_company_duplicate_request before insert on rr_lease_private.invoice_requests
  for each row execute function rr_lease_private.guard_company_billing_send();
create trigger rr_company_duplicate_claim before insert on public.rr_lease_factoring
  for each row execute function rr_lease_private.guard_company_billing_send();

-- The importer's existing rules still require independent review. A unique,
-- exact match may bind a new pending observation to an externally sent invoice.
create function rr_lease_private.match_company_billing_event()
returns trigger language plpgsql security definer set search_path='' as $$
declare candidate record;
begin
  if new.load_id is null and new.operator_id is null and new.review_status='PENDING_PROOF'
    and new.event_type in ('FUNDING','REVERSAL') and new.invoice_reference is not null and new.carrier_user_id is not null then
    select l.id,l.operator_id,count(*) over() matched into candidate
      from rr_lease_private.current_company_billing b join public.rr_lease_loads l on l.id=b.load_id
      join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=b.carrier_user_id
      where b.carrier_user_id=new.carrier_user_id and b.status in ('invoiced','paid')
        and l.billing_channel='FIRSTLINE_FACTORED' and l.load_type='FREIGHT' and l.cancelled_at is null
        and upper(b.invoice_number)=upper(btrim(new.invoice_reference))
        and not exists(select from public.rr_lease_factoring f join public.rr_lease_loads z on z.id=f.load_id
          join public.rr_lease_operators u on u.id=z.operator_id where u.carrier_user_id=b.carrier_user_id
          and upper(f.invoice_no)=upper(b.invoice_number))
      limit 1;
    if found and candidate.matched=1 then new.load_id:=candidate.id; new.operator_id:=candidate.operator_id; end if;
  end if;
  return new;
end $$;
create trigger rr_company_pending_match before insert on public.rr_lease_factoring_events
  for each row execute function rr_lease_private.match_company_billing_event();

revoke all on function rr_lease_private.match_company_billing_event(),rr_lease_private.guard_company_billing_send(),
 public.rr_company_billing_status(uuid[]),public.rr_company_mark_billing(uuid,text,integer,text)
 from public,anon,authenticated,service_role;
grant execute on function public.rr_company_billing_status(uuid[]),public.rr_company_mark_billing(uuid,text,integer,text) to authenticated;
notify pgrst,'reload schema';
commit;
