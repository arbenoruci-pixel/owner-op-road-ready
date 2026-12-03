-- Run on a disposable migrated database. Both drivers have synthetic identities.
begin;
insert into auth.users(id,email,email_confirmed_at) values
  ('ce010000-0000-4000-a000-000000000001','owner@example.test',now()),
  ('ce010000-0000-4000-a000-000000000002','leased@example.test',now());
insert into public.rr_lease_operators(id,workspace_kind,carrier_user_id,driver_user_id,share_bps,company_name,driver_name) values
  ('ce020000-0000-4000-a000-000000000001','carrier','ce010000-0000-4000-a000-000000000001',null,10000,'Fixture','Owner'),
  ('ce020000-0000-4000-a000-000000000002','leased','ce010000-0000-4000-a000-000000000001','ce010000-0000-4000-a000-000000000002',9200,'Fixture','Driver');
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,steps) values
  ('ce030000-0000-4000-a000-000000000001','ce020000-0000-4000-a000-000000000001','Fixture','Own three-stop','assigned',
   '[{"kind":"pickup","id":"p1"},{"kind":"delivery","id":"d1"},{"kind":"delivery","id":"d2"}]'),
  ('ce030000-0000-4000-a000-000000000002','ce020000-0000-4000-a000-000000000002','Fixture','Leased','assigned','[]'),
  ('ce030000-0000-4000-a000-000000000003','ce020000-0000-4000-a000-000000000001','Fixture','Staging','staging','[]');

-- An earlier receipt must keep its original time after a later device retries.
insert into rr_lease_private.driver_stop_completions(load_id,stop_key,done_at,actor)
select l.id,s->>'key','2026-01-01 12:00Z','ce010000-0000-4000-a000-000000000002'
  from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) s
 where l.id='ce030000-0000-4000-a000-000000000002' and s->>'kind'='pickup';

set local role authenticated;
do $$
declare
  own uuid := 'ce030000-0000-4000-a000-000000000001';
  leased uuid := 'ce030000-0000-4000-a000-000000000002';
  staging uuid := 'ce030000-0000-4000-a000-000000000003';
  route jsonb;
  received text;
  i int;
begin
  assert not has_function_privilege('anon','public.rr_lease_driver_stop_done(uuid,text)','execute');
  perform set_config('request.jwt.claims','{"sub":"ce010000-0000-4000-a000-000000000001"}',true);
  route := public.rr_lease_driver_route(own);
  assert jsonb_array_length(route)=3;
  for i in 0..2 loop
    assert route->i->>'doneAt' is null;
    assert public.rr_lease_driver_stop_done(own, route->i->>'key');
    route := public.rr_lease_driver_route(own);
    received := route->i->>'doneAt';
    assert received is not null;
    assert public.rr_lease_driver_stop_done(own, route->i->>'key');
    assert public.rr_lease_driver_route(own)->i->>'doneAt'=received;
  end loop;
  begin perform public.rr_lease_driver_stop_done(own,'stale-route-key'); assert false,'Unknown stop accepted';
  exception when invalid_parameter_value then null; end;
  begin perform public.rr_lease_driver_stop_done(leased,public.rr_lease_driver_route(leased)->0->>'key'); assert false,'Dispatch completed a leased stop';
  exception when insufficient_privilege then null; end;
  begin perform public.rr_lease_driver_stop_done(staging,public.rr_lease_driver_route(staging)->0->>'key'); assert false,'Staging stop completed';
  exception when insufficient_privilege then null; end;

  perform set_config('request.jwt.claims','{"sub":"ce010000-0000-4000-a000-000000000002"}',true);
  begin perform public.rr_lease_driver_stop_done(own,route->0->>'key'); assert false,'Leased driver completed owner stop';
  exception when insufficient_privilege then null; end;
  assert public.rr_lease_driver_stop_done(leased,public.rr_lease_driver_route(leased)->0->>'key');
  assert (public.rr_lease_driver_route(leased)->0->>'doneAt')::timestamptz = '2026-01-01 12:00Z'::timestamptz;
  assert public.rr_lease_driver_stop_done(leased,public.rr_lease_driver_route(leased)->1->>'key');
end $$;
reset role;
do $$begin
  assert (select count(*)=3 and bool_and(actor='ce010000-0000-4000-a000-000000000001'::uuid)
    from rr_lease_private.driver_stop_completions where load_id='ce030000-0000-4000-a000-000000000001');
  assert (select status='assigned' and final_pod_id is null and settlement_id is null
    from public.rr_lease_loads where id='ce030000-0000-4000-a000-000000000001');
end $$;
rollback;
