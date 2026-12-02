begin;
set local lock_timeout = '4s';

-- One arrival is one office notice. Keep it outside the POD/settlement tables.
create table rr_lease_private.driver_stop_arrivals (
  id uuid primary key default gen_random_uuid(),
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  carrier_user_id uuid not null references auth.users(id),
  stop_key text not null,
  kind text not null check (kind in ('pickup','delivery')),
  sole_legacy boolean not null,
  kind_keys text[] not null,
  stop_snapshot jsonb not null,
  driver_name text not null,
  actor uuid not null,
  arrived_at timestamptz not null default clock_timestamp(),
  status text not null default 'pending' check (status in ('pending','processing','sending','retry','accepted','review')),
  available_at timestamptz not null default now(),
  claim_id uuid,
  lease_until timestamptz,
  attempts integer not null default 0,
  reason text,
  unique(load_id,stop_key)
);
alter table rr_lease_private.driver_stop_arrivals enable row level security;
revoke all on rr_lease_private.driver_stop_arrivals from public,anon,authenticated,service_role;
create index driver_stop_arrivals_due on rr_lease_private.driver_stop_arrivals(carrier_user_id,status,available_at);

-- Stable explicit stop IDs keep the existing route key through a correction.
-- A legacy route with a single pickup/drop has unambiguous identity within its
-- kind. If an address-based key disappears on a multi-stop route, do not attach
-- the old arrival to a guessed stop or send a duplicate.
create function rr_lease_private.add_arrival_state(p_load_id uuid, p_route jsonb)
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
    'arrivedAt',a.arrived_at,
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

create or replace function public.rr_lease_driver_route(p_load_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select rr_lease_private.add_arrival_state(p_load_id,
    coalesce(jsonb_agg(s.stop||jsonb_build_object('doneAt',c.done_at,'pods',coalesce(p.docs,'[]'::jsonb)) order by s.ord),'[]'::jsonb))
  from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
  cross join lateral rr_lease_private.route_stops(l) with ordinality s(stop,ord)
  left join rr_lease_private.driver_stop_completions c on c.load_id=l.id and c.stop_key=s.stop->>'key'
  left join lateral (
    select jsonb_agg(jsonb_build_object('id',x.document_id,'name',coalesce(d.file_name,a.file_name),
      'original',coalesce(d.is_ready and d.operator_visible,false),'rejected',e.rejected_at is not null) order by x.attached_at,x.document_id) docs
    from rr_lease_private.driver_stop_pods x left join public.rr_lease_documents d on d.id=x.document_id and d.load_id=x.load_id
    left join public.rr_lease_mail_events e on e.document_id=d.id
    left join rr_lease_private.pod_addenda a on a.document_id=x.document_id and a.load_id=x.load_id
    where x.load_id=l.id and x.stop_key=s.stop->>'key'
  ) p on true
  where l.id=p_load_id and (o.carrier_user_id=auth.uid() or (l.status<>'staging' and o.workspace_kind='leased' and o.driver_user_id=auth.uid()))
$$;

create function public.rr_lease_driver_stop_arrive(p_load_id uuid,p_stop_key text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  l public.rr_lease_loads; o public.rr_lease_operators;
  route jsonb; stop jsonb; arrived timestamptz; sole boolean; keys text[];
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
    return jsonb_build_object('arrivedAt',stop->'arrivedAt','officeNotice',stop->'officeNotice');
  end if;
  if (stop->>'arrivalNeedsReview')::boolean then raise exception 'Route changed after arrival. Check with dispatch.'; end if;
  if l.status not in ('assigned','picked_up') or stop->>'doneAt' is not null or jsonb_array_length(stop->'pods')>0
    then raise exception 'This stop is no longer active'; end if;
  select count(*)=1,array_agg(value->>'key') into sole,keys from jsonb_array_elements(route) where value->>'kind'=stop->>'kind';
  -- Address-edit fallback is only for legacy address-based identities.
  if sole and exists(select from jsonb_array_elements(l.steps) step where nullif(step->>'id','') is not null
    and md5((stop->>'kind')||':'||lower(step->>'id'))=split_part(p_stop_key,'-',1)) then sole:=false; end if;
  insert into rr_lease_private.driver_stop_arrivals(load_id,carrier_user_id,stop_key,kind,sole_legacy,kind_keys,stop_snapshot,driver_name,actor)
    values(l.id,o.carrier_user_id,p_stop_key,stop->>'kind',sole,keys,
      jsonb_build_object('place',stop->'place','address',stop->'address','number',stop->'number','zone',stop->'zone'),
      o.driver_name,auth.uid()) returning arrived_at into arrived;
  return jsonb_build_object('arrivedAt',arrived,'officeNotice','queued');
end $$;

-- Keep the existing short-lived wake ticket and minute retry job. The original
-- POD sender can continue to drain its own queue throughout the rollout.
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

create trigger stop_arrival_notify_office after insert on rr_lease_private.driver_stop_arrivals
  for each statement execute function rr_lease_private.on_pod_office_mail();

create function public.rr_office_notice_claim() returns jsonb
language plpgsql security definer set search_path='' as $$
declare carrier uuid:=rr_lease_private.pod_office_mail_carrier(); job rr_lease_private.driver_stop_arrivals; pod jsonb;
begin
  if carrier is null then return null; end if;
  pod:=public.rr_office_pod_mail_claim();
  if pod is not null then return pod; end if;
  update rr_lease_private.driver_stop_arrivals set status='review',claim_id=null,lease_until=null,
    reason='Send result unknown. Check the notice reference in Hotmail.'
    where carrier_user_id=carrier and status='sending' and lease_until<=clock_timestamp();
  select * into job from rr_lease_private.driver_stop_arrivals
    where carrier_user_id=carrier and ((status in ('pending','retry') and available_at<=clock_timestamp())
      or (status='processing' and lease_until<=clock_timestamp()))
    order by available_at,arrived_at,id limit 1 for update skip locked;
  if not found then return null; end if;
  update rr_lease_private.driver_stop_arrivals set status='processing',claim_id=gen_random_uuid(),
    lease_until=clock_timestamp()+interval '3 minutes',attempts=attempts+1 where id=job.id returning * into job;
  return (select jsonb_build_object('notice_kind','arrival','arrival_id',job.id,'claim_id',job.claim_id,
    'carrier_user_id',carrier,'load_id',l.id,'load_number',l.load_number,'broker',l.broker_name,'driver',job.driver_name,
    'received_at',job.arrived_at,'stop_kind',job.kind,'stop',job.stop_snapshot) from public.rr_lease_loads l where l.id=job.load_id);
end $$;

create function public.rr_office_arrival_mail_advance(p_arrival uuid,p_claim uuid,p_status text,p_reason text default null)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_status is null or p_status not in ('sending','accepted','retry','review') then return false; end if;
  update rr_lease_private.driver_stop_arrivals a set status=p_status,reason=left(nullif(btrim(p_reason),''),500),
    lease_until=case when p_status='sending' then clock_timestamp()+interval '3 minutes' end,
    claim_id=case when p_status='sending' then a.claim_id end,
    available_at=case when p_status='retry' then clock_timestamp()+make_interval(secs=>least(3600,30*(1<<least(a.attempts,7)))) else a.available_at end
    where a.id=p_arrival and a.claim_id=p_claim and (
      (p_status='sending' and a.status='processing' and a.lease_until>clock_timestamp()
        and a.carrier_user_id=rr_lease_private.pod_office_mail_carrier()) or
      (p_status='accepted' and a.status='sending') or
      (p_status in ('review','retry') and a.status in ('processing','sending')));
  return found;
end $$;

revoke all on function rr_lease_private.add_arrival_state(uuid,jsonb),public.rr_lease_driver_stop_arrive(uuid,text),
  public.rr_office_notice_claim(),public.rr_office_arrival_mail_advance(uuid,uuid,text,text)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_lease_driver_stop_arrive(uuid,text) to authenticated;
grant execute on function public.rr_office_notice_claim(),public.rr_office_arrival_mail_advance(uuid,uuid,text,text) to service_role;
commit;
