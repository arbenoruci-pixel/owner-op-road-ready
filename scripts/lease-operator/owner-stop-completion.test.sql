-- Run on a disposable migrated database with synthetic fleet accounts.
begin;
insert into auth.users(id,email,email_confirmed_at) values
  ('ce010000-0000-4000-a000-000000000001','owner@example.test',now()),
  ('ce010000-0000-4000-a000-000000000002','leased@example.test',now()),
  ('ce010000-0000-4000-a000-000000000003','other-carrier@example.test',now());
insert into public.rr_lease_operators(id,workspace_kind,carrier_user_id,driver_user_id,share_bps,company_name,driver_name) values
  ('ce020000-0000-4000-a000-000000000001','carrier','ce010000-0000-4000-a000-000000000001',null,10000,'Fixture','Owner'),
  ('ce020000-0000-4000-a000-000000000002','leased','ce010000-0000-4000-a000-000000000001','ce010000-0000-4000-a000-000000000002',9200,'Fixture','Driver'),
  ('ce020000-0000-4000-a000-000000000003','carrier','ce010000-0000-4000-a000-000000000003',null,10000,'Other fleet','Other owner');
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,steps) values
  ('ce030000-0000-4000-a000-000000000001','ce020000-0000-4000-a000-000000000001','Fixture','Own three-stop','assigned',
   '[{"kind":"pickup","id":"p1"},{"kind":"delivery","id":"d1"},{"kind":"delivery","id":"d2"}]'),
  ('ce030000-0000-4000-a000-000000000002','ce020000-0000-4000-a000-000000000002','Fixture','Leased','assigned','[]'),
  ('ce030000-0000-4000-a000-000000000003','ce020000-0000-4000-a000-000000000001','Fixture','Staging','staging','[]'),
  ('ce030000-0000-4000-a000-000000000004','ce020000-0000-4000-a000-000000000002','Fixture','Active leased','picked_up','[]');

-- An earlier receipt must keep its original time after a later device retries.
insert into rr_lease_private.driver_stop_completions(load_id,stop_key,done_at,actor)
select l.id,s->>'key','2026-01-01 12:00Z','ce010000-0000-4000-a000-000000000002'
  from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) s
 where l.id='ce030000-0000-4000-a000-000000000002' and s->>'kind'='delivery';

set local role authenticated;
do $$
declare
  own uuid := 'ce030000-0000-4000-a000-000000000001';
  leased uuid := 'ce030000-0000-4000-a000-000000000002';
  staging uuid := 'ce030000-0000-4000-a000-000000000003';
  active_leased uuid := 'ce030000-0000-4000-a000-000000000004';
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
  begin perform public.rr_lease_driver_stop_done(staging,public.rr_lease_driver_route(staging)->0->>'key'); assert false,'Staging stop completed';
  exception when insufficient_privilege then null; end;

  -- The driver's delivery is already done. Only this load's carrier can
  -- fill in the missing pickup while retaining its own identity.
  route := public.rr_lease_driver_route(leased);
  perform set_config('request.jwt.claims','{"sub":"ce010000-0000-4000-a000-000000000003"}',true);
  begin perform public.rr_lease_driver_stop_done(leased,route->0->>'key'); assert false,'Other carrier completed a leased stop';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims','{"sub":"ce010000-0000-4000-a000-000000000001"}',true);
  assert route->0->>'doneAt' is null;
  assert public.rr_lease_driver_stop_done(leased,route->0->>'key');
  assert public.rr_lease_driver_stop_done(leased,route->1->>'key');
  assert (public.rr_lease_driver_route(leased)->1->>'doneAt')::timestamptz = '2026-01-01 12:00Z'::timestamptz;
  assert public.rr_lease_driver_stop_done(active_leased,public.rr_lease_driver_route(active_leased)->1->>'key');

  perform set_config('request.jwt.claims','{"sub":"ce010000-0000-4000-a000-000000000002"}',true);
  begin perform public.rr_lease_driver_stop_done(own,route->0->>'key'); assert false,'Leased driver completed owner stop';
  exception when insufficient_privilege then null; end;
  assert public.rr_lease_driver_stop_done(leased,public.rr_lease_driver_route(leased)->0->>'key');
  assert public.rr_lease_driver_route(leased)->0->>'doneAt' is not null;
  assert public.rr_lease_driver_stop_done(leased,public.rr_lease_driver_route(leased)->1->>'key');
end $$;
reset role;
do $$begin
  assert (select count(*)=3 and bool_and(actor='ce010000-0000-4000-a000-000000000001'::uuid)
    from rr_lease_private.driver_stop_completions where load_id='ce030000-0000-4000-a000-000000000001');
  assert (select count(*)=2 and bool_and(status='assigned' and final_pod_id is null and settlement_id is null)
    from public.rr_lease_loads where id in ('ce030000-0000-4000-a000-000000000001','ce030000-0000-4000-a000-000000000002'));
  assert (select count(*)=1 and bool_and(actor='ce010000-0000-4000-a000-000000000001'::uuid)
    from rr_lease_private.driver_stop_completions where load_id='ce030000-0000-4000-a000-000000000004');
  assert (select count(*)=2
      and count(*) filter (where actor='ce010000-0000-4000-a000-000000000001')=1
      and count(*) filter (where actor='ce010000-0000-4000-a000-000000000002' and done_at='2026-01-01 12:00Z')=1
    from rr_lease_private.driver_stop_completions where load_id='ce030000-0000-4000-a000-000000000002');
end $$;
rollback;
