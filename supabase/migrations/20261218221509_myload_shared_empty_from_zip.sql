-- A trip planning preference. It must never write the load, its workflow
-- epochs, financial ledgers, arrival messages, or duty records.
create table rr_lease_private.load_empty_origins (
  load_id uuid primary key references public.rr_lease_loads(id) on delete cascade,
  operator_id uuid not null,
  pickup_address text,
  driver_epoch timestamptz,
  zip text check (zip ~ '^[0-9]{5}$' and zip <> '00000'),
  changed_at timestamptz not null default clock_timestamp(),
  changed_by uuid
);
create index load_empty_origins_operator on rr_lease_private.load_empty_origins(operator_id);
alter table rr_lease_private.load_empty_origins enable row level security;
revoke all on rr_lease_private.load_empty_origins from public, anon, authenticated;

-- Only these scoped RPCs access the private table. For a driver workspace
-- select by operator. The office dashboard uses its small set of active IDs.
create function public.rr_load_empty_from_zips(
  p_operator_id uuid default null, p_load_ids uuid[] default null
) returns table(load_id uuid, pickup_address text, empty_from_zip text, changed_at timestamptz)
language sql stable security definer set search_path='' as $$
  select z.load_id,z.pickup_address,z.zip,z.changed_at
  from rr_lease_private.load_empty_origins z
  join public.rr_lease_loads l on l.id=z.load_id and l.operator_id=z.operator_id
  join public.rr_lease_operators o on o.id=l.operator_id
  where (select auth.uid()) is not null
    and ((p_operator_id is not null and p_load_ids is null and z.operator_id=p_operator_id)
      or (p_operator_id is null and cardinality(p_load_ids) between 1 and 200 and z.load_id=any(p_load_ids)))
    and l.pickup_address is not distinct from z.pickup_address
    and o.arrival_driver_changed_at is not distinct from z.driver_epoch
    and l.load_type='FREIGHT' and l.cancelled_at is null and l.status<>'cancelled'
    and o.company_archived_at is null
    and (rr_lease_private.company_access(o.carrier_user_id,(select auth.uid()))
      or (o.workspace_kind='leased' and o.driver_user_id=(select auth.uid()) and l.status<>'staging'))
  order by z.changed_at desc,z.load_id
$$;
revoke all on function public.rr_load_empty_from_zips(uuid,uuid[]) from public, anon, authenticated;
grant execute on function public.rr_load_empty_from_zips(uuid,uuid[]) to authenticated;

create function public.rr_set_empty_from_zip(
  p_load_id uuid, p_operator_id uuid, p_pickup_address text, p_zip text, p_expected_zip text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  epoch timestamptz;
  prior text;
  stamp timestamptz;
begin
  if actor is null then raise insufficient_privilege; end if;
  if p_zip is not null and (p_zip !~ '^[0-9]{5}$' or p_zip='00000') then
    raise exception 'Use a five-digit ZIP' using errcode='22023';
  end if;
  -- Serialize two editors even when this trip has no previous ZIP row.
  select o.arrival_driver_changed_at into epoch
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and l.operator_id=p_operator_id
      and l.pickup_address is not distinct from p_pickup_address
      and l.load_type='FREIGHT' and l.status in ('staging','assigned','picked_up','delivered','closed')
      and l.cancelled_at is null and o.company_archived_at is null
      and (actor=o.carrier_user_id or
        (o.workspace_kind='leased' and actor=o.driver_user_id and l.status<>'staging'))
    for no key update of l for share of o;
  if not found then
    raise insufficient_privilege using message='Load unavailable or assignment changed';
  end if;
  select z.zip into prior from rr_lease_private.load_empty_origins z
    where z.load_id=p_load_id and z.operator_id=p_operator_id
      and z.pickup_address is not distinct from p_pickup_address
      and z.driver_epoch is not distinct from epoch;
  if prior is distinct from p_expected_zip and prior is distinct from p_zip then
    raise exception 'Empty origin changed. Refresh this load.' using errcode='40001';
  end if;
  -- A reset retains its timestamp so old offline snapshots cannot undo it.
  insert into rr_lease_private.load_empty_origins
    (load_id,operator_id,pickup_address,driver_epoch,zip,changed_by)
    values (p_load_id,p_operator_id,p_pickup_address,epoch,p_zip,actor)
    on conflict(load_id) do update set
      operator_id=excluded.operator_id,pickup_address=excluded.pickup_address,
      driver_epoch=excluded.driver_epoch,zip=excluded.zip,
      changed_at=clock_timestamp(),changed_by=excluded.changed_by
    returning changed_at into stamp;
  return jsonb_build_object('load_id',p_load_id,'pickup_address',p_pickup_address,
    'empty_from_zip',p_zip,'changed_at',stamp);
end
$$;
revoke all on function public.rr_set_empty_from_zip(uuid,uuid,text,text,text) from public, anon, authenticated;
grant execute on function public.rr_set_empty_from_zip(uuid,uuid,text,text,text) to authenticated;
notify pgrst, 'reload schema';
