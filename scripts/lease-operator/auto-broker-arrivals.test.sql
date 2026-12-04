-- Disposable database, with the existing network wake mocked by the test harness.
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('d4000000-0000-4000-8000-000000000001','nartaexpress@hotmail.com',now()),
 ('d4000000-0000-4000-8000-000000000002','fixture-driver@example.invalid',now());
insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,company_name,driver_name) values
 ('d4000000-0000-4000-8000-000000000003','d4000000-0000-4000-8000-000000000001',
  'd4000000-0000-4000-8000-000000000002','Fixture carrier','Fixture driver');
insert into rr_lease_private.pod_workflow_carriers(carrier_user_id) values ('d4000000-0000-4000-8000-000000000001');
insert into rr_lease_private.pod_office_mail_transport(project_ref,carrier_user_id)
  values ('ghwkcgczuwctzxsxmqzx','d4000000-0000-4000-8000-000000000001');
insert into rr_lease_private.operator_mail_sender(sender_email,pilot_email,subject_id,grant_id)
  values ('nartaexpress@hotmail.com','unused@example.invalid','fixture',gen_random_uuid());
insert into public.rr_lease_loads(id,operator_id,broker_name,broker_rules,load_number,status,pickup_address,delivery_address)
  values ('d4000000-0000-4000-8000-000000000004','d4000000-0000-4000-8000-000000000003','Fixture',
    '{"brokerEmail":"fixture-broker@example.invalid"}','ARRIVAL-FIXTURE','assigned','Warehouse A','Warehouse B');
select set_config('request.jwt.claims','{"sub":"d4000000-0000-4000-8000-000000000002"}',true);

do $$
declare lid uuid:='d4000000-0000-4000-8000-000000000004'; route jsonb:=public.rr_lease_driver_route(lid);
  r jsonb; j jsonb; aid uuid; claim uuid; carrier uuid:='d4000000-0000-4000-8000-000000000001';
begin
  assert not has_function_privilege('anon','public.rr_stop_notice_claim(boolean)','execute');
  assert not has_function_privilege('authenticated','public.rr_broker_arrival_mail_advance(uuid,uuid,text,text)','execute');
  assert has_function_privilege('service_role','public.rr_stop_notice_claim(boolean)','execute');
  assert route->0->>'brokerArrivalNotice' is null and (route->0->>'autoBrokerArrivalEnabled')::boolean;
  assert has_function_privilege('authenticated','public.rr_driver_stop_arrive_notify(uuid,text,timestamptz)','execute');
  assert not has_function_privilege('anon','public.rr_driver_stop_arrive_notify(uuid,text,timestamptz)','execute');
  -- Even though the migration is present, a stale client already handling its
  -- own draft can never also enqueue a broker message. A later retry from the
  -- newer client returns that original receipt without backfilling any send.
  r:=public.rr_lease_driver_stop_arrive_at(lid,route->0->>'key',clock_timestamp());
  assert r->>'brokerArrivalNotice' is null and r->>'officeNotice'='queued';
  assert public.rr_driver_stop_arrive_notify(lid,route->0->>'key')->>'brokerArrivalNotice' is null;
  assert (select count(*)=1 from rr_lease_private.driver_stop_arrivals a where a.load_id=lid and a.broker_status is null);
  delete from rr_lease_private.driver_stop_arrivals a where a.load_id=lid;
  r:=public.rr_driver_stop_arrive_notify(lid,route->0->>'key');
  assert r->>'brokerArrivalNotice'='queued' and r->>'officeNotice'='queued';
  assert public.rr_driver_stop_arrive_notify(lid,route->0->>'key')=r;
  j:=public.rr_stop_notice_claim(false);
  assert j->>'notice_kind'='arrival';
  assert public.rr_office_arrival_mail_advance((j->>'arrival_id')::uuid,(j->>'claim_id')::uuid,'sending');
  assert public.rr_office_arrival_mail_advance((j->>'arrival_id')::uuid,(j->>'claim_id')::uuid,'accepted');
  j:=public.rr_stop_notice_claim(true); aid:=(j->>'arrival_id')::uuid; claim:=(j->>'claim_id')::uuid;
  assert j->>'notice_kind'='broker_arrival' and j->>'stop_kind'='pickup' and j->>'recipient'='fixture-broker@example.invalid';
  assert public.rr_stop_notice_claim(true) is null;
  assert not public.rr_broker_arrival_mail_advance(aid,gen_random_uuid(),'sending');
  assert public.rr_broker_arrival_mail_advance(aid,claim,'sending');
  -- An uncertain send goes to review and cannot be sent again.
  update rr_lease_private.driver_stop_arrivals set broker_lease_until=clock_timestamp()-interval '1 minute' where id=aid;
  assert public.rr_stop_notice_claim(true) is null;
  r:=public.rr_driver_stop_arrive_notify(lid,route->0->>'key');
  assert r->>'brokerArrivalNotice'='review' and r->>'officeNotice'='submitted';

  -- Changing the assigned address while the broker message is being prepared never redirects it.
  r:=public.rr_driver_stop_arrive_notify(lid,route->1->>'key');
  assert r->>'brokerArrivalNotice'='queued';
  j:=public.rr_stop_notice_claim(true); aid:=(j->>'arrival_id')::uuid; claim:=(j->>'claim_id')::uuid;
  assert j->>'stop_kind'='delivery';
  update public.rr_lease_loads set broker_rules='{"brokerEmail":"different@example.invalid"}' where id=lid;
  assert not public.rr_broker_arrival_mail_advance(aid,claim,'sending');
  assert public.rr_lease_driver_route(lid)->1->>'brokerArrivalNotice'='review';
  j:=public.rr_stop_notice_claim(false);
  assert j->>'notice_kind'='arrival' and j->>'stop_kind'='delivery';
  assert public.rr_office_arrival_mail_advance((j->>'arrival_id')::uuid,(j->>'claim_id')::uuid,'sending');
  assert public.rr_office_arrival_mail_advance((j->>'arrival_id')::uuid,(j->>'claim_id')::uuid,'accepted');
  assert public.rr_stop_notice_claim(true) is null;
  assert (select count(*)=2 from rr_lease_private.driver_stop_arrivals a where a.load_id=lid);

  -- Remove synthetic test receipts so each scenario can reuse the same fixture load.
  delete from rr_lease_private.driver_stop_arrivals a where a.load_id=lid;
  update public.rr_lease_loads set broker_rules='{"brokerEmail":null}' where id=lid;
  r:=public.rr_driver_stop_arrive_notify(lid,route->0->>'key');
  assert r->>'brokerArrivalNotice'='missing' and r->>'officeNotice'='queued';
  update public.rr_lease_loads set broker_rules='{"brokerEmail":"nartaexpress@hotmail.com"}' where id=lid;
  r:=public.rr_driver_stop_arrive_notify(lid,route->1->>'key');
  assert r->>'brokerArrivalNotice'='queued';
  for n in 1..2 loop
    j:=public.rr_stop_notice_claim(true);
    assert j->>'notice_kind'='arrival';
    assert public.rr_office_arrival_mail_advance((j->>'arrival_id')::uuid,(j->>'claim_id')::uuid,'sending');
    assert public.rr_office_arrival_mail_advance((j->>'arrival_id')::uuid,(j->>'claim_id')::uuid,'accepted');
  end loop;
  assert public.rr_stop_notice_claim(true) is null;
  assert public.rr_lease_driver_route(lid)->1->>'brokerArrivalNotice'='submitted';

  delete from rr_lease_private.driver_stop_arrivals a where a.load_id=lid;
  update public.rr_lease_loads set broker_rules='{"brokerEmail":"fixture-broker@example.invalid"}' where id=lid;
  perform public.rr_driver_stop_arrive_notify(lid,route->0->>'key');
  for n in 1..5 loop
    j:=public.rr_stop_notice_claim(true);
    assert j->>'notice_kind'='broker_arrival';
    assert public.rr_broker_arrival_mail_advance((j->>'arrival_id')::uuid,(j->>'claim_id')::uuid,'retry','explicit_rejection');
    j:=public.rr_stop_notice_claim(false);
    assert j->>'notice_kind'='arrival';
    assert public.rr_office_arrival_mail_advance((j->>'arrival_id')::uuid,(j->>'claim_id')::uuid,'retry','explicit_rejection');
    update rr_lease_private.driver_stop_arrivals set available_at=clock_timestamp(),broker_available_at=clock_timestamp()
      where load_id=lid;
  end loop;
  assert public.rr_stop_notice_claim(true) is null;
  r:=public.rr_driver_stop_arrive_notify(lid,route->0->>'key');
  assert r->>'brokerArrivalNotice'='review' and r->>'officeNotice'='review';
end $$;
rollback;
