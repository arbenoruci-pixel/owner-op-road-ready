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
declare
  lid uuid:='d4000000-0000-4000-8000-000000000004';
  carrier uuid:='d4000000-0000-4000-8000-000000000001';
  route jsonb; r jsonb; j jsonb; aid uuid; claim uuid; old_tap timestamptz; addr text;
begin
  assert not has_function_privilege('anon','public.rr_facility_arrival_mail_advance(uuid,uuid,text,text)','execute');
  assert not has_function_privilege('authenticated','public.rr_facility_arrival_mail_advance(uuid,uuid,text,text)','execute');
  assert not has_function_privilege('authenticated','rr_lease_private.claim_facility_arrival(uuid)','execute');
  assert has_function_privilege('service_role','public.rr_facility_arrival_mail_advance(uuid,uuid,text,text)','execute');
  update public.rr_lease_loads set steps='[
    {"kind":"pickup","address":"Warehouse A","arrivalNotifyEmail":" Gate+1@Example.INVALID "},
    {"kind":"delivery","address":"Intermediate","detail":"Receiver email: passive@example.invalid"},
    {"kind":"delivery","id":"last","address":"Warehouse B","arrivalNotifyEmail":"final@example.invalid"}]' where id=lid;
  route:=public.rr_lease_driver_route(lid);
  assert jsonb_array_length(route)=3;
  assert route->0->>'arrivalNotifyEmail'='gate+1@example.invalid';
  assert route->1->>'arrivalNotifyEmail' is null;
  assert route->2->>'arrivalNotifyEmail'='final@example.invalid';
  for i in 0..2 loop
    r:=public.rr_driver_stop_arrive_notify(lid,route->i->>'key',clock_timestamp());
    assert r->>'brokerArrivalNotice'='queued' and r->>'officeNotice'='queued';
    assert (r->>'facilityArrivalNotice') is not distinct from (case when i<>1 then 'queued' end);
    assert public.rr_driver_stop_arrive_notify(lid,route->i->>'key')=r;
    j:=public.rr_stop_notice_claim(false);
    assert j->>'notice_kind'='arrival';
    assert public.rr_office_arrival_mail_advance((j->>'arrival_id')::uuid,(j->>'claim_id')::uuid,'sending');
    assert public.rr_office_arrival_mail_advance((j->>'arrival_id')::uuid,(j->>'claim_id')::uuid,'accepted');
    j:=public.rr_stop_notice_claim(true);
    assert j->>'notice_kind'='broker_arrival' and j->>'recipient'='fixture-broker@example.invalid';
    assert public.rr_broker_arrival_mail_advance((j->>'arrival_id')::uuid,(j->>'claim_id')::uuid,'sending');
    assert public.rr_broker_arrival_mail_advance((j->>'arrival_id')::uuid,(j->>'claim_id')::uuid,'accepted');
    j:=public.rr_stop_notice_claim(false);
    if i=1 then assert j is null; continue; end if;
    assert j->>'notice_kind'='facility_arrival' and j->>'recipient'=route->i->>'arrivalNotifyEmail';
    assert j->'stop'->>'address'=route->i->>'address' and not j ? 'driver' and not j ? 'document_id';
    aid:=(j->>'arrival_id')::uuid; claim:=(j->>'claim_id')::uuid;
    assert not public.rr_facility_arrival_mail_advance(aid,gen_random_uuid(),'sending');
    assert not public.rr_facility_arrival_mail_advance(aid,claim,'accepted');
    assert public.rr_stop_notice_claim(true) is null;
    if i=0 then
      assert public.rr_facility_arrival_mail_advance(aid,claim,'sending');
      assert public.rr_facility_arrival_mail_advance(aid,claim,'accepted');
      assert not public.rr_facility_arrival_mail_advance(aid,claim,'sending');
      assert public.rr_lease_driver_route(lid)->i->>'facilityArrivalNotice'='submitted';
    else
      update public.rr_lease_loads set steps=jsonb_set(steps,'{2,arrivalNotifyEmail}','"changed@example.invalid"') where id=lid;
      assert not public.rr_facility_arrival_mail_advance(aid,claim,'sending');
      assert public.rr_lease_driver_route(lid)->i->>'facilityArrivalNotice'='review';
    end if;
    assert public.rr_stop_notice_claim(false) is null;
  end loop;

  -- Changing a contact after a recorded arrival never backfills an email.
  update public.rr_lease_loads set steps=jsonb_set(steps,'{1,arrivalNotifyEmail}','"late@example.invalid"') where id=lid;
  assert public.rr_driver_stop_arrive_notify(lid,route->1->>'key')->>'facilityArrivalNotice' is null;
  assert public.rr_stop_notice_claim(true) is null;
  delete from rr_lease_private.driver_stop_arrivals where load_id=lid;
  -- No extra mail for a blank, malformed or duplicate address.
  foreach addr in array array['','  ','missing-domain','x@invalid','two@example.invalid,more@example.invalid',
    'a..b@example.invalid','a@-bad.test','nartaexpress@HOTMAIL.COM','FIXTURE-BROKER@example.invalid'] loop
    update public.rr_lease_loads set steps=jsonb_set(steps,'{0,arrivalNotifyEmail}',to_jsonb(addr)) where id=lid;
    r:=public.rr_driver_stop_arrive_notify(lid,route->0->>'key');
    assert r->>'facilityArrivalNotice' is null and r->>'brokerArrivalNotice'='queued';
    assert rr_lease_private.claim_facility_arrival(carrier) is null;
    delete from rr_lease_private.driver_stop_arrivals where load_id=lid;
  end loop;

  -- An offline tap preceding configuration cannot opt in, and older clients never request external mail.
  old_tap:=clock_timestamp();
  update public.rr_lease_loads set broker_rules='{"brokerEmail":null}',steps=jsonb_set(steps,'{0,arrivalNotifyEmail}','"gate@example.invalid"') where id=lid;
  begin
    perform public.rr_driver_stop_arrive_notify(lid,route->0->>'key',old_tap);
    assert false,'Stale offline report was sent';
  exception when invalid_parameter_value then null; end;
  r:=public.rr_lease_driver_stop_arrive_at(lid,route->0->>'key',clock_timestamp());
  assert r->>'facilityArrivalNotice' is null and r->>'brokerArrivalNotice' is null;
  assert rr_lease_private.claim_facility_arrival(carrier) is null;
  delete from rr_lease_private.driver_stop_arrivals where load_id=lid;

  -- A requested facility is independent of a missing broker, even after a known rejection.
  r:=public.rr_driver_stop_arrive_notify(lid,route->0->>'key');
  assert r->>'brokerArrivalNotice'='missing' and r->>'facilityArrivalNotice'='queued';
  j:=rr_lease_private.claim_facility_arrival(carrier);
  aid:=(j->>'arrival_id')::uuid; claim:=(j->>'claim_id')::uuid;
  assert public.rr_facility_arrival_mail_advance(aid,claim,'retry','rejected');
  assert rr_lease_private.claim_facility_arrival(carrier) is null;
  update rr_lease_private.driver_stop_arrivals set facility_available_at=clock_timestamp() where id=aid;
  j:=rr_lease_private.claim_facility_arrival(carrier);
  assert (j->>'claim_id')::uuid<>claim;
  assert public.rr_facility_arrival_mail_advance(aid,(j->>'claim_id')::uuid,'sending');
  update rr_lease_private.driver_stop_arrivals set facility_lease_until=clock_timestamp()-interval '1 minute' where id=aid;
  assert rr_lease_private.claim_facility_arrival(carrier) is null;
  assert public.rr_lease_driver_route(lid)->0->>'facilityArrivalNotice'='review';
end $$;
rollback;
