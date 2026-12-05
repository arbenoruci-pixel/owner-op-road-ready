-- Disposable fixture. Tests actual report scoping, settlement review and audit attribution.
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('fa000000-0000-4000-8000-000000000001','finance-owner@example.test',now()),
 ('fa000000-0000-4000-8000-000000000002','finance-admin@example.test',now()),
 ('fa000000-0000-4000-8000-000000000003','other-owner@example.test',now());
insert into public.rr_lease_operators(id,carrier_user_id,workspace_kind,share_bps,company_name,driver_name) values
 ('fb000000-0000-4000-8000-000000000001','fa000000-0000-4000-8000-000000000001','carrier',10000,'Test A','A'),
 ('fb000000-0000-4000-8000-000000000002','fa000000-0000-4000-8000-000000000001','leased',9200,'Test A driver','A driver'),
 ('fb000000-0000-4000-8000-000000000003','fa000000-0000-4000-8000-000000000003','leased',9200,'Test B driver','B driver');
insert into rr_lease_private.company_admin_memberships(owner_id,email,member_id,created_by,status,accepted_at) values
 ('fa000000-0000-4000-8000-000000000001','finance-admin@example.test','fa000000-0000-4000-8000-000000000002','fa000000-0000-4000-8000-000000000001','active',now());
insert into public.rr_lease_settlements(id,operator_id,week_start) values
 ('fc000000-0000-4000-8000-000000000001','fb000000-0000-4000-8000-000000000002','2026-12-07'),
 ('fc000000-0000-4000-8000-000000000002','fb000000-0000-4000-8000-000000000003','2026-12-07');

set local role authenticated;
select set_config('request.jwt.claim.sub','fa000000-0000-4000-8000-000000000002',true);
do $$
declare q jsonb:=public.rr_lease_step3_worklist();
begin
 assert jsonb_array_length(q->'settlements')=1 and q->'settlements'->0->>'id'='fc000000-0000-4000-8000-000000000001';
 perform public.rr_lease_step3_company_summary('2026-12-07');
 perform public.rr_lease_step2b_owner_inbox(10,null);
 assert public.rr_lease_step2c_report_review(10)='{"conflicts":[],"firstline":[]}'::jsonb;
 perform public.rr_lease_step3_cost_review('fc000000-0000-4000-8000-000000000001','fuel','none','Synthetic reviewed week');
 begin
   perform public.rr_lease_step3_cost_review('fc000000-0000-4000-8000-000000000002','fuel','none','Foreign');
   raise exception 'Cross-company expense review accepted';
 exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$begin
 assert exists(select from public.rr_lease_audit_events where entity_id='fc000000-0000-4000-8000-000000000001'
   and event_type='COST_REVIEW' and actor_id='fa000000-0000-4000-8000-000000000002');
end $$;
rollback;
