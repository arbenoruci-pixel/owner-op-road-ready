-- Synthetic tenant separation, driver isolation and consecutive requests made by the same session.
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('da000000-0000-4000-a000-000000000001','owner@delegation.example',now()),
 ('da000000-0000-4000-a000-000000000002','admin@delegation.example',now()),
 ('da000000-0000-4000-a000-000000000003','other@delegation.example',now());
insert into public.rr_lease_operators(id,carrier_user_id,company_name,driver_name,workspace_kind,share_bps) values
 ('db000000-0000-4000-a000-000000000001','da000000-0000-4000-a000-000000000001','Carrier A','Owner A','carrier',10000),
 ('db000000-0000-4000-a000-000000000002','da000000-0000-4000-a000-000000000001','Carrier A','Driver A','leased',9200),
 ('db000000-0000-4000-a000-000000000003','da000000-0000-4000-a000-000000000003','Carrier B','Driver B','leased',9200);
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status) values
 ('dc000000-0000-4000-a000-000000000001','db000000-0000-4000-a000-000000000002','Broker A','DELEGATED','staging'),
 ('dc000000-0000-4000-a000-000000000002','db000000-0000-4000-a000-000000000003','Broker B','FOREIGN','assigned');
insert into public.rr_lease_settlements(operator_id,week_start)
select id,'2026-11-23'::date from public.rr_lease_operators where workspace_kind='leased';
insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_backend,storage_path,is_ready,operator_visible)
select d.id,l.id,'supporting','Office.pdf','application/pdf',3,
 encode(sha256('pdf'::bytea),'hex'),'database',l.operator_id||'/'||l.id||'/'||d.id,true,false from public.rr_lease_loads l
cross join lateral (select ('de000000-0000-4000-a000-'||right(l.id::text,12))::uuid as id) d;
insert into rr_lease_private.document_chunks select id,0,'pdf'::bytea from public.rr_lease_documents;
insert into public.rr_lease_wallet_requirements(operator_id,slot_key,title,expiry_required,active,evidence_reference)
values ('db000000-0000-4000-a000-000000000002','personal','Personal ID',true,true,'fixture');
insert into public.rr_lease_wallet_documents
  (id,operator_id,slot_key,category,title,file_name,mime_type,byte_size,sha256,is_current,is_ready,revision)
values ('dc000000-0000-4000-a000-000000000099','db000000-0000-4000-a000-000000000002',
  'personal','license','License','license.pdf','application/pdf',3,encode(sha256('pdf'::bytea),'hex'),true,true,1);
insert into rr_lease_private.wallet_chunks values ('dc000000-0000-4000-a000-000000000099',0,'pdf'::bytea);
insert into public.rr_lease_wallet_documents
  (id,operator_id,slot_key,category,title,file_name,mime_type,byte_size,sha256,is_current,is_ready,revision)
values ('dc000000-0000-4000-a000-000000000098','db000000-0000-4000-a000-000000000002',
  'settlement.2026-11-23.fixture','other','Issued settlement','week.pdf','application/pdf',3,encode(sha256('pdf'::bytea),'hex'),true,true,1);
insert into rr_lease_private.wallet_chunks values ('dc000000-0000-4000-a000-000000000098',0,'pdf'::bytea);
insert into rr_lease_private.company_admin_memberships(id,owner_id,email,member_id,status,created_by,accepted_at)
values ('df000000-0000-4000-a000-000000000001','da000000-0000-4000-a000-000000000001','admin@delegation.example',
'da000000-0000-4000-a000-000000000002','active','da000000-0000-4000-a000-000000000001',now());
set local role authenticated;
select set_config('request.jwt.claim.sub','da000000-0000-4000-a000-000000000002',true);
do $$
declare l public.rr_lease_loads;
begin
  assert (select count(*)=2 from public.rr_lease_operators);
  assert (select count(*)=0 from public.rr_lease_open_driver_workspace());
  assert (select count(*)=1 from public.rr_lease_loads);
  assert (select count(*)=1 from public.rr_lease_settlement_totals);
  assert (select count(id)=1 from public.rr_lease_documents);
  assert not exists(select operator_id from public.rr_lease_wallet_requirements);
  assert (select count(id)=1 from public.rr_lease_wallet_documents);
  assert public.rr_lease_wallet_download_chunk('dc000000-0000-4000-a000-000000000098',0)='cGRm';
  begin
    perform public.rr_lease_wallet_download_chunk('dc000000-0000-4000-a000-000000000099',0);
    raise exception 'Personal wallet returned';
  exception when insufficient_privilege then null; end;
  select * into strict l from public.rr_lease_loads;
  perform public.rr_company_edit_load(l.operator_id,l.id,l.updated_at,'{"broker_name":"Office edit"}');
  assert (select broker_name='Office edit' from public.rr_lease_loads);
  assert jsonb_array_length(public.rr_lease_driver_route(l.id))=2;
  assert public.rr_lease_download_chunk('de000000-0000-4000-a000-000000000001',0)='cGRm';
  begin
    perform public.rr_lease_download_chunk('de000000-0000-4000-a000-000000000002',0);
    raise exception 'Foreign original returned';
  exception when insufficient_privilege then null; end;
  begin
    perform public.rr_company_edit_load('db000000-0000-4000-a000-000000000003',
      'dc000000-0000-4000-a000-000000000002',now(),'{"broker_name":"Wrong tenant"}');
    raise exception 'Foreign load modified';
  exception when no_data_found then null; end;
end $$;
select set_config('request.jwt.claim.sub','da000000-0000-4000-a000-000000000001',true);
select public.rr_company_revoke_admin('da000000-0000-4000-a000-000000000001','df000000-0000-4000-a000-000000000001');
select set_config('request.jwt.claim.sub','da000000-0000-4000-a000-000000000002',true);
do $$
begin
  assert not exists(select id from public.rr_lease_loads);
  assert not exists(select from public.rr_lease_settlement_totals);
  assert not exists(select id from public.rr_lease_wallet_documents);
  begin
    perform public.rr_lease_download_chunk('de000000-0000-4000-a000-000000000001',0);
    raise exception 'Revoked user read original';
  exception when insufficient_privilege then null; end;
end $$;
rollback;
