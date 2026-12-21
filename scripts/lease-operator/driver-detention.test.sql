-- Run against a disposable migrated database with mocked network, as for stop-arrival tests.
begin;
do $$
declare p jsonb:='{"kind":"pickup","key":"P"}'; d jsonb:='{"kind":"delivery","key":"D"}';
begin
  assert rr_lease_private.detention_notice_minutes('{"detention":"Notify broker by phone and email after 1.5 hours of waiting."}','[]',p)=90;
  assert rr_lease_private.detention_notice_minutes('{"detention":"With 2 free hours detention is $40/hour. Submit claim within 24 hours."}','[]',p) is null;
  assert rr_lease_private.detention_notice_minutes('{"detention":"Notify broker 1 hour before detention begins."}','[]',p) is null;
  assert rr_lease_private.detention_notice_minutes('{"detention":"Call broker after 3 hours at delivery."}','[]',p) is null;
  assert rr_lease_private.detention_notice_minutes('{"detention":"Contact broker after 30 minutes. Contact broker after 60 minutes."}','[]',p) is null;
  assert rr_lease_private.detention_notice_minutes('{"detention":"Contact the company by phone and email for delays of 1.5 hours at shipper or receiver."}','[]',p)=90;
  assert rr_lease_private.detention_notice_minutes('{"detention":"Contact the broker after 2 hours from release."}','[]',p) is null;
  assert rr_lease_private.detention_notice_minutes('{}','[]',p||'{"note":"Notify dispatch after 10 minutes of equipment inspection."}') is null;
  assert rr_lease_private.detention_notice_minutes('{"detentionNoticeMinutes":{"pickup":30,"delivery":60}}','[]',d)=60;
  assert rr_lease_private.detention_notice_minutes('{}','[{"title":"Pickup detention notice","appliesTo":"pickup","detentionNoticeMinutes":0}]',p)=0;
  assert rr_lease_private.detention_notice_minutes('{}','[{"title":"Pickup detention notice","appliesTo":"pickup","detentionNoticeMinutes":35,"stopKey":"WRONG"}]',p) is null;
  assert not has_function_privilege('anon','public.rr_driver_detention_stops(uuid)','execute');
  assert not has_function_privilege('authenticated','rr_lease_private.due_detention_stops()','execute');
  assert not has_table_privilege('authenticated','rr_lease_private.detention_stop_updates','select');
end $$;

insert into auth.users(id,email,email_confirmed_at) values
 ('c0010000-0000-4000-a000-000000000001','owner@example.invalid',now()),
 ('c0010000-0000-4000-a000-000000000002','driver@example.invalid',now()),
 ('c0010000-0000-4000-a000-000000000003','other@example.invalid',now());
insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,company_name,driver_name) values
 ('c0020000-0000-4000-a000-000000000001','c0010000-0000-4000-a000-000000000001','c0010000-0000-4000-a000-000000000002','Test driver','Test');
insert into public.rr_lease_operators(id,carrier_user_id,workspace_kind,share_bps,company_name,driver_name) values
 ('c0020000-0000-4000-a000-000000000002','c0010000-0000-4000-a000-000000000001','carrier',10000,'Test owner','Test');
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,pickup_address,delivery_address,broker_rules) values
 ('c0030000-0000-4000-a000-000000000001','c0020000-0000-4000-a000-000000000001','Test','D-1','assigned','A','B','{"detention":"Detention pays after 2 hours."}'),
 ('c0030000-0000-4000-a000-000000000002','c0020000-0000-4000-a000-000000000002','Test','D-2','picked_up','C','D','{"detention":"Contact broker after 60 minutes at delivery."}');
insert into rr_lease_private.driver_stop_arrivals(load_id,actor,carrier_user_id,kind,stop_key,sole_legacy,kind_keys,driver_name,stop_snapshot,arrived_at,reported_at)
select l.id,coalesce(o.driver_user_id,o.carrier_user_id),o.carrier_user_id,s->>'kind',s->>'key',true,array[s->>'key'],'Test',s,
  now()-interval '1 minute',case when l.load_number='D-1' then now()-interval '74 minutes' else now()-interval '45 minutes' end
from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
cross join lateral rr_lease_private.route_stops(l) s
where (l.load_number='D-1' and s->>'kind'='pickup') or (l.load_number='D-2' and s->>'kind'='delivery');

do $$begin
  assert (select count(*) from rr_lease_private.due_detention_stops())=1;
  assert (select user_id='c0010000-0000-4000-a000-000000000001' from rr_lease_private.due_detention_stops()),'Owner-driver warning starts exactly 15 minutes early';
end $$;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"c0010000-0000-4000-a000-000000000002"}',true);
do $$
declare l uuid:='c0030000-0000-4000-a000-000000000001'; r jsonb:=public.rr_driver_detention_stops(l)->0;
begin
  assert r->>'noticeSource'='company' and (r->>'checkInAt')::timestamptz=now()-interval '74 minutes';
  assert (r->>'remindAt')::timestamptz=now()+interval '1 minute';
  assert (r->>'contactedAt' is null) and not (r->>'checkInCorrected')::boolean;
  assert public.rr_driver_detention_stops('c0030000-0000-4000-a000-000000000002')='[]';
  perform set_config('qa.dt_stop',r->>'stopKey',true);
  begin
    perform public.rr_update_driver_detention(l,r->>'stopKey',now()+interval '1 minute');
    assert false,'Future check-in accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.rr_update_driver_detention(l,r->>'stopKey');
    assert false,'Blank write acknowledged broker';
  exception when invalid_parameter_value then null; end;
  r:=public.rr_update_driver_detention(l,r->>'stopKey',now()-interval '75 minutes');
  assert (r->>'remindAt')::timestamptz=now() and (r->>'checkInCorrected')::boolean;
end $$;
select set_config('request.jwt.claims','{"sub":"c0010000-0000-4000-a000-000000000003"}',true);
do $$begin
  assert public.rr_driver_detention_stops('c0030000-0000-4000-a000-000000000001')='[]';
  begin
    perform public.rr_update_driver_detention('c0030000-0000-4000-a000-000000000001',current_setting('qa.dt_stop'),null,true);
    assert false,'Unassigned user wrote an acknowledgement';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$begin
  assert (select count(*) from rr_lease_private.due_detention_stops())=2,'Corrected stop enters queue';
  assert (select reported_at=now()-interval '74 minutes' from rr_lease_private.driver_stop_arrivals where load_id='c0030000-0000-4000-a000-000000000001'),'Original tap was edited';
end $$;
-- A corrected early check-in must remain available, even when a fixed appointment
-- postpones only the company reminder. The stop key and acknowledgement stay put.
savepoint appointment_timer;
do $$
declare
  trip uuid:='c0030000-0000-4000-a000-000000000001';
  appt timestamptz:=now()+interval '1 hour';
  early timestamptz:=now()-interval '75 minutes';
  trip_stop record;
  schedule_text text;
begin
  update public.rr_lease_loads set pickup_at=appt where id=trip;
  select * into strict trip_stop from rr_lease_private.detention_stops(trip,null);
  assert trip_stop.check_in_corrected and trip_stop.check_in_at=early;
  assert not trip_stop.broker_rule and trip_stop.notify_at=appt+interval '90 minutes';
  assert not exists(select from rr_lease_private.due_detention_stops() where load_id=trip);

  update public.rr_lease_loads set broker_rules='{"detentionNoticeMinutes":{"pickup":30}}' where id=trip;
  select * into strict trip_stop from rr_lease_private.detention_stops(trip,null);
  assert trip_stop.broker_rule and trip_stop.notify_at=early+interval '30 minutes';

  update public.rr_lease_loads set broker_rules='{}',pickup_at=early-interval '10 minutes' where id=trip;
  select * into strict trip_stop from rr_lease_private.detention_stops(trip,null);
  assert trip_stop.notify_at=early+interval '90 minutes';

  foreach schedule_text in array array['FCFS','first-come first-served','9:00–11:00 AM','8 AM to noon'] loop
    update public.rr_lease_loads set pickup_at=appt,steps=jsonb_build_array(
      jsonb_build_object('title','Pickup','kind','pickup','address','A','schedule',schedule_text)) where id=trip;
    select * into strict trip_stop from rr_lease_private.detention_stops(trip,null);
    assert trip_stop.notify_at=early+interval '90 minutes',schedule_text;
  end loop;
end $$;
rollback to appointment_timer;
release savepoint appointment_timer;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"c0010000-0000-4000-a000-000000000002"}',true);
do $$declare l uuid:='c0030000-0000-4000-a000-000000000001'; k text:=current_setting('qa.dt_stop'); confirmed text;
begin
  confirmed:=public.rr_update_driver_detention(l,k,null,true)->>'contactedAt';
  assert confirmed is not null and confirmed=(public.rr_update_driver_detention(l,k,null,true)->>'contactedAt');
end $$;
reset role;
do $$begin
  assert (select count(*) from rr_lease_private.due_detention_stops())=1,'Contacted stop requeued';
end $$;
insert into rr_lease_private.driver_stop_completions(load_id,stop_key,actor)
select load_id,stop_key,actor from rr_lease_private.driver_stop_arrivals where load_id='c0030000-0000-4000-a000-000000000002';
do $$begin
  assert not exists(select from rr_lease_private.due_detention_stops()),'Completed delivery requeued';
end $$;
-- Legacy single-stop correction retains the same acknowledgement.
update public.rr_lease_loads set pickup_address='New A' where id='c0030000-0000-4000-a000-000000000001';
do $$begin
  assert (select count(*)=1 and bool_and(contacted_at is not null and stop_key<>current_setting('qa.dt_stop'))
    from rr_lease_private.detention_stops('c0030000-0000-4000-a000-000000000001',null));
end $$;
-- A different driver's account must never inherit an older arrival.
update public.rr_lease_operators set driver_user_id='c0010000-0000-4000-a000-000000000003' where id='c0020000-0000-4000-a000-000000000001';
do $$begin
  assert not exists(select from rr_lease_private.detention_stops('c0030000-0000-4000-a000-000000000001',null));
end $$;
update public.rr_lease_operators set driver_user_id='c0010000-0000-4000-a000-000000000002' where id='c0020000-0000-4000-a000-000000000001';
-- Model a fresh arrival in the restored assignment, then close its sole pickup.
update rr_lease_private.driver_stop_arrivals set arrived_at=clock_timestamp() where load_id='c0030000-0000-4000-a000-000000000001';
update public.rr_lease_loads set status='picked_up' where id='c0030000-0000-4000-a000-000000000001';
do $$begin
  assert not exists(select from rr_lease_private.detention_stops(null,null)),'Completed pickup remained open';
end $$;
rollback;
