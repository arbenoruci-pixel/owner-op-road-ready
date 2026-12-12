-- Disposable fixture. Exercise the office reservation only. No transport is invoked.
begin;
create function pg_temp.mail_fixture_load(op uuid, actor uuid, arrival_time timestamptz)
returns public.rr_lease_loads language plpgsql as $$
declare l public.rr_lease_loads; s jsonb; carrier uuid;
begin
  select carrier_user_id into strict carrier from public.rr_lease_operators where id=op;
  insert into public.rr_lease_loads(operator_id,broker_name,load_number,status,pickup_address,delivery_address,steps,broker_rules)
    values(op,'Fixture broker',gen_random_uuid()::text,'assigned','Pickup A','Receiver C',
      '[{"kind":"delivery","id":"a","place":"A","address":"Receiver A"},{"kind":"delivery","id":"b","place":"B","address":"Receiver B"},
        {"kind":"delivery","id":"c","place":"C","address":"Receiver C"}]','{"brokerEmail":"assigned@example.invalid"}')
    returning * into l;
  select stop into strict s from rr_lease_private.route_stops(l) stop where stop->>'place'='B';
  insert into rr_lease_private.driver_stop_arrivals(load_id,carrier_user_id,stop_key,kind,sole_legacy,kind_keys,stop_snapshot,driver_name,actor,arrived_at)
    values(l.id,carrier,s->>'key','delivery',false,array[s->>'key'],s,'Fixture driver',actor,arrival_time);
  return l;
end $$;
create function pg_temp.mail_fixture_pod(l public.rr_lease_loads,place text,doc_kind text default 'pod',visible boolean default true,size_override int default null)
returns uuid language plpgsql as $$
declare d uuid:=gen_random_uuid(); raw bytea:=convert_to('%PDF original '||d,'utf8'); k text;
begin
  insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_path,is_ready,operator_visible)
    values(d,l.id,doc_kind,d||'.pdf','application/pdf',coalesce(size_override,octet_length(raw)),encode(sha256(raw),'hex'),
      l.operator_id||'/'||l.id||'/'||d,true,visible);
  insert into rr_lease_private.document_chunks values(d,0,raw);
  if place is not null then
    select stop->>'key' into strict k from rr_lease_private.route_stops(l) stop where stop->>'place'=mail_fixture_pod.place;
    insert into rr_lease_private.driver_stop_pods(document_id,load_id,stop_key) values(d,l.id,k);
  end if;
  return d;
end $$;

do $$
declare
  owner_id uuid:=gen_random_uuid(); driver uuid:=gen_random_uuid(); stranger uuid:=gen_random_uuid();
  leased uuid; personal uuid; foreign_op uuid; l public.rr_lease_loads; owned public.rr_lease_loads; foreign_load public.rr_lease_loads;
  k text; key2 text; prior_id uuid; current_id uuid; rejected uuid; denied uuid; doc_ids uuid[]; other_doc uuid;
  at_time timestamptz:=clock_timestamp()-interval '2 minutes'; broker text:='assigned@example.invalid';
  receipts jsonb; review_job uuid; review_claim uuid; future_id uuid; bol_id uuid; pickup_key text;
  r jsonb; job uuid; claim uuid; new_claim uuid; event uuid;
begin
  assert not has_function_privilege('authenticated','public.rr_claim_arrival_pod_mail(uuid,uuid,text,uuid[],text,timestamptz,boolean)','EXECUTE');
  assert not has_function_privilege('anon','public.rr_advance_arrival_pod_mail(uuid,uuid,text)','EXECUTE');
  assert not has_table_privilege('authenticated','rr_lease_private.arrival_pod_mail','SELECT');
  insert into auth.users(id,email,email_confirmed_at) values (owner_id,'nartaexpress@hotmail.com',now()),
    (driver,'fixture-driver@example.invalid',now()),(stranger,'other@example.invalid',now());
  insert into rr_lease_private.pod_workflow_carriers(carrier_user_id) values(owner_id);
  insert into rr_lease_private.pod_office_mail_transport(project_ref,carrier_user_id) values('ghwkcgczuwctzxsxmqzx',owner_id);
  insert into rr_lease_private.operator_mail_sender(sender_email,pilot_email,subject_id,grant_id)
    values('nartaexpress@hotmail.com','fixture@example.invalid','fixture',gen_random_uuid());
  insert into public.rr_lease_operators(carrier_user_id,driver_user_id,driver_name,company_name) values(owner_id,driver,'Assigned driver','Fixture') returning id into leased;
  insert into public.rr_lease_operators(carrier_user_id,driver_name,company_name,workspace_kind,share_bps) values(owner_id,'Owner','Fixture','carrier',10000) returning id into personal;
  insert into public.rr_lease_operators(carrier_user_id,driver_name,company_name,workspace_kind,share_bps) values(stranger,'Other carrier','Other fixture','carrier',10000) returning id into foreign_op;
  l:=pg_temp.mail_fixture_load(leased,driver,at_time);
  owned:=pg_temp.mail_fixture_load(personal,owner_id,at_time);
  foreign_load:=pg_temp.mail_fixture_load(foreign_op,stranger,at_time);
  select stop->>'key' into strict k from rr_lease_private.route_stops(l) stop where stop->>'place'='B';
  select stop->>'key' into strict key2 from rr_lease_private.route_stops(l) stop where stop->>'place'='C';
  prior_id:=pg_temp.mail_fixture_pod(l,'A'); current_id:=pg_temp.mail_fixture_pod(l,'B'); other_doc:=pg_temp.mail_fixture_pod(owned,'A');

  assert public.rr_claim_arrival_pod_mail(owner_id,owned.id,k,array[other_doc],broker,at_time,true)->>'status'='ready';
  begin perform public.rr_claim_arrival_pod_mail(owner_id,l.id,k,array[prior_id],broker,at_time); assert false,'Carrier preview cannot send as driver';
    exception when insufficient_privilege then null; end;
  begin perform public.rr_claim_arrival_pod_mail(stranger,l.id,k,array[prior_id],broker,at_time); assert false,'Unassigned actor';
    exception when insufficient_privilege then null; end;
  begin perform public.rr_claim_arrival_pod_mail(null,l.id,k,array[prior_id],broker,at_time); assert false,'Unknown actor';
    exception when insufficient_privilege then null; end;
  begin perform public.rr_claim_arrival_pod_mail(stranger,foreign_load.id,k,array[pg_temp.mail_fixture_pod(foreign_load,'A')],broker,at_time); assert false,'Foreign tenant cannot use the office';
    exception when insufficient_privilege then null; end;
  begin perform public.rr_claim_arrival_pod_mail(driver,l.id,k,array[prior_id],'alternate@example.invalid',at_time); assert false,'Arbitrary recipient';
    exception when invalid_parameter_value then null; end;
  begin perform public.rr_claim_arrival_pod_mail(driver,l.id,key2,array[prior_id],broker,at_time); assert false,'Arrival does not exist';
    exception when invalid_parameter_value then null; end;
  begin perform public.rr_claim_arrival_pod_mail(driver,l.id,k,array[prior_id],broker,at_time+interval '1 minute'); assert false,'Stale arrival';
    exception when invalid_parameter_value then null; end;
  foreach denied in array array[other_doc,pg_temp.mail_fixture_pod(l,'C'),pg_temp.mail_fixture_pod(l,null),
      pg_temp.mail_fixture_pod(l,'B','bol'),pg_temp.mail_fixture_pod(l,'A','pod',false)] loop
    begin perform public.rr_claim_arrival_pod_mail(driver,l.id,k,array[denied],broker,at_time); assert false,'Unrelated, private, future, or unbound attachment';
      exception when insufficient_privilege then null; end;
  end loop;
  denied:=pg_temp.mail_fixture_pod(l,'B','pod',true,18000000);
  assert public.rr_claim_arrival_pod_mail(driver,l.id,k,array[denied,current_id],broker,at_time)->>'status'='attachment_limit';

  rejected:=pg_temp.mail_fixture_pod(l,'A');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',driver)::text,true);
  insert into public.rr_lease_mail_events(carrier_user_id,load_id,document_id,message_id,source_kind,sha256,
      evidence,uploaded_by,upload_received_at) select owner_id,l.id,d.id,'app:'||d.id,'driver_upload',d.sha256,'Fixture',driver,now()
      from public.rr_lease_documents d where d.id=rejected returning id into event;
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id)::text,true);
  update public.rr_lease_mail_events set rejected_by=owner_id,rejected_at=clock_timestamp(),rejection_reason='Fixture correction' where id=event;
  begin perform public.rr_claim_arrival_pod_mail(driver,l.id,k,array[rejected],broker,at_time); assert false,'Rejected original';
    exception when insufficient_privilege then null; end;

  doc_ids:=array[current_id,prior_id];
  assert public.rr_claim_arrival_pod_mail(driver,l.id,k,doc_ids,broker,at_time,true)->>'status'='ready';
  assert not exists(select from rr_lease_private.arrival_pod_mail),'Checking status must never reserve or send';
  r:=public.rr_claim_arrival_pod_mail(driver,l.id,k,doc_ids,broker,date_trunc('milliseconds',at_time));
  assert r->>'status'='preparing' and r->>'label'='Delivery 2' and r->>'recipient'=broker;
  assert r#>>'{documents,0,stopLabel}'='Delivery 1' and r#>>'{documents,1,stopLabel}'='Delivery 2';
  assert decode(r#>>'{documents,0,bytes}','base64')=convert_to('%PDF original '||prior_id,'utf8');
  job:=(r->>'jobId')::uuid; claim:=(r->>'claim')::uuid;
  assert public.rr_claim_arrival_pod_mail(driver,l.id,k,array[prior_id,current_id],broker,at_time)->>'status'='sending';
  update public.rr_lease_loads set broker_rules='{"brokerEmail":"new@example.invalid"}' where id=l.id;
  assert not public.rr_advance_arrival_pod_mail(job,claim,'sending'),'Recheck changed broker before handing off to Microsoft';
  update public.rr_lease_loads set broker_rules=jsonb_build_object('brokerEmail',broker) where id=l.id;
  assert public.rr_advance_arrival_pod_mail(job,claim,'retry');
  r:=public.rr_claim_arrival_pod_mail(driver,l.id,k,doc_ids,broker,at_time);
  new_claim:=(r->>'claim')::uuid;
  assert new_claim<>claim and not public.rr_advance_arrival_pod_mail(job,claim,'sending');
  assert public.rr_advance_arrival_pod_mail(job,new_claim,'sending');
  assert not public.rr_advance_arrival_pod_mail(job,new_claim,'sending');
  update rr_lease_private.arrival_pod_mail set changed_at=clock_timestamp()-interval '3 minutes' where id=job;
  assert public.rr_claim_arrival_pod_mail(driver,l.id,k,doc_ids,broker,at_time,true)->>'status'='review';
  assert public.rr_claim_arrival_pod_mail(driver,l.id,k,doc_ids,broker,at_time)->>'status'='review';
  assert public.rr_advance_arrival_pod_mail(job,new_claim,'accepted');
  assert public.rr_claim_arrival_pod_mail(driver,l.id,k,doc_ids,broker,at_time)->>'status'='accepted';

  -- Requests for paperwork clearance have their own idempotence and only use
  -- signed originals filed at the delivery under review.
  assert not has_function_privilege('authenticated','public.rr_claim_arrival_pod_mail(uuid,uuid,text,uuid[],text,timestamptz,boolean,text)','EXECUTE');
  assert has_function_privilege('authenticated','public.rr_driver_stop_mail_receipts(uuid)','EXECUTE');
  assert not has_function_privilege('anon','public.rr_driver_stop_mail_receipts(uuid)','EXECUTE');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',driver)::text,true);
  receipts:=public.rr_driver_stop_mail_receipts(l.id);
  assert jsonb_array_length(receipts)=2;
  assert exists(select from jsonb_array_elements(receipts) rec where rec->>'documentId'=prior_id::text
    and rec->>'stopKey'=(select stop->>'key' from rr_lease_private.route_stops(l) stop where stop->>'place'='A')
    and rec->>'kind'='pod' and rec->>'status'='accepted' and (rec->>'at')::timestamptz is not null);
  assert public.rr_driver_stop_mail_receipts(foreign_load.id)='[]';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',stranger)::text,true);
  assert public.rr_driver_stop_mail_receipts(l.id)='[]';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',owner_id)::text,true);
  assert public.rr_driver_stop_mail_receipts(l.id)=receipts,'Scoped fleet owner can read accepted receipts';
  perform set_config('request.jwt.claims',jsonb_build_object('sub',driver)::text,true);

  foreach denied in array array[prior_id,other_doc,rejected] loop
    begin perform public.rr_claim_arrival_pod_mail(driver,l.id,k,array[current_id,denied],broker,null,false,'delivery_review');
      assert false,'Wrong delivery or rejected document in packet';
      exception when insufficient_privilege then null; end;
  end loop;
  begin perform public.rr_claim_arrival_pod_mail(stranger,l.id,k,array[current_id],broker,null,false,'delivery_review');
    assert false,'Cross-tenant confirmation';
    exception when insufficient_privilege then null; end;
  begin perform public.rr_claim_arrival_pod_mail(driver,l.id,k,array[current_id],'wrong@example.invalid',null,false,'delivery_review');
    assert false,'Unassigned broker';
    exception when invalid_parameter_value then null; end;
  assert public.rr_claim_arrival_pod_mail(driver,l.id,k,array[current_id],broker,null,true,'delivery_review')->>'status'='ready';
  assert not exists(select from rr_lease_private.arrival_pod_mail where purpose='delivery_review');
  r:=public.rr_claim_arrival_pod_mail(driver,l.id,k,array[current_id],broker,null,false,'delivery_review');
  review_job:=(r->>'jobId')::uuid; review_claim:=(r->>'claim')::uuid;
  assert r->>'purpose'='delivery_review' and r#>>'{documents,0,stopKey}'=k;
  assert review_job<>job and public.rr_driver_stop_mail_receipts(l.id)=receipts;
  assert public.rr_advance_arrival_pod_mail(review_job,review_claim,'sending');
  assert public.rr_driver_stop_mail_receipts(l.id)=receipts,'Microsoft has not accepted the review';
  assert public.rr_advance_arrival_pod_mail(review_job,review_claim,'accepted');
  assert public.rr_claim_arrival_pod_mail(driver,l.id,k,array[current_id],broker,at_time+interval '2 minutes',false,'delivery_review')->>'status'='accepted';
  assert jsonb_array_length(public.rr_driver_stop_mail_receipts(l.id))=2,'Two accepted messages for one original yield one receipt';

  future_id:=pg_temp.mail_fixture_pod(l,'C');
  r:=public.rr_claim_arrival_pod_mail(driver,l.id,key2,array[future_id],broker,null,false,'delivery_review');
  assert r->>'status'='preparing','Reviewing a filed POD does not require a fabricated arrival';
  update public.rr_lease_loads set broker_rules='{"brokerEmail":"new@example.invalid"}' where id=l.id;
  assert not public.rr_advance_arrival_pod_mail((r->>'jobId')::uuid,(r->>'claim')::uuid,'sending');
  update public.rr_lease_loads set broker_rules=jsonb_build_object('brokerEmail',broker) where id=l.id;

  select stop->>'key' into strict pickup_key from rr_lease_private.route_stops(l) stop where stop->>'kind'='pickup';
  bol_id:=pg_temp.mail_fixture_pod(l,null,'bol');
  r:=public.rr_claim_broker_bol_mail(driver,l.id,pickup_key,bol_id,broker);
  assert r->>'status'='preparing';
  assert public.rr_advance_broker_bol_mail((r->>'jobId')::uuid,(r->>'claim')::uuid,'sending');
  assert jsonb_array_length(public.rr_driver_stop_mail_receipts(l.id))=2;
  assert public.rr_advance_broker_bol_mail((r->>'jobId')::uuid,(r->>'claim')::uuid,'accepted');
  assert exists(select from jsonb_array_elements(public.rr_driver_stop_mail_receipts(l.id)) rec
    where rec->>'documentId'=bol_id::text and rec->>'stopKey'=pickup_key and rec->>'kind'='bol');

  r:=public.rr_claim_arrival_pod_mail(driver,l.id,k,array[current_id],broker,at_time);
  update rr_lease_private.operator_mail_sender set grant_id=null where singleton;
  assert not public.rr_advance_arrival_pod_mail((r->>'jobId')::uuid,(r->>'claim')::uuid,'sending');
  assert public.rr_claim_arrival_pod_mail(driver,l.id,k,doc_ids,broker,at_time,true)->>'status'='accepted';
  assert public.rr_claim_arrival_pod_mail(driver,l.id,k,array[prior_id],broker,at_time,true)->>'status'='unavailable';
  assert public.rr_claim_arrival_pod_mail(driver,l.id,k,array[prior_id],broker,at_time)->>'status'='unavailable';
  update public.rr_lease_loads set status='closed' where id=l.id;
  assert jsonb_array_length(public.rr_driver_stop_mail_receipts(l.id))=3,'Closed load retains accepted receipt history';
  begin perform public.rr_claim_arrival_pod_mail(driver,l.id,k,array[current_id],broker,null,false,'delivery_review');
    assert false,'Closed loads cannot start a new email';
    exception when insufficient_privilege then null; end;
  begin perform public.rr_claim_arrival_pod_mail(stranger,foreign_load.id,k,array[prior_id],broker,at_time);
    assert false,'Disconnect must not grant another carrier access'; exception when insufficient_privilege then null; end;
end $$;
rollback;
