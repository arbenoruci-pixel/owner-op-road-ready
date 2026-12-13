-- Disposable fixture: validate access, exact scope, temperatures and append-only correction.
begin;
do $$begin
  if has_table_privilege('authenticated','rr_pickup_equipment_private.readings','SELECT') or
     has_function_privilege('anon','public.rr_pickup_equipment_get(uuid,text)','EXECUTE') or
     has_function_privilege('anon','public.rr_pickup_equipment_save(uuid,text,text,numeric,text,text,uuid)','EXECUTE')
  then raise exception 'Pickup equipment privileges are too broad';end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$declare load_ uuid:='00000000-0000-4000-8000-000000000020'; a jsonb;b jsonb;
begin
  a:=public.rr_pickup_equipment_get(load_,'pickup-1');
  if a->>'editable'<>'true' or a->'record'<>'null'::jsonb then raise exception 'Empty active pickup state invalid';end if;
  if public.rr_pickup_equipment_get(load_,'pickup-2')->>'editable'<>'false' then raise exception 'Unarrived stop editable';end if;
  a:=public.rr_pickup_equipment_save(load_,'pickup-1','reefer',-5.5,'initial','initial',null);
  if (a->'record'->>'temperatureF')::numeric<>-5.5 then raise exception 'Reefer reading changed';end if;
  b:=public.rr_pickup_equipment_save(load_,'pickup-1','reefer',-5.5,'initial','initial',null);
  if a->'record'->>'id'<>b->'record'->>'id' then raise exception 'Retry duplicated reading';end if;
  begin
    perform public.rr_pickup_equipment_save(load_,'pickup-1','dry_van',42,'initial','initial',(a->'record'->>'id')::uuid);
    raise exception 'Dry van accepted a temperature';
  exception when invalid_parameter_value then null;end;
  begin
    perform public.rr_pickup_equipment_save(load_,'pickup-1','reefer',null,'initial','initial',(a->'record'->>'id')::uuid);
    raise exception 'Reefer accepted missing temperature';
  exception when invalid_parameter_value then null;end;
  begin
    perform public.rr_pickup_equipment_save(load_,'pickup-2','dry_van',null,'initial','initial',null);
    raise exception 'Unarrived pickup accepted';
  exception when invalid_parameter_value then null;end;
  begin
    perform public.rr_pickup_equipment_save(load_,'delivery-1','dry_van',null,'initial','initial',null);
    raise exception 'Delivery accepted';
  exception when invalid_parameter_value then null;end;
  begin
    perform public.rr_pickup_equipment_save(load_,'pickup-1','reefer',35,'old','initial',(a->'record'->>'id')::uuid);
    raise exception 'Stale route version accepted';
  exception when invalid_parameter_value then null;end;
  begin
    perform public.rr_pickup_equipment_save(load_,'pickup-1','reefer',35,'initial','initial',null);
    raise exception 'Stale edit accepted';
  exception when invalid_parameter_value then null;end;
  b:=public.rr_pickup_equipment_save(load_,'pickup-1','dry_van',null,'initial','initial',(a->'record'->>'id')::uuid);
  if b->'record'->>'equipment'<>'dry_van' or b->'record'->'temperatureF'<>'null'::jsonb then raise exception 'Dry Van correction invalid';end if;
end $$;
reset role;
do $$begin
  if (select count(*) from rr_pickup_equipment_private.readings)<>2 then raise exception 'Original evidence not retained';end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
set local role authenticated;
do $$begin
  begin
    perform public.rr_pickup_equipment_get('00000000-0000-4000-8000-000000000020','pickup-1');
    raise exception 'Other user read the pickup';
  exception when insufficient_privilege then null;end;
  begin
    perform public.rr_pickup_equipment_save('00000000-0000-4000-8000-000000000020','pickup-1','dry_van',null,'initial','initial',null);
    raise exception 'Other user wrote the pickup';
  exception when insufficient_privilege then null;end;
end $$;
reset role;
update public.rr_lease_loads set route=jsonb_set(route,'{0,doneAt}','"2026-12-13T13:00:00Z"');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$declare load_ uuid:='00000000-0000-4000-8000-000000000020'; a jsonb;
begin
  a:=public.rr_pickup_equipment_get(load_,'pickup-1');
  if a->>'editable'<>'false' or a->'record'->>'equipment'<>'dry_van' then raise exception 'Completed pickup history invalid';end if;
  begin
    perform public.rr_pickup_equipment_save(load_,'pickup-1','reefer',35,'initial','initial',(a->'record'->>'id')::uuid);
    raise exception 'Completed pickup accepted a new reading';
  exception when invalid_parameter_value then null;end;
end $$;
reset role;
rollback;
