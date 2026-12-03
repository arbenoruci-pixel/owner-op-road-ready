begin;
set local lock_timeout = '4s';

-- The owner explicitly starts driving their own freight; rate and paperwork review are separate.
create function public.rr_start_my_staged_freight(p_load_id uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  freight public.rr_lease_loads;
begin
  select l.* into freight
    from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id=l.operator_id
   where l.id=p_load_id and l.load_type='FREIGHT' and o.workspace_kind='carrier'
     and o.carrier_user_id=auth.uid()
   for no key update of l for share of o;

  if not found then
    raise exception 'Own freight load unavailable.' using errcode='42501';
  end if;
  if freight.status not in ('staging','assigned','picked_up') or freight.cancelled_at is not null
     or freight.actual_delivery_date is not null or freight.final_pod_id is not null then
    raise exception 'This load is no longer available to start.' using errcode='22023';
  end if;
  if freight.status in ('assigned','picked_up') then return true; end if;

  -- A status update has existing settlement/ledger triggers. Keep already-allocated
  -- staging exceptions in office review instead of running those triggers over them.
  if freight.settlement_id is not null or exists(select from public.rr_lease_ledger_entries e where e.load_id=freight.id)
     or exists(select from public.rr_lease_factoring f where f.load_id=freight.id) then
    raise exception 'This staged load has financial activity. Check it with dispatch.' using errcode='22023';
  end if;
  update public.rr_lease_loads set status='assigned' where id=freight.id;
  return true;
end $$;

revoke all on function public.rr_start_my_staged_freight(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_start_my_staged_freight(uuid) to authenticated;
notify pgrst,'reload schema';
commit;
