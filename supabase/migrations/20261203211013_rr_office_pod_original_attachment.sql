-- Only an active, claimed Narta office notification may retrieve one original.
-- The original is never made public; its exact bytes are checked again by the mailer.
create or replace function public.rr_office_pod_attachment(p_document uuid, p_claim uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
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
    if total between 1 and 2900000 then payload:=a.original; end if;
  else
    select * into d from public.rr_lease_documents
      where id=q.document_id and load_id=q.load_id and kind='pod' and is_ready;
    if not found then return jsonb_build_object('status','unavailable','copy',is_copy); end if;
    fname:=d.file_name; mime:=d.mime_type; sha:=d.sha256; total:=d.byte_size; backend:=d.storage_backend; object_path:=d.storage_path;
    if total between 1 and 2900000 and backend='database' then
      select count(*),string_agg(bytes,''::bytea order by chunk_index) into n,payload
        from rr_lease_private.document_chunks where document_id=d.id;
      if n<>d.chunk_count then return jsonb_build_object('status','unavailable','copy',is_copy); end if;
    end if;
  end if;
  if total>2900000 then return jsonb_build_object('status','too_large','copy',is_copy); end if;
  if total is null or total<1 or sha is null or sha !~ '^[a-fA-F0-9]{64}$' or
    mime not in ('application/pdf','image/jpeg','image/png','image/webp') or
    backend not in ('database','storage') or
    (backend='database' and (payload is null or octet_length(payload)<>total))
    then return jsonb_build_object('status','unavailable','copy',is_copy); end if;
  return jsonb_build_object('status','ready','copy',is_copy,'size',total,'name',fname,
    'mime',mime,'sha256',lower(sha),'backend',backend,'path',object_path,
    'bytes',case when backend='database' then replace(encode(payload,'base64'),chr(10),'') end);
end $$;
revoke all on function public.rr_office_pod_attachment(uuid,uuid) from public,anon,authenticated;
grant execute on function public.rr_office_pod_attachment(uuid,uuid) to service_role;

-- One explicitly requested office copy of an old link-only notice. Preserve
-- its earlier accepted event; do not claim that the previous email failed.
create or replace function public.rr_request_pod_office_copy(p_document uuid,p_load uuid)
returns text language plpgsql security definer set search_path='' as $$
declare
  q rr_lease_private.pod_mail_outbox;
  total bigint;
begin
  select * into q from rr_lease_private.pod_mail_outbox
    where document_id=p_document and load_id=p_load
      and carrier_user_id=rr_lease_private.pod_office_mail_carrier()
    for update;
  if not found then return 'unavailable'; end if;
  if not exists(select from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=q.load_id and o.carrier_user_id=q.carrier_user_id) then return 'unavailable'; end if;
  if q.reason='POD original attached' then return 'already_attached'; end if;
  if q.reconciliation_history @> '[{"event":"office_original_copy_requested"}]'::jsonb then return 'already_requested'; end if;
  if q.status<>'accepted' then return 'not_accepted'; end if;
  if q.addendum then
    select octet_length(original) into total from rr_lease_private.pod_addenda where document_id=p_document and load_id=p_load;
  else
    select byte_size into total from public.rr_lease_documents where id=p_document and load_id=p_load and kind='pod' and is_ready;
  end if;
  if total is null or total<1 then return 'unavailable'; end if;
  if total>2900000 then return 'too_large'; end if;
  update rr_lease_private.pod_mail_outbox set status='pending',available_at=clock_timestamp(),
    changed_at=clock_timestamp(),claim_id=null,lease_until=null,reason='Office requested original attachment copy',
    reconciliation_history=reconciliation_history||jsonb_build_array(jsonb_build_object(
      'event','office_original_copy_requested','requested_at',clock_timestamp(),'prior_status',q.status,
      'prior_changed_at',q.changed_at,'prior_reason',q.reason,'prior_attempts',q.attempts))
  where document_id=q.document_id and load_id=q.load_id;
  return 'queued';
end $$;
revoke all on function public.rr_request_pod_office_copy(uuid,uuid) from public,anon,authenticated;
grant execute on function public.rr_request_pod_office_copy(uuid,uuid) to service_role;
