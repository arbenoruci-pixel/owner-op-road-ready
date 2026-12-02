-- Disposable PostgreSQL fixture. No provider requests or real emails.
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('aca10000-0000-4000-a000-000000000001','nartaexpress@hotmail.com',now()),
 ('aca10000-0000-4000-a000-000000000002','driver@example.invalid',now());
insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,company_name,driver_name) values
 ('aca20000-0000-4000-a000-000000000001','aca10000-0000-4000-a000-000000000001','aca10000-0000-4000-a000-000000000002','Fixture','Driver');
insert into rr_lease_private.pod_workflow_carriers(carrier_user_id) values('aca10000-0000-4000-a000-000000000001');
insert into rr_lease_private.pod_office_mail_transport(project_ref,carrier_user_id) values('ghwkcgczuwctzxsxmqzx','aca10000-0000-4000-a000-000000000001');
insert into rr_lease_private.operator_mail_sender(sender_email,pilot_email,subject_id,grant_id) values('nartaexpress@hotmail.com','pilot@example.invalid','fixture',gen_random_uuid());
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,pickup_address,delivery_address,broker_rules)
 values('aca30000-0000-4000-a000-000000000001','aca20000-0000-4000-a000-000000000001','Fixture','BOL-1','assigned','Pickup A','Delivery B','{}');

do $$
declare a uuid:='aca10000-0000-4000-a000-000000000002'; l uuid:='aca30000-0000-4000-a000-000000000001';
  k text; d uuid; body bytea:=convert_to('%PDF-1.5 BOL original','UTF8'); orig jsonb; candidate jsonb; job uuid; tok uuid;
begin
  assert not has_function_privilege('authenticated','public.rr_claim_broker_bol_mail(uuid,uuid,text,uuid,text)','EXECUTE');
  assert not has_function_privilege('authenticated','public.rr_advance_broker_bol_mail(uuid,uuid,text)','EXECUTE');
  assert not has_function_privilege('anon','public.rr_driver_bol_mail_status(uuid,text,uuid)','EXECUTE');
  assert not has_table_privilege('authenticated','rr_lease_private.pickup_bol_mail','SELECT');
  perform set_config('request.jwt.claims',jsonb_build_object('sub',a)::text,true);
  k:=public.rr_lease_driver_route(l)->0->>'key';
  orig:=public.rr_pickup_bol_file(l,k,gen_random_uuid(),'test.pdf','application/pdf',encode(body,'base64'),encode(sha256(body),'hex'));d:=(orig->>'id')::uuid;
  assert public.rr_driver_bol_mail_status(l,k,d)='{"status":"unavailable","recipient":null}'::jsonb;
  update public.rr_lease_loads set broker_rules='{"brokerEmail":"first@example.invalid"}' where id=l;
  assert public.rr_driver_bol_mail_status(l,k,d)->>'status'='ready';
  begin perform public.rr_claim_broker_bol_mail(a,l,k,d,'other@example.invalid'); assert false,'Replaced recipient';exception when invalid_parameter_value then null;end;
  begin perform public.rr_claim_broker_bol_mail(gen_random_uuid(),l,k,d,'first@example.invalid'); assert false,'Wrong driver';exception when insufficient_privilege then null;end;
  begin perform public.rr_claim_broker_bol_mail(a,l,'other-stop',d,'first@example.invalid'); assert false,'Wrong pickup';exception when insufficient_privilege then null;end;
  candidate:=public.rr_claim_broker_bol_mail(a,l,k,d,'first@example.invalid'); job:=(candidate->>'jobId')::uuid;tok:=(candidate->>'claim')::uuid;
  assert candidate->>'status'='preparing' and decode(candidate->>'bytes','base64')=body;
  assert public.rr_claim_broker_bol_mail(a,l,k,d,'first@example.invalid')->>'status'='sending';
  update public.rr_lease_loads set broker_rules='{"brokerEmail":"second@example.invalid"}' where id=l;
  assert not public.rr_advance_broker_bol_mail(job,tok,'sending'), 'Changed contact accepted';
  candidate:=public.rr_claim_broker_bol_mail(a,l,k,d,'second@example.invalid');job:=(candidate->>'jobId')::uuid;tok:=(candidate->>'claim')::uuid;
  assert public.rr_advance_broker_bol_mail(job,tok,'retry');
  candidate:=public.rr_claim_broker_bol_mail(a,l,k,d,'second@example.invalid');assert (candidate->>'claim')::uuid<>tok;
  assert not public.rr_advance_broker_bol_mail(job,tok,'sending'),'Expired claim reused';
  tok:=(candidate->>'claim')::uuid;
  assert public.rr_advance_broker_bol_mail(job,tok,'sending');
  assert not public.rr_advance_broker_bol_mail(job,tok,'sending'),'Duplicate gateway handoff';
  update rr_lease_private.pickup_bol_mail set changed_at=now()-interval '3 minutes' where id=job;
  assert public.rr_driver_bol_mail_status(l,k,d)->>'status'='review','Uncertain send retried';
  assert public.rr_claim_broker_bol_mail(a,l,k,d,'second@example.invalid')->>'status'='review';
  assert public.rr_advance_broker_bol_mail(job,tok,'accepted');
  assert public.rr_claim_broker_bol_mail(a,l,k,d,'second@example.invalid')->>'status'='accepted';
end $$;
rollback;
