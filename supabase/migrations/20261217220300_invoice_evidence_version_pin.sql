-- Keep the invoice evidence version pin aligned with the reviewed office-POD projection.
-- Abort if either guard or the projection changed since review; retain all guards.
do $patch$
declare f text; sig text; expected text;
begin
 if (select md5(prosrc) from pg_proc where oid=to_regprocedure('public.rr_lease_pod_invoice_drafts(uuid,integer,uuid)')) is distinct from '595e637783ec75f6b681a4b95451f141' then
   raise exception 'Reviewed invoice evidence projection changed'; end if;
 for sig,expected in values
   ('public.rr_company_packet_claim(uuid,uuid,jsonb)','f9351b8ed1bcd2c252fd3bd38b2f7113'),
   ('rr_lease_private.invoice_draft_check(uuid,uuid,jsonb,jsonb)','05ec41104fed31e3f25baf2a35f8df5c')
 loop
  if (select md5(prosrc) from pg_proc where oid=to_regprocedure(sig)) is distinct from expected then
   raise exception 'Invoice guard changed: %',sig; end if;
  f:=pg_get_functiondef(to_regprocedure(sig));
  if length(f)-length(replace(f,'fdb09de2ff3f42e9026fda02f79eb169',''))<>32 then
   raise exception 'Invoice evidence pin missing or repeated: %',sig; end if;
  execute replace(f,'fdb09de2ff3f42e9026fda02f79eb169','595e637783ec75f6b681a4b95451f141');
 end loop;
end $patch$;