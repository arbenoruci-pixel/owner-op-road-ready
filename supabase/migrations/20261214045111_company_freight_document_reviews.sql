-- Optional owner checklist. A check is local to an exact document and week.
-- Neither the settlement calculation nor billing approval reads these rows.
begin;
set local lock_timeout='4s';

create table rr_lease_private.freight_document_reviews (
  operator_id uuid not null references public.rr_lease_operators(id),
  week_start date not null check(extract(isodow from week_start)=1),
  reviewed_by uuid not null,
  kind text not null check(kind in ('fuel','ratecon','pod')),
  document_id uuid not null,
  reviewed_at timestamptz not null default clock_timestamp(),
  primary key(operator_id,week_start,reviewed_by,kind,document_id)
);
alter table rr_lease_private.freight_document_reviews enable row level security;
revoke all on rr_lease_private.freight_document_reviews from public,anon,authenticated,service_role;

create function public.rr_company_freight_document_reviews(
  p_operator_id uuid,p_week date,p_kind text default null,p_document_id uuid default null,p_reviewed boolean default null
) returns jsonb language plpgsql security definer set search_path='' as $$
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
      and coalesce((r->>'deferred_to')::date,date_trunc('week',f.issued_on::timestamp)::date)=p_week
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
end $$;
revoke all on function public.rr_company_freight_document_reviews(uuid,date,text,uuid,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_company_freight_document_reviews(uuid,date,text,uuid,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
