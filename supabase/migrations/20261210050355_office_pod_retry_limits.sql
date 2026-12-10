begin;
set local lock_timeout='4s';

-- Office POD notices stop after five failed attempts. An expired send remains
-- ambiguous and can only be resumed after the existing evidence review.
create or replace function public.rr_office_pod_mail_claim() returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  carrier uuid:=rr_lease_private.pod_office_mail_carrier();
  job rr_lease_private.pod_mail_outbox;
  result jsonb;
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
    where q.carrier_user_id=carrier and (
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
  return result;
end $$;

create or replace function public.rr_office_pod_mail_advance(p_document uuid,p_claim uuid,p_status text,p_reason text default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare job rr_lease_private.pod_mail_outbox;
begin
  -- Keep the claim locked through the transition and any provider cooldown.
  -- An in-flight send may still be acknowledged after transport is disabled.
  select q.* into job from rr_lease_private.pod_mail_outbox q join auth.users u on u.id=q.carrier_user_id
    where q.document_id=p_document and q.claim_id=p_claim and lower(u.email)='nartaexpress@hotmail.com'
      and (p_status<>'sending' or u.id=rr_lease_private.pod_office_mail_carrier())
    for update of q;
  if not found then return false; end if;
  if p_status='retry' and job.attempts>=5 then
    return public.rr_pod_mail_advance(p_document,p_claim,'review',
      'POD notice attempt limit reached. '||coalesce(nullif(btrim(p_reason),''),'Review the mailbox before retrying.'));
  end if;
  return public.rr_pod_mail_advance(p_document,p_claim,p_status,p_reason);
end $$;

-- Keep existing callers and PostgREST's four-argument resolution intact. Only
-- an office POD retry with a valid Retry-After uses the new exact signature.
create function public.rr_office_pod_mail_advance(p_document uuid,p_claim uuid,p_status text,p_reason text,p_retry_after_seconds integer)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_retry_after_seconds is null or p_retry_after_seconds not between 1 and 86400 then
    raise invalid_parameter_value using message='Invalid mail retry delay';
  end if;
  if p_status is distinct from 'retry' then return false; end if;
  if public.rr_office_pod_mail_advance(p_document,p_claim,p_status,p_reason) is not true then return false; end if;
  update rr_lease_private.pod_mail_outbox set
    available_at=greatest(available_at,clock_timestamp()+make_interval(secs=>p_retry_after_seconds))
    where document_id=p_document and status='retry';
  return true;
end $$;

-- The same worker also delivers arrival notices. Keep their installed state
-- transitions and attempt caps, extending only the retry time for this claim.
create function public.rr_office_arrival_mail_advance(p_arrival uuid,p_claim uuid,p_status text,p_reason text,p_retry_after_seconds integer)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_retry_after_seconds is null or p_retry_after_seconds not between 1 and 86400 then
    raise invalid_parameter_value using message='Invalid mail retry delay';
  end if;
  if p_status is distinct from 'retry' then return false; end if;
  perform from rr_lease_private.driver_stop_arrivals where id=p_arrival and claim_id=p_claim for update;
  if not found then return false; end if;
  if public.rr_office_arrival_mail_advance(p_arrival,p_claim,p_status,p_reason) is not true then return false; end if;
  update rr_lease_private.driver_stop_arrivals set
    available_at=greatest(available_at,clock_timestamp()+make_interval(secs=>p_retry_after_seconds))
    where id=p_arrival and status='retry';
  return true;
end $$;

create function public.rr_broker_arrival_mail_advance(p_arrival uuid,p_claim uuid,p_status text,p_reason text,p_retry_after_seconds integer)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_retry_after_seconds is null or p_retry_after_seconds not between 1 and 86400 then
    raise invalid_parameter_value using message='Invalid mail retry delay';
  end if;
  if p_status is distinct from 'retry' then return false; end if;
  perform from rr_lease_private.driver_stop_arrivals where id=p_arrival and broker_claim=p_claim for update;
  if not found then return false; end if;
  if public.rr_broker_arrival_mail_advance(p_arrival,p_claim,p_status,p_reason) is not true then return false; end if;
  update rr_lease_private.driver_stop_arrivals set
    broker_available_at=greatest(broker_available_at,clock_timestamp()+make_interval(secs=>p_retry_after_seconds))
    where id=p_arrival and broker_status='retry';
  return true;
end $$;

create function public.rr_facility_arrival_mail_advance(p_arrival uuid,p_claim uuid,p_status text,p_reason text,p_retry_after_seconds integer)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_retry_after_seconds is null or p_retry_after_seconds not between 1 and 86400 then
    raise invalid_parameter_value using message='Invalid mail retry delay';
  end if;
  if p_status is distinct from 'retry' then return false; end if;
  perform from rr_lease_private.driver_stop_arrivals where id=p_arrival and facility_claim=p_claim for update;
  if not found then return false; end if;
  if public.rr_facility_arrival_mail_advance(p_arrival,p_claim,p_status,p_reason) is not true then return false; end if;
  update rr_lease_private.driver_stop_arrivals set
    facility_available_at=greatest(facility_available_at,clock_timestamp()+make_interval(secs=>p_retry_after_seconds))
    where id=p_arrival and facility_status='retry';
  return true;
end $$;

-- Preserve the installed owner/admin authorization and evidence checks. A
-- verified non-delivery may explicitly start a new office retry budget; other
-- carriers and confirmations of receipt retain their existing attempt count.
do $recovery$
declare
  target regprocedure:='public.rr_lease_pod_mail_reconcile(uuid,boolean,text)'::regprocedure;
  definition text:=pg_get_functiondef(target);
  before_ text:='changed_at=clock_timestamp(),available_at=clock_timestamp(),';
  after_ text:='changed_at=clock_timestamp(),available_at=clock_timestamp(),
    attempts=case when not p_has_receipt and exists(select from auth.users u
      where u.id=pod_mail_outbox.carrier_user_id and lower(u.email)=''nartaexpress@hotmail.com'') then 0 else attempts end,';
  history_before text:='''confirmed_receipt'',p_has_receipt,''evidence'',btrim(p_reference)';
  history_after text:='''confirmed_receipt'',p_has_receipt,''evidence'',btrim(p_reference),''prior_attempts'',attempts';
begin
  if (length(definition)-length(replace(definition,before_,'')))/length(before_)<>1
    or (length(definition)-length(replace(definition,history_before,'')))/length(history_before)<>1 then
    raise exception 'Review changed POD mail reconciliation';
  end if;
  execute replace(replace(definition,before_,after_),history_before,history_after);
end $recovery$;

revoke all on function public.rr_office_pod_mail_claim(),
  public.rr_office_pod_mail_advance(uuid,uuid,text,text),
  public.rr_office_pod_mail_advance(uuid,uuid,text,text,integer),
  public.rr_office_arrival_mail_advance(uuid,uuid,text,text,integer),
  public.rr_broker_arrival_mail_advance(uuid,uuid,text,text,integer),
  public.rr_facility_arrival_mail_advance(uuid,uuid,text,text,integer) from public,anon,authenticated,service_role;
grant execute on function public.rr_office_pod_mail_claim(),
  public.rr_office_pod_mail_advance(uuid,uuid,text,text),
  public.rr_office_pod_mail_advance(uuid,uuid,text,text,integer),
  public.rr_office_arrival_mail_advance(uuid,uuid,text,text,integer),
  public.rr_broker_arrival_mail_advance(uuid,uuid,text,text,integer),
  public.rr_facility_arrival_mail_advance(uuid,uuid,text,text,integer) to service_role;
notify pgrst,'reload schema';
commit;
