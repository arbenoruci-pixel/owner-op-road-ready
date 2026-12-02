-- Disposable database. Use a mocked push transport as in the existing arrival tests.
begin;
do $$
declare
  carrier uuid:=gen_random_uuid(); driver uuid:=gen_random_uuid();
  owned uuid:=gen_random_uuid(); leased uuid:=gen_random_uuid(); freight uuid:=gen_random_uuid();
  stop text; first_phone text:='https://web.push.apple.com/owner-det-fixture';
  other_phone text:='https://web.push.apple.com/driver-det-fixture';
  subscription jsonb:=jsonb_build_object('keys',jsonb_build_object('p256dh',repeat('a',87),'auth',repeat('a',22)));
  task record; prefs jsonb;
begin
  insert into auth.users(id,email,email_confirmed_at) values
    (carrier,'detention-owner@example.invalid',now()),(driver,'detention-driver@example.invalid',now());
  insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,workspace_kind,company_name,driver_name,share_bps,pay_weekday)
    values (owned,carrier,null,'carrier','Owner','Owner',10000,null),(leased,carrier,driver,'leased','Leased','Leased',9200,4);
  insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,pickup_address,delivery_address)
    values (freight,owned,'Fixture broker','DET-PUSH','assigned','A','B');
  select s->>'key' into strict stop from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) s
    where l.id=freight and s->>'kind'='pickup';
  insert into rr_lease_private.driver_stop_arrivals(load_id,carrier_user_id,stop_key,kind,sole_legacy,kind_keys,stop_snapshot,driver_name,actor,arrived_at)
    values(freight,carrier,stop,'pickup',true,array[stop],'{}','Fixture owner',carrier,now()-interval '76 minutes');
  assert not has_function_privilege('authenticated','public.rr_detention_push_claim()','execute');
  assert not has_function_privilege('anon','public.rr_detention_push_subscribe(uuid,jsonb)','execute');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',driver)::text,true);
  perform public.rr_detention_push_subscribe(leased,subscription||jsonb_build_object('endpoint',other_phone));
  begin
    perform public.rr_detention_push_subscribe(owned,subscription||jsonb_build_object('endpoint',other_phone));
    raise exception 'Another driver could subscribe for the owner';
  exception when insufficient_privilege then null;end;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',carrier)::text,true);
  perform public.rr_driver_notice_push_subscribe(owned,subscription||jsonb_build_object('endpoint',first_phone));
  perform rr_lease_private.wake_load_push();
  assert not exists(select from rr_lease_private.load_push_queue where detention_arrival_id is not null);
  perform public.rr_detention_push_subscribe(owned,subscription||jsonb_build_object('endpoint',first_phone));
  perform public.rr_driver_notice_push_unsubscribe(owned,first_phone);
  prefs:=public.rr_driver_push_preferences(owned,first_phone);
  assert prefs='{"detention":true,"loads":false,"notices":false}'::jsonb;
  perform rr_lease_private.wake_load_push();
  perform rr_lease_private.wake_load_push();
  assert (select count(*) from rr_lease_private.load_push_queue where detention_arrival_id is not null)=1;
  assert not exists(select from public.rr_driver_push_claim());
  select * into strict task from public.rr_detention_push_claim();
  assert task.operator_id=owned and task.load_id=freight and task.stop_key=stop and task.endpoint=first_phone;
  assert not exists(select from public.rr_detention_push_claim());
  perform public.rr_load_push_finish(task.job,task.token,503);
  update rr_lease_private.load_push_queue set due_at=now() where id=task.job;
  perform public.rr_update_driver_detention(freight,stop,null,true);
  assert not exists(select from public.rr_detention_push_claim());
end $$;
rollback;
