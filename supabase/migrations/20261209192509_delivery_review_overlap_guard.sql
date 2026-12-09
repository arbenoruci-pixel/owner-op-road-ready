begin;
set local lock_timeout='4s';

-- A changed selection must not resubmit any POD whose earlier delivery-review
-- email was accepted, handed off, or is still preparing. Exact-set receipt
-- recovery remains in the existing claim function before this check.
create function rr_lease_private.delivery_review_overlap(p_load_id uuid,p_stop_key text,p_document_ids uuid[],p_ignore uuid)
returns boolean language sql volatile set search_path='' as $$
  select exists(select from rr_lease_private.arrival_pod_mail m
    where m.load_id=p_load_id and m.stop_key=p_stop_key and m.purpose='delivery_review'
      and m.id is distinct from p_ignore and m.document_ids && p_document_ids
      and (m.status in ('accepted','sending','review')
        or (m.status='preparing' and m.changed_at>=clock_timestamp()-interval '2 minutes')))
$$;
revoke all on function rr_lease_private.delivery_review_overlap(uuid,text,uuid[],uuid) from public,anon,authenticated,service_role;

do $migration$
declare
  definition text:=pg_get_functiondef('public.rr_claim_arrival_pod_mail(uuid,uuid,text,uuid[],text,timestamptz,boolean,text)'::regprocedure);
  original text:=$src$  if rr_lease_private.pod_office_mail_carrier() is null then$src$;
  replacement text:=$src$  if p_purpose='delivery_review' and
      rr_lease_private.delivery_review_overlap(p_load_id,p_stop_key,ids,m.id) then
    return jsonb_build_object('status','review','recipient',p_recipient,
      'reason','Some selected PODs already have an email submission. Refresh receipts and review only unsent files.');
  end if;
  if rr_lease_private.pod_office_mail_carrier() is null then$src$;
begin
  if length(definition)-length(replace(definition,original,''))<>length(original) or
    position($src$hashtextextended('pod-mail:'||p_load_id::text||':'||p_stop_key,0)$src$ in definition)=0 then
    raise exception 'Unexpected delivery review claim definition';
  end if;
  execute replace(definition,original,replacement);
end $migration$;

-- Recheck at the last safe boundary, including claims that existed before
-- deployment. Use the same stop lock as claim; provider receipts after sending
-- are always recorded even when a historical overlap is discovered later.
do $migration$
declare
  definition text:=pg_get_functiondef('public.rr_advance_arrival_pod_mail(uuid,uuid,text)'::regprocedure);
  original text:=$src$  if p_status='sending' then
    if rr_lease_private.pod_office_mail_carrier() is null then$src$;
  replacement text:=$src$  if p_status='sending' then
    perform pg_advisory_xact_lock(hashtextextended('pod-mail:'||m.load_id::text||':'||m.stop_key,0));
    if m.purpose='delivery_review' and
        rr_lease_private.delivery_review_overlap(m.load_id,m.stop_key,m.document_ids,m.id) then return false; end if;
    if rr_lease_private.pod_office_mail_carrier() is null then$src$;
begin
  if length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Unexpected delivery review advance definition';
  end if;
  execute replace(definition,original,replacement);
end $migration$;

notify pgrst,'reload schema';
commit;
