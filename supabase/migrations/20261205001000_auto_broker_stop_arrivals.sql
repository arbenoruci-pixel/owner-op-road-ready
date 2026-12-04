begin;
set local lock_timeout = '4s';

-- The existing unique (load_id,stop_key) receipt owns both deliveries.
-- Prior receipts keep a null broker status: rollout never replays historical arrivals.
alter table rr_lease_private.driver_stop_arrivals
  add column broker_recipient text,
  add column broker_status text check (broker_status in
    ('pending','processing','sending','retry','accepted','review','missing','office_copy')),
  add column broker_attempts integer not null default 0,
  add column broker_available_at timestamptz,
  add column broker_lease_until timestamptz,
  add column broker_claim uuid,
  add column broker_reason text;
create index driver_stop_broker_due on rr_lease_private.driver_stop_arrivals(carrier_user_id,broker_available_at)
  where broker_status in ('pending','processing','sending','retry');

create function rr_lease_private.stop_broker_notice(broker_status text,office_status text)
returns text language sql immutable set search_path='' as $$
  select case case when broker_status='office_copy' then office_status else broker_status end
    when 'accepted' then 'submitted' when 'review' then 'review' when 'missing' then 'missing'
    when 'pending' then 'queued' when 'retry' then 'queued' when 'processing' then 'queued' when 'sending' then 'queued' end
$$;

create or replace function rr_lease_private.add_arrival_state(p_load_id uuid, p_route jsonb)
returns jsonb language sql stable set search_path='' as $$
  with eligible as (
    select not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
      and exists(select from rr_lease_private.pod_office_mail_transport t where t.carrier_user_id=o.carrier_user_id) as enabled,
      l.steps
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id where l.id=p_load_id
  ), stops as (
    select stop,ord, count(*) over(partition by stop->>'kind') as kind_count
    from jsonb_array_elements(p_route) with ordinality as s(stop,ord)
  ), arrivals as (
    select a.*, not exists(select from stops where stop->>'key'=a.stop_key) as missing
    from rr_lease_private.driver_stop_arrivals a where a.load_id=p_load_id
  )
  select coalesce(jsonb_agg(s.stop||jsonb_build_object(
    'arrivalEnabled', (select enabled from eligible),
    'arrivalTimeEnabled',true,
    'autoBrokerArrivalEnabled',(select enabled from eligible),
    'arrivedAt',least(a.reported_at,a.arrived_at),
    'receivedAt',a.arrived_at,
    'brokerArrivalNotice',rr_lease_private.stop_broker_notice(a.broker_status,a.status),
    'officeNotice',case when a.id is null then null when a.status='accepted' then 'submitted'
                        when a.status='review' then 'review' else 'queued' end,
    'arrivalNeedsReview',a.id is null and exists(select from arrivals x where x.missing and x.kind=s.stop->>'kind'
      and not ((s.stop->>'key')=any(x.kind_keys)))
  ) order by s.ord),'[]'::jsonb)
  from stops s left join lateral (
    select x.* from arrivals x where x.stop_key=s.stop->>'key' or (
      x.missing and x.kind=s.stop->>'kind' and x.sole_legacy and s.kind_count=1
      and (select count(*) from arrivals y where y.kind=x.kind)=1
      and not exists(select from eligible e cross join lateral jsonb_array_elements(e.steps) step
        where nullif(step->>'id','') is not null and md5(x.kind||':'||lower(step->>'id'))=split_part(s.stop->>'key','-',1)))
    order by (x.stop_key=s.stop->>'key') desc limit 1
  ) a on true
$$;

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

create function rr_lease_private.record_stop_arrival_with_notices(p_load_id uuid,p_stop_key text,p_reported_at timestamptz,p_notify_broker boolean)
returns jsonb language plpgsql set search_path='' as $$
declare
  l public.rr_lease_loads; o public.rr_lease_operators;
  route jsonb; stop jsonb; received timestamptz; reported timestamptz; sole boolean; keys text[]; recipient text; broker_state text;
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
      'brokerArrivalNotice',stop->'brokerArrivalNotice');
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
  end if;
  insert into rr_lease_private.driver_stop_arrivals(load_id,carrier_user_id,stop_key,kind,sole_legacy,kind_keys,stop_snapshot,driver_name,actor,arrived_at,reported_at,
    broker_recipient,broker_status,broker_available_at)
    values(l.id,o.carrier_user_id,p_stop_key,stop->>'kind',sole,keys,
      jsonb_build_object('place',stop->'place','address',stop->'address','number',stop->'number','zone',stop->'zone'),
      o.driver_name,auth.uid(),received,reported,recipient,broker_state,case when p_notify_broker then received end);
  return jsonb_build_object('arrivedAt',least(reported,received),'receivedAt',received,'officeNotice','queued',
    'brokerArrivalNotice',rr_lease_private.stop_broker_notice(broker_state,'pending'));
end $$;

create or replace function rr_lease_private.record_stop_arrival(p_load_id uuid,p_stop_key text,p_reported_at timestamptz)
returns jsonb language sql set search_path='' as $$
  select rr_lease_private.record_stop_arrival_with_notices(p_load_id,p_stop_key,p_reported_at,false)
$$;

create function public.rr_driver_stop_arrive_notify(p_load_id uuid,p_stop_key text,p_reported_at timestamptz default null)
returns jsonb language sql security definer set search_path='' as $$
  select rr_lease_private.record_stop_arrival_with_notices(p_load_id,p_stop_key,p_reported_at,true)
$$;

-- A known rejection can retry. An ambiguous handoff is never sent again automatically.
create function rr_lease_private.bound_office_arrival_retries() returns trigger
language plpgsql set search_path='' as $$
begin
  new.status:='review';
  return new;
end $$;
create trigger bound_office_arrival_retries before update of status on rr_lease_private.driver_stop_arrivals
  for each row when (new.status='retry' and new.attempts>=5)
  execute function rr_lease_private.bound_office_arrival_retries();

-- The previous worker can still consume office-only jobs during deployment.
-- The new worker alternates queue priority on the same wake ticket and five-job budget.
create function public.rr_stop_notice_claim(p_broker_first boolean) returns jsonb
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
    if p_broker_first then return public.rr_office_notice_claim(); end if;
    return null;
  end if;
  update rr_lease_private.driver_stop_arrivals set broker_status='processing',broker_claim=gen_random_uuid(),
    broker_lease_until=clock_timestamp()+interval '3 minutes',broker_attempts=broker_attempts+1
    where id=job.id returning * into job;
  return (select jsonb_build_object('notice_kind','broker_arrival','arrival_id',job.id,'claim_id',job.broker_claim,
    'carrier_user_id',carrier,'load_id',l.id,'load_number',l.load_number,'recipient',job.broker_recipient,
    'received_at',job.arrived_at,'reported_at',least(job.reported_at,job.arrived_at),'stop_kind',job.kind,'stop',job.stop_snapshot)
    from public.rr_lease_loads l where l.id=job.load_id);
end $$;

create function public.rr_broker_arrival_mail_advance(p_arrival uuid,p_claim uuid,p_status text,p_reason text default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare job rr_lease_private.driver_stop_arrivals; recipient text;
begin
  if p_status is null or p_status not in ('sending','accepted','retry','review') then return false; end if;
  select * into job from rr_lease_private.driver_stop_arrivals where id=p_arrival and broker_claim=p_claim for update;
  if not found then return false; end if;
  if p_status='sending' then
    if job.broker_status<>'processing' or job.broker_lease_until<=clock_timestamp()
      or job.carrier_user_id is distinct from rr_lease_private.pod_office_mail_carrier() then return false; end if;
    select rr_lease_private.pickup_bol_recipient(l) into recipient from public.rr_lease_loads l
      join public.rr_lease_operators o on o.id=l.operator_id
      where l.id=job.load_id and l.load_type='FREIGHT' and o.carrier_user_id=job.carrier_user_id
        and l.status in ('assigned','picked_up','delivered','closed')
        and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
      for share of l,o;
    if recipient is null or job.broker_recipient is distinct from recipient then
      update rr_lease_private.driver_stop_arrivals set broker_status='review',broker_reason='assigned_broker_changed',
        broker_claim=null,broker_lease_until=null where id=p_arrival;
      return false;
    end if;
  elsif (p_status='accepted' and job.broker_status<>'sending')
    or (p_status in ('review','retry') and job.broker_status not in ('processing','sending')) then return false;
  end if;
  update rr_lease_private.driver_stop_arrivals set
    broker_status=case when p_status='retry' and broker_attempts>=5 then 'review' else p_status end,
    broker_reason=left(nullif(btrim(p_reason),''),500),
    broker_available_at=case when p_status='retry' then clock_timestamp()+make_interval(secs=>30*(1<<least(broker_attempts,5)))
      else broker_available_at end,
    broker_lease_until=case when p_status='sending' then clock_timestamp()+interval '3 minutes' end,
    broker_claim=case when p_status='sending' then broker_claim end
    where id=p_arrival;
  return true;
end $$;

revoke all on function rr_lease_private.record_stop_arrival(uuid,text,timestamptz),rr_lease_private.record_stop_arrival_with_notices(uuid,text,timestamptz,boolean),
  rr_lease_private.stop_broker_notice(text,text),rr_lease_private.bound_office_arrival_retries(),
  public.rr_driver_stop_arrive_notify(uuid,text,timestamptz),public.rr_stop_notice_claim(boolean),public.rr_broker_arrival_mail_advance(uuid,uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_driver_stop_arrive_notify(uuid,text,timestamptz) to authenticated;
grant execute on function public.rr_stop_notice_claim(boolean),public.rr_broker_arrival_mail_advance(uuid,uuid,text,text) to service_role;
notify pgrst,'reload schema';
commit;
