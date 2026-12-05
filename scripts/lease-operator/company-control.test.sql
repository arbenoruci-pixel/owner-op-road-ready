-- Synthetic data in a disposable database.
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('a0000000-0000-4000-a000-000000000001','office@control.example',now()),
 ('a0000000-0000-4000-a000-000000000002','driver@control.example',now());
insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,company_name,driver_name) values
 ('b0000000-0000-4000-a000-000000000001','a0000000-0000-4000-a000-000000000001','a0000000-0000-4000-a000-000000000002','Test','Driver');
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,pickup_address,delivery_address)
values('c0000000-0000-4000-a000-000000000001','b0000000-0000-4000-a000-000000000001','Test','CC1','assigned','Old pickup','Old delivery');
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,steps)
values('c0000000-0000-4000-a000-000000000002','b0000000-0000-4000-a000-000000000001','Test','CC2','picked_up',
 '[{"title":"Delivery 1","address":"First drop"},{"title":"Delivery 2","address":"Second drop"}]');
insert into rr_lease_private.driver_stop_pods(document_id,load_id,stop_key) values
 ('d0000000-0000-4000-a000-000000000001','c0000000-0000-4000-a000-000000000002',md5('delivery:first drop')||'-1');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-a000-000000000002"}',true);
do $$
declare l public.rr_lease_loads;
begin
 select * into strict l from public.rr_lease_loads where load_number='CC1';
 begin perform public.rr_company_edit_load(l.operator_id,l.id,l.updated_at,'{"broker_name":"wrong"}'); raise exception 'Driver wrote dispatch data';
 exception when no_data_found then null; end;
end $$;
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-a000-000000000001"}',true);
do $$
declare l public.rr_lease_loads; t timestamptz; r jsonb;
begin
 select * into strict l from public.rr_lease_loads where load_number='CC1';
 select public.rr_company_edit_load(l.operator_id,l.id,l.updated_at,
 '{"pickup_address":"New pickup","steps":[{"kind":"pickup","id":"Old pickup","place":"Updated facility","address":"New pickup","reference":"NEW-1"}]}') into t;
 r:=public.rr_lease_driver_route(l.id);
 assert r->0->>'place'='Updated facility' and r->0->>'reference'='NEW-1';
 assert r->0->>'key'=md5('pickup:old pickup')||'-1';
 begin perform public.rr_company_edit_load(l.operator_id,l.id,l.updated_at,'{"load_number":"stale"}');raise exception 'Stale edit accepted';
 exception when raise_exception then if sqlerrm not like 'This load changed%' then raise;end if;end;
 begin perform public.rr_company_edit_load(l.operator_id,l.id,t,'{"operator_id":null}');raise exception 'Invalid write accepted';
 exception when raise_exception then if sqlerrm<>'Invalid dispatch fields' then raise;end if;end;
end $$;
do $$
declare l public.rr_lease_loads; doc uuid:='d0000000-0000-4000-a000-000000000001';
  r jsonb; prev text:=md5('delivery:first drop')||'-1'; dest text:=md5('delivery:second drop')||'-1';
begin
 select * into strict l from public.rr_lease_loads where load_number='CC2';
 assert public.rr_company_move_stop_pod(l.operator_id,l.id,doc,prev,dest);
 r:=public.rr_lease_driver_route(l.id);
 assert r->1->'pods'='[]' and r->2->'pods'->0->>'id'=doc::text;
 begin perform public.rr_company_move_stop_pod(l.operator_id,l.id,doc,prev,dest);raise exception 'Stale move accepted';
 exception when raise_exception then if sqlerrm not like 'POD filing changed%' then raise;end if;end;
end $$;
rollback;
