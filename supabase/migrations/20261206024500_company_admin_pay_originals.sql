begin;
set local lock_timeout='4s';

-- Payment originals live alongside personal documents. Use the same typed
-- slots as Pay history; document titles and filenames never confer access.
create function rr_lease_private.company_pay_document(category text, slot_key text, mime text)
returns boolean language sql immutable strict set search_path='' as $fn$
  select (category='other' and mime='application/pdf' and
    (starts_with(slot_key,'relay.statement.') or starts_with(slot_key,'settlement.')))
    or (category='expense_receipt' and starts_with(slot_key,'payment.'));
$fn$;
revoke all on function rr_lease_private.company_pay_document(text,text,text) from public,anon,authenticated,service_role;
grant execute on function rr_lease_private.company_pay_document(text,text,text) to authenticated;
-- Personal wallet visibility continues to require the actual driver/owner.
alter policy rr_lease_read_wallet on public.rr_lease_wallet_documents using (
  is_ready and exists(select from public.rr_lease_operators o where o.id=rr_lease_wallet_documents.operator_id
    and ((select auth.uid()) in (o.carrier_user_id,o.driver_user_id) or
      (rr_lease_wallet_documents.is_current and
       rr_lease_private.company_pay_document(rr_lease_wallet_documents.category,rr_lease_wallet_documents.slot_key,rr_lease_wallet_documents.mime_type) and
       rr_lease_private.company_access(o.carrier_user_id,(select auth.uid())))))
);

CREATE OR REPLACE FUNCTION public.rr_lease_wallet_download_chunk(p_document_id uuid, p_index integer)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result text;
begin
  select translate(encode(c.bytes,'base64'),E'\n','') into result from rr_lease_private.wallet_chunks c
    join public.rr_lease_wallet_documents d on d.id=c.document_id
    join public.rr_lease_operators o on o.id=d.operator_id
    where d.id=p_document_id and d.is_ready and c.chunk_index=p_index
      and (auth.uid() in(o.carrier_user_id,o.driver_user_id) or
       (d.is_current and rr_lease_private.company_pay_document(d.category,d.slot_key,d.mime_type)
        and rr_lease_private.company_access(o.carrier_user_id,auth.uid())));
  if not found then raise exception 'Wallet original unavailable' using errcode='42501'; end if;
  return result;
end $function$;

notify pgrst,'reload schema';
commit;
