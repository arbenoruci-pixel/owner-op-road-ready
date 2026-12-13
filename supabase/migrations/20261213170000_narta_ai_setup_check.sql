-- Read-only, owner-scoped check of the same server token used for reservations.
-- No inference, budget reservation, control-state change, or operational writes.
begin;
set local lock_timeout='4s';
create function rr_ai_private.check_setup(p_token text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(true);
begin
  if office is null or office is distinct from auth.uid() or coalesce(p_token,'') !~ '^[0-9a-f]{64}$' then return false;end if;
  return exists(select 1 from rr_ai_private.control c where c.singleton and c.owner_id=office
    and c.budget_cents between 100 and 5000 and c.token_hash=extensions.digest(p_token,'sha256'));
end $fn$;
create function public.rr_company_ai_setup_check(p_token text) returns boolean
language sql security invoker set search_path='' as $fn$ select rr_ai_private.check_setup(p_token) $fn$;
revoke all on function rr_ai_private.check_setup(text),public.rr_company_ai_setup_check(text) from public,anon,authenticated,service_role;
grant execute on function rr_ai_private.check_setup(text),public.rr_company_ai_setup_check(text) to authenticated;
commit;
