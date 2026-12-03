-- Run on a disposable migrated database, using synthetic identities and shipments.
begin;
insert into auth.users(id,email,email_confirmed_at) values
  ('cd010000-0000-4000-a000-000000000001','start-owner@example.test',now()),
  ('cd010000-0000-4000-a000-000000000002','start-leased@example.test',now()),
  ('cd010000-0000-4000-a000-000000000003','start-other@example.test',now());
insert into public.rr_lease_operators(id,workspace_kind,carrier_user_id,driver_user_id,share_bps,company_name,driver_name) values
  ('cd020000-0000-4000-a000-000000000001','carrier','cd010000-0000-4000-a000-000000000001',null,10000,'Fixture','Owner'),
  ('cd020000-0000-4000-a000-000000000002','leased','cd010000-0000-4000-a000-000000000001','cd010000-0000-4000-a000-000000000002',9200,'Fixture','Driver');
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,gross_cents) values
  ('cd030000-0000-4000-a000-000000000001','cd020000-0000-4000-a000-000000000001','Fixture','Own','staging',43500),
  ('cd030000-0000-4000-a000-000000000002','cd020000-0000-4000-a000-000000000002','Fixture','Leased','staging',null),
  ('cd030000-0000-4000-a000-000000000003','cd020000-0000-4000-a000-000000000001','Fixture','Delivered','delivered',null);
insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_backend,storage_path)
values('cd040000-0000-4000-a000-000000000001','cd030000-0000-4000-a000-000000000001','ratecon','pending.pdf','application/pdf',7,repeat('1',64),'database',
'cd020000-0000-4000-a000-000000000001/cd030000-0000-4000-a000-000000000001/cd040000-0000-4000-a000-000000000001');
do $$
declare
  own uuid := 'cd030000-0000-4000-a000-000000000001';
  leased uuid := 'cd030000-0000-4000-a000-000000000002';
  snapshot jsonb;
  before_doc jsonb;
  started_at timestamptz;
begin
  assert has_function_privilege('authenticated','public.rr_start_my_staged_freight(uuid)','execute');
  assert not has_function_privilege('anon','public.rr_start_my_staged_freight(uuid)','execute');
  assert not has_function_privilege('service_role','public.rr_start_my_staged_freight(uuid)','execute');
  select to_jsonb(l)-array['status','updated_at','arrival_route_changed_at'] into snapshot from public.rr_lease_loads l where id=own;
  select to_jsonb(d) into before_doc from public.rr_lease_documents d where load_id=own;
  perform set_config('request.jwt.claims','{"sub":"cd010000-0000-4000-a000-000000000003"}',true);
  begin perform public.rr_start_my_staged_freight(own); assert false,'Other account started freight';
    exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims','{"sub":"cd010000-0000-4000-a000-000000000002"}',true);
  begin perform public.rr_start_my_staged_freight(leased); assert false,'Leased driver started hidden freight';
    exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims','{"sub":"cd010000-0000-4000-a000-000000000001"}',true);
  begin perform public.rr_start_my_staged_freight(leased); assert false,'Owner started a leased shipment through owner portal';
    exception when insufficient_privilege then null; end;
  begin perform public.rr_start_my_staged_freight('cd030000-0000-4000-a000-000000000003'); assert false,'Delivered load reopened';
    exception when invalid_parameter_value then null; end;
  assert public.rr_start_my_staged_freight(own);
  select updated_at into started_at from public.rr_lease_loads where id=own;
  assert public.rr_start_my_staged_freight(own);
  assert (select status='assigned' and updated_at=started_at and to_jsonb(l)-array['status','updated_at','arrival_route_changed_at']=snapshot from public.rr_lease_loads l where id=own);
  assert (select to_jsonb(d)=before_doc from public.rr_lease_documents d where load_id=own);
  assert not exists(select from public.rr_lease_ledger_entries where load_id=own);
  assert not exists(select from public.rr_lease_factoring where load_id=own);
end $$;
rollback;
