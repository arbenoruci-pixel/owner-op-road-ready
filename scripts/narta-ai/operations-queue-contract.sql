-- Disposable synthetic environment only. See operations-queue-fixture.sql.
begin;
insert into public.rr_lease_loads(id,operator_id,load_number,load_type,status,updated_at,gross_cents,steps)
values ('00000000-0000-4000-8000-000000000110','00000000-0000-4000-8000-000000000010','EARLY-BILL','FREIGHT','assigned',now(),500000,
 '[{"kind":"delivery","key":"drop-a","place":"Same"},{"kind":"delivery","key":"drop-b","place":"Same"}]'),
 ('00000000-0000-4000-8000-000000000111','00000000-0000-4000-8000-000000000010','PENDING','FREIGHT','cancelled',now(),1234500,'[]'),
 ('00000000-0000-4000-8000-000000000112','00000000-0000-4000-8000-000000000010','CONFIRMED','TONU','cancelled',now(),30000,'[]');
update public.rr_lease_loads set cancelled_at=now()-interval '1 day' where status='cancelled';
insert into rr_lease_private.company_billing_events(load_id,carrier_user_id,status,invoice_number,amount_cents,invoiced_at,source,revision)
values ('00000000-0000-4000-8000-000000000110','00000000-0000-4000-8000-000000000001','paid','INV-TEST',500000,now()-interval '1 day','manual',1);
insert into public.rr_lease_documents(id,load_id,kind,file_name,sha256) values
 ('00000000-0000-4000-8000-000000000151','00000000-0000-4000-8000-000000000110','supporting','Gate-Parking-30-USD.jpg','p'),
 ('00000000-0000-4000-8000-000000000152','00000000-0000-4000-8000-000000000112','supporting','tonufee.pdf','x');
update public.rr_lease_loads set tonu_confirmation_id='00000000-0000-4000-8000-000000000152' where load_type='TONU';
insert into public.rr_lease_mail_events(load_id,document_id,carrier_user_id,verified_for_billing,sha256)
values ('00000000-0000-4000-8000-000000000112','00000000-0000-4000-8000-000000000152','00000000-0000-4000-8000-000000000001',true,'x');
insert into rr_lease_private.step3_decisions(carrier_user_id,entity_id,kind,payload)
values ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000112','OTR_TONU',
 '{"request":{"amount":30000,"document":"00000000-0000-4000-8000-000000000152"},"sha256":"x"}');
insert into rr_lease_private.test_lumper values ('00000000-0000-4000-8000-000000000110',38000,false);
insert into rr_lease_private.delivery_lumper_reports values ('00000000-0000-4000-8000-000000000110','drop-a','carrier',38000,now()-interval '1 hour');
insert into rr_lease_private.lumper_rate_requests values ('00000000-0000-4000-8000-000000000110','drop-a','accepted',gen_random_uuid(),now());
insert into rr_lease_private.test_detention values ('00000000-0000-4000-8000-000000000160','00000000-0000-4000-8000-000000000110',
 '00000000-0000-4000-8000-000000000010','drop-a',now()-interval '30 minutes',null,true,now()-interval '3 hours');
insert into rr_lease_private.driver_stop_arrivals values ('00000000-0000-4000-8000-000000000160','00000000-0000-4000-8000-000000000110','drop-a',
 '00000000-0000-4000-8000-000000000003','delivery',now()-interval '3 hours','00000000-0000-4000-8000-000000000001');
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
do $test$
declare owner uuid:=auth.uid(); st jsonb; items jsonb;
begin
 if has_function_privilege('authenticated','rr_ai_private.ops_extras(uuid,jsonb,timestamptz)','execute')
 or has_function_privilege('anon','rr_ai_private.ops_review_checks(uuid,jsonb,timestamptz)','execute') then raise exception 'Private check exposed';end if;
 perform rr_ai_private.ops_scan(owner);
 st:=rr_ai_private.ops_status(); items:=st->'extras'->'items';
 if not exists(select from jsonb_array_elements(st->'issues') j where j->>'rule_code'='active_billed' and j->>'first_seen' is not null and j->>'last_seen' is not null) then raise exception 'Active billed load missed';end if;
 if not (items @> '[{"kind":"parking","stage":"check_document","amount_cents":null},{"kind":"lumper","stage":"requested","amount_cents":38000},{"kind":"tonu","stage":"check_cancellation","amount_cents":null},{"kind":"tonu","stage":"tonu_confirmed","amount_cents":30000}]') then raise exception 'Extra charges classified incorrectly %',items;end if;
 if not exists(select from public.rr_lease_loads where load_number='EARLY-BILL' and status='assigned') then raise exception 'Billing changed dispatch status';end if;
 update rr_lease_private.lumper_rate_requests set provider_id=null;
 st:=rr_ai_private.ops_status();
 if not (st->'extras'->'items' @> '[{"kind":"lumper","stage":"request_recorded"}]') then raise exception 'Provider-less request promoted';end if;
 update public.rr_lease_mail_events set rejected_at=clock_timestamp();
 st:=rr_ai_private.ops_status();
 if st->'extras'->'items' @> '[{"kind":"tonu","stage":"tonu_confirmed"}]' then raise exception 'Rejected cancellation reused';end if;
 delete from rr_lease_private.test_detention;
 perform rr_ai_private.ops_scan(owner);
 st:=rr_ai_private.ops_status();
 if not (st->'priorCases' @> '[{"rule_code":"detention_contact"}]') then raise exception 'Missing evidence treated as resolution';end if;
 insert into rr_lease_private.detention_stop_updates values ('00000000-0000-4000-8000-000000000160',clock_timestamp(),now()-interval '2 hours');
 update public.rr_lease_loads set status='delivered' where load_number='EARLY-BILL';
 update rr_lease_private.test_lumper set approved=true;
 perform rr_ai_private.ops_scan(owner);
 st:=rr_ai_private.ops_status();
 if not (st->'history' @> '[{"rule_code":"active_billed","transition":"recovered"},{"rule_code":"detention_contact","transition":"recovered"}]') then raise exception 'Positive evidence not recognized';end if;
 if not (st->'extras'->'items' @> '[{"kind":"lumper","stage":"rate_approved"}]') then raise exception 'Approval not recognized';end if;
end $test$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $test$ declare v jsonb:=public.rr_company_ops_status();begin
 if v::text like '%EARLY-BILL%' or v::text like '%CONFIRMED%' or jsonb_array_length(v->'extras'->'items')<>0 then raise exception 'Wrong office';end if;
end $test$;
reset role;
rollback;
