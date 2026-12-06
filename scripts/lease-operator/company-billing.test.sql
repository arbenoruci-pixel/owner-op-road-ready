-- Run only in disposable PostgreSQL after the Company Control migrations.
-- No mail or payment provider is involved. All fixture changes roll back.
begin;

do $$
declare r text;
begin
  foreach r in array array['anon','authenticated','service_role'] loop
    assert has_function_privilege(r,'public.rr_company_billing_status(uuid[])','EXECUTE')=(r='authenticated');
    assert has_function_privilege(r,'public.rr_company_mark_billing(uuid,text,integer,text)','EXECUTE')=(r='authenticated');
    assert not has_table_privilege(r,'rr_lease_private.company_billing_events','SELECT,INSERT,UPDATE,DELETE,TRUNCATE');
    assert not has_table_privilege(r,'rr_lease_private.current_company_billing','SELECT');
  end loop;
  assert (select relrowsecurity from pg_class where oid='rr_lease_private.company_billing_events'::regclass);
end $$;

insert into auth.users(id,email,email_confirmed_at) values
  ('ca000000-0000-4000-a000-000000000001','owner@billing.example',now()),
  ('ca000000-0000-4000-a000-000000000002','manager@billing.example',now()),
  ('ca000000-0000-4000-a000-000000000003','driver@billing.example',now()),
  ('ca000000-0000-4000-a000-000000000004','other@billing.example',now());
insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,company_name,driver_name,workspace_kind,share_bps) values
  ('cb000000-0000-4000-a000-000000000001','ca000000-0000-4000-a000-000000000001',null,'Fixture','Office','carrier',10000),
  ('cb000000-0000-4000-a000-000000000002','ca000000-0000-4000-a000-000000000001','ca000000-0000-4000-a000-000000000003','Fixture','Test Driver','leased',9200),
  ('cb000000-0000-4000-a000-000000000003','ca000000-0000-4000-a000-000000000004',null,'Separate','Other Office','carrier',10000);
insert into rr_lease_private.company_admin_memberships(owner_id,email,member_id,status,created_by,accepted_at) values
  ('ca000000-0000-4000-a000-000000000001','manager@billing.example','ca000000-0000-4000-a000-000000000002',
   'active','ca000000-0000-4000-a000-000000000001',now());
insert into public.rr_lease_loads(id,operator_id,broker_name,load_number,status,gross_cents,load_type,billing_channel,actual_delivery_date) values
  ('cc000000-0000-4000-a000-000000000001','cb000000-0000-4000-a000-000000000002','Example','QA-BILL-1','delivered',125000,'FREIGHT','FIRSTLINE_FACTORED',current_date),
  ('cc000000-0000-4000-a000-000000000002','cb000000-0000-4000-a000-000000000003','Example','QA-BILL-2','delivered',250000,'FREIGHT','FIRSTLINE_FACTORED',current_date);
select set_config('qa.billing_load','cc000000-0000-4000-a000-000000000001',true);
set local role authenticated;

-- The assigned driver and a different company's owner have no office access.
do $$
declare lid uuid:=current_setting('qa.billing_load')::uuid; actor text;
begin
  foreach actor in array array['ca000000-0000-4000-a000-000000000003','ca000000-0000-4000-a000-000000000004'] loop
    perform set_config('request.jwt.claim.sub',actor,true);
    assert public.rr_company_billing_status(array[lid])='[]'::jsonb;
    begin
      perform public.rr_company_mark_billing(lid,'invoiced',0,'QA-BILL-1');
      raise exception 'Unauthorized billing write succeeded';
    exception when insufficient_privilege then null; end;
  end loop;
end $$;

select set_config('request.jwt.claim.sub','ca000000-0000-4000-a000-000000000002',true);
do $$
declare lid uuid:=current_setting('qa.billing_load')::uuid; seen jsonb; inv jsonb;
begin
  seen:=public.rr_company_billing_status(array[lid,lid,'cc000000-0000-4000-a000-000000000002'::uuid]);
  assert jsonb_array_length(seen)=1 and seen->0->>'load_id'=lid::text;
  assert seen->0->>'status'='none' and (seen->0->>'revision')::int=0;
  inv:=public.rr_company_mark_billing(lid,'invoiced',0,'QA-BILL-1');
  assert inv->>'status'='invoiced' and inv->>'invoice_number'='QA-BILL-1';
  assert inv->>'invoiced_at' is not null and inv->>'paid_at' is null;
  assert (inv->>'revision')::int=1;
end $$;

-- A report can match a submitted invoice. Receipt of a report alone cannot
-- pay the invoice. Only confirmed funding counts, and a reversal removes it.
savepoint test_funding;
reset role;
insert into public.rr_lease_factoring_events(id,carrier_user_id,invoice_reference,event_type,
  amount_cents,event_at,review_status,external_reference,evidence_reference)
values('cd000000-0000-4000-a000-000000000001','ca000000-0000-4000-a000-000000000001',
  'QA-BILL-1','FUNDING',125000,now(),'PENDING_PROOF','EXAMPLE-FUND','fixture-report');
do $$begin
  assert exists(select from public.rr_lease_factoring_events
    where id='cd000000-0000-4000-a000-000000000001' and load_id=current_setting('qa.billing_load')::uuid
    and operator_id='cb000000-0000-4000-a000-000000000002' and review_status='PENDING_PROOF');
  assert public.rr_company_billing_status(array[current_setting('qa.billing_load')::uuid])->0->>'status'='invoiced';
end $$;
update public.rr_lease_factoring_events set review_status='VERIFIED' where id='cd000000-0000-4000-a000-000000000001';
do $$
declare b jsonb:=public.rr_company_billing_status(array[current_setting('qa.billing_load')::uuid])->0;
begin
  assert b->>'status'='paid' and b->>'paid_at' is not null and b->>'can_edit'='false';
end $$;
insert into public.rr_lease_factoring_events(carrier_user_id,operator_id,load_id,invoice_reference,event_type,
  amount_cents,event_at,review_status,external_reference,evidence_reference,reverses_id,reverses_external_reference)
select carrier_user_id,operator_id,load_id,invoice_reference,'REVERSAL',-amount_cents,now(),
  'VERIFIED','EXAMPLE-REV','fixture-reversal',id,external_reference from public.rr_lease_factoring_events
  where id='cd000000-0000-4000-a000-000000000001';
do $$begin
  assert public.rr_company_billing_status(array[current_setting('qa.billing_load')::uuid])->0->>'status'='invoiced';
end $$;
rollback to test_funding;

-- An owner sees the manager's update. A stale screen cannot pay the invoice.
select set_config('request.jwt.claim.sub','ca000000-0000-4000-a000-000000000001',true);
do $$
declare lid uuid:=current_setting('qa.billing_load')::uuid; row_ jsonb; rejected boolean:=false;
begin
  assert public.rr_company_billing_status(array[lid])->0->>'status'='invoiced';
  begin
    perform public.rr_company_mark_billing(lid,'paid',0,'QA-BILL-1');
  exception when serialization_failure then rejected:=true; end;
  assert rejected,'Stale billing change succeeded';
  row_:=public.rr_company_mark_billing(lid,'paid',1,'QA-BILL-1');
  assert row_->>'status'='paid' and row_->>'paid_at' is not null;
  assert (row_->>'revision')::int=2;
  row_:=public.rr_company_mark_billing(lid,'invoiced',2,'QA-BILL-1');
  assert row_->>'status'='invoiced' and row_->>'paid_at' is null;
  row_:=public.rr_company_mark_billing(lid,'none',3,null);
  assert row_->>'status'='none' and row_->>'invoiced_at' is null and row_->>'paid_at' is null;
end $$;
reset role;

do $$
declare lid uuid:=current_setting('qa.billing_load')::uuid;
begin
  assert (select count(*)=4 from rr_lease_private.company_billing_events where load_id=lid);
  assert (select actor='ca000000-0000-4000-a000-000000000002' and carrier_user_id='ca000000-0000-4000-a000-000000000001'
    from rr_lease_private.company_billing_events where load_id=lid and revision=1);
  assert (select actor='ca000000-0000-4000-a000-000000000001' and status='paid'
    from rr_lease_private.company_billing_events where load_id=lid and revision=2);
  assert (select status='delivered' and settlement_id is null and gross_cents=125000 from public.rr_lease_loads where id=lid);
  assert not exists(select from public.rr_lease_factoring where load_id=lid);
  assert not exists(select from public.rr_lease_factoring_events where load_id=lid);
  assert not exists(select from rr_lease_private.invoice_requests where load_id=lid);
  assert not exists(select from public.rr_lease_ledger_entries where load_id=lid);
end $$;
rollback;
