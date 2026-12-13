-- Enforce the owner-approved $50 per-cycle application budget even if the UI is bypassed.
-- Existing settings must already be within the approved ceiling. No historical usage changes.
begin;
set local lock_timeout='4s';
alter table rr_ai_private.control add constraint control_budget_hard_cap check(budget_cents<=5000);
create or replace function rr_ai_private.set_control(p_enabled boolean,p_budget_cents integer)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(true);
begin
  if office is null or office is distinct from auth.uid() or p_enabled is null or p_budget_cents is null or p_budget_cents not between 100 and 5000 then return false;end if;
  update rr_ai_private.control set enabled=p_enabled,budget_cents=p_budget_cents,updated_at=clock_timestamp() where singleton and owner_id=office;
  return found;
end $fn$;
commit;
