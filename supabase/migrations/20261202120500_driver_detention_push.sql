begin;
set local lock_timeout='4s';

-- Only an upgraded My Loads client can opt this phone into detention reminders.
alter table rr_lease_private.load_push_devices add column detention_enabled boolean not null default false;
alter table rr_lease_private.load_push_queue
  add column detention_arrival_id uuid references rr_lease_private.driver_stop_arrivals(id) on delete cascade,
  drop constraint rr_push_one_event,
  add constraint rr_push_one_event check(num_nonnulls(load_id,notice_id,detention_arrival_id)=1),
  add constraint rr_push_one_detention_per_device unique(device_id,detention_arrival_id);

create function rr_lease_private.enable_driver_push(p_operator uuid,p_subscription jsonb,p_channel text)
returns void language plpgsql security definer set search_path='' as $$
declare
  driver uuid:=auth.uid();
  dest text:=p_subscription->>'endpoint';
  dh text:=p_subscription#>>'{keys,p256dh}';
  secret text:=p_subscription#>>'{keys,auth}';
begin
  if p_channel is null or p_channel not in ('loads','notices','detention') or driver is null
     or not exists(select from public.rr_lease_operators o where o.id=p_operator and
       ((o.workspace_kind='leased' and o.driver_user_id=driver) or
        (p_channel<>'loads' and o.workspace_kind='carrier' and o.carrier_user_id=driver))) then
    raise insufficient_privilege using message='Sign in to your assigned workspace.';
  end if;
  if dest is null or length(dest)>2048 or dest !~ '^https://(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)+notify\.windows\.com)/[^[:space:]#]+$'
    or dh is null or dh !~ '^[A-Za-z0-9_-]{87}$' or secret is null or secret !~ '^[A-Za-z0-9_-]{22}$' then
    raise exception 'Unsupported push subscription' using errcode='22023';
  end if;
  insert into rr_lease_private.load_push_devices as d(operator_id,driver_id,endpoint,p256dh,auth_key,loads_enabled,notices_enabled,detention_enabled)
    values(p_operator,driver,dest,dh,secret,p_channel='loads',p_channel='notices',p_channel='detention')
    on conflict(endpoint) do update set p256dh=excluded.p256dh,auth_key=excluded.auth_key,
      loads_enabled=(d.loads_enabled or excluded.loads_enabled),
      notices_enabled=(d.notices_enabled or excluded.notices_enabled),
      detention_enabled=(d.detention_enabled or excluded.detention_enabled)
    where d.driver_id=driver and d.operator_id=p_operator;
  if not found then raise exception 'Turn off phone alerts for the previous account or workspace first.'; end if;
end $$;

create function rr_lease_private.disable_driver_push(p_operator uuid,p_endpoint text,p_channel text)
returns void language plpgsql security definer set search_path='' as $$
declare device rr_lease_private.load_push_devices;
begin
  if p_channel is null or p_channel not in ('loads','notices','detention') then return; end if;
  update rr_lease_private.load_push_devices set loads_enabled=loads_enabled and p_channel<>'loads',
    notices_enabled=notices_enabled and p_channel<>'notices',detention_enabled=detention_enabled and p_channel<>'detention'
    where endpoint=p_endpoint and driver_id=auth.uid() and (p_operator is null or operator_id=p_operator) returning * into device;
  if not found then return; end if;
  if not (device.loads_enabled or device.notices_enabled or device.detention_enabled) then
    delete from rr_lease_private.load_push_devices where id=device.id;
  else
    update rr_lease_private.load_push_queue set done_at=now(),lease=null,result='disabled'
      where device_id=device.id and done_at is null and
        ((p_channel='loads' and load_id is not null) or (p_channel='notices' and notice_id is not null)
          or (p_channel='detention' and detention_arrival_id is not null));
  end if;
end $$;
create or replace function rr_lease_private.enable_driver_push(p_operator uuid,p_subscription jsonb,p_notice boolean)
returns void language sql security definer set search_path='' as $$
  select rr_lease_private.enable_driver_push(p_operator,p_subscription,case when p_notice then 'notices' else 'loads' end)
$$;
create or replace function rr_lease_private.disable_driver_push(p_operator uuid,p_endpoint text,p_notice boolean)
returns void language sql security definer set search_path='' as $$
  select rr_lease_private.disable_driver_push(p_operator,p_endpoint,case when p_notice then 'notices' else 'loads' end)
$$;
create function public.rr_detention_push_subscribe(p_operator uuid,p_subscription jsonb)
returns void language sql security definer set search_path='' as $$
  select rr_lease_private.enable_driver_push(p_operator,p_subscription,'detention'::text)
$$;
create function public.rr_detention_push_unsubscribe(p_operator uuid,p_endpoint text)
returns void language sql security definer set search_path='' as $$
  select rr_lease_private.disable_driver_push(p_operator,p_endpoint,'detention'::text)
$$;
create or replace function public.rr_driver_push_preferences(p_operator uuid,p_endpoint text)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce((select jsonb_build_object('loads',d.loads_enabled,'notices',d.notices_enabled,'detention',d.detention_enabled)
    from rr_lease_private.load_push_devices d join public.rr_lease_operators o on o.id=d.operator_id
    where o.id=p_operator and d.driver_id=auth.uid() and d.endpoint=p_endpoint
      and ((o.workspace_kind='leased' and o.driver_user_id=d.driver_id)
        or (o.workspace_kind='carrier' and o.carrier_user_id=d.driver_id))),
    '{"loads":false,"notices":false,"detention":false}'::jsonb)
$$;

-- Resolve the driver's active stop again on every wake and claim. The generic
-- assignment and bulletin claimers cannot see a detention-only job.
create view rr_lease_private.due_detention_phones as
  select s.arrival_id,s.load_id,s.operator_id,s.stop_key,s.notify_at,d.id as device_id
  from rr_lease_private.due_detention_stops() s join rr_lease_private.load_push_devices d
    on d.operator_id=s.operator_id and d.driver_id=s.user_id and d.detention_enabled;

create function public.rr_detention_push_claim()
returns table(job bigint,token uuid,load_id uuid,operator_id uuid,arrival_id uuid,stop_key text,notify_at timestamptz,endpoint text,p256dh text,auth_key text)
language sql security definer set search_path='' as $$
  with due as materialized (
    select q.id,s.load_id,s.operator_id,s.arrival_id,s.stop_key,s.notify_at
    from rr_lease_private.load_push_queue q join rr_lease_private.due_detention_phones s
      on s.arrival_id=q.detention_arrival_id and s.device_id=q.device_id
    where q.done_at is null and q.due_at<=now() and q.attempts<8
    order by q.due_at,q.id for update of q skip locked limit 20
  ), claimed as (
    update rr_lease_private.load_push_queue q set lease=gen_random_uuid(),due_at=now()+interval '2 minutes',attempts=attempts+1
    from due where q.id=due.id returning q.id,q.lease,q.device_id,due.load_id,due.operator_id,due.arrival_id,due.stop_key,due.notify_at
  )
  select c.id,c.lease,c.load_id,c.operator_id,c.arrival_id,c.stop_key,c.notify_at,d.endpoint,d.p256dh,d.auth_key
    from claimed c join rr_lease_private.load_push_devices d on d.id=c.device_id
$$;

create or replace function rr_lease_private.wake_load_push(p_force boolean default false)
returns bigint language plpgsql security definer set search_path='' as $$
declare secret text; request_id bigint;
begin
  insert into rr_lease_private.load_push_queue(device_id,detention_arrival_id)
    select s.device_id,s.arrival_id from rr_lease_private.due_detention_phones s
    on conflict(device_id,detention_arrival_id) do nothing;
  if not p_force and not exists(select from rr_lease_private.eligible_driver_push)
    and not exists(select from rr_lease_private.load_push_queue q join rr_lease_private.due_detention_phones s
      on s.arrival_id=q.detention_arrival_id and s.device_id=q.device_id
      where q.done_at is null and q.due_at<=now() and q.attempts<8) then return null; end if;
  select decrypted_secret into strict secret from vault.decrypted_secrets where name='rr_load_push_wake';
  select net.http_post(url:='https://ghwkcgczuwctzxsxmqzx.supabase.co/functions/v1/rr-load-alerts',
    headers:=jsonb_build_object('Content-Type','application/json','x-rr-worker-token',secret),
    body:=jsonb_build_object('verify',p_force,'includeDetention',true),timeout_milliseconds:=40000) into request_id;
  return request_id;
end $$;

revoke all on rr_lease_private.due_detention_phones from public,anon,authenticated,service_role;
revoke all on function rr_lease_private.enable_driver_push(uuid,jsonb,text),rr_lease_private.disable_driver_push(uuid,text,text),
  public.rr_detention_push_subscribe(uuid,jsonb),public.rr_detention_push_unsubscribe(uuid,text),public.rr_detention_push_claim()
  from public,anon,authenticated,service_role;
grant execute on function public.rr_detention_push_subscribe(uuid,jsonb),public.rr_detention_push_unsubscribe(uuid,text) to authenticated;
grant execute on function public.rr_detention_push_claim() to service_role;
notify pgrst,'reload schema';
commit;
