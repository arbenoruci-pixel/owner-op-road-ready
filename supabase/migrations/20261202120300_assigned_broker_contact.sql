begin;
set local lock_timeout = '4s';

-- Intake commits a complete reviewed steps array. Rate review also replaces
-- the five broker clauses. Preserve the separately assigned operational email.
create function rr_lease_private.sync_assigned_broker_email() returns trigger
language plpgsql set search_path='' as $$
declare
  contact_path constant jsonpath :=
    '$[*] ? (@.title like_regex "^ *Broker contact *$" flag "i" && exists(@.brokerEmail)).brokerEmail';
  old_steps jsonb := '[]';
  new_steps jsonb := jsonb_path_query_array(new.steps, contact_path);
  old_assignment jsonb;
  new_assignment jsonb := new.broker_rules->'brokerEmail';
  broker_changed boolean := false;
  source_values jsonb;
  inherited boolean := false;
  email text;
  variants integer;
  valid boolean;
begin
  if tg_op='UPDATE' then
    old_steps := jsonb_path_query_array(old.steps, contact_path);
    old_assignment := old.broker_rules->'brokerEmail';
    broker_changed := lower(btrim(old.broker_name)) is distinct from lower(btrim(new.broker_name));
  end if;

  -- JSON null explicitly clears the recipient. An omitted key leaves it alone.
  if new_steps <> '[]' and new_steps is distinct from old_steps then
    source_values := new_steps;
  end if;
  if new_assignment is not null and new_assignment is distinct from old_assignment then
    source_values := coalesce(source_values,'[]'::jsonb) || jsonb_build_array(new_assignment);
  end if;

  if source_values is null then
    if broker_changed then
      source_values := '[null]';
    elsif old_assignment is not null then
      new.broker_rules := new.broker_rules || jsonb_build_object('brokerEmail',old_assignment);
      return new;
    elsif new_steps = '[]' and old_steps <> '[]' then
      -- An older load can have its only confirmed address in the previous
      -- review. Omitting optional contact fields from a revision retains it.
      source_values := old_steps;
      inherited := true;
    else
      return new;
    end if;
  end if;

  select count(distinct coalesce(candidate,'<cleared>')), min(candidate),
    bool_and(value='null'::jsonb or (jsonb_typeof(value)='string' and length(candidate)<=254
      and candidate ~ '^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$'))
    into variants,email,valid
    from jsonb_array_elements(source_values) document(value)
    cross join lateral (select lower(btrim(value #>> '{}')) as candidate) address;

  if variants<>1 or valid is not true then
    if not inherited then
      raise exception 'Confirm one assigned broker email for this load' using errcode='22023';
    end if;
    email := null;
  end if;
  new.broker_rules := new.broker_rules || jsonb_build_object('brokerEmail',email);
  return new;
end $$;

revoke all on function rr_lease_private.sync_assigned_broker_email() from public,anon,authenticated,service_role;
create trigger rr_assigned_broker_email
  before insert or update of steps,broker_rules,broker_name on public.rr_lease_loads
  for each row execute function rr_lease_private.sync_assigned_broker_email();
commit;
