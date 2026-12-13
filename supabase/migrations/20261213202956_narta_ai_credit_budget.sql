-- The existing $50 hard cap limits the extra paid-use allowance.
-- An administrator-recorded promotional grant is usable only in its confirmed cycle.
-- No provider balance is inferred, no payment is made, and no AI is enabled here.
begin;
set local lock_timeout='4s';
alter table rr_ai_private.control
  add column confirmed_credit_cents integer not null default 0 check(confirmed_credit_cents between 0 and 10000),
  add column confirmed_credit_cycle date,
  add column confirmed_credit_verified_at timestamptz,
  add constraint control_confirmed_credit_metadata check(confirmed_credit_cents=0 or
    (confirmed_credit_cycle is not null and confirmed_credit_verified_at is not null));
create or replace function rr_ai_private.reserve(p_token text,p_id uuid,p_actor uuid,p_module text,p_calls integer)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare c rr_ai_private.control; d date; cycle_ date; held bigint; daily bigint; count_ bigint; cost_ bigint;
begin
  if coalesce(p_token,'')!~'^[0-9a-f]{64}$' or p_id is null or (p_actor is null and p_module is distinct from 'broker_watch') or p_calls is null or p_calls not between 1 and 2
    or coalesce(p_module,'') not in ('reader_classify','reader_extract','reader_read','broker_watch','broker_review')
    or (p_module='reader_read' and p_calls<>2) or (p_module<>'reader_read' and p_calls<>1) then return false;end if;
  select * into c from rr_ai_private.control where singleton and enabled and token_hash=extensions.digest(p_token,'sha256') for update;
  if not found then return false;end if;
  -- A server-only scheduled request reaches this point only after its one-use broker ticket.
  p_actor:=coalesce(p_actor,c.owner_id);
  if not exists(select 1 from auth.users u where u.id=p_actor and u.email_confirmed_at is not null
      and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false) and to_jsonb(u)->>'deleted_at' is null
      and coalesce((to_jsonb(u)->>'banned_until')::timestamptz<=clock_timestamp(),true)) then return false;end if;
  if p_actor<>c.owner_id and (p_module in ('broker_watch','broker_review') or not exists(
      select 1 from public.rr_lease_operators o where o.carrier_user_id=c.owner_id
        and o.driver_user_id=p_actor and o.company_archived_at is null)) then return false;end if;
  d:=(clock_timestamp() at time zone 'America/Chicago')::date;
  cycle_:=rr_ai_private.cycle_start(d,c.cycle_day);
  cost_:=400000::bigint*p_calls;
  select coalesce(sum(charged_micros),0) into held from rr_ai_private.reservations where owner_id=c.owner_id and cycle_start=cycle_;
  select coalesce(sum(charged_micros),0),coalesce(sum(calls),0) into daily,count_ from rr_ai_private.reservations where owner_id=c.owner_id and local_day=d;
  if held+cost_>(c.budget_cents+case when c.confirmed_credit_cycle=cycle_ then c.confirmed_credit_cents else 0 end)::bigint*10000 or daily+cost_>5000000 or count_+p_calls>80 then return false;end if;
  insert into rr_ai_private.reservations(id,owner_id,module,calls,cycle_start,local_day,reserved_micros,charged_micros)
    values(p_id,c.owner_id,p_module,p_calls,cycle_,d,cost_,cost_) on conflict(id) do nothing;
  return found;
end $fn$;
create or replace function rr_ai_private.status()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); c rr_ai_private.control; d date; cycle_ date;
  used bigint:=0; held bigint:=0; calls_ bigint:=0; daily bigint:=0; layouts bigint:=0; patterns bigint:=0; page_checks bigint:=0;
  watch_ jsonb:=null; grant_ integer:=0;
begin
  if office is null or office is distinct from auth.uid() then raise exception 'Company owner required' using errcode='42501';end if;
  select * into c from rr_ai_private.control where singleton and owner_id=office;
  if to_regclass('rr_dispatch_private.rate_layouts') is not null then
    select count(*) into layouts from rr_dispatch_private.rate_layouts where owner_id=office;
  end if;
  if to_regclass('rr_dispatch_private.broker_requirement_memory') is not null then
    select count(*) into patterns from rr_dispatch_private.broker_requirement_memory where owner_id=office;
  end if;
  if to_regclass('rr_dispatch_private.rate_checks') is not null then
    select count(*) into page_checks from rr_dispatch_private.rate_checks where owner_id=office and completed_at is not null;
  end if;
  if to_regclass('rr_dispatch_private.broker_watch_state') is not null then
    select jsonb_build_object('lastSuccess',last_success,'checkedThrough',checked_through,'hasError',error_code is not null)
      into watch_ from rr_dispatch_private.broker_watch_state where owner_id=office;
  end if;
  if c.owner_id is not null then
    d:=(clock_timestamp() at time zone 'America/Chicago')::date;
    cycle_:=rr_ai_private.cycle_start(d,c.cycle_day);
    grant_:=case when c.confirmed_credit_cycle=cycle_ then c.confirmed_credit_cents else 0 end;
    select coalesce(sum(charged_micros) filter(where settled_at is not null),0),
      coalesce(sum(charged_micros) filter(where settled_at is null),0),coalesce(sum(calls),0)
      into used,held,calls_ from rr_ai_private.reservations where owner_id=office and cycle_start=cycle_;
    select coalesce(sum(charged_micros),0) into daily from rr_ai_private.reservations where owner_id=office and local_day=d;
  end if;
  return jsonb_build_object('provisioned',c.owner_id is not null,'enabled',coalesce(c.enabled,false),'budgetCents',coalesce(c.budget_cents,5000),
    'confirmedGrantCents',grant_,'totalBudgetCents',coalesce(c.budget_cents,5000)+grant_,
    'grantVerifiedAt',case when grant_>0 then c.confirmed_credit_verified_at else null end,
    'cycleStart',cycle_,'cycleEnd',case when cycle_ is not null then (cycle_+interval '1 month')::date else null end,
    'estimatedUsedMicros',used,'heldMicros',held,'dailyMicros',daily,'calls',calls_,
    'rateLayouts',layouts,'brokerPatterns',patterns,'completedRateChecks',page_checks,'brokerWatch',watch_);
end $fn$;
notify pgrst,'reload schema';
commit;
