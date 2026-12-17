CREATE OR REPLACE FUNCTION public.rr_office_pod_mail_claim()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  carrier uuid:=rr_lease_private.pod_office_mail_carrier();
  job rr_lease_private.pod_mail_outbox;
  result jsonb; sk text; ids uuid[];
begin
  if carrier is null then return null; end if;
  update rr_lease_private.pod_mail_outbox set status='review',claim_id=null,lease_until=null,
    reason='Sending timed out. Reconcile the exact message in Hotmail.',changed_at=clock_timestamp()
    where carrier_user_id=carrier and status='sending' and lease_until<=clock_timestamp();
  update rr_lease_private.pod_mail_outbox set status='review',claim_id=null,lease_until=null,
    reason='POD notice attempt limit reached. Review the mailbox before retrying.',changed_at=clock_timestamp()
    where carrier_user_id=carrier and attempts>=5
      and (status='retry' or (status='processing' and lease_until<=clock_timestamp()));
  select q.* into job from rr_lease_private.pod_mail_outbox q
    left join rr_lease_private.driver_stop_pods p using(load_id,document_id)
    where q.carrier_user_id=carrier and (p.stop_key is null or not (not q.addendum and not (coalesce(q.reconciliation_history,'[]'::jsonb) @> '[{"event":"office_original_copy_requested"}]'::jsonb)) or (
      exists(select from rr_lease_private.driver_stop_completions c where c.load_id=p.load_id and c.stop_key=p.stop_key)
      and not exists(select from rr_lease_private.driver_stop_pods z join rr_lease_private.pod_mail_outbox b using(load_id,document_id)
        where z.load_id=p.load_id and z.stop_key=p.stop_key and not b.addendum and (
          b.received_at>clock_timestamp()-interval '25 seconds' or
          (b.document_id<>q.document_id and (b.status='sending' or (b.status='processing' and b.lease_until>clock_timestamp()) or
          (b.status in ('pending','processing','retry') and (b.received_at,b.document_id)<(q.received_at,q.document_id)))))))
    ) and (
      ((q.status='pending' or (q.status='retry' and q.attempts<5)) and q.available_at<=clock_timestamp())
      or (q.status='processing' and q.attempts<5 and q.lease_until<=clock_timestamp()))
    order by q.available_at,q.received_at,q.document_id limit 1 for update of q skip locked;
  if not found then return null; end if;
  -- Pending also covers an explicitly requested original copy. Its existing
  -- history is retained, and that reviewed request still gets an attempt.
  update rr_lease_private.pod_mail_outbox set status='processing',claim_id=gen_random_uuid(),
    lease_until=clock_timestamp()+interval '3 minutes',attempts=attempts+1,changed_at=clock_timestamp()
    where document_id=job.document_id returning * into job;
  select jsonb_build_object('document_id',job.document_id,'claim_id',job.claim_id,'load_id',l.id,
    'load_number',l.load_number,'broker',l.broker_name,'driver',o.driver_name,'carrier_user_id',o.carrier_user_id,
    'received_at',job.received_at,'addendum',job.addendum,'assigned_upload',job.assigned_upload)
    into strict result from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=job.load_id and o.carrier_user_id=carrier;
  select p.stop_key into sk from rr_lease_private.driver_stop_pods p join rr_lease_private.pod_mail_outbox q using(load_id,document_id)
  where p.document_id=job.document_id and not q.addendum and not (coalesce(q.reconciliation_history,'[]'::jsonb) @> '[{"event":"office_original_copy_requested"}]'::jsonb);
  if sk is not null then
    update rr_lease_private.pod_mail_outbox q set status='processing',claim_id=job.claim_id,lease_until=job.lease_until,
      attempts=q.attempts+1,changed_at=clock_timestamp()
    from rr_lease_private.driver_stop_pods p where p.document_id=q.document_id and p.load_id=q.load_id and p.stop_key=sk
      and q.load_id=job.load_id and q.carrier_user_id=carrier and not q.addendum and not (coalesce(q.reconciliation_history,'[]'::jsonb) @> '[{"event":"office_original_copy_requested"}]'::jsonb)
      and (q.status='pending' or q.status='retry' or (q.status='processing' and q.lease_until<=clock_timestamp()));
    select array_agg(document_id order by received_at,document_id) into ids from rr_lease_private.pod_mail_outbox where claim_id=job.claim_id and load_id=job.load_id;
    select ids||coalesce(array_agg(r.document_id) filter(where r.document_id is not null and not r.document_id=any(ids)),array[]::uuid[]) into ids
    from rr_lease_private.delivery_lumper_reports r where r.load_id=job.load_id and r.stop_key=sk;
    result:=result||jsonb_build_object('stop_documents',ids);
  end if;
  return result;
end $function$
;CREATE OR REPLACE FUNCTION public.rr_pod_mail_advance(p_document uuid, p_claim uuid, p_status text, p_reason text DEFAULT NULL::text)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if p_status not in ('sending','accepted','retry','review') or p_status is null then return false; end if;
  update rr_lease_private.pod_mail_outbox set status=p_status,changed_at=clock_timestamp(),
    reason=left(nullif(btrim(p_reason),''),500),
    lease_until=case when p_status='sending' then clock_timestamp()+interval '3 minutes' end,
    claim_id=case when p_status='sending' then claim_id end,
    available_at=case when p_status='retry' then clock_timestamp()+make_interval(secs=>least(3600,30*(1<<least(attempts,7)))) else available_at end
    where claim_id=p_claim and exists(select from rr_lease_private.pod_mail_outbox x where x.document_id=p_document and x.claim_id=p_claim and x.load_id=pod_mail_outbox.load_id)
      and ((p_status='sending' and status='processing' and lease_until>clock_timestamp()
        and exists(select from rr_lease_private.pod_workflow_carriers c where c.carrier_user_id=pod_mail_outbox.carrier_user_id))
       or (p_status='accepted' and status='sending')
       or (p_status in ('retry','review') and status in ('processing','sending')));
  return found;
end $function$
;CREATE OR REPLACE FUNCTION public.rr_office_pod_attachment(p_document uuid, p_claim uuid)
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
    where (document_id=p_document or exists(select from rr_lease_private.driver_stop_pods p join rr_lease_private.delivery_lumper_reports r using(load_id,stop_key)
where p.document_id=pod_mail_outbox.document_id and p.load_id=pod_mail_outbox.load_id and r.document_id=p_document and not pod_mail_outbox.addendum)) and claim_id=p_claim and status='processing'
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
      where id=p_document and load_id=q.load_id and (kind='pod' or (p_document<>q.document_id and kind='supporting')) and is_ready;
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
end $function$
;
