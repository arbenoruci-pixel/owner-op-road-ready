-- A durable provider receipt proves submission even when the final billing
-- callback was lost. Keep that invoice reserved during owner reconciliation.
begin;
set local lock_timeout='4s';
do $install$
declare
  fn regprocedure:='rr_lease_private.finish_packet(uuid,uuid,text,text)'::regprocedure;
  body text; revised text;
  anchor constant text:='  if p_reference is null then';
  guard constant text:=$guard$  -- The attempt row is locked above, as it is by the provider receipt recorder.
  -- No provider lifecycle status (including a bounce) means "never submitted".
  if p_status='retry' and exists(
    select 1 from rr_lease_private.company_resend_invoice_receipts r where r.claim_id=job.claim_id
  ) then return false; end if;
$guard$;
begin
  if to_regclass('rr_lease_private.company_resend_invoice_receipts') is null then
    raise exception 'Provider receipt table is required';
  end if;
  select prosrc into strict body from pg_proc where oid=fn;
  if (length(body)-length(replace(body,anchor,'')))<>length(anchor)
    or strpos(body,'company_resend_invoice_receipts')>0
    or strpos(body,'where claim_id=p_claim_id and load_id=p_load_id and owner_id=owner_id_ for update;')=0 then
    raise exception 'Review changed invoice finalization before installing receipt guard';
  end if;
  revised:=replace(body,anchor,guard||anchor);
  execute replace(pg_get_functiondef(fn),body,revised);
end $install$;
notify pgrst,'reload schema';
commit;
