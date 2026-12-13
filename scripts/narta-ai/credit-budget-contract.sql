-- Disposable synthetic database only.
begin;
insert into rr_ai_private.control(owner_id,token_hash) values('00000000-0000-4000-8000-000000000001',extensions.digest(repeat('a',64),'sha256'));
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$declare s jsonb;begin
  s:=public.rr_company_ai_control_status();
  if (s->>'totalBudgetCents')::integer<>5000 or (s->>'confirmedGrantCents')::integer<>0 then raise exception 'Unverified grant increased allowance';end if;
  if public.rr_company_ai_control_set(true,5001) then raise exception 'Extra allowance exceeded $50';end if;
end $$;
reset role;
update rr_ai_private.control set confirmed_credit_cents=8700, confirmed_credit_cycle=rr_ai_private.cycle_start((clock_timestamp() at time zone 'America/Chicago')::date,cycle_day),confirmed_credit_verified_at=clock_timestamp();
set local role authenticated;
do $$declare s jsonb;begin
  s:=public.rr_company_ai_control_status();
  if (s->>'totalBudgetCents')::integer<>13700 or (s->>'confirmedGrantCents')::integer<>8700 or (s->>'budgetCents')::integer<>5000 then raise exception 'Verified grant or extra allowance incorrect';end if;
  if not public.rr_company_ai_setup_check(repeat('a',64)) then raise exception 'Setup verification broke';end if;
  if public.rr_company_ai_control_set(true,13700) then raise exception 'Gross amount accepted as extra allowance';end if;
  if not public.rr_company_ai_control_set(true,5000) then raise exception 'Valid extra allowance rejected';end if;
end $$;
reset role;
insert into rr_ai_private.reservations(id,owner_id,module,calls,cycle_start,local_day,reserved_micros,charged_micros)
select gen_random_uuid(),owner_id,'reader_classify',1,confirmed_credit_cycle,(clock_timestamp() at time zone 'America/Chicago')::date-1,136700000,136700000 from rr_ai_private.control;
set local role anon;
do $$begin
  if public.rr_ai_budget_reserve(repeat('a',64),'00000000-0000-4000-8000-000000000099','00000000-0000-4000-8000-000000000001','reader_classify',1) then raise exception 'Combined cap exceeded';end if;
end $$;
reset role;
update rr_ai_private.control set confirmed_credit_cycle=(confirmed_credit_cycle-interval '1 month')::date;
set local role authenticated;
do $$declare s jsonb;begin
  s:=public.rr_company_ai_control_status();
  if (s->>'totalBudgetCents')::integer<>5000 or (s->>'confirmedGrantCents')::integer<>0 then raise exception 'Expired grant carried into new cycle';end if;
end $$;
reset role;
do $$begin
  begin
    update rr_ai_private.control set budget_cents=5001;
    raise exception 'Direct extra allowance cap exceeded';
  exception when check_violation then null;
  end;
end $$;
rollback;
