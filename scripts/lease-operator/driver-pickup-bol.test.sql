-- Disposable database; all synthetic records are rolled back.
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('b0010000-0000-4000-a000-000000000001','owner@bol.example',now()),
 ('b0010000-0000-4000-a000-000000000002','driver@bol.example',now()),
 ('b0010000-0000-4000-a000-000000000003','unassigned@bol.example',now());
insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,company_name,driver_name) values
 ('b0020000-0000-4000-a000-000000000001','b0010000-0000-4000-a000-000000000001','b0010000-0000-4000-a000-000000000002','Test','Driver');
insert into public.rr_lease_operators(id,carrier_user_id,workspace_kind,share_bps,company_name,driver_name) values
 ('b0020000-0000-4000-a000-000000000002','b0010000-0000-4000-a000-000000000001','carrier',10000,'Test own','Owner');
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,pickup_address,delivery_address,steps) values
 ('b0030000-0000-4000-a000-000000000001','b0020000-0000-4000-a000-000000000001','Test','M','assigned','First','Last',
 '[{"kind":"pickup","id":"S1","address":"First"},{"kind":"pickup","id":"S2","address":"Second"}]'),
 ('b0030000-0000-4000-a000-000000000002','b0020000-0000-4000-a000-000000000002','Test','S','picked_up','One','Last','[]');
do $$declare l record; d uuid; raw bytea; k text;
begin
  assert not has_table_privilege('authenticated','rr_lease_private.pickup_bol_filings','select');
  assert not has_function_privilege('authenticated','rr_lease_private.pickup_bol_documents(uuid,uuid,text)','execute');
  assert not has_function_privilege('anon','public.rr_pickup_bol_file(uuid,text,uuid,text,text,text,text)','execute');
  for l in select * from public.rr_lease_loads where load_number in ('M','S') loop
    foreach k in array array['bol','pod'] loop
      d:=gen_random_uuid(); raw:=convert_to('%PDF-1.7 '||l.id::text||k,'UTF8');
      insert into public.rr_lease_documents(id,load_id,kind,file_name,byte_size,mime_type,sha256,storage_path,is_ready,operator_visible)
      values(d,l.id,k,'legacy.pdf',length(raw),'application/pdf',encode(sha256(raw),'hex'),l.operator_id::text||'/'||l.id::text||'/'||d::text,true,true);
      insert into rr_lease_private.document_chunks values(d,0,raw);
    end loop;
  end loop;
end $$;
set local role authenticated;
do $$declare
  m uuid:='b0030000-0000-4000-a000-000000000001'; s uuid:='b0030000-0000-4000-a000-000000000002';
  pu text; pu2 text; del text; own text; req uuid:=gen_random_uuid(); data jsonb; replay jsonb; second jsonb;
  raw bytea:=convert_to('%PDF-1.7'||repeat('BOL pages ',6000),'UTF8'); b64 text:=replace(encode(raw,'base64'),chr(10),''); h text:=encode(sha256(raw),'hex');
begin
  perform set_config('request.jwt.claims','{"sub":"b0010000-0000-4000-a000-000000000002"}',true);
  pu:=public.rr_lease_driver_route(m)->0->>'key'; pu2:=public.rr_lease_driver_route(m)->1->>'key'; del:=public.rr_lease_driver_route(m)->2->>'key';
  assert public.rr_pickup_bol_list(m,pu)='[]'::jsonb; -- do not guess the pickup for untagged office paperwork
  data:=public.rr_pickup_bol_file(m,pu,req,'two-pages.pdf','application/pdf',b64,h);
  assert data->>'kind'='bol' and data->>'load_id'=m::text and (data->>'chunk_count')::integer=2;
  assert data=public.rr_pickup_bol_list(m,pu)->0 and public.rr_pickup_bol_list(m,pu2)='[]'::jsonb;
  assert decode(public.rr_lease_download_chunk((data->>'id')::uuid,0),'base64')||decode(public.rr_lease_download_chunk((data->>'id')::uuid,1),'base64')=raw;
  replay:=public.rr_pickup_bol_file(m,pu,req,'two-pages.pdf','application/pdf',b64,h);
  assert replay=data;
  replay:=public.rr_pickup_bol_file(m,pu,gen_random_uuid(),'other-name.pdf','application/pdf',b64,h);
  assert replay=data;
  begin perform public.rr_pickup_bol_file(m,pu2,gen_random_uuid(),'copy.pdf','application/pdf',b64,h); raise exception 'cross-pickup duplicate';
  exception when unique_violation then null; end;
  begin perform public.rr_pickup_bol_file(m,del,gen_random_uuid(),'copy.pdf','application/pdf',b64,h); raise exception 'filed at delivery';
  exception when invalid_parameter_value then null; end;
  begin perform public.rr_pickup_bol_file(m,pu,req,'a.pdf','application/pdf',b64,h); raise exception 'conflicting retry';
  exception when unique_violation then null; end;
  begin perform public.rr_pickup_bol_file(m,pu,gen_random_uuid(),'a.jpg','image/jpeg',b64,h); raise exception 'spoofed MIME';
  exception when invalid_parameter_value then null; end;
  begin perform public.rr_pickup_bol_file(m,pu,gen_random_uuid(),'a.pdf','application/pdf',b64,repeat('0',64)); raise exception 'wrong digest';
  exception when invalid_parameter_value then null; end;
  perform set_config('request.jwt.claims','{"sub":"b0010000-0000-4000-a000-000000000003"}',true);
  assert public.rr_pickup_bol_list(m,pu)='[]'::jsonb;
  begin perform public.rr_pickup_bol_file(m,pu,req,'two-pages.pdf','application/pdf',b64,h); raise exception 'foreign replay';
  exception when insufficient_privilege then null; end;
  begin perform public.rr_lease_download_chunk((data->>'id')::uuid,0); raise exception 'foreign read';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims','{"sub":"b0010000-0000-4000-a000-000000000001"}',true);
  assert public.rr_pickup_bol_list(m,pu)='[]'::jsonb; -- another person's driving workspace
  own:=public.rr_lease_driver_route(s)->0->>'key';
  assert jsonb_array_length(public.rr_pickup_bol_list(s,own))=1;
  assert public.rr_pickup_bol_list(s,own)->0->>'kind'='bol'; -- single legacy BOL; never the POD
  begin perform public.rr_pickup_bol_file(s,own,gen_random_uuid(),'copy.pdf','application/pdf',b64,h); raise exception 'cross-load bytes';
  exception when unique_violation then null; end;
  raw:=convert_to('%PDF-1.7 carrier BOL','UTF8');
  second:=public.rr_pickup_bol_file(s,own,gen_random_uuid(),'owner.pdf','application/pdf',encode(raw,'base64'),encode(sha256(raw),'hex'));
  assert second->>'load_id'=s::text;
  assert decode(public.rr_lease_download_chunk((second->>'id')::uuid,0),'base64')=raw;
end $$;
reset role;
do $$begin
  assert not exists(select from public.rr_lease_mail_events);
  assert not exists(select from rr_lease_private.driver_stop_completions);
  assert not exists(select from rr_lease_private.driver_stop_pods);
  assert exists(select from public.rr_lease_loads where load_number='M' and final_pod_id is null and status='assigned' and settlement_id is null);
end $$;
rollback;
