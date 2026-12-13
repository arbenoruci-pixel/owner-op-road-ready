-- Office-scoped learning of instruction categories. No email text, shipment
-- numbers, customer data, or old fees are stored in the reusable memory.
begin;
set local lock_timeout='4s';

create table rr_dispatch_private.broker_requirement_memory(
  owner_id uuid not null references auth.users(id) on delete cascade,
  pattern_key text not null check(pattern_key ~ '^[0-9a-f]{64}$'),
  category text not null check(category in ('pickup_ref','appointment','tracking','driver_hours','truck_photos','pre_cool','temperature','count_check','securement','loaded_documents','scale','updates','delay','delivery','pod','lumper','detention','fee','billing','dispatch','other')),
  reviewed_at timestamptz not null default clock_timestamp(),
  primary key(owner_id,pattern_key)
);
alter table rr_dispatch_private.broker_requirement_memory enable row level security;
revoke all on rr_dispatch_private.broker_requirement_memory from public,anon,authenticated,service_role;

create table rr_dispatch_private.broker_requirement_ai_budget(
  owner_id uuid not null references auth.users(id) on delete cascade,
  budget_day date not null,
  attempts int not null check(attempts between 1 and 3),
  primary key(owner_id,budget_day)
);
alter table rr_dispatch_private.broker_requirement_ai_budget enable row level security;
revoke all on rr_dispatch_private.broker_requirement_ai_budget from public,anon,authenticated,service_role;

create function rr_dispatch_private.broker_requirement_lookup(p_keys text[])
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false);
begin
  if p_keys is null or cardinality(p_keys)>120 or exists(select from unnest(p_keys) k where k is null or k !~ '^[0-9a-f]{64}$') then
    raise exception 'Invalid broker memory lookup.' using errcode='22023';
  end if;
  return coalesce((select jsonb_object_agg(pattern_key,category) from rr_dispatch_private.broker_requirement_memory
    where owner_id=office and pattern_key=any(p_keys)),'{}'::jsonb);
end $fn$;

create function rr_dispatch_private.broker_requirement_learn(p_patterns jsonb)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(true);
begin
  if jsonb_typeof(p_patterns) is distinct from 'object' or octet_length(p_patterns::text)>14000 then
    raise exception 'Invalid reviewed broker patterns.' using errcode='22023';
  end if;
  if (select count(*) from jsonb_each(p_patterns))>120 or exists(
    select from jsonb_each(p_patterns) p where p.key !~ '^[0-9a-f]{64}$' or jsonb_typeof(p.value)<>'string'
    or p.value#>>'{}' not in ('pickup_ref','appointment','tracking','driver_hours','truck_photos','pre_cool','temperature','count_check','securement','loaded_documents','scale','updates','delay','delivery','pod','lumper','detention','fee','billing','dispatch','other')) then
    raise exception 'Invalid broker category.' using errcode='22023';
  end if;
  insert into rr_dispatch_private.broker_requirement_memory(owner_id,pattern_key,category)
    select office,p.key,p.value#>>'{}' from jsonb_each(p_patterns) p
    on conflict(owner_id,pattern_key) do update set category=excluded.category,reviewed_at=clock_timestamp();
  delete from rr_dispatch_private.broker_requirement_memory m where m.owner_id=office and m.pattern_key in
    (select pattern_key from rr_dispatch_private.broker_requirement_memory where owner_id=office order by reviewed_at desc,pattern_key offset 4096);
  return true;
end $fn$;

create function rr_dispatch_private.broker_requirement_reserve_ai()
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(true);
  day_utc date:=(clock_timestamp() at time zone 'UTC')::date;
begin
  delete from rr_dispatch_private.broker_requirement_ai_budget where owner_id=office and budget_day<day_utc-7;
  insert into rr_dispatch_private.broker_requirement_ai_budget as b(owner_id,budget_day,attempts)
    values(office,day_utc,1) on conflict(owner_id,budget_day) do update set attempts=b.attempts+1 where b.attempts<3;
  return found;
end $fn$;

create function public.rr_company_broker_requirement_lookup(p_keys text[])
returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_requirement_lookup(p_keys) $fn$;
create function public.rr_company_broker_requirement_learn(p_patterns jsonb)
returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_requirement_learn(p_patterns) $fn$;
create function public.rr_company_broker_requirement_reserve_ai()
returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_requirement_reserve_ai() $fn$;
revoke all on function rr_dispatch_private.broker_requirement_lookup(text[]),rr_dispatch_private.broker_requirement_learn(jsonb),rr_dispatch_private.broker_requirement_reserve_ai(),
  public.rr_company_broker_requirement_lookup(text[]),public.rr_company_broker_requirement_learn(jsonb),public.rr_company_broker_requirement_reserve_ai()
  from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_requirement_lookup(text[]),rr_dispatch_private.broker_requirement_learn(jsonb),rr_dispatch_private.broker_requirement_reserve_ai(),
  public.rr_company_broker_requirement_lookup(text[]),public.rr_company_broker_requirement_learn(jsonb),public.rr_company_broker_requirement_reserve_ai() to authenticated;
notify pgrst,'reload schema';
commit;
