-- Keep the send and Outlook-draft version guards aligned with the reviewed invoice index.
-- Preserve owner authorization, source hashes, packet evidence and duplicate locks.
do $fix$
declare
  fn regprocedure;
  def text;
  old_hash constant text := 'e62a8bd3e02b079727eee0ecf44360ae';
  new_hash constant text := 'fdb09de2ff3f42e9026fda02f79eb169';
begin
  if (select md5(prosrc) from pg_proc where oid=to_regprocedure('public.rr_lease_pod_invoice_drafts(uuid,integer,uuid)')) is distinct from new_hash then
    raise exception 'Unexpected invoice index version';
  end if;
  foreach fn in array array[
    'public.rr_company_packet_claim(uuid,uuid,jsonb)'::regprocedure,
    'rr_lease_private.invoice_draft_check(uuid,uuid,jsonb,jsonb)'::regprocedure
  ] loop
    select pg_get_functiondef(fn) into def;
    if strpos(def,old_hash)>0 then
      execute replace(def,old_hash,new_hash);
    elsif strpos(def,new_hash)=0 then
      raise exception 'Unexpected guard in %',fn;
    end if;
  end loop;
end $fix$;
