begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('c1010000-0000-4000-a000-000000000001','owner@terminal.example',now()),
 ('c1010000-0000-4000-a000-000000000002','driver@terminal.example',now()),
 ('c1010000-0000-4000-a000-000000000003','other@terminal.example',now());
insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,company_name,driver_name) values
 ('c1020000-0000-4000-a000-000000000001','c1010000-0000-4000-a000-000000000001','c1010000-0000-4000-a000-000000000002','Test','Driver');
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,pickup_address,delivery_address,steps,broker_rules) values
 ('c1030000-0000-4000-a000-000000000001','c1020000-0000-4000-a000-000000000001','Test','M','assigned','First','Last',
 '[{"kind":"pickup","id":"S1","address":"First","detail":"Email the BOL to the broker. Wait for broker clearance before leaving."},{"kind":"delivery","id":"D1","address":"Second"},{"kind":"delivery","id":"D2","address":"Last"}]',
 '{"brokerEmail":"broker@example.test"}');
insert into rr_lease_private.driver_stop_arrivals(load_id,actor,carrier_user_id,kind,stop_key,sole_legacy,kind_keys,driver_name,stop_snapshot,arrived_at,reported_at,broker_status)
select l.id,o.driver_user_id,o.carrier_user_id,s->>'kind',s->>'key',false,array[s->>'key'],'Driver',s,now()-interval '30 minutes',now()-interval '30 minutes','pending'
from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id cross join lateral rr_lease_private.route_stops(l) s
where l.load_number='M' and s->>'kind'='pickup';

set local role authenticated;
do $$
declare l uuid:='c1030000-0000-4000-a000-000000000001'; op uuid:='c1020000-0000-4000-a000-000000000001';
  k text; d text; a jsonb; b jsonb; dt jsonb; file jsonb; bytes bytea:=convert_to('%PDF-1.4 mock BOL','utf8');
begin
  perform set_config('request.jwt.claims','{"sub":"c1010000-0000-4000-a000-000000000002"}',true);
  a:=public.rr_lease_driver_route(l)->0;k:=a->>'key';
  assert (a->'terminalRules'->>'sendDocument')::boolean and (a->'terminalRules'->>'awaitBrokerOk')::boolean;
  b:=public.rr_lease_driver_route(l)->1;d:=b->>'key';
  assert not (b->'terminalRules'->>'sendDocument')::boolean and not (b->'terminalRules'->>'awaitBrokerOk')::boolean and b->'terminalProgress'='null'::jsonb;
  assert public.rr_driver_open_terminal_loads(op)=jsonb_build_array(l);
  begin perform public.rr_driver_terminal_step(l,k,'handled');raise exception 'Skipped check-in'; exception when invalid_parameter_value then null; end;
  a:=public.rr_driver_terminal_step(l,k,'check_in');
  assert a->'terminalProgress'->>'checkedInAt' is not null and a->'terminalProgress'->>'handledAt' is null;
  assert a->'terminalProgress'=public.rr_driver_terminal_step(l,k,'check_in')->'terminalProgress';
  dt:=public.rr_driver_detention_stops(l)->0;
  assert (dt->>'checkInAt')::timestamptz=(a->'terminalProgress'->>'checkedInAt')::timestamptz;
  dt:=public.rr_update_driver_detention(l,k,clock_timestamp()-interval '5 minutes');
  assert (dt->>'checkInCorrected')::boolean;
  a:=public.rr_driver_terminal_step(l,k,'handled');
  assert a->>'doneAt' is null and a->'terminalProgress'->>'handledAt' is not null;
  assert public.rr_driver_detention_stops(l)='[]'::jsonb;
  begin perform public.rr_driver_terminal_step(l,k,'complete');raise exception 'Missing required BOL'; exception when invalid_parameter_value then null; end;
  file:=public.rr_pickup_bol_file(l,k,gen_random_uuid(),'original.pdf','application/pdf',encode(bytes,'base64'),encode(sha256(bytes),'hex'));
  assert public.rr_lease_driver_route(l)->0->'bolFiles'->0->>'id'=file->>'id';
  begin perform public.rr_driver_terminal_step(l,k,'complete');raise exception 'Filing bypassed email'; exception when invalid_parameter_value then null; end;
  begin perform public.rr_driver_terminal_step(l,k,'sent:'||gen_random_uuid());raise exception 'Wrong document accepted'; exception when invalid_parameter_value then null; end;
  a:=public.rr_driver_terminal_step(l,k,'sent:'||(file->>'id'));
  assert a->'terminalProgress'->>'brokerOkAt' is null and a->'terminalProgress'->>'manuallySentDocumentId'=file->>'id';
  begin perform public.rr_lease_driver_stop_done(l,k);raise exception 'Old client bypassed broker OK'; exception when invalid_parameter_value then null; end;
  begin perform public.rr_driver_terminal_step(l,k,'complete');raise exception 'Sending bypassed OK'; exception when invalid_parameter_value then null; end;
  a:=public.rr_driver_terminal_step(l,k,'broker_ok');
  assert a->'terminalProgress'->>'brokerOkAt' is not null and a->>'doneAt' is null;
  a:=public.rr_driver_terminal_step(l,k,'complete');
  assert a->>'doneAt' is not null and public.rr_driver_terminal_step(l,k,'complete')->>'doneAt'=a->>'doneAt';
  assert public.rr_driver_open_terminal_loads(op)='[]'::jsonb;
  begin perform public.rr_driver_terminal_step(l,d,'check_in');raise exception 'Accepted before arrival'; exception when invalid_parameter_value then null; end;
  perform set_config('request.jwt.claims','{"sub":"c1010000-0000-4000-a000-000000000003"}',true);
  assert public.rr_lease_driver_route(l)='[]'::jsonb;
  begin perform public.rr_driver_terminal_step(l,k,'complete');raise exception 'Unauthorized confirmation'; exception when insufficient_privilege then null; end;
end $$;
rollback;
