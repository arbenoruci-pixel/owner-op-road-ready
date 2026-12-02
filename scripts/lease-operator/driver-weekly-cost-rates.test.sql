-- Isolated database only. The public RPC is called as a signed-in PostgREST user.
begin;
insert into auth.users(id,email,email_confirmed_at) values
 ('b0070000-0000-4000-a000-000000000001','owner@example.invalid',now()),
 ('b0070000-0000-4000-a000-000000000002','driver@example.invalid',now()),
 ('b0070000-0000-4000-a000-000000000003','other@example.invalid',now());
insert into public.rr_lease_operators(id,carrier_user_id,driver_user_id,company_name,driver_name) values
 ('b0080000-0000-4000-a000-000000000001','b0070000-0000-4000-a000-000000000001','b0070000-0000-4000-a000-000000000002','Fixture carrier','Fixture driver');
insert into rr_lease_private.weekly_cost_schedules(operator_id,kind,first_week,last_week,weekly_cents,paid_by,description,authorization_reference) values
 ('b0080000-0000-4000-a000-000000000001','insurance','2026-11-23','2026-11-30',12345,'operator','Fixture insurance','test'),
 ('b0080000-0000-4000-a000-000000000001','eld','2026-12-07',null,999,'carrier','Future ELD','test');
set local role authenticated;
do $$
declare
  op uuid:='b0080000-0000-4000-a000-000000000001';
  actor uuid;
begin
  assert not has_schema_privilege(current_user,'rr_lease_private','usage');
  assert not has_function_privilege('anon','public.rr_lease_driver_weekly_cost_rates(uuid,date)','execute');
  foreach actor in array array['b0070000-0000-4000-a000-000000000001'::uuid,'b0070000-0000-4000-a000-000000000002'::uuid] loop
    perform set_config('request.jwt.claims',jsonb_build_object('sub',actor,'role','authenticated')::text,true);
    assert (select jsonb_agg(to_jsonb(r))='[{"kind":"insurance","weekly_cents":12345,"paid_by":"operator"}]'::jsonb
      from public.rr_lease_driver_weekly_cost_rates(op,'2026-11-30') r);
    assert (select jsonb_agg(to_jsonb(r))='[{"kind":"eld","weekly_cents":999,"paid_by":"carrier"}]'::jsonb
      from public.rr_lease_driver_weekly_cost_rates(op,'2026-12-07') r);
    assert not exists(select from public.rr_lease_driver_weekly_cost_rates(op,'2026-11-16'));
    assert not exists(select from public.rr_lease_driver_weekly_cost_rates(op,'2026-12-01'));
  end loop;
  perform set_config('request.jwt.claims','{"sub":"b0070000-0000-4000-a000-000000000003","role":"authenticated"}',true);
  assert not exists(select from public.rr_lease_driver_weekly_cost_rates(op,'2026-11-30'));
end $$;
rollback;
