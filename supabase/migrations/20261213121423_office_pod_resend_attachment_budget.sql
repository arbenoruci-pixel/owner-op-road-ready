-- Keep the existing scoped office claim and original integrity checks.
-- 14,942,208 raw bytes fit the domain transport's 19 MiB encoded budget.
CREATE OR REPLACE FUNCTION public.rr_office_pod_attachment(p_document uuid, p_claim uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  q rr_lease_private.pod_mail_outbox;
  d public.rr_lease_documents;
  a rr_lease_private.pod_addenda;
  payload bytea;
  fname text;
  mime text;
  sha text;
  total bigint;
  backend text;
  object_path text;
  n integer;
  is_copy boolean;
begin
  select * into q from rr_lease_private.pod_mail_outbox
    where document_id=p_document and claim_id=p_claim and status='processing'
    and lease_until>clock_timestamp() and carrier_user_id=rr_lease_private.pod_office_mail_carrier();
  if not found then return null; end if;
  if not exists(select from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=q.load_id and o.carrier_user_id=q.carrier_user_id) then return null; end if;
  is_copy:=q.reconciliation_history @> '[{"event":"office_original_copy_requested"}]'::jsonb;
  if q.addendum then
    select * into a from rr_lease_private.pod_addenda where document_id=q.document_id and load_id=q.load_id;
    if not found then return jsonb_build_object('status','unavailable','copy',is_copy); end if;
    fname:=a.file_name; mime:=a.mime_type; sha:=a.sha256; total:=octet_length(a.original); backend:='database';
    if total between 1 and 14942208 then payload:=a.original; end if;
  else
    select * into d from public.rr_lease_documents
      where id=q.document_id and load_id=q.load_id and kind='pod' and is_ready;
    if not found then return jsonb_build_object('status','unavailable','copy',is_copy); end if;
    fname:=d.file_name; mime:=d.mime_type; sha:=d.sha256; total:=d.byte_size; backend:=d.storage_backend; object_path:=d.storage_path;
    if total between 1 and 14942208 and backend='database' then
      select count(*),string_agg(bytes,''::bytea order by chunk_index) into n,payload
        from rr_lease_private.document_chunks where document_id=d.id;
      if n<>d.chunk_count then return jsonb_build_object('status','unavailable','copy',is_copy); end if;
    end if;
  end if;
  if total>14942208 then return jsonb_build_object('status','too_large','copy',is_copy); end if;
  if total is null or total<1 or sha is null or sha !~ '^[a-fA-F0-9]{64}$' or
    mime not in ('application/pdf','image/jpeg','image/png','image/webp') or
    backend not in ('database','storage') or
    (backend='database' and (payload is null or octet_length(payload)<>total))
    then return jsonb_build_object('status','unavailable','copy',is_copy); end if;
  return jsonb_build_object('status','ready','copy',is_copy,'size',total,'name',fname,
    'mime',mime,'sha256',lower(sha),'backend',backend,'path',object_path,
    'bytes',case when backend='database' then replace(encode(payload,'base64'),chr(10),'') end);
end $function$;
