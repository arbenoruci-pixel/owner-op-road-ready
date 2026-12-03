-- Disposable database only. Exercise the ordinary private driver upload flow.
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('a0000000-0000-4000-a000-000000000001','office@stops.example',now()),
 ('a0000000-0000-4000-a000-000000000002','driver@stops.example',now());
insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,company_name,driver_name) values
 ('b0000000-0000-4000-a000-000000000001','a0000000-0000-4000-a000-000000000001','a0000000-0000-4000-a000-000000000002','Test','Driver');
insert into rr_lease_private.pod_workflow_carriers(carrier_user_id) values('a0000000-0000-4000-a000-000000000001');
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,pickup_address,delivery_address,steps)
values('c0000000-0000-4000-a000-000000000001','b0000000-0000-4000-a000-000000000001','Test','STOP-001','assigned',
 '1 Main St, Albany, NY 12203','3 Blank St, Boston, MA 02111',
 '[{"title":"Pickup","detail":"1 Main St, Albany, NY 12203. Desk 2"},
 {"title":"Delivery 1 · Warehouse · 6 AM–noon ET","detail":"2 Main St, Hartford, CT 06101. PO 900"},
 {"title":"Dispatch instructions","detail":"Call at delivery"},
 {"type":"delivery","place":"Depot","address":"4 East St, Dover, NH 03820"},
 {"title":"Final delivery · Market","detail":"3 Blank St, Boston, MA 02111. Use gate B"}]');
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-a000-000000000002"}',true);
do $$
declare
  lid uuid:='c0000000-0000-4000-a000-000000000001'; r jsonb; original bytea; reservation uuid;
  result jsonb; again jsonb; rec int; role_key text;
begin
  r:=public.rr_lease_driver_route(lid);
  assert jsonb_array_length(r)=4 and r->1->>'place'='Warehouse' and r->1->>'schedule'='6 AM–noon ET';
  assert r->1->>'address'='2 Main St, Hartford, CT 06101' and r->1->>'note'='PO 900';
  perform public.rr_lease_driver_stop_done(lid,r->0->>'key');
  perform public.rr_lease_driver_stop_done(lid,r->1->>'key');
  perform public.rr_lease_driver_stop_done(lid,r->1->>'key');
  for rec in 1..3 loop
    original:=convert_to('%PDF-1.4 test proof '||rec,'UTF8');
    reservation:=(public.rr_lease_step2b_create_upload(gen_random_uuid(),lid,null,null,'POD.pdf','application/pdf',octet_length(original))->>'uploadId')::uuid;
    if rec=1 then
      begin
        perform public.rr_lease_commit_stop_pod(reservation,encode(original,'base64'),encode(sha256(original),'hex'),'application/pdf',r->0->>'key');
        raise exception 'Accepted a pickup POD';
      exception when invalid_parameter_value then null; end;
    end if;
    result:=public.rr_lease_commit_stop_pod(reservation,encode(original,'base64'),encode(sha256(original),'hex'),'application/pdf',r->rec->>'key');
    again:=public.rr_lease_commit_stop_pod(reservation,encode(original,'base64'),encode(sha256(original),'hex'),'application/pdf',r->rec->>'key');
    assert result=again and result->>'stopKey'=r->rec->>'key' and result->>'review_status'='PENDING';
    if rec=1 then
      begin
        perform public.rr_lease_commit_stop_pod(reservation,encode(original,'base64'),encode(sha256(original),'hex'),'application/pdf',r->2->>'key');
        raise exception 'Moved POD to the wrong delivery';
      exception when unique_violation then null; end;
    end if;
    r:=public.rr_lease_driver_route(lid);
    assert jsonb_array_length(r->rec->'pods')=1;
    assert (r->rec->'pods'->0->>'id')=result->>'documentId';
    if rec<3 then assert r->(rec+1)->'pods'='[]'::jsonb; end if;
  end loop;
  assert r->0->>'doneAt' is not null and r->1->>'doneAt' is not null;
  assert r->2->>'doneAt' is null and r->3->>'doneAt' is null;
  role_key:=r->1->>'key';
  perform set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-a000-000000000001"}',true);
  assert public.rr_lease_driver_route(lid)=r;
  perform set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-a000-000000000003"}',true);
  assert public.rr_lease_driver_route(lid)='[]'::jsonb;
  begin perform public.rr_lease_driver_stop_done(lid,role_key); raise exception 'Foreign driver marked a stop done';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$begin
  assert (select count(*)=2 from rr_lease_private.driver_stop_completions where load_id='c0000000-0000-4000-a000-000000000001');
  assert (select count(*)=3 from rr_lease_private.driver_stop_pods where load_id='c0000000-0000-4000-a000-000000000001');
  assert (select count(*)=3 from rr_lease_private.pod_mail_outbox where load_id='c0000000-0000-4000-a000-000000000001');
  assert exists(select from public.rr_lease_loads where load_number='STOP-001' and status='assigned' and final_pod_id is null);
end $$;

-- A weekend run may span two history weeks. Keep each POD's own receipt time.
with stops as (
  select s.stop->>'key' as key,s.ord
    from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) with ordinality s(stop,ord)
   where l.id='c0000000-0000-4000-a000-000000000001'
)
update rr_lease_private.driver_stop_pods p
   set attached_at=timestamptz '2026-11-28 10:00-06' + ((s.ord-2) * interval '1 day')
  from stops s where p.load_id='c0000000-0000-4000-a000-000000000001' and p.stop_key=s.key;
set local role authenticated;
select set_config('request.jwt.claims','{"sub":"a0000000-0000-4000-a000-000000000002"}',true);
do $$
declare r jsonb := public.rr_lease_driver_route('c0000000-0000-4000-a000-000000000001');
begin
  assert (r->2->'pods'->0->>'attachedAt')::timestamptz = timestamptz '2026-11-29 10:00-06';
  assert (r->3->'pods'->0->>'attachedAt')::timestamptz = timestamptz '2026-11-30 10:00-06';
end $$;
rollback;
