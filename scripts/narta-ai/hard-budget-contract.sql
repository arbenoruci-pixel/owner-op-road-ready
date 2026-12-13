-- Disposable synthetic database only; do not run this against production.
begin;
insert into rr_ai_private.control(owner_id,token_hash) values('00000000-0000-4000-8000-000000000001',extensions.digest(repeat('a',64),'sha256'));
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
do $$begin
  if public.rr_company_ai_control_set(true,5001) or public.rr_company_ai_control_set(true,10000) then raise exception 'Over-cap request allowed';end if;
  if public.rr_company_ai_control_status()->>'enabled'<>'false' then raise exception 'Rejected change enabled paid inference';end if;
  if not public.rr_company_ai_control_set(true,5000) then raise exception 'Approved cap rejected';end if;
end $$;
reset role;
do $$begin
  begin
    update rr_ai_private.control set budget_cents=5001;
    raise exception 'Direct SQL exceeded cap';
  exception when check_violation then null;
  end;
  if (select budget_cents from rr_ai_private.control where singleton)<>5000 then raise exception 'Budget changed';end if;
end $$;
-- Simulate existing reservations in this cycle on another day, independent
-- of the daily guard, without touching actual provider balances or requests.
insert into rr_ai_private.reservations(id,owner_id,module,calls,cycle_start,local_day,reserved_micros,charged_micros)
select gen_random_uuid(),owner_id,'reader_classify',1,
rr_ai_private.cycle_start((clock_timestamp() at time zone 'America/Chicago')::date,cycle_day),
(clock_timestamp() at time zone 'America/Chicago')::date-1,49700000,49700000
from rr_ai_private.control;
set local role anon;
do $$begin
  if public.rr_ai_budget_reserve(repeat('a',64),'00000000-0000-4000-8000-000000000091','00000000-0000-4000-8000-000000000001','reader_classify',1) then raise exception 'Cycle cap exceeded';end if;
end $$;
reset role;
rollback;
