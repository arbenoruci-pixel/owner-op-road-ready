-- Narta AI control: independent of operational records and the protected logbook.
-- Deployment starts unprovisioned. A server-only random token's SHA-256 is
-- installed by the administrator, never through a browser or this migration.
begin;
set local lock_timeout='4s';
create schema rr_ai_private;
revoke all on schema rr_ai_private from public,anon,authenticated,service_role;
grant usage on schema rr_ai_private to anon,authenticated,service_role;

create table rr_ai_private.control(
  singleton boolean primary key default true check(singleton),
  owner_id uuid not null references auth.users(id),
  token_hash bytea not null check(octet_length(token_hash)=32),
  enabled boolean not null default false,
  budget_cents integer not null default 5000 check(budget_cents between 100 and 10000),
  cycle_day smallint not null default 9 check(cycle_day between 1 and 28),
  updated_at timestamptz not null default clock_timestamp()
);
create table rr_ai_private.reservations(
  id uuid primary key,
  owner_id uuid not null references auth.users(id),
  module text not null check(module in ('reader_classify','reader_extract','reader_read','broker_watch','broker_review')),
  calls smallint not null check(calls between 1 and 2),
  cycle_start date not null,
  local_day date not null,
  reserved_micros bigint not null check(reserved_micros>0),
  charged_micros bigint not null check(charged_micros>=0),
  created_at timestamptz not null default clock_timestamp(),
  settled_at timestamptz,
  prompt_tokens integer,
  completion_tokens integer
);
create index ai_reservations_cycle on rr_ai_private.reservations(owner_id,cycle_start);
create index ai_reservations_day on rr_ai_private.reservations(owner_id,local_day);
alter table rr_ai_private.control enable row level security;
alter table rr_ai_private.reservations enable row level security;
revoke all on rr_ai_private.control,rr_ai_private.reservations from public,anon,authenticated,service_role;

create function rr_ai_private.cycle_start(p_day date,p_anchor integer) returns date
language sql immutable security invoker set search_path='' as $fn$
  select (date_trunc('month',p_day-(p_anchor-1))::date+(p_anchor-1))
$fn$;

-- Serialize the spend check and insertion across every server instance.
-- 400,000 microdollars = $0.40 per call: conservative full-context reserve
-- for the pinned model, capped output, standard pricing + 10% cushion.
-- Every ambiguous outcome retains the reserve until independently reconciled.
create function rr_ai_private.reserve(p_token text,p_id uuid,p_actor uuid,p_module text,p_calls integer)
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
  if held+cost_>c.budget_cents::bigint*10000 or daily+cost_>5000000 or count_+p_calls>80 then return false;end if;
  insert into rr_ai_private.reservations(id,owner_id,module,calls,cycle_start,local_day,reserved_micros,charged_micros)
    values(p_id,c.owner_id,p_module,p_calls,cycle_,d,cost_,cost_) on conflict(id) do nothing;
  return found;
end $fn$;

create function rr_ai_private.settle(p_token text,p_id uuid,p_prompt_tokens integer,p_completion_tokens integer)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare c rr_ai_private.control; r rr_ai_private.reservations; actual bigint;
begin
  if coalesce(p_token,'')!~'^[0-9a-f]{64}$' or p_id is null or p_prompt_tokens is null or p_completion_tokens is null then return false;end if;
  select * into c from rr_ai_private.control where singleton and token_hash=extensions.digest(p_token,'sha256') for update;
  if not found then return false;end if;
  select * into r from rr_ai_private.reservations where id=p_id and owner_id=c.owner_id and settled_at is null for update;
  if not found or p_prompt_tokens not between r.calls and r.calls*400000 or p_completion_tokens not between 0 and r.calls*2200 then return false;end if;
  -- Standard noncached price; retain 10% cushion. This is a conservative
  -- application estimate, not the provider's invoice or credit balance.
  actual:=ceil((p_prompt_tokens::numeric*3+p_completion_tokens::numeric*18)*11/40)::bigint;
  if actual>r.reserved_micros then
    update rr_ai_private.control set enabled=false,updated_at=clock_timestamp() where singleton;
    return false;
  end if;
  update rr_ai_private.reservations set charged_micros=actual,settled_at=clock_timestamp(),prompt_tokens=p_prompt_tokens,completion_tokens=p_completion_tokens
    where id=r.id;
  return true;
end $fn$;

create function rr_ai_private.set_control(p_enabled boolean,p_budget_cents integer)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(true);
begin
  if office is null or office is distinct from auth.uid() or p_enabled is null or p_budget_cents is null or p_budget_cents not between 100 and 10000 then return false;end if;
  update rr_ai_private.control set enabled=p_enabled,budget_cents=p_budget_cents,updated_at=clock_timestamp() where singleton and owner_id=office;
  return found;
end $fn$;

create function rr_ai_private.status()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); c rr_ai_private.control; d date; cycle_ date;
  used bigint:=0; held bigint:=0; calls_ bigint:=0; daily bigint:=0; layouts bigint:=0; patterns bigint:=0; page_checks bigint:=0;
  watch_ jsonb:=null;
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
    select coalesce(sum(charged_micros) filter(where settled_at is not null),0),
      coalesce(sum(charged_micros) filter(where settled_at is null),0),coalesce(sum(calls),0)
      into used,held,calls_ from rr_ai_private.reservations where owner_id=office and cycle_start=cycle_;
    select coalesce(sum(charged_micros),0) into daily from rr_ai_private.reservations where owner_id=office and local_day=d;
  end if;
  return jsonb_build_object('provisioned',c.owner_id is not null,'enabled',coalesce(c.enabled,false),'budgetCents',coalesce(c.budget_cents,5000),
    'cycleStart',cycle_,'cycleEnd',case when cycle_ is not null then (cycle_+interval '1 month')::date else null end,
    'estimatedUsedMicros',used,'heldMicros',held,'dailyMicros',daily,'calls',calls_,
    'rateLayouts',layouts,'brokerPatterns',patterns,'completedRateChecks',page_checks,'brokerWatch',watch_);
end $fn$;

create function public.rr_ai_budget_reserve(p_token text,p_id uuid,p_actor uuid,p_module text,p_calls integer)
returns boolean language sql security invoker set search_path='' as $fn$ select rr_ai_private.reserve(p_token,p_id,p_actor,p_module,p_calls) $fn$;
create function public.rr_ai_budget_settle(p_token text,p_id uuid,p_prompt_tokens integer,p_completion_tokens integer)
returns boolean language sql security invoker set search_path='' as $fn$ select rr_ai_private.settle(p_token,p_id,p_prompt_tokens,p_completion_tokens) $fn$;
create function public.rr_company_ai_control_set(p_enabled boolean,p_budget_cents integer)
returns boolean language sql security invoker set search_path='' as $fn$ select rr_ai_private.set_control(p_enabled,p_budget_cents) $fn$;
create function public.rr_company_ai_control_status()
returns jsonb language sql security invoker set search_path='' as $fn$ select rr_ai_private.status() $fn$;

revoke all on all functions in schema rr_ai_private from public,anon,authenticated,service_role;
revoke all on function public.rr_ai_budget_reserve(text,uuid,uuid,text,integer),public.rr_ai_budget_settle(text,uuid,integer,integer),public.rr_company_ai_control_set(boolean,integer),public.rr_company_ai_control_status() from public,anon,authenticated,service_role;
grant execute on function rr_ai_private.reserve(text,uuid,uuid,text,integer),rr_ai_private.settle(text,uuid,integer,integer),public.rr_ai_budget_reserve(text,uuid,uuid,text,integer),public.rr_ai_budget_settle(text,uuid,integer,integer) to anon,service_role;
grant execute on function rr_ai_private.set_control(boolean,integer),rr_ai_private.status(),public.rr_company_ai_control_set(boolean,integer),public.rr_company_ai_control_status() to authenticated;
notify pgrst,'reload schema';
commit;
