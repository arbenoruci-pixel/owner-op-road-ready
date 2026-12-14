begin;
insert into public.rr_lease_loads(id,operator_id,load_number,broker_name,load_type,status,updated_at,gross_cents,steps,payment_deadline)
values
 ('00000000-0000-4000-8000-000000000100','00000000-0000-4000-8000-000000000010','ACTIVE','Broker A','FREIGHT','assigned',now(),200000,
   jsonb_build_array(jsonb_build_object('key','pick-1','kind','pickup','place','Facility A','at',now()-interval '1 hour','awaitBrokerOk',true),
      jsonb_build_object('key','drop-1','kind','delivery','place','Facility B','at',now()+interval '1 day')),null),
 ('00000000-0000-4000-8000-000000000101','00000000-0000-4000-8000-000000000010','DONE','Broker A','FREIGHT','delivered',now(),300000,
   jsonb_build_array(jsonb_build_object('key','drop-1','kind','delivery','place','Facility B','at',now()-interval '1 day')),null),
 ('00000000-0000-4000-8000-000000000102','00000000-0000-4000-8000-000000000010','INVOICED','Broker B','FREIGHT','delivered',now(),400000,'[]',current_date-2),
 ('00000000-0000-4000-8000-000000000103','00000000-0000-4000-8000-000000000010','DUE','Broker C','FREIGHT','assigned',now(),100000,
   jsonb_build_array(jsonb_build_object('key','pick-1','kind','pickup','at',now()+interval '25 minutes')),null),
 ('00000000-0000-4000-8000-000000000104','00000000-0000-4000-8000-000000000010','TEST-99','Broker C','FREIGHT','assigned',now(),100000,'[]',null),
 ('00000000-0000-4000-8000-000000000200','00000000-0000-4000-8000-000000000020','OTHER-SECRET','Broker D','FREIGHT','assigned',now(),999999,'[]',null);
insert into rr_lease_private.terminal_stop_progress values
 ('00000000-0000-4000-8000-000000000100','pick-1',now()-interval '50 minutes',now()-interval '30 minutes',null),
 ('00000000-0000-4000-8000-000000000101','drop-1',now()-interval '26 hours',now()-interval '25 hours',null);
insert into rr_lease_private.driver_stop_completions values ('00000000-0000-4000-8000-000000000101','drop-1',now()-interval '24 hours');
insert into rr_lease_private.test_detention values
 ('00000000-0000-4000-8000-000000000300','00000000-0000-4000-8000-000000000100','00000000-0000-4000-8000-000000000010','pick-1',now()+interval '10 minutes',null,true,now()-interval '50 minutes');
insert into rr_dispatch_private.broker_driver_requirements values
 ('00000000-0000-4000-8000-000000000301','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000100','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000003','pick-1','pickup',now()-interval '45 minutes',null,now()-interval '46 minutes',now()-interval '44 minutes','accepted','00000000-0000-4000-8000-000000000302');
insert into rr_dispatch_private.broker_operational_review values
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000100','message-1','dispatch@example.invalid',now()-interval '10 minutes',
 '[{"category":"temperature","key":"one","quote":"RC 50F BOL 55F"}]',now(),null);
insert into rr_lease_private.test_lumper values ('00000000-0000-4000-8000-000000000101',25000,false);
insert into rr_lease_private.company_billing_events(load_id,carrier_user_id,status,invoice_number,amount_cents,invoiced_at,source,revision,sent_reference)
 values('00000000-0000-4000-8000-000000000102','00000000-0000-4000-8000-000000000001','invoiced','NEX-INVOICED',400000,now()-interval '3 hours','outlook',1,'<original@example.invalid>');
-- A provider delivery is not a FirstLine acknowledgment or payment.
insert into rr_lease_private.company_packet_attempts values ('00000000-0000-4000-8000-000000000303','00000000-0000-4000-8000-000000000102','00000000-0000-4000-8000-000000000001','NEX-INVOICED',400000);
insert into rr_lease_private.company_resend_invoice_receipts values ('00000000-0000-4000-8000-000000000303','00000000-0000-4000-8000-000000000102','delivered',now()-interval '2 hours');
do $$
declare owner uuid:='00000000-0000-4000-8000-000000000001'; data jsonb; x record;
begin
 if rr_ai_private.ops_time('2026-12-13 10:00:00') is not null or rr_ai_private.ops_time('2026-99-13T10:00:00Z') is not null or rr_ai_private.ops_time('2026-12-13T10:00:00-06:00') is null then raise exception 'Timestamp evidence guard failed';end if;
 if not rr_ai_private.ops_temperature_conflict('RC 50F BOL 55F') or rr_ai_private.ops_temperature_conflict('RC 50 BOL 55') or rr_ai_private.ops_temperature_conflict('RC 50F BOL 50F') then raise exception 'Temperature evidence guard failed';end if;
 data:=rr_ai_private.ops_snapshot_data(owner,clock_timestamp());
 if jsonb_array_length(data->'loads')<>4 or data::text like '%OTHER-SECRET%' or data::text like '%TEST-99%' then raise exception 'Owner or demo scope violated';end if;
 for x in select unnest(array['ratecon_missing','temperature_conflict','appointment_review','detention_contact','broker_task_unconfirmed','clearance_pending','bol_unlinked','pod_unlinked','lumper_unapproved','invoice_not_submitted','factor_receipt_pending','payment_deadline']) code loop
  if not exists(select 1 from rr_ai_private.ops_evaluate(data,clock_timestamp()) e where e.rule_code=x.code and e.state='issue') then raise exception 'Expected issue not found: %',x.code;end if;
 end loop;
 if exists(select 1 from rr_ai_private.ops_evaluate(data,clock_timestamp()) e where e.rule_code='stop_finish_pending' and e.state='issue') then raise exception 'Broker clearance bypassed';end if;
 if rr_ai_private.ops_insights(data)->>'finishReminderOpportunities'<>'1' then raise exception 'Historical opportunity not measured';end if;
 if not rr_ai_private.ops_scan(owner) then raise exception 'Initial shadow scan failed';end if;
end $$;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$declare v jsonb:=public.rr_company_ops_status();begin
 if v->>'mode'<>'shadow' or v->>'loadsChecked'<>'4' or (v->>'issuesCount')::int<12 then raise exception 'Owner snapshot invalid';end if;
 if public.rr_company_ops_review('ratecon_missing','ops-v1','approved_shadow') then raise exception 'Rule approved before verified recovery';end if;
 if public.rr_company_ops_review('ratecon_missing','forged','approved_shadow') then raise exception 'Version spoof accepted';end if;
 if has_function_privilege('authenticated','rr_ai_private.ops_scan(uuid)','execute') or has_function_privilege('anon','public.rr_company_ops_status()','execute') then raise exception 'Private authority exposed';end if;
end $$;
reset role;
-- Exact positive evidence for a subset of incidents.
insert into public.rr_lease_documents(id,load_id,kind) values
 ('00000000-0000-4000-8000-000000000400','00000000-0000-4000-8000-000000000100','ratecon'),
 ('00000000-0000-4000-8000-000000000401','00000000-0000-4000-8000-000000000100','supporting'),
 ('00000000-0000-4000-8000-000000000402','00000000-0000-4000-8000-000000000101','pod');
insert into rr_lease_private.pickup_effective_filings values ('00000000-0000-4000-8000-000000000401','pick-1','bol',now());
insert into rr_lease_private.driver_stop_pods values ('00000000-0000-4000-8000-000000000402','00000000-0000-4000-8000-000000000101','drop-1',now());
update rr_lease_private.terminal_stop_progress set broker_ok_at=now() where load_id='00000000-0000-4000-8000-000000000100';
update rr_lease_private.test_detention set contacted_at=now();
update rr_dispatch_private.broker_driver_requirements set driver_confirmed_at=now();
update rr_lease_private.test_lumper set approved=true;
insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,after_data) values
 ('00000000-0000-4000-8000-000000000010','load','00000000-0000-4000-8000-000000000102','COMPANY_PACKET_RECEIVED','{"invoice":"NEX-INVOICED","billingRevision":"1"}');
-- A mismatched funding event must not clear the payment review.
insert into public.rr_lease_factoring_events(carrier_user_id,operator_id,load_id,event_type,review_status,invoice_reference,amount_cents,event_at) values
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000102','FUNDING','VERIFIED','NEX-INVOICED',1,now());
-- Removing the email evidence or canceling a load does not prove recovery.
delete from rr_dispatch_private.broker_operational_review;
update public.rr_lease_loads set cancelled_at=now() where load_number='DUE';
do $$declare owner uuid:='00000000-0000-4000-8000-000000000001';begin
 if not rr_ai_private.ops_scan(owner) then raise exception 'Recovery scan failed';end if;
 if not exists(select 1 from rr_ai_private.ops_cases where rule_code='ratecon_missing' and load_id='00000000-0000-4000-8000-000000000100' and state='verified_recovered' and proof='current_ready_ratecon') then raise exception 'RateCon recovery not verified';end if;
 if not exists(select 1 from rr_ai_private.ops_cases where rule_code='factor_receipt_pending' and state='verified_recovered') then raise exception 'Factor acknowledgment not reconciled';end if;
 if exists(select 1 from rr_ai_private.ops_cases where rule_code in ('payment_deadline','temperature_conflict') and state='verified_recovered') then raise exception 'Unsupported recovery inferred';end if;
 if exists(select 1 from rr_ai_private.ops_cases where load_id='00000000-0000-4000-8000-000000000103' and state='verified_recovered') then raise exception 'Cancellation treated as proof';end if;
 if not exists(select 1 from rr_ai_private.ops_history where transition='recovered' and proof='driver_reported_confirmation') then raise exception 'Driver acknowledgment not captured';end if;
 if not rr_ai_private.ops_scan(owner) then raise exception 'Repeat scan failed';end if;
 if exists(select 1 from rr_ai_private.ops_history group by case_id,episode,transition having count(*)>1) then raise exception 'Duplicate learning event';end if;
end $$;
set local role authenticated;
do $$declare v jsonb;begin
 if not public.rr_company_ops_review('ratecon_missing','ops-v1','approved_shadow') then raise exception 'Verified rule review failed';end if;
 v:=public.rr_company_ops_status();
 if not exists(select 1 from jsonb_array_elements(v->'rules') r where r->>'code'='ratecon_missing' and r->>'decision'='approved_shadow') then raise exception 'Review not recorded';end if;
 if (v->>'staleOpenCases')::int<1 then raise exception 'Stale open cases not disclosed';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$declare v jsonb:=public.rr_company_ops_status();begin
 if v->>'loadsChecked'<>'1' or v::text like '%ACTIVE%' or v::text like '%NEX-INVOICED%' then raise exception 'Cross-office exposure';end if;
 if public.rr_company_ops_review('ratecon_missing','ops-v1','approved_shadow') then raise exception 'Other office reused recovery';end if;
end $$;
reset role;
rollback;
