-- Keep mileage with dispatch data. The ordered addresses bind an override to the route it describes.
do $migration$
declare
  fn regprocedure := 'public.rr_company_edit_load(uuid,uuid,timestamptz,jsonb)'::regprocedure;
  definition text := pg_get_functiondef(fn);
  allowlist text := $old$'lumper','podDeadline']$old$;
  merge_rules text := $old$candidate.broker_rules:=l.broker_rules || candidate.broker_rules;$old$;
begin
  if strpos(definition,allowlist)=0 or strpos(definition,merge_rules)=0 then
    raise exception 'Dispatch edit contract changed';
  end if;
  definition:=replace(definition,allowlist,$new$'lumper','podDeadline','tripMileage']$new$);
  definition:=replace(definition,merge_rules,$new$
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
  $new$);
  execute definition;
end;
$migration$;
