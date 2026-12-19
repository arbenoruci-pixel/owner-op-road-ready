-- Preserve the existing office authorization, version lock, identity and billing checks.
-- Only validate changes to the stop clocks. No data rewrite.
CREATE OR REPLACE FUNCTION public.rr_company_edit_load(p_operator_id uuid, p_load_id uuid, p_version timestamp with time zone, p_changes jsonb)
 RETURNS timestamp with time zone
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  l public.rr_lease_loads; candidate public.rr_lease_loads; saved timestamptz;
begin
  select a.* into strict l from public.rr_lease_loads a join public.rr_lease_operators o on o.id=a.operator_id
  where a.id=p_load_id and o.id=p_operator_id and rr_lease_private.company_access(o.carrier_user_id,auth.uid()) for update of a,o;
  if l.updated_at is distinct from p_version then raise exception 'This load changed. Reopen it before saving.'; end if;
  if jsonb_typeof(p_changes) is distinct from 'object' or p_changes='{}' or
    p_changes - array['load_number','broker_name','steps','broker_rules','reefer_instructions',
    'pickup_address','pickup_number','pickup_at','pickup_timezone','delivery_address','delivery_number','delivery_at','delivery_timezone'] <> '{}' then
    raise exception 'Invalid dispatch fields'; end if;
  candidate:=jsonb_populate_record(l,p_changes);
  if p_changes ? 'broker_rules' then
    if jsonb_typeof(p_changes->'broker_rules') is distinct from 'object' or
      (p_changes->'broker_rules') - array['brokerPhone','brokerEmail','tracking','detention','layover','lumper','podDeadline','tripMileage'] <> '{}' then
      raise exception 'Invalid broker fields'; end if;
    
    if candidate.broker_rules ? 'tripMileage' then
      declare m jsonb:=candidate.broker_rules->'tripMileage'; addresses jsonb;
      begin
        if jsonb_typeof(m) is distinct from 'object' or (m - array['loaded','empty']) <> '{}' then
          raise exception 'Invalid trip mileage';
        end if;
        if exists (select from jsonb_each(m) p where jsonb_typeof(p.value)<>'number'
          or p.value::text !~ '^[0-9]{1,5}$' or (p.key='loaded' and p.value='0'::jsonb)) then
          raise exception 'Enter whole trip miles';
        end if;
        select jsonb_agg(coalesce(s->>'address',s->>'place','') order by ord) into addresses
          from rr_lease_private.route_stops(candidate) with ordinality r(s,ord);
        candidate.broker_rules:=jsonb_set(candidate.broker_rules,'{tripMileage}',m || jsonb_build_object('stops',addresses));
      end;
    end if;
    candidate.broker_rules:=l.broker_rules || candidate.broker_rules;
  
  end if;
  -- Physical history, offline arrival receipts and original paperwork are keyed to these stops.
  if (select array_agg(s->>'key' order by ord) from rr_lease_private.route_stops(l) with ordinality r(s,ord))
     is distinct from (select array_agg(s->>'key' order by ord) from rr_lease_private.route_stops(candidate) with ordinality r(s,ord)) then
    raise exception 'Stop identities changed. Refresh the route before saving.'; end if;
  -- Do not block a contact-only edit on legacy, unzoned paperwork.
  -- A clock edit must pass the same chronology gate as a new dispatch.
  if (candidate.pickup_at,candidate.delivery_at,candidate.pickup_timezone,candidate.delivery_timezone)
       is distinct from (l.pickup_at,l.delivery_at,l.pickup_timezone,l.delivery_timezone)
     or (select jsonb_agg(jsonb_build_array(s->>'at',s->>'zone') order by ord)
           from rr_lease_private.route_stops(candidate) with ordinality r(s,ord))
       is distinct from (select jsonb_agg(jsonb_build_array(s->>'at',s->>'zone') order by ord)
           from rr_lease_private.route_stops(l) with ordinality r(s,ord)) then
    declare
      stop_ jsonb; stamp_ text; zone_ text; prior_ timestamptz; instant_ timestamptz;
    begin
      if exists (
        select from jsonb_each_text(p_changes) p
          where p.key in ('pickup_at','delivery_at') and p.value is not null
            and p.value !~* '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$'
      ) then raise exception 'An appointment must include its UTC offset.' using errcode='22023'; end if;
      if candidate.pickup_at > candidate.delivery_at then
        raise exception 'Check the appointment times and stop order.' using errcode='22023';
      end if;
      for stop_ in select s from rr_lease_private.route_stops(candidate) with ordinality r(s,ord) order by ord loop
        stamp_ := nullif(stop_->>'at','');
        zone_ := nullif(stop_->>'zone','');
        if zone_ is not null and (zone_ !~ '^(America/|UTC$)' or not exists (
          select from pg_catalog.pg_timezone_names z where z.name=zone_
        )) then raise exception 'Check the local stop time zone.' using errcode='22023'; end if;
        if stamp_ is null then continue; end if;
        if zone_ is null or stamp_ !~* '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2})$' then
          raise exception 'Appointments need an explicit offset and time zone.' using errcode='22023';
        end if;
        instant_ := stamp_::timestamptz;
        if instant_ < prior_ then
          raise exception 'Check the appointment times and stop order.' using errcode='22023';
        end if;
        prior_ := instant_;
      end loop;
    end;
  end if;
  update public.rr_lease_loads set load_number=candidate.load_number,broker_name=candidate.broker_name,
    reefer_instructions=candidate.reefer_instructions,steps=candidate.steps,broker_rules=candidate.broker_rules,
    pickup_address=candidate.pickup_address,pickup_number=candidate.pickup_number,pickup_at=candidate.pickup_at,pickup_timezone=candidate.pickup_timezone,
    delivery_address=candidate.delivery_address,delivery_number=candidate.delivery_number,delivery_at=candidate.delivery_at,delivery_timezone=candidate.delivery_timezone
    where id=l.id returning updated_at into saved;
  return saved;
end $function$;
