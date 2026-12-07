begin;
set local lock_timeout='4s';

-- Reuse the unique (load_id, stop_key) receipt and the same wake ticket.
-- Existing receipts keep NULL for every facility delivery field. No backfill.
alter table rr_lease_private.driver_stop_arrivals
  add column facility_recipient text,
  add column facility_status text check (facility_status in ('pending','processing','sending','retry','accepted','review')),
  add column facility_attempts integer not null default 0,
  add column facility_available_at timestamptz,
  add column facility_lease_until timestamptz,
  add column facility_claim uuid,
  add column facility_reason text;
create index driver_stop_facility_due on rr_lease_private.driver_stop_arrivals(carrier_user_id,facility_available_at)
  where facility_status in ('pending','processing','sending','retry');

create function rr_lease_private.requested_arrival_email(raw text)
returns text language sql immutable strict set search_path='' as $$
  select case when length(email)<=254 and length(split_part(email,'@',1))<=64
    and email ~ '^[a-z0-9_%+-]+([.][a-z0-9_%+-]+)*@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,63}$'
    then email end from (select lower(btrim(raw)) as email) normalized
$$;

-- Add metadata while preserving the deployed stop identity calculation, legacy
-- route reconciliation and access checks. Fail closed on an unexpected version.
do $migration$
declare
  route text:=pg_get_functiondef('rr_lease_private.route_stops(public.rr_lease_loads)'::regprocedure);
  receipt text:=pg_get_functiondef('rr_lease_private.add_arrival_state(uuid,jsonb)'::regprocedure);
  stop_marker text:=$old$'id',nullif(step->>'id',''),'final',$old$;
  receipt_marker text:=$old$'brokerArrivalNotice',rr_lease_private.stop_broker_notice(a.broker_status,a.status),$old$;
begin
  if strpos(route,stop_marker)=0 or strpos(receipt,receipt_marker)=0 then
    raise exception 'Review the current route and arrival receipt before upgrading';
  end if;
  execute replace(route,stop_marker,$new$'arrivalNotifyEmail',rr_lease_private.requested_arrival_email(step->>'arrivalNotifyEmail'),
      $new$||stop_marker);
  execute replace(receipt,receipt_marker,receipt_marker||$new$
    'facilityArrivalNotice',rr_lease_private.stop_broker_notice(a.facility_status,a.status),$new$);
end $migration$;

create or replace function rr_lease_private.record_stop_arrival_with_notices(p_load_id uuid,p_stop_key text,p_reported_at timestamptz,p_notify_broker boolean)
returns jsonb language plpgsql set search_path='' as $$
declare
  l public.rr_lease_loads; o public.rr_lease_operators;
  route jsonb; stop jsonb; received timestamptz; reported timestamptz; sole boolean; keys text[]; recipient text; broker_state text; facility text;
begin
  select a.* into l from public.rr_lease_loads a join public.rr_lease_operators owner on owner.id=a.operator_id
    where a.id=p_load_id and a.load_type='FREIGHT' and (
      (owner.workspace_kind='leased' and owner.driver_user_id=auth.uid()) or
      (owner.workspace_kind='carrier' and owner.carrier_user_id=auth.uid()))
    for no key update of a for share of owner;
  if not found then raise exception 'Assigned load unavailable' using errcode='42501'; end if;
  select * into strict o from public.rr_lease_operators where id=l.operator_id;
  route:=public.rr_lease_driver_route(l.id);
  select value into stop from jsonb_array_elements(route) where value->>'key'=p_stop_key;
  if stop is null then raise exception 'Route changed. Refresh the load.' using errcode='22023'; end if;
  if not (stop->>'arrivalEnabled')::boolean then raise exception 'Office arrival notices are unavailable for this load'; end if;
  if stop->>'arrivedAt' is not null then
    return jsonb_build_object('arrivedAt',stop->'arrivedAt','receivedAt',stop->'receivedAt','officeNotice',stop->'officeNotice',
      'brokerArrivalNotice',stop->'brokerArrivalNotice','facilityArrivalNotice',stop->'facilityArrivalNotice');
  end if;
  if (stop->>'arrivalNeedsReview')::boolean then raise exception 'Route changed after arrival. Check with dispatch.'; end if;
  if l.status not in ('assigned','picked_up') or stop->>'doneAt' is not null or jsonb_array_length(stop->'pods')>0
    then raise exception 'This stop is no longer active'; end if;
  received:=clock_timestamp();
  if p_reported_at is not null then
    if not isfinite(p_reported_at) or p_reported_at > received + interval '5 minutes' then
      raise exception 'Check the device clock and the recorded arrival time with dispatch.' using errcode='22023';
    end if;
    -- A stable stop ID may survive an address correction. A queued report from
    -- the older load version must not claim arrival at the corrected location.
    if p_reported_at < greatest(coalesce(l.arrival_route_changed_at,l.updated_at),o.arrival_driver_changed_at) then
      raise exception 'Route or driver assignment changed after the arrival time. Check with dispatch.' using errcode='22023';
    end if;
    reported:=p_reported_at;
  end if;
  select count(*)=1,array_agg(value->>'key') into sole,keys from jsonb_array_elements(route) where value->>'kind'=stop->>'kind';
  -- Address-edit fallback is only for legacy address-based identities.
  if sole and exists(select from jsonb_array_elements(l.steps) step where nullif(step->>'id','') is not null
    and md5((stop->>'kind')||':'||lower(step->>'id'))=split_part(p_stop_key,'-',1)) then sole:=false; end if;
  -- Cached clients handle their own Outlook draft. Only a first tap through
  -- the new endpoint queues an external notice with the locked load's contact.
  if p_notify_broker then
    recipient:=rr_lease_private.pickup_bol_recipient(l);
    broker_state:=case when recipient is null then 'missing'
      when recipient='nartaexpress@hotmail.com' then 'office_copy' else 'pending' end;
    -- The only opt-in is the dispatch field on the server-resolved stop.
    -- A matching broker or office address already has its own delivery.
    facility:=stop->>'arrivalNotifyEmail';
    if facility='nartaexpress@hotmail.com' or facility=recipient then facility:=null; end if;
  end if;
  insert into rr_lease_private.driver_stop_arrivals(load_id,carrier_user_id,stop_key,kind,sole_legacy,kind_keys,stop_snapshot,driver_name,actor,arrived_at,reported_at,
    broker_recipient,broker_status,broker_available_at,facility_recipient,facility_status,facility_available_at)
    values(l.id,o.carrier_user_id,p_stop_key,stop->>'kind',sole,keys,
      jsonb_build_object('place',stop->'place','address',stop->'address','number',stop->'number','zone',stop->'zone'),
      o.driver_name,auth.uid(),received,reported,recipient,broker_state,case when p_notify_broker then received end,
      facility,case when facility is not null then 'pending' end,case when facility is not null then received end);
  return jsonb_build_object('arrivedAt',least(reported,received),'receivedAt',received,'officeNotice','queued',
    'brokerArrivalNotice',rr_lease_private.stop_broker_notice(broker_state,'pending'),
    'facilityArrivalNotice',case when facility is not null then 'queued' end);
end $$;

-- Same retry policy as the broker. A crash after starting a send goes to
-- review, never to a second automatic delivery.
create function rr_lease_private.claim_facility_arrival(carrier uuid)
returns jsonb language plpgsql set search_path='' as $$
declare job rr_lease_private.driver_stop_arrivals;
begin
  update rr_lease_private.driver_stop_arrivals set facility_status='review',facility_claim=null,facility_lease_until=null,
    facility_reason=case when facility_status='sending' then 'uncertain_delivery_check_hotmail' else 'arrival_attempt_limit' end
    where carrier_user_id=carrier and facility_status in ('processing','sending') and facility_lease_until<=clock_timestamp()
      and (facility_status='sending' or facility_attempts>=5);
  select * into job from rr_lease_private.driver_stop_arrivals where carrier_user_id=carrier and (
    (facility_status in ('pending','retry') and facility_available_at<=clock_timestamp())
    or (facility_status='processing' and facility_lease_until<=clock_timestamp()))
    order by facility_available_at,arrived_at,id limit 1 for update skip locked;
  if not found then return null; end if;
  update rr_lease_private.driver_stop_arrivals set facility_status='processing',facility_claim=gen_random_uuid(),
    facility_lease_until=clock_timestamp()+interval '3 minutes',facility_attempts=facility_attempts+1
    where id=job.id returning * into job;
  return (select jsonb_build_object('notice_kind','facility_arrival','arrival_id',job.id,'claim_id',job.facility_claim,
    'carrier_user_id',carrier,'load_id',l.id,'load_number',l.load_number,'recipient',job.facility_recipient,
    'received_at',job.arrived_at,'reported_at',least(job.reported_at,job.arrived_at),'stop_kind',job.kind,'stop',job.stop_snapshot)
    from public.rr_lease_loads l where l.id=job.load_id);
end $$;

create function public.rr_facility_arrival_mail_advance(p_arrival uuid,p_claim uuid,p_status text,p_reason text default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare job rr_lease_private.driver_stop_arrivals; current_recipient text;
begin
  if p_status is null or p_status not in ('sending','accepted','retry','review') then return false; end if;
  select * into job from rr_lease_private.driver_stop_arrivals where id=p_arrival and facility_claim=p_claim for update;
  if not found then return false; end if;
  if p_status='sending' then
    if job.facility_status<>'processing' or job.facility_lease_until<=clock_timestamp()
      or job.carrier_user_id is distinct from rr_lease_private.pod_office_mail_carrier() then return false; end if;
    -- Do not redirect a pending notice on contact, assignment or location edits.
    select s->>'arrivalNotifyEmail' into current_recipient from public.rr_lease_loads l
      join public.rr_lease_operators o on o.id=l.operator_id
      cross join lateral rr_lease_private.route_stops(l) s
      where l.id=job.load_id and l.load_type='FREIGHT' and o.carrier_user_id=job.carrier_user_id
        and o.company_archived_at is null and l.status in ('assigned','picked_up','delivered','closed')
        and ((o.workspace_kind='leased' and o.driver_user_id=job.actor) or (o.workspace_kind='carrier' and o.carrier_user_id=job.actor))
        and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
        and s->>'key'=job.stop_key and s->>'kind'=job.kind
        and s->>'address' is not distinct from job.stop_snapshot->>'address'
        and s->>'place' is not distinct from job.stop_snapshot->>'place'
        and s->>'number'=job.stop_snapshot->>'number'
        and s->>'arrivalNotifyEmail'<>'nartaexpress@hotmail.com'
        and s->>'arrivalNotifyEmail' is distinct from rr_lease_private.pickup_bol_recipient(l)
      for share of l,o;
    if current_recipient is null or current_recipient is distinct from job.facility_recipient then
      update rr_lease_private.driver_stop_arrivals set facility_status='review',facility_reason='arrival_contact_or_stop_changed',
        facility_claim=null,facility_lease_until=null where id=p_arrival;
      return false;
    end if;
  elsif (p_status='accepted' and job.facility_status<>'sending')
    or (p_status in ('review','retry') and job.facility_status not in ('processing','sending')) then return false;
  end if;
  update rr_lease_private.driver_stop_arrivals set
    facility_status=case when p_status='retry' and facility_attempts>=5 then 'review' else p_status end,
    facility_reason=left(nullif(btrim(p_reason),''),500),
    facility_available_at=case when p_status='retry' then clock_timestamp()+make_interval(secs=>30*(1<<least(facility_attempts,5)))
      else facility_available_at end,
    facility_lease_until=case when p_status='sending' then clock_timestamp()+interval '3 minutes' end,
    facility_claim=case when p_status='sending' then facility_claim end
    where id=p_arrival;
  return true;
end $$;

create or replace function public.rr_stop_notice_claim(p_broker_first boolean) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  carrier uuid:=rr_lease_private.pod_office_mail_carrier(); job rr_lease_private.driver_stop_arrivals; office_job jsonb;
begin
  if carrier is null then return null; end if;
  update rr_lease_private.driver_stop_arrivals set status='review',claim_id=null,lease_until=null,reason='arrival_attempt_limit'
    where carrier_user_id=carrier and attempts>=5 and ((status='processing' and lease_until<=clock_timestamp()) or status='retry');
  if not p_broker_first then
    office_job:=public.rr_office_notice_claim();
    if office_job is not null then return office_job; end if;
  end if;
  update rr_lease_private.driver_stop_arrivals set broker_status='review',broker_claim=null,broker_lease_until=null,
    broker_reason=case when broker_status='sending' then 'uncertain_delivery_check_hotmail' else 'arrival_attempt_limit' end
    where carrier_user_id=carrier and broker_status in ('processing','sending') and broker_lease_until<=clock_timestamp()
      and (broker_status='sending' or broker_attempts>=5);
  select * into job from rr_lease_private.driver_stop_arrivals where carrier_user_id=carrier and (
    (broker_status in ('pending','retry') and broker_available_at<=clock_timestamp())
    or (broker_status='processing' and broker_lease_until<=clock_timestamp()))
    order by broker_available_at,arrived_at,id limit 1 for update skip locked;
  if not found then
    if p_broker_first then
      office_job:=public.rr_office_notice_claim();
      if office_job is not null then return office_job; end if;
    end if;
    return rr_lease_private.claim_facility_arrival(carrier);
  end if;
  update rr_lease_private.driver_stop_arrivals set broker_status='processing',broker_claim=gen_random_uuid(),
    broker_lease_until=clock_timestamp()+interval '3 minutes',broker_attempts=broker_attempts+1
    where id=job.id returning * into job;
  return (select jsonb_build_object('notice_kind','broker_arrival','arrival_id',job.id,'claim_id',job.broker_claim,
    'carrier_user_id',carrier,'load_id',l.id,'load_number',l.load_number,'recipient',job.broker_recipient,
    'received_at',job.arrived_at,'reported_at',least(job.reported_at,job.arrived_at),'stop_kind',job.kind,'stop',job.stop_snapshot)
    from public.rr_lease_loads l where l.id=job.load_id);
end $$;

create or replace function rr_lease_private.wake_pod_office_mail() returns void
language plpgsql security definer set search_path='' as $$
declare carrier uuid:=rr_lease_private.pod_office_mail_carrier(); ticket text;
begin
  if carrier is null then return; end if;
  if not exists (
    select from rr_lease_private.pod_mail_outbox q where q.carrier_user_id=carrier and (
      (q.status in ('pending','retry') and q.available_at<=now()) or (q.status in ('processing','sending') and q.lease_until<=now()))
  ) and not exists (
    select from rr_lease_private.driver_stop_arrivals a where a.carrier_user_id=carrier and (
      (a.status in ('pending','retry') and a.available_at<=now()) or (a.status in ('processing','sending') and a.lease_until<=now()))
  ) and not exists (
    select from rr_lease_private.driver_stop_arrivals a where a.carrier_user_id=carrier and (
      (a.broker_status in ('pending','retry') and a.broker_available_at<=now())
      or (a.broker_status in ('processing','sending') and a.broker_lease_until<=now()))
  ) and not exists (
    select from rr_lease_private.driver_stop_arrivals a where a.carrier_user_id=carrier and (
      (a.facility_status in ('pending','retry') and a.facility_available_at<=now())
      or (a.facility_status in ('processing','sending') and a.facility_lease_until<=now()))
  ) then return; end if;
  ticket:=encode(extensions.gen_random_bytes(32),'hex');
  update rr_lease_private.pod_office_mail_transport set ticket_hash=extensions.digest(ticket,'sha256'),
    ticket_expires_at=now()+interval '60 seconds',last_wake_at=now()
    where singleton and carrier_user_id=carrier and (ticket_hash is null or ticket_expires_at<=now());
  if not found then return; end if;
  perform net.http_post(url:='https://ghwkcgczuwctzxsxmqzx.supabase.co/functions/v1/rr-pod-notice-office',
    body:=jsonb_build_object('ticket',ticket),timeout_milliseconds:=60000);
exception when others then
  update rr_lease_private.pod_office_mail_transport set last_wake_error_at=now() where singleton;
end $$;

revoke all on function rr_lease_private.requested_arrival_email(text),rr_lease_private.claim_facility_arrival(uuid),
  public.rr_facility_arrival_mail_advance(uuid,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_facility_arrival_mail_advance(uuid,uuid,text,text) to service_role;
notify pgrst,'reload schema';
commit;
