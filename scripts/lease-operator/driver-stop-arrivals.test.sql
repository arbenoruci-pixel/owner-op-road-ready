-- Disposable local database only; external mail/network transports are mocked.
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('b0010000-0000-4000-a000-000000000001','nartaexpress@hotmail.com',now()),
 ('b0010000-0000-4000-a000-000000000002','fixture-driver@example.invalid',now());
insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,company_name,driver_name) values
 ('b0020000-0000-4000-a000-000000000001','b0010000-0000-4000-a000-000000000001','b0010000-0000-4000-a000-000000000002','Fixture','Fixture driver');
insert into public.rr_lease_operators(id,carrier_user_id,workspace_kind,share_bps,pay_weekday,company_name,driver_name)
 values('b0020000-0000-4000-a000-000000000002','b0010000-0000-4000-a000-000000000001','carrier',10000,null,'Fixture owner','Fixture owner');
insert into rr_lease_private.pod_workflow_carriers(carrier_user_id) values ('b0010000-0000-4000-a000-000000000001');
insert into rr_lease_private.pod_office_mail_transport(project_ref,carrier_user_id) values ('ghwkcgczuwctzxsxmqzx','b0010000-0000-4000-a000-000000000001');
insert into rr_lease_private.operator_mail_sender(sender_email,pilot_email,subject_id,grant_id) values ('nartaexpress@hotmail.com','unused@example.invalid','fixture',gen_random_uuid());

insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,pickup_address,delivery_address,steps) values
 ('b0030000-0000-4000-a000-000000000001','b0020000-0000-4000-a000-000000000001','Fixture','A-1','assigned','A','C',
  '[{"type":"delivery","address":"B"},{"type":"delivery","address":"C","id":"final"}]'),
 ('b0030000-0000-4000-a000-000000000002','b0020000-0000-4000-a000-000000000002','Fixture','A-2','assigned','X','Y','[]'),
 ('b0030000-0000-4000-a000-000000000003','b0020000-0000-4000-a000-000000000001','Fixture','TEST-ARRIVAL','assigned','X','Y','[]');
insert into rr_lease_private.ratecon_test_loads(load_id) values ('b0030000-0000-4000-a000-000000000003');
-- Represent a route that was already assigned several days ago. Then book an
-- unrelated office price update while the driver's phone is disconnected.
alter table public.rr_lease_loads disable trigger rr_arrival_route_epoch;
update public.rr_lease_loads set arrival_route_changed_at=clock_timestamp()-interval '4 days'
  where id='b0030000-0000-4000-a000-000000000001';
alter table public.rr_lease_loads enable trigger rr_arrival_route_epoch;
update public.rr_lease_loads set gross_cents=1000 where id='b0030000-0000-4000-a000-000000000001';
do $$
begin
  assert has_function_privilege('authenticated','public.rr_lease_driver_stop_arrive_at(uuid,text,timestamptz)','execute');
  assert not has_function_privilege('anon','public.rr_lease_driver_stop_arrive_at(uuid,text,timestamptz)','execute');
  assert not has_function_privilege('authenticated','rr_lease_private.record_stop_arrival(uuid,text,timestamptz)','execute');
  assert not has_function_privilege('authenticated','public.rr_office_notice_claim()','execute');
end $$;

set local role authenticated;
select set_config('request.jwt.claims','{"sub":"b0010000-0000-4000-a000-000000000002"}',true);
do $$
declare lid uuid:='b0030000-0000-4000-a000-000000000001'; route jsonb; r jsonb;
begin
  route:=public.rr_lease_driver_route(lid);
  assert jsonb_array_length(route)=3 and (route->0->>'arrivalEnabled')::boolean and route->0->>'arrivedAt' is null;
  assert (route->0->>'arrivalTimeEnabled')::boolean;
  perform set_config('qa.tap',(clock_timestamp()-interval '3 days')::text,true);
  r:=public.rr_lease_driver_stop_arrive_at(lid,route->0->>'key',current_setting('qa.tap')::timestamptz);
  assert (r->>'arrivedAt')::timestamptz=current_setting('qa.tap')::timestamptz and (r->>'receivedAt')::timestamptz>(r->>'arrivedAt')::timestamptz;
  assert public.rr_lease_driver_stop_arrive_at(lid,route->0->>'key',clock_timestamp())=r;
  assert public.rr_lease_driver_route(lid)->0->>'arrivedAt'=r->>'arrivedAt';
  assert r->>'arrivedAt' is not null and r->>'officeNotice'='queued';
  assert public.rr_lease_driver_stop_arrive(lid,route->0->>'key')=(r-'receivedAt');
  begin
    perform public.rr_lease_driver_stop_arrive_at(lid,route->1->>'key',clock_timestamp()+interval '10 minutes'); assert false,'Future tap accepted';
  exception when invalid_parameter_value then if sqlerrm not like 'Check the device clock%' then raise; end if; end;
  begin
    perform public.rr_lease_driver_stop_arrive_at(lid,route->1->>'key',null); assert false,'Missing tap accepted';
  exception when invalid_parameter_value then null; end;
  perform public.rr_lease_driver_stop_arrive(lid,route->1->>'key');
  begin
    perform public.rr_lease_driver_stop_arrive(lid,'expired-key'); assert false, 'Stale key permitted';
  exception when invalid_parameter_value then null; end;
  declare fixture uuid:='b0030000-0000-4000-a000-000000000003'; fake_route jsonb:=public.rr_lease_driver_route(fixture);
  begin
    assert (fake_route->0->>'arrivalEnabled')::boolean=false;
    begin perform public.rr_lease_driver_stop_arrive(fixture,fake_route->0->>'key'); assert false,'Training sent arrival';
    exception when raise_exception then if sqlerrm not like 'Office arrival notices are unavailable%' then raise; end if; end;
  end;
  assert public.rr_lease_driver_route(lid)->1->>'doneAt' is null and public.rr_lease_driver_route(lid)->2->>'arrivedAt' is null;
  perform set_config('request.jwt.claims','{"sub":"b0010000-0000-4000-a000-000000000001"}',true);
  begin
    perform public.rr_lease_driver_stop_arrive(lid,route->0->>'key'); raise exception 'Dispatcher recorded leased driver arrival';
  exception when insufficient_privilege then null; end;
  lid:='b0030000-0000-4000-a000-000000000002';
  route:=public.rr_lease_driver_route(lid);
  r:=public.rr_lease_driver_stop_arrive_at(lid,route->1->>'key',clock_timestamp()+interval '2 minutes');
  assert r->>'arrivedAt'=r->>'receivedAt';
  perform set_config('request.jwt.claims','{"sub":"b0010000-0000-4000-a000-000000000003"}',true);
  assert public.rr_lease_driver_route(lid)='[]'::jsonb;
  begin
    perform public.rr_lease_driver_stop_arrive_at(lid,route->1->>'key',clock_timestamp()); raise exception 'Other driver recorded owner arrival';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
update public.rr_lease_loads set pickup_address='A corrected',
  steps='[{"type":"delivery","address":"B corrected"},{"type":"delivery","address":"C","id":"final"}]'
  where id='b0030000-0000-4000-a000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"b0010000-0000-4000-a000-000000000002"}',true);
do $$
declare lid uuid:='b0030000-0000-4000-a000-000000000001'; route jsonb;
begin
  route:=public.rr_lease_driver_route(lid);
  assert route->0->>'arrivedAt' is not null;
  assert public.rr_lease_driver_stop_arrive(lid,route->0->>'key')->>'officeNotice'='queued';
  begin
    perform public.rr_lease_driver_stop_arrive_at(lid,route->2->>'key',current_setting('qa.tap')::timestamptz); assert false,'Stale route accepted delayed arrival';
  exception when invalid_parameter_value then if sqlerrm not like 'Route or driver assignment changed%' then raise; end if; end;
  assert (route->1->>'arrivalNeedsReview')::boolean and not (route->2->>'arrivalNeedsReview')::boolean;
  begin
    perform public.rr_lease_driver_stop_arrive(lid,route->1->>'key'); assert false, 'Changed multi-stop unexpectedly sent a new notice';
  exception when raise_exception then if sqlerrm not like 'Route changed after arrival%' then raise; end if; end;
end $$;
reset role;
do $$
declare j jsonb; held uuid; id uuid; claim uuid; next_job jsonb;
begin
  assert (select count(*)=3 from rr_lease_private.driver_stop_arrivals);
  assert exists(select from rr_lease_private.driver_stop_arrivals where reported_at>arrived_at);
  assert exists(select from rr_lease_private.driver_stop_arrivals where reported_at is null);
  assert not exists(select from rr_lease_private.pod_mail_outbox);
  assert not exists(select from rr_lease_private.pod_invoice_drafts);
  assert not exists(select from rr_lease_private.driver_stop_completions);
  assert not exists(select from public.rr_lease_loads where status<>'assigned');
  assert not exists(select from public.rr_lease_settlements);
  j:=public.rr_office_notice_claim(); held:=(j->>'arrival_id')::uuid; claim:=(j->>'claim_id')::uuid;
  assert j->>'notice_kind'='arrival' and j->'stop'->>'number'='1';
  assert (j->>'reported_at')::timestamptz=current_setting('qa.tap')::timestamptz and (j->>'received_at')::timestamptz>(j->>'reported_at')::timestamptz;
  assert not public.rr_office_arrival_mail_advance(held,gen_random_uuid(),'sending');
  assert public.rr_office_arrival_mail_advance(held,claim,'sending');
  update rr_lease_private.driver_stop_arrivals set lease_until=now()-interval '1 second' where driver_stop_arrivals.id=held;
  next_job:=public.rr_office_notice_claim(); id:=(next_job->>'arrival_id')::uuid; claim:=(next_job->>'claim_id')::uuid;
  assert id is not null;
  assert id<>held and (select status='review' from rr_lease_private.driver_stop_arrivals a where a.id=held);
  assert public.rr_office_arrival_mail_advance(id,claim,'sending') and public.rr_office_arrival_mail_advance(id,claim,'accepted');
  assert not public.rr_office_arrival_mail_advance(id,claim,'retry');
end $$;
set local role service_role;
do $$ begin
  assert public.rr_office_notice_claim()->>'notice_kind'='arrival';
end $$;
reset role;
update public.rr_lease_operators set driver_user_id=null where id='b0020000-0000-4000-a000-000000000001';
update public.rr_lease_operators set driver_user_id='b0010000-0000-4000-a000-000000000002' where id='b0020000-0000-4000-a000-000000000001';
-- Closely spaced writes can share the same clock tick in the disposable database.
select set_config('qa.before_reassignment',(arrival_driver_changed_at-interval '1 microsecond')::text,true)
  from public.rr_lease_operators where id='b0020000-0000-4000-a000-000000000001';
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"b0010000-0000-4000-a000-000000000002"}',true);
do $$
declare lid uuid:='b0030000-0000-4000-a000-000000000001'; route jsonb:=public.rr_lease_driver_route(lid);
begin
  begin
    perform public.rr_lease_driver_stop_arrive_at(lid,route->2->>'key',current_setting('qa.before_reassignment')::timestamptz);
    assert false,'Tap from an earlier driver assignment was accepted';
  exception when invalid_parameter_value then if sqlerrm not like 'Route or driver assignment changed%' then raise; end if; end;
  perform public.rr_lease_driver_stop_done(lid,route->2->>'key');
  begin
    perform public.rr_lease_driver_stop_arrive_at(lid,route->2->>'key',clock_timestamp()); assert false, 'Completed stop sent a new arrival';
  exception when raise_exception then if sqlerrm not like 'This stop is no longer active%' then raise; end if; end;
end $$;
rollback;
