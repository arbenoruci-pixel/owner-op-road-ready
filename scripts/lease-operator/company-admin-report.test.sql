begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('aa000000-0000-4000-a000-000000000001','owner@report.example',now()),
 ('aa000000-0000-4000-a000-000000000002','trusted@report.example',now()),
 ('aa000000-0000-4000-a000-000000000003','other@report.example',now());
insert into public.rr_lease_operators(carrier_user_id,workspace_kind,company_name,driver_name,share_bps,pay_weekday) values
 ('aa000000-0000-4000-a000-000000000001','carrier','Test logistics','Owner',10000,null),
 ('aa000000-0000-4000-a000-000000000003','carrier','Other company','Other owner',10000,null);
insert into rr_lease_private.company_admin_memberships(owner_id,member_id,created_by,email,status,accepted_at) values
 ('aa000000-0000-4000-a000-000000000001','aa000000-0000-4000-a000-000000000002',
  'aa000000-0000-4000-a000-000000000001','trusted@report.example','active',now());
do $$
declare owner_a uuid:='aa000000-0000-4000-a000-000000000001'; manager uuid:='aa000000-0000-4000-a000-000000000002';
  other uuid:='aa000000-0000-4000-a000-000000000003'; digest text:=encode(sha256('test'::bytea),'hex'); receipt jsonb;
begin
  assert not has_function_privilege('authenticated','public.rr_company_import_report(uuid,uuid,text,text,text,text,jsonb,jsonb)','EXECUTE');
  assert has_function_privilege('service_role','public.rr_company_import_report(uuid,uuid,text,text,text,text,jsonb,jsonb)','EXECUTE');
  receipt:=public.rr_company_import_report(owner_a,manager,'firstline','csv','dGVzdA==',digest,null,null);
  assert exists(select 1 from rr_lease_private.step2c_archives a join rr_lease_private.company_report_submitters s on s.archive_id=a.id
    where a.id=(receipt->>'archiveId')::uuid and a.carrier_user_id=owner_a and s.actor_id=manager);
  begin perform public.rr_company_import_report(other,manager,'firstline','csv','dGVzdA==',digest,null,null);
   raise exception 'foreign company accepted'; exception when insufficient_privilege then null; end;
  update rr_lease_private.company_admin_memberships set status='revoked',revoked_at=now(),revoked_by=owner_a where member_id=manager;
  begin perform public.rr_company_import_report(owner_a,manager,'firstline','csv','dGVzdA==',digest,null,null);
   raise exception 'revoked manager accepted'; exception when insufficient_privilege then null; end;
end $$;
rollback;
