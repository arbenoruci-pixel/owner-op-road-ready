-- current_company_billing also has an actor column. Keep the owner checks
-- unambiguous, including when this view is empty for the selected load.
begin;
set local lock_timeout='4s';
do $fix$
declare
  target constant regprocedure:='public.rr_company_attach_ratecon(uuid,text,bigint,integer,text,text,text)'::regprocedure;
  definition text:=pg_get_functiondef(target);
begin
  if (select md5(prosrc) from pg_proc where oid=target) is distinct from '39edf506a75533d7440514bb6e4dca8f' then
    raise exception 'Review the current rate attachment function before updating owner scope.';
  end if;
  execute regexp_replace(definition,'\mactor\M','v_upload_owner','g');
end $fix$;
commit;
