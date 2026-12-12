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
reset role;
set local role anon;
do $$begin
 begin perform public.rr_compliance_summary('10000000-0000-0000-0000-000000000002');raise exception 'anon summary visible';exception when insufficient_privilege then null;end;
end $$;
rollback;
\echo 'Compliance schema and permission fixture passed'
