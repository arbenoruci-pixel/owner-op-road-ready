-- Disposable PostgreSQL only, after the company scan migration.
begin;
do $$
declare r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    assert has_function_privilege(r,'public.rr_company_scan_read(uuid,integer,integer)','EXECUTE')=(r='authenticated');
    assert has_function_privilege(r,'public.rr_company_scan_write(uuid,integer,integer,text,text,integer,uuid,boolean)','EXECUTE')=(r='authenticated');
    assert not has_function_privilege(r,'rr_lease_private.company_scan_source(uuid)','EXECUTE');
    assert not has_table_privilege(r,'rr_lease_private.company_scan_parts','SELECT,INSERT,UPDATE,DELETE,TRUNCATE');
    assert not has_table_privilege(r,'rr_lease_private.company_scan_versions','SELECT,INSERT,UPDATE,DELETE,TRUNCATE');
  end loop;
  assert (select bool_and(relrowsecurity) from pg_class where oid in
    ('rr_lease_private.company_scan_versions'::regclass,'rr_lease_private.company_scan_parts'::regclass));
end $$;
insert into auth.users(id,email,email_confirmed_at) values
  ('ca000000-0000-4000-a000-000000000001','owner@scan.example',now()),
  ('ca000000-0000-4000-a000-000000000002','manager@scan.example',now()),
  ('ca000000-0000-4000-a000-000000000003','driver@scan.example',now()),
  ('ca000000-0000-4000-a000-000000000004','other@scan.example',now());
insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,company_name,driver_name,workspace_kind,share_bps) values
  ('cb000000-0000-4000-a000-000000000001','ca000000-0000-4000-a000-000000000001',null,'Fixture','Office','carrier',10000),
  ('cb000000-0000-4000-a000-000000000002','ca000000-0000-4000-a000-000000000001','ca000000-0000-4000-a000-000000000003','Fixture','Driver','leased',9200),
  ('cb000000-0000-4000-a000-000000000003','ca000000-0000-4000-a000-000000000004',null,'Other','Other Office','carrier',10000);
insert into rr_lease_private.company_admin_memberships(owner_id,email,member_id,status,created_by,accepted_at) values
  ('ca000000-0000-4000-a000-000000000001','manager@scan.example','ca000000-0000-4000-a000-000000000002',
   'active','ca000000-0000-4000-a000-000000000001',now());
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,gross_cents,load_type,billing_channel,actual_delivery_date) values
  ('cc000000-0000-4000-a000-000000000001','cb000000-0000-4000-a000-000000000002','Example','SCAN-1','delivered',125000,'FREIGHT','FIRSTLINE_FACTORED',current_date);
insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_path,is_ready,is_current)
values('cd000000-0000-4000-a000-000000000001','cc000000-0000-4000-a000-000000000001','bol','Example.jpg','image/jpeg',1,
  repeat('1',64),'cb000000-0000-4000-a000-000000000002/cc000000-0000-4000-a000-000000000001/cd000000-0000-4000-a000-000000000001',true,true);
select set_config('qa.scan_doc','cd000000-0000-4000-a000-000000000001',true);
set local role authenticated;
do $$
declare doc uuid:=current_setting('qa.scan_doc')::uuid; actor text;
begin
  foreach actor in array array['ca000000-0000-4000-a000-000000000003','ca000000-0000-4000-a000-000000000004'] loop
    perform set_config('request.jwt.claim.sub',actor,true);
    begin
      perform public.rr_company_scan_read(doc);
      raise exception 'Unauthorized read succeeded';
    exception when insufficient_privilege then null; end;
    begin
      perform public.rr_company_scan_write(doc,0,p_restore=>true);
      raise exception 'Unauthorized write reached the document';
    exception when insufficient_privilege then null; end;
  end loop;
end $$;
select set_config('request.jwt.claim.sub','ca000000-0000-4000-a000-000000000002',true);
do $$
declare doc uuid:=current_setting('qa.scan_doc')::uuid; upload uuid:=gen_random_uuid();
  a bytea:=('%PDF-'||repeat('X',393211))::bytea; b bytea:='%%EOF'::bytea;
  hash text:=encode(sha256(a||b),'hex'); size integer:=octet_length(a||b);
begin
  assert public.rr_company_scan_read(doc)->>'revision'='0';
  assert public.rr_company_scan_write(doc,0,0,translate(encode(a,'base64'),E'\n',''),hash,size,upload)=0;
  assert public.rr_company_scan_read(doc)->>'corrected'='false';
  begin
    perform public.rr_company_scan_write(doc,0,1,encode(b,'base64'),repeat('0',64),size,upload);
    raise exception 'Bad hash accepted';
  exception when invalid_parameter_value then null; end;
  assert public.rr_company_scan_read(doc)->>'revision'='0';
  assert public.rr_company_scan_write(doc,0,1,encode(b,'base64'),hash,size,upload)=1;
  assert public.rr_company_scan_read(doc)->>'sha256'=hash;
  assert decode(public.rr_company_scan_read(doc,1,0)->>'body','base64')=a;
  assert decode(public.rr_company_scan_read(doc,1,1)->>'body','base64')=b;
end $$;
select set_config('request.jwt.claim.sub','ca000000-0000-4000-a000-000000000001',true);
do $$
declare doc uuid:=current_setting('qa.scan_doc')::uuid;
begin
  assert public.rr_company_scan_read(doc)->>'revision'='1';
  begin
    perform public.rr_company_scan_write(doc,0,p_restore=>true);
    raise exception 'Stale restore succeeded';
  exception when serialization_failure then null; end;
  assert public.rr_company_scan_write(doc,1,p_restore=>true)=2;
  assert public.rr_company_scan_read(doc)->>'corrected'='false';
  begin
    perform public.rr_company_scan_read(doc,1,0);
    raise exception 'Stale version returned';
  exception when serialization_failure then null; end;
end $$;
reset role;
do $$
declare doc uuid:=current_setting('qa.scan_doc')::uuid;
begin
  assert (select sha256=repeat('1',64) and is_ready and is_current and file_name='Example.jpg' from public.rr_lease_documents where id=doc);
  assert (select count(*)=2 and count(pdf)=0 from rr_lease_private.company_scan_versions where document_id=doc);
  assert not exists(select from rr_lease_private.company_scan_parts where document_id=doc);
end $$;
rollback;
