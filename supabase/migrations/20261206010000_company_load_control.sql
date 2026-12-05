begin;
set local lock_timeout='4s';

create function public.rr_company_edit_load(p_operator_id uuid,p_load_id uuid,p_version timestamptz,p_changes jsonb)
returns timestamptz language plpgsql security definer set search_path='' as $$
declare
  l public.rr_lease_loads; candidate public.rr_lease_loads; saved timestamptz;
begin
  select a.* into strict l from public.rr_lease_loads a join public.rr_lease_operators o on o.id=a.operator_id
  where a.id=p_load_id and o.id=p_operator_id and o.carrier_user_id=auth.uid() for update of a,o;
  if l.updated_at is distinct from p_version then raise exception 'This load changed. Reopen it before saving.'; end if;
  if jsonb_typeof(p_changes) is distinct from 'object' or p_changes='{}' or
    p_changes - array['load_number','broker_name','steps','broker_rules','reefer_instructions',
    'pickup_address','pickup_number','pickup_at','pickup_timezone','delivery_address','delivery_number','delivery_at','delivery_timezone'] <> '{}' then
    raise exception 'Invalid dispatch fields'; end if;
  candidate:=jsonb_populate_record(l,p_changes);
  if p_changes ? 'broker_rules' then
    if jsonb_typeof(p_changes->'broker_rules') is distinct from 'object' or
      (p_changes->'broker_rules') - array['brokerPhone','brokerEmail','tracking','detention','layover','lumper','podDeadline'] <> '{}' then
      raise exception 'Invalid broker fields'; end if;
    candidate.broker_rules:=l.broker_rules || candidate.broker_rules;
  end if;
  -- Physical history, offline arrival receipts and original paperwork are keyed to these stops.
  if (select array_agg(s->>'key' order by ord) from rr_lease_private.route_stops(l) with ordinality r(s,ord))
     is distinct from (select array_agg(s->>'key' order by ord) from rr_lease_private.route_stops(candidate) with ordinality r(s,ord)) then
    raise exception 'Stop identities changed. Refresh the route before saving.'; end if;
  update public.rr_lease_loads set load_number=candidate.load_number,broker_name=candidate.broker_name,
    reefer_instructions=candidate.reefer_instructions,steps=candidate.steps,broker_rules=candidate.broker_rules,
    pickup_address=candidate.pickup_address,pickup_number=candidate.pickup_number,pickup_at=candidate.pickup_at,pickup_timezone=candidate.pickup_timezone,
    delivery_address=candidate.delivery_address,delivery_number=candidate.delivery_number,delivery_at=candidate.delivery_at,delivery_timezone=candidate.delivery_timezone
    where id=l.id returning updated_at into saved;
  return saved;
end $$;

create function public.rr_company_move_stop_pod(p_operator_id uuid,p_load_id uuid,p_document_id uuid,p_from text,p_to text)
returns boolean language plpgsql security definer set search_path='' as $$
declare l public.rr_lease_loads;
begin
  select a.* into strict l from public.rr_lease_loads a join public.rr_lease_operators o on o.id=a.operator_id
    where a.id=p_load_id and o.id=p_operator_id and o.carrier_user_id=auth.uid() for update of a,o;
  if p_from=p_to or not exists(select from rr_lease_private.route_stops(l) s where s->>'key'=p_to and s->>'kind'='delivery') then
    raise exception 'Choose another delivery on this load'; end if;
  update rr_lease_private.driver_stop_pods set stop_key=p_to
    where load_id=l.id and stop_key=p_from and document_id=p_document_id;
  if not found then raise exception 'POD filing changed. Reopen this load.'; end if;
  return true;
end $$;
revoke all on function public.rr_company_edit_load(uuid,uuid,timestamptz,jsonb),public.rr_company_move_stop_pod(uuid,uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_edit_load(uuid,uuid,timestamptz,jsonb),public.rr_company_move_stop_pod(uuid,uuid,uuid,text,text) to authenticated;
notify pgrst,'reload schema';
commit;
