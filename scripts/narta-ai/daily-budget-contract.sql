-- Run with ON_ERROR_STOP in an empty, disposable PostgreSQL database only.
do $$begin
  if to_regnamespace('rr_ai_private') is not null or to_regnamespace('auth') is not null then
    raise exception 'This test requires an empty database.';
  end if;
end $$;
\ir ../../lib/broker-requirements/sql-fixture.sql
-- Replace the fixture's stub with the real reservation schema.
alter schema rr_ai_private rename to fixture_ai_stub;
\ir ../../supabase/migrations/20261213010000_broker_requirement_memory.sql
\ir ../../supabase/migrations/20261213011500_broker_watch.sql
\ir ../../supabase/migrations/20261213013000_broker_mail_routes.sql
\ir ../../supabase/migrations/20261213014500_automatic_broker_mail_routes.sql
\ir ../../supabase/migrations/20261213022000_rate_mail_inbox.sql
\ir ../../supabase/migrations/20261213143000_broker_operational_review.sql
\ir ../../supabase/migrations/20261213160000_narta_ai_control.sql
\ir ../../supabase/migrations/20261213163000_broker_pattern_reuse.sql
\ir ../../supabase/migrations/20261213165000_narta_ai_hard_budget.sql
\ir ../../supabase/migrations/20261213170000_narta_ai_setup_check.sql
\ir ../../supabase/migrations/20261213202956_narta_ai_credit_budget.sql

-- Existing legacy counter and unsettled paid request must survive rollout.
insert into rr_dispatch_private.broker_requirement_ai_budget values
 ('00000000-0000-4000-8000-000000000001',(clock_timestamp() at time zone 'UTC')::date,3);
insert into rr_ai_private.control(owner_id,token_hash,enabled)
values ('00000000-0000-4000-8000-000000000001',extensions.digest(repeat('a',64),'sha256'),true);
select public.rr_ai_budget_reserve(repeat('a',64),'00000000-0000-4000-8000-000000000090',null,'broker_watch',1);
\ir ../../supabase/migrations/20261215103000_narta_ai_daily_budget.sql

begin;
set local timezone='Pacific/Kiritimati';
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
set local role authenticated;
select public.rr_company_broker_watch_enable(true);
do $$declare s jsonb:=public.rr_company_ai_control_status();begin
  if s->>'dailyLimitMicros' is distinct from '2000000' or s->>'dailyMicros' is distinct from '400000'
    or s->>'callHoldMicros' is distinct from '400000' then raise exception 'Bad status or lost hold %',s;end if;
  if not public.rr_company_broker_requirement_reserve_ai() then raise exception 'Fourth broker review blocked';end if;
  if public.rr_company_ai_control_set(true,5001) then raise exception 'Paid cycle cap removed';end if;
end $$;
reset role;
insert into auth.users(id,email_confirmed_at) values('00000000-0000-4000-8000-000000000003',now());
update public.rr_lease_operators set driver_user_id='00000000-0000-4000-8000-000000000003';
update rr_dispatch_private.broker_watch_state set lease_id='00000000-0000-4000-8000-000000000260',
  lease_until=clock_timestamp()+interval '10 minutes',window_end=now() where owner_id=auth.uid();

do $$
declare
  office uuid:=auth.uid(); outsider uuid:='00000000-0000-4000-8000-000000000002';
  driver uuid:='00000000-0000-4000-8000-000000000003'; lease uuid:='00000000-0000-4000-8000-000000000260';
  reader uuid:=gen_random_uuid(); tok text:=repeat('a',64); h text:=repeat('b',64); ticket text;
  d date:=(clock_timestamp() at time zone 'America/Chicago')::date;
begin
  if has_function_privilege('authenticated','rr_ai_private.budget_allows(uuid,date,bigint)','execute')
    or has_function_privilege('anon','rr_ai_private.request_hold_micros(integer)','execute')
    or has_function_privilege('service_role','rr_ai_private.daily_limit_micros()','execute')
    then raise exception 'Helper exposed';end if;
  if public.rr_ai_budget_reserve(tok,reader,outsider,'reader_read',2)
    or public.rr_ai_budget_reserve(h,reader,driver,'reader_read',2)
    or public.rr_ai_budget_reserve(tok,reader,driver,'broker_review',1)
    or public.rr_ai_budget_reserve(tok,reader,driver,'reader_read',1)
    then raise exception 'Actor, token or call count checks bypassed';end if;
  ticket:=public.rr_broker_operational_ai_issue(lease,h);
  if ticket is null or public.rr_broker_operational_ai_consume(ticket,tok) then raise exception 'Ticket issuance or binding failed';end if;
  if not public.rr_broker_operational_ai_consume(ticket,h) then raise exception 'Fourth scheduled request blocked';end if;
  if public.rr_broker_operational_ai_consume(ticket,h) then raise exception 'Ticket replay';end if;
  if not public.rr_ai_budget_reserve(tok,reader,driver,'reader_read',2) then raise exception 'Two-pass reader denied';end if;
  if public.rr_ai_budget_reserve(tok,reader,driver,'reader_read',2) then raise exception 'Reservation replay';end if;
  if not public.rr_ai_budget_reserve(tok,gen_random_uuid(),office,'broker_review',1) then raise exception 'Manual AI denied';end if;
  if public.rr_ai_budget_reserve(tok,gen_random_uuid(),driver,'reader_read',2) then raise exception 'Two-pass hold exceeded cap';end if;
  ticket:=public.rr_broker_operational_ai_issue(lease,h);
  if ticket is null then raise exception 'Last one-call hold denied';end if;
  if not public.rr_ai_budget_reserve(tok,gen_random_uuid(),null,'broker_watch',1) then raise exception 'Exact $2 boundary rejected';end if;
  if public.rr_company_ai_control_status()->>'dailyMicros' is distinct from '2000000'
    or public.rr_company_broker_requirement_reserve_ai()
    or public.rr_broker_operational_ai_issue(lease,h) is not null
    or public.rr_broker_operational_ai_consume(ticket,h)
    or public.rr_ai_budget_reserve(tok,gen_random_uuid(),driver,'reader_classify',1)
    then raise exception 'Shared daily limit bypassed';end if;
  if not rr_ai_private.budget_allows(office,d+1,400000) then raise exception 'Daily budget did not reset';end if;
  if public.rr_ai_budget_settle(tok,reader,0,0) then raise exception 'Unverified usage released hold';end if;
  if not public.rr_ai_budget_settle(tok,reader,2000,200) then raise exception 'Two-pass settlement failed';end if;
  if not public.rr_company_broker_requirement_reserve_ai() then raise exception 'Capacity did not return';end if;
  if exists(select from rr_ai_private.reservations where local_day<>d) then raise exception 'Wrong Chicago day';end if;
  if (select attempts from rr_dispatch_private.broker_requirement_ai_budget) is distinct from 3 then raise exception 'Historical attempts changed';end if;
end $$;

-- Lots of inexpensive reviews share the same dollar allowance.
do $$
declare rid uuid; tok text:=repeat('a',64); office uuid:=auth.uid(); d date:=(clock_timestamp() at time zone 'America/Chicago')::date;
begin
  for i in 1..85 loop
    rid:=gen_random_uuid();
    if not public.rr_ai_budget_reserve(tok,rid,office,'broker_review',1) then raise exception 'Review % blocked by count',i;end if;
    if not public.rr_ai_budget_settle(tok,rid,100,10) then raise exception 'Settlement % failed',i;end if;
  end loop;
  update rr_ai_private.control set budget_cents=100;
  if public.rr_company_broker_requirement_reserve_ai() or public.rr_ai_budget_reserve(tok,gen_random_uuid(),office,'reader_extract',1)
    then raise exception 'Cycle exceeded';end if;
  update rr_ai_private.control set confirmed_credit_cents=8700,confirmed_credit_verified_at=now(),confirmed_credit_cycle=rr_ai_private.cycle_start(d,cycle_day);
  if not public.rr_company_broker_requirement_reserve_ai() then raise exception 'Current grant ignored';end if;
  if public.rr_ai_budget_reserve(tok,gen_random_uuid(),office,'reader_read',2) then raise exception 'Promo bypassed shared daily cap';end if;
  update rr_ai_private.control set confirmed_credit_cycle=(confirmed_credit_cycle-interval '1 month')::date;
  if public.rr_company_broker_requirement_reserve_ai() then raise exception 'Expired grant counted';end if;
  update rr_ai_private.control set enabled=false,budget_cents=5000;
  if public.rr_company_broker_requirement_reserve_ai() or public.rr_ai_budget_reserve(tok,gen_random_uuid(),office,'reader_classify',1)
    then raise exception 'Paused control bypassed';end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
set local role authenticated;
do $$begin
  if public.rr_company_broker_requirement_reserve_ai() then raise exception 'Other office accepted';end if;
end $$;
reset role;
rollback;
