-- Run after the company access and owner folder migrations. Even an empty
-- archive exercised by a normal caller exposed the private-schema error.
begin read only;
set local role authenticated;
do $test$
declare
  actor uuid := gen_random_uuid();
begin
  perform set_config('request.jwt.claims',
    json_build_object('sub',actor,'role','authenticated','email','owner-folders@example.invalid')::text,true);
  perform set_config('request.jwt.claim.sub',actor::text,true);
  if has_schema_privilege(current_user,'rr_lease_private','usage') or
      has_function_privilege('anon','public.rr_lease_owner_legacy_loads(uuid)','execute') or
      (select prosecdef from pg_proc where oid='public.rr_lease_owner_legacy_loads(uuid)'::regprocedure) then
    raise exception 'An owner archive must not elevate access';
  end if;
  if exists (
    select 1 from public.rr_lease_owner_legacy_loads(gen_random_uuid())
    order by delivery_date desc nulls last, legacy_key limit 13
  ) then
    raise exception 'An unrelated account saw owner folders';
  end if;
end $test$;
select 'owner archive invoker passed' as result;
rollback;
