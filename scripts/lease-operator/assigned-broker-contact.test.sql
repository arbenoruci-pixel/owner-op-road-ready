-- Run in the disposable lease schema. No mail or network operations.
begin;
insert into auth.users(id,email) values('d0010000-0000-4000-a000-000000000001','owner@example.invalid');
insert into public.rr_lease_operators(id,carrier_user_id,company_name,driver_name)
values('d0020000-0000-4000-a000-000000000001','d0010000-0000-4000-a000-000000000001','Fixture','Test driver');
do $$
declare
  lid uuid;
  received jsonb;
  epoch timestamptz;
  new_epoch timestamptz;
  route_steps jsonb := '[{"title":"Delivery","detail":"After 5 PM email afterhours@example.invalid"}]';
  original jsonb := '[{"title":"Broker contact","detail":"Assigned contact","brokerEmail":"PRIMARY@EXAMPLE.INVALID"}]';
  revised jsonb := '[{"title":"Broker contact","detail":"Assigned contact","brokerEmail":"new@example.invalid"}]';
begin
  insert into public.rr_lease_loads(operator_id,broker_name,load_number,status,steps)
  values('d0020000-0000-4000-a000-000000000001','Fixture broker','CONTACT-1','assigned',route_steps)
  returning id,broker_rules,arrival_route_changed_at into lid,received,epoch;
  assert not (received ? 'brokerEmail'), 'Unlabelled after-hours address was assigned';

  update public.rr_lease_loads set broker_rules='{"brokerEmail":"person@example.invalid","tracking":"Call in"}'
    where id=lid returning broker_rules,arrival_route_changed_at into received,new_epoch;
  assert received->>'brokerEmail'='person@example.invalid' and epoch=new_epoch,
    'Contact-only edit changed the route epoch';
  update public.rr_lease_loads set steps=route_steps||original where id=lid returning broker_rules into received;
  assert received='{"brokerEmail":"primary@example.invalid","tracking":"Call in"}',
    'Reviewed contact was not synchronized, or tracking was lost';
  update public.rr_lease_loads set steps=route_steps||revised,broker_rules='{"lumper":"Obtain receipt"}'
    where id=lid returning broker_rules into received;
  assert received='{"brokerEmail":"new@example.invalid","lumper":"Obtain receipt"}',
    'Full broker-clauses replacement lost or obscured the new reviewed rep';
  update public.rr_lease_loads set broker_rules=broker_rules||'{"brokerEmail":"latest@example.invalid"}'
    where id=lid returning broker_rules into received;
  assert received->>'brokerEmail'='latest@example.invalid', 'Unchanged old contact overrode an explicit reassignment';
  update public.rr_lease_loads set broker_rules='{"tracking":"Updates"}'
    where id=lid returning broker_rules into received;
  assert received='{"brokerEmail":"latest@example.invalid","tracking":"Updates"}',
    'An omitted brokerEmail erased the assignment';
  update public.rr_lease_loads set broker_rules=broker_rules||'{"brokerEmail":null}'
    where id=lid returning broker_rules into received;
  assert received->'brokerEmail'='null'::jsonb,'Explicit unassignment was lost';
  update public.rr_lease_loads set broker_rules='{}',steps=route_steps||revised where id=lid returning broker_rules into received;
  assert received->'brokerEmail'='null'::jsonb,'Replaying the same old step restored a cleared recipient';
  update public.rr_lease_loads set steps=route_steps||original where id=lid returning broker_rules into received;
  assert received->>'brokerEmail'='primary@example.invalid';
  update public.rr_lease_loads set broker_name='A different broker' where id=lid returning broker_rules into received;
  assert received->'brokerEmail'='null'::jsonb,'A different brokerage inherited a stale rep';
  begin
    update public.rr_lease_loads set steps=route_steps||original||revised where id=lid;
    raise exception 'Conflicting contacts accepted';
  exception when invalid_parameter_value then null; end;
  begin
    update public.rr_lease_loads set steps=route_steps||revised,broker_rules='{"brokerEmail":"another@example.invalid"}' where id=lid;
    raise exception 'Conflicting rule and step accepted';
  exception when invalid_parameter_value then null; end;
  begin
    update public.rr_lease_loads set broker_rules='{"brokerEmail":"person@example.invalid,other@example.invalid"}' where id=lid;
    raise exception 'Multiple recipients accepted';
  exception when invalid_parameter_value then null; end;
end $$;
-- Exercise the machine entry point using an original and its revision.
insert into rr_lease_private.operator_invites(operator_id,email)
values('d0020000-0000-4000-a000-000000000001','driver@example.invalid');
do $$
declare
  op uuid := 'd0020000-0000-4000-a000-000000000001';
  lid uuid := public.rr_lease_stage_load(op,'Fixture machine broker','CONTACT-2');
  doc uuid;
  previous_doc uuid;
  bytes bytea;
  fields jsonb := '{"pickup_address":"A","delivery_address":"B","steps":[{"title":"Pickup","detail":"Use gate 2"}],"gross_cents":100000,"accessorials":{"detention":false,"layover":false,"lumper":false}}';
  with_contact jsonb;
begin
  with_contact := jsonb_set(fields,'{steps}',(fields->'steps')||
    '[{"title":"Broker contact","detail":"Booking rep","brokerEmail":"rep@example.invalid"}]'::jsonb);
  for idx in 1..2 loop
    doc := gen_random_uuid();
    bytes := convert_to('fixture ratecon '||idx,'UTF8');
    insert into public.rr_lease_documents(id,load_id,kind,file_name,storage_path,mime_type,byte_size,sha256)
    values(doc,lid,'ratecon','fixture.pdf',op::text||'/'||lid::text||'/'||doc::text,
      'application/pdf',length(bytes),encode(sha256(bytes),'hex'));
    perform public.rr_lease_put_chunk(doc,0,encode(bytes,'base64'));
    perform public.rr_lease_finish_original(doc);
    perform public.rr_lease_apply_mail(doc,'message-'||idx,'automated-tender@example.invalid',
      'Fixture reviewed rate confirmation',case when idx=1 then with_contact else fields end,previous_doc);
    assert (select broker_rules->>'brokerEmail'='rep@example.invalid' from public.rr_lease_loads where id=lid);
    previous_doc := doc;
  end loop;
end $$;
rollback;
