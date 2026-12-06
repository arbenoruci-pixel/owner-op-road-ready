-- The archive uses the authenticated caller's own RoadReady workspace.
-- A PL/pgSQL invoker cannot name the company helper in the private schema.
-- Retain the caller's RLS checks, function permissions, duplicate filtering
-- and both supported formats for the original load records.
do $repair$
declare
  target constant regprocedure := 'public.rr_lease_owner_legacy_loads(uuid)'::regprocedure;
  definition text := pg_get_functiondef(target);
  previous constant text := 'rr_lease_private.company_access(carrier_user_id,(select auth.uid()))';
  replacement constant text := 'carrier_user_id=(select auth.uid())';
begin
  if (select prosecdef from pg_proc where oid=target)
     or (length(definition)-length(replace(definition,previous,''))) <> length(previous)
     or strpos(definition, 'where user_id=owner_id')=0 then
    raise exception 'Unexpected owner archive function. Check its read permissions before applying this change.';
  end if;
  execute replace(definition,previous,replacement);
end $repair$;
