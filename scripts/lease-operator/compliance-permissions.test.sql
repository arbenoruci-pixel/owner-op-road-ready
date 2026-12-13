\set ON_ERROR_STOP on
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',true);
insert into public.rr_compliance_evidence(id,operator_id,requirement,file_name,mime_type,byte_size,sha256) values
 ('40000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000002','cdl','driver.pdf','application/pdf',1,repeat('a',64));
insert into storage.objects(bucket_id,name) values('rr-compliance-private','10000000-0000-0000-0000-000000000002/40000000-0000-0000-0000-000000000001');
do $$begin
 if (select count(*) from public.rr_compliance_evidence)<>1 then raise exception 'driver evidence visibility';end if;
 begin
  insert into public.rr_compliance_evidence(id,operator_id,requirement,file_name,mime_type,byte_size,sha256) values ('40000000-0000-0000-0000-000000000010','10000000-0000-0000-0000-000000000003','cdl','other.pdf','application/pdf',1,repeat('b',64));
  raise exception 'cross-driver write succeeded';
 exception when insufficient_privilege then null;end;
 begin
  insert into public.rr_compliance_reviews(evidence_id,decision,document_on,due_on) values('40000000-0000-0000-0000-000000000001','verified','2026-01-01','2027-01-01');
  raise exception 'driver self-verification succeeded';
 exception when insufficient_privilege then null;end;
 begin
  perform public.rr_compliance_log_snapshot('10000000-0000-0000-0000-000000000001','2026-01-01','2026-01-01');
  raise exception 'driver accessed owner logbook';
 exception when insufficient_privilege then null;end;
 begin
  perform public.rr_compliance_owner_archive('10000000-0000-0000-0000-000000000001','2026-01-01','2026-01-01');
  raise exception 'driver accessed source archive';
 exception when insufficient_privilege then null;end;
 begin
  update public.rr_compliance_evidence set file_name='changed';
  raise exception 'immutable evidence changed';
 exception when insufficient_privilege then null;end;
 begin
  delete from storage.objects where bucket_id='rr-compliance-private';
  if found then raise exception 'original deleted';end if;
 exception when insufficient_privilege then null;end;
end $$;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
insert into public.rr_compliance_reviews(evidence_id,decision,document_on,due_on,note) values('40000000-0000-0000-0000-000000000001','verified','2026-01-01','2027-01-01','private review');
insert into public.rr_compliance_evidence(id,operator_id,requirement,file_name,mime_type,byte_size,sha256) values
 ('40000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000002','drug_pre','private-drug.pdf','application/pdf',1,repeat('b',64));
do $$declare v jsonb;begin
 begin
  insert into public.rr_compliance_reviews(evidence_id,decision,document_on) values('40000000-0000-0000-0000-000000000002','verified','2026-01-01');
  raise exception 'unuploaded file verified';
 exception when insufficient_privilege then null;end;
 v:=public.rr_compliance_log_snapshot('10000000-0000-0000-0000-000000000001','2026-01-01','2026-01-02');
 if (v->>'revision')::integer<>5 or jsonb_array_length(v->'days')<>1 or v#>>'{days,0,events,0,status}'<>'OFF' then raise exception 'owner snapshot mismatch';end if;
 v:=public.rr_compliance_owner_archive('10000000-0000-0000-0000-000000000001','2026-01-01','2026-01-02');
 if (v->>'stored_day_count')::integer<>1 or v->>'format'<>'road_ready_owner_logbook_source_archive_v1'
 or not (v->'records' ? '["day","driver_primary","2026-01-01"]')
 or v->'records' ? '["day","other_driver","2026-01-01"]' then raise exception 'source archive mismatch';end if;
 begin
  perform public.rr_compliance_log_snapshot('10000000-0000-0000-0000-000000000001','2025-01-01','2026-01-02');
  raise exception 'unbounded snapshot allowed';
 exception when raise_exception then if sqlerrm='unbounded snapshot allowed' then raise;end if;end;
end $$;
insert into storage.objects(bucket_id,name) values('rr-compliance-private','10000000-0000-0000-0000-000000000002/40000000-0000-0000-0000-000000000002');
insert into public.rr_compliance_reviews(evidence_id,decision,document_on,note) values('40000000-0000-0000-0000-000000000002','verified','2026-01-01','restricted notes');
insert into public.rr_compliance_findings(operator_id,source,source_revision,record_day,code) values ('10000000-0000-0000-0000-000000000001','owner_logbook_snapshot',5,'2026-01-02','missing_day_record') on conflict do nothing;
insert into public.rr_compliance_findings(operator_id,source,source_revision,record_day,code) values ('10000000-0000-0000-0000-000000000001','owner_logbook_snapshot',5,'2026-01-02','missing_day_record') on conflict do nothing;
do $$begin
 if (select count(*) from public.rr_compliance_findings)<>1 then raise exception 'duplicate finding';end if;
 begin
  insert into public.rr_compliance_finding_reviews(finding_id,outcome,explanation) select id,'corrected','no evidence' from public.rr_compliance_findings;
  raise exception 'unsupported correction allowed';
 exception when check_violation then null;end;
end $$;
insert into public.rr_compliance_finding_reviews(finding_id,outcome,explanation,evidence_reference) select id,'corrected','reviewed source','source record ref' from public.rr_compliance_findings;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',true);
do $$declare v jsonb;d jsonb;begin
 v:=public.rr_compliance_summary('10000000-0000-0000-0000-000000000002');
 select x into d from jsonb_array_elements(v->'entries') x where x->>'requirement'='drug_pre';
 if d is null or d->>'decision'<>'verified' or d ? 'file_name' or d ? 'note' or (v->>'office')::boolean then raise exception 'driver summary leaked or lost status';end if;
 if exists(select from public.rr_compliance_reviews) or exists(select from public.rr_compliance_findings) or exists(select from public.rr_compliance_finding_reviews) then raise exception 'private reviews visible to driver';end if;
 if exists(select from storage.objects where name like '%40000000-0000-0000-0000-000000000002') then raise exception 'private proof visible';end if;
 begin perform public.rr_compliance_summary('10000000-0000-0000-0000-000000000003');raise exception 'other driver summary visible';exception when insufficient_privilege then null;end;
end $$;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000003',true);
do $$begin
 begin perform public.rr_compliance_summary('10000000-0000-0000-0000-000000000004');raise exception 'archived driver retained access';exception when insufficient_privilege then null;end;
end $$;

-- Fleet identity, unit-specific evidence and event-scope protections.
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
insert into public.rr_compliance_assets(operator_id,kind,serial_number,unit_number,make,model_year,owned,control_start)
values('10000000-0000-0000-0000-000000000001','truck','FIXTURE-TRUCK','228','Test',2000,true,'2026-01-01'),
 ('10000000-0000-0000-0000-000000000001','trailer','FIXTURE-TRAILER','529','Test',2019,true,'2026-01-01');
insert into public.rr_compliance_fleet_events(operator_id,kind,event_date,driver_name,reference,return_requested,safety_defect)
values('10000000-0000-0000-0000-000000000001','roadside','2026-01-03','Fixture driver','FIXTURE-INSPECTION',true,true);
insert into public.rr_compliance_evidence(id,operator_id,requirement,file_name,mime_type,byte_size,sha256,asset_id)
select gen_random_uuid(),operator_id,'asset_annual','fixture.pdf','application/pdf',1,repeat('c',64),id from public.rr_compliance_assets;
do $$declare a uuid;ev uuid;begin
 select id into a from public.rr_compliance_assets where kind='truck';
 select id into ev from public.rr_compliance_fleet_events limit 1;
 if (select count(*) from public.rr_compliance_evidence where requirement='asset_annual')<>2 then raise exception 'unit scope lost';end if;
 begin
 insert into public.rr_compliance_evidence(id,operator_id,requirement,file_name,mime_type,byte_size,sha256,event_id)
 values(gen_random_uuid(),'10000000-0000-0000-0000-000000000001','event_accident_report','wrong.pdf','application/pdf',1,repeat('d',64),ev);
 raise exception 'wrong event type accepted';
 exception when insufficient_privilege then null;end;
 begin
 insert into public.rr_compliance_evidence(id,operator_id,requirement,file_name,mime_type,byte_size,sha256,asset_id)
 values(gen_random_uuid(),'10000000-0000-0000-0000-000000000002','asset_annual','wrong.pdf','application/pdf',1,repeat('e',64),a);
 raise exception 'wrong operator asset accepted';
 exception when foreign_key_violation or insufficient_privilege then null;end;
end $$;
insert into public.rr_compliance_asset_services(operator_id,asset_id,record_kind,record_date,nature,due_on)
select operator_id,id,'schedule','2026-01-01','Fixture brakes','2026-02-01' from public.rr_compliance_assets where kind='truck';
insert into public.rr_compliance_asset_services(operator_id,asset_id,record_kind,record_date,nature,completes_schedule_id)
select operator_id,asset_id,'performed','2026-02-01','Fixture repair',id from public.rr_compliance_asset_services where record_kind='schedule';
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',true);
do $$begin
 if exists(select 1 from public.rr_compliance_assets) or exists(select 1 from public.rr_compliance_fleet_events) or exists(select 1 from public.rr_compliance_asset_services) then raise exception 'driver sees private fleet records';end if;
 begin
 insert into public.rr_compliance_assets(operator_id,kind,serial_number,make,model_year,owned,control_start) values('10000000-0000-0000-0000-000000000001','truck','BAD','Test',2000,true,'2026-01-01');
 raise exception 'driver changed fleet register';
 exception when insufficient_privilege then null;end;
end $$;


-- Run the scheduler's pure DB work as the database owner, without touching live data.
reset role;
select rr_compliance_private.run_daily('2026-04-01');
select rr_compliance_private.run_daily('2026-04-01');
select rr_compliance_private.run_daily('2026-12-12');
select rr_compliance_private.run_daily('2026-12-12');
do $$begin
 if (select count(*) from rr_compliance_private.quarter_snapshots where quarter_start='2026-01-01')<>1 then raise exception 'quarter backup missing or duplicate';end if;
 if (select day_count from rr_compliance_private.quarter_snapshots where quarter_start='2026-01-01')<>1 then raise exception 'source days invented or lost';end if;
 if (select count(*) from public.rr_compliance_deadline_alerts where requirement='cdl' and due_on='2027-01-01' and milestone=30)<>1 then raise exception 'deadline milestone missing or duplicate';end if;
 if rr_compliance_private.deadline_milestone('2026-12-13','2026-12-12')<>1 or rr_compliance_private.deadline_milestone('2026-12-27','2026-12-12')<>15 then raise exception 'deadline boundaries wrong';end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
do $$declare x jsonb;b jsonb;begin
 x:=public.rr_compliance_quarter_backup('10000000-0000-0000-0000-000000000001',null);
 if jsonb_array_length(x)<>1 then raise exception 'owner list unavailable';end if;
 b:=public.rr_compliance_quarter_backup('10000000-0000-0000-0000-000000000001',(x#>>'{0,id}')::uuid);
 if b->>'stored_day_count'<>'1' or b->'records' ? '["day","other_driver","2026-01-01"]' then raise exception 'quarter source isolation wrong';end if;
 perform public.rr_compliance_deadlines('10000000-0000-0000-0000-000000000001',true);
end $$;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',true);
do $$begin
 begin perform public.rr_compliance_quarter_backup('10000000-0000-0000-0000-000000000001',null);raise exception 'driver accessed owner backup';exception when insufficient_privilege then null;end;
 begin perform public.rr_compliance_deadlines('10000000-0000-0000-0000-000000000002',true);raise exception 'driver accessed company deadlines';exception when insufficient_privilege then null;end;
 if exists(select 1 from public.rr_compliance_deadline_alerts where operator_id<>'10000000-0000-0000-0000-000000000002') then raise exception 'other operator alerts visible';end if;
end $$;


-- Only the owner records actual service history and explicit archive date reviews.
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
insert into public.rr_compliance_service_history(operator_id,reviewed_from,reviewed_through,periods,evidence_reference)
values('10000000-0000-0000-0000-000000000002','2026-04-01','2026-09-30','[{"start_on":"2026-08-01","end_on":"2026-09-30"}]','Fixture signed lease');
insert into public.rr_compliance_evidence(id,operator_id,requirement,file_name,mime_type,byte_size,sha256)
values('40000000-0000-0000-0000-000000000099','10000000-0000-0000-0000-000000000002','hos_archive','fixture-logs.pdf','application/pdf',1,repeat('f',64));
insert into storage.objects(bucket_id,name) values('rr-compliance-private','10000000-0000-0000-0000-000000000002/40000000-0000-0000-0000-000000000099');
do $$begin
 begin
 insert into public.rr_compliance_reviews(evidence_id,decision,document_on,coverage_start,coverage_end)
 values('40000000-0000-0000-0000-000000000099','verified','2026-10-01','2026-08-01','2026-09-30');
 raise exception 'Unchecked coverage verified';
 exception when insufficient_privilege then null;end;
end $$;
insert into public.rr_compliance_reviews(evidence_id,decision,document_on,coverage_start,coverage_end,coverage_checked,coverage_gaps)
values('40000000-0000-0000-0000-000000000099','verified','2026-10-01','2026-08-01','2026-09-30',true,array['2026-08-15'::date]);
do $$declare x jsonb;begin
 x:=public.rr_compliance_summary('10000000-0000-0000-0000-000000000002');
 if x#>>'{service_history,reviewed_from}' is distinct from '2026-04-01' then raise exception 'Missing service history';end if;
 if not exists(select 1 from jsonb_array_elements(x->'entries') r where r->>'requirement'='hos_archive' and r->'coverage_gaps'='["2026-08-15"]'::jsonb) then raise exception 'Missing coverage gaps';end if;
end $$;
insert into public.rr_compliance_evidence(id,operator_id,requirement,file_name,mime_type,byte_size,sha256)
values('40000000-0000-0000-0000-000000000098','10000000-0000-0000-0000-000000000004','hos_archive','late-original.pdf','application/pdf',1,repeat('a',64));
insert into storage.objects(bucket_id,name) values('rr-compliance-private','10000000-0000-0000-0000-000000000004/40000000-0000-0000-0000-000000000098');
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',true);
do $$begin
 if exists(select 1 from public.rr_compliance_service_history) then raise exception 'Private service history leaked';end if;
 if public.rr_compliance_summary('10000000-0000-0000-0000-000000000002')->'service_history' is distinct from 'null'::jsonb then raise exception 'Service history returned to driver';end if;
 begin
 insert into public.rr_compliance_service_history(operator_id,reviewed_from,reviewed_through,periods,evidence_reference)
 values('10000000-0000-0000-0000-000000000002','2026-04-01','2026-09-30','[]','Unsupported change');
 raise exception 'Driver could change dates';
 exception when insufficient_privilege then null;end;
end $$;


-- Automatic quarterly backfill and later source revisions: fixture records only.
reset role;
update public.road_ready_account_workspaces
set payload=jsonb_set(payload,'{records}',(payload->'records')||'{"[\"day\",\"driver_primary\",\"2026-04-01\"]":{"certifyStatus":"Certified","eventsByDay":[{"status":"OFF","startMin":0,"endMin":1440}]},"[\"day\",\"driver_primary\",\"2026-07-01\"]":{"certifyStatus":"Needs signature","eventsByDay":[]}}'::jsonb),revision=6
where user_id='20000000-0000-0000-0000-000000000001';
do $$declare original jsonb;begin
 select payload into original from public.road_ready_account_workspaces where user_id='20000000-0000-0000-0000-000000000001';
 perform rr_compliance_private.run_daily('2026-10-01');
 perform rr_compliance_private.run_daily('2026-10-01');
 if (select count(*) from rr_compliance_private.quarter_snapshots where quarter_start in ('2026-04-01','2026-07-01'))<>2 then raise exception 'Two-quarter backfill missing or duplicated';end if;
 if original is distinct from (select payload from public.road_ready_account_workspaces where user_id='20000000-0000-0000-0000-000000000001') then raise exception 'Source logbook changed';end if;
end $$;
update public.road_ready_account_workspaces
set payload=jsonb_set(payload,'{records}',(payload->'records')||'{"[\"day\",\"driver_primary\",\"2026-07-02\"]":{"certifyStatus":"Certified","eventsByDay":[{"status":"OFF","startMin":0,"endMin":1440}]}}'::jsonb),revision=7
where user_id='20000000-0000-0000-0000-000000000001';
select rr_compliance_private.run_daily('2026-10-02');
select rr_compliance_private.run_daily('2026-10-02');
do $$begin
 if (select count(*) from rr_compliance_private.quarter_snapshots where quarter_start='2026-07-01')<>2 then raise exception 'Source revision history not retained';end if;
 if (select day_count from rr_compliance_private.quarter_snapshots where quarter_start='2026-07-01' and source_revision=6)<>1 then raise exception 'Earlier snapshot was modified';end if;
 if (select day_count from rr_compliance_private.quarter_snapshots where quarter_start='2026-07-01' and source_revision=7)<>2 then raise exception 'Later source days missing';end if;
end $$;
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
do $$declare rows jsonb; q jsonb;begin
 rows:=public.rr_compliance_quarter_backup('10000000-0000-0000-0000-000000000001',null);
 select value into q from jsonb_array_elements(rows) where value->>'quarter_start'='2026-07-01' and value->>'source_revision'='7';
 if q is null or (q->>'calendar_days')::integer<>92 or jsonb_array_length(q->'absent_days')<>90 or (q->>'marked_certified_days')::integer<>1 or (q->>'days_with_events')::integer<>1 then raise exception 'Quarter metadata incorrect: %',q;end if;
end $$;


-- Carrier-scoped actual arrival extracts and immutable, independent source references.
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
do $$declare a jsonb;begin
 a:=public.rr_compliance_arrivals('10000000-0000-0000-0000-000000000001','2026-01-01','2026-01-01');
 if jsonb_array_length(a)<>1 or a#>>'{0,load_number}'<>'REAL-1' or a#>>'{0,owner_reported}'<>'true' then raise exception 'Arrival source scope wrong';end if;
 begin perform public.rr_compliance_arrivals('10000000-0000-0000-0000-000000000003','2026-01-01','2026-01-01');raise exception 'Other carrier arrivals visible';exception when insufficient_privilege then null;end;
end $$;
insert into public.rr_compliance_findings(operator_id,source,source_revision,record_day,code,source_ref,source_detail) values
 ('10000000-0000-0000-0000-000000000001','owner_logbook_snapshot',5,'2026-01-01','arrival_rest_status_review','60000000-0000-0000-0000-000000000001','Fixture arrival'),
 ('10000000-0000-0000-0000-000000000001','owner_logbook_snapshot',5,'2026-01-01','arrival_rest_status_review','fixture-second','Fixture second');
insert into public.rr_compliance_findings(operator_id,source,source_revision,record_day,code,source_ref) values
 ('10000000-0000-0000-0000-000000000001','owner_logbook_snapshot',5,'2026-01-01','arrival_rest_status_review','fixture-second') on conflict do nothing;
do $$begin
 if (select count(*) from public.rr_compliance_findings where code='arrival_rest_status_review')<>2 then raise exception 'Source-specific findings not idempotent';end if;
end $$;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',true);
do $$begin
 begin perform public.rr_compliance_arrivals('10000000-0000-0000-0000-000000000001','2026-01-01','2026-01-01');raise exception 'Driver read owner arrivals';exception when insufficient_privilege then null;end;
end $$;


-- Historical vehicle links retain corrections and cannot cross carriers.
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
insert into public.rr_compliance_vehicle_links(operator_id,driver_operator_id,asset_id,start_on,end_on,evidence_reference)
select operator_id,'10000000-0000-0000-0000-000000000002',id,'2026-02-01','2026-02-02','Fixture BOL' from public.rr_compliance_assets where kind='truck' limit 1;
insert into public.rr_compliance_vehicle_links(operator_id,driver_operator_id,asset_id,start_on,end_on,evidence_reference,supersedes_id)
select operator_id,driver_operator_id,asset_id,start_on,'2026-02-03','Fixture corrected BOL',id from public.rr_compliance_vehicle_links;
do $$begin
 if (select count(*) from public.rr_compliance_vehicle_links)<>2 then raise exception 'History correction lost';end if;
 begin
  insert into public.rr_compliance_vehicle_links(operator_id,driver_operator_id,asset_id,start_on,end_on,evidence_reference)
  select operator_id,'10000000-0000-0000-0000-000000000003',id,'2026-02-01','2026-02-02','Wrong carrier' from public.rr_compliance_assets where kind='truck' limit 1;
  raise exception 'Cross carrier vehicle link accepted';
 exception when insufficient_privilege then null;end;
 begin
  update public.rr_compliance_vehicle_links set evidence_reference='Overwrite';
  raise exception 'Vehicle history update accepted';
 exception when insufficient_privilege then null;end;
end $$;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',true);
do $$begin
 if exists(select 1 from public.rr_compliance_vehicle_links) then raise exception 'Driver saw private vehicle history';end if;
end $$;


-- Smart source metadata and cross-instance AI budget. Synthetic originals only.
reset role;
update public.road_ready_account_workspaces set payload=jsonb_set(payload,'{records}',(payload->'records')||'{"[\"state\",\"dotWallet\"]":{"documents":{"driver_license":{"present":true,"expiresOn":"2028-01-01","attachmentDataUrl":"data:application/pdf;base64,PRIVATE-FIXTURE","number":"SECRET-FIXTURE","attachmentName":"fixture.pdf"}}}}'::jsonb) where user_id='20000000-0000-0000-0000-000000000001';
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
do $$declare r jsonb;begin
 r:=public.rr_compliance_smart_sources('10000000-0000-0000-0000-000000000001');
 if r#>>'{legacy_wallet,0,key}' is distinct from 'driver_license' or r#>>'{legacy_wallet,0,attachment}' is distinct from 'true' then raise exception 'Existing wallet metadata missing';end if;
 if r::text like '%PRIVATE-FIXTURE%' or r::text like '%SECRET-FIXTURE%' then raise exception 'Private source data leaked';end if;
 if public.rr_compliance_claim_ai('10000000-0000-0000-0000-000000000001') is distinct from true then raise exception 'First AI claim failed';end if;
 if public.rr_compliance_claim_ai('10000000-0000-0000-0000-000000000002') is distinct from false then raise exception 'Cross-workspace daily cap failed';end if;
end $$;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',true);
do $$begin
 begin perform public.rr_compliance_smart_sources('10000000-0000-0000-0000-000000000002');raise exception 'Driver accessed owner review';exception when insufficient_privilege then null;end;
 begin perform public.rr_compliance_claim_ai('10000000-0000-0000-0000-000000000002');raise exception 'Driver claimed AI review';exception when insufficient_privilege then null;end;
end $$;

-- Learning memory is per carrier, exact issue signature, versioned and revocable.
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub','20000000-0000-0000-0000-000000000001',true);
do $$declare a jsonb:='[{"code":"SYNC_LOGBOOK","priority":"urgent","count":1},{"code":"UCR_RENEWAL","priority":"soon","count":1}]'; b jsonb:='[{"code":"SYNC_LOGBOOK","rationale":"recover_source"},{"code":"UCR_RENEWAL","rationale":"deadline"}]'; v jsonb;begin
 if public.rr_compliance_learning('10000000-0000-0000-0000-000000000001','smart-priority-v1',a) is not null then raise exception 'Unexpected learned plan';end if;
 v:=public.rr_compliance_learning('10000000-0000-0000-0000-000000000001','smart-priority-v1',a,'approve',b);
 if v->'priorities' is distinct from b then raise exception 'Approval not saved';end if;
 v:=public.rr_compliance_learning('10000000-0000-0000-0000-000000000002','smart-priority-v1',jsonb_build_array(a->1,a->0));
 if v->'priorities' is distinct from b then raise exception 'Carrier exact reuse failed';end if;
 if public.rr_compliance_learning('10000000-0000-0000-0000-000000000001','smart-priority-v1','[{"code":"SYNC_LOGBOOK","priority":"urgent","count":2}]') is not null then raise exception 'Incompatible reuse';end if;
 begin perform public.rr_compliance_learning('10000000-0000-0000-0000-000000000001','smart-priority-v1','[{"code":null,"priority":"urgent","count":1}]');raise exception 'Null code accepted';exception when raise_exception then if sqlerrm='Null code accepted' then raise;end if;end;
 if public.rr_compliance_learning('10000000-0000-0000-0000-000000000001','smart-priority-v1',a,'revoke') is not null then raise exception 'Revocation did not take effect';end if;
end $$;
select set_config('request.jwt.claim.sub','30000000-0000-0000-0000-000000000001',true);
do $$begin
 begin perform public.rr_compliance_learning('10000000-0000-0000-0000-000000000002','smart-priority-v1','[{"code":"SYNC_LOGBOOK","priority":"urgent","count":1}]');raise exception 'Driver could access learning';exception when insufficient_privilege then null;end;
end $$;
reset role;
set local role anon;
do $$begin
 begin perform public.rr_compliance_summary('10000000-0000-0000-0000-000000000002');raise exception 'anon summary visible';exception when insufficient_privilege then null;end;
end $$;
rollback;
\echo 'Compliance schema and permission fixture passed'
