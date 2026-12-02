begin;
set local lock_timeout = '4s';

-- Keep driver-confirmed waiting details separate from the original, immutable arrival receipt.
create table rr_lease_private.detention_stop_updates (
  arrival_id uuid primary key references rr_lease_private.driver_stop_arrivals(id) on delete cascade,
  check_in_at timestamptz,
  contacted_at timestamptz,
  check (check_in_at is not null or contacted_at is not null)
);
alter table rr_lease_private.detention_stop_updates enable row level security;
revoke all on rr_lease_private.detention_stop_updates from public,anon,authenticated,service_role;

-- Read a reviewed contact deadline, never a free-time allowance or a claim-filing deadline.
-- Complex terms (appointment-based, advance notice before paid time, etc.) can be entered
-- explicitly at rate confirmation review. Ambiguous prose yields no contractual time.
create function rr_lease_private.detention_notice_minutes(rules jsonb, steps jsonb, stop jsonb)
returns int language plpgsql immutable set search_path='' as $$
declare
  specified text:=rules->'detentionNoticeMinutes'->>(stop->>'kind');
  source text; line text; entry jsonb; reviewed int; minutes int; result int; duration text[];
begin
  for entry in select value from jsonb_array_elements(steps)
    where value->>'appliesTo'=stop->>'kind'
      and lower(value->>'title')=(stop->>'kind')||' detention notice'
      and (value->>'stopKey' is null or value->>'stopKey'=stop->>'key') loop
    if (entry->>'detentionNoticeMinutes') ~ '^[0-9]{1,4}$' and jsonb_typeof(entry->'detentionNoticeMinutes')='number' then
      minutes:=(entry->>'detentionNoticeMinutes')::int;
      if minutes between 0 and 1440 then
        if reviewed is not null and reviewed<>minutes then return null; end if;
        reviewed:=minutes;
      end if;
    end if;
  end loop;
  if reviewed is not null then return reviewed; end if;
  if specified ~ '^[0-9]{1,4}$' then
    if specified::int between 0 and 1440 then return specified::int; end if;
  end if;
  foreach source in array array[stop->>'note',rules->>'detention'] loop
    result:=null;
    for line in select lower(trim(value)) from regexp_split_to_table(left(source,12000),E'[;\\n]+|[.!?]\\s+') as t(value) loop
      if line !~ '\m(notify|notified|notification|call|email|contact)\M'
        or (source is not distinct from stop->>'note' and line !~ '\m(detention|delay(ed|s)?|wait(ing)?|arrival|check[ -]?in)\M')
        or line !~ '\m(broker|dispatch|us|company|brokerage)\M'
        or line ~ '\m(appointment|before|prior|paid|payable|pays?|fee|invoice|claim|departure|release|receipt|out[ -]time|check[ -]?out|detention begins|submission|submit|do not|must not|never|unless|excluding)\M'
        or (stop->>'kind'='pickup' and line ~ '\m(delivery|receiver|unloading|dropoff)\M' and line !~ '\m(pickup|shipper|loading)\M')
        or (stop->>'kind'='delivery' and line ~ '\m(pickup|shipper|loading)\M' and line !~ '\m(delivery|receiver|unloading|dropoff)\M')
        then continue; end if;
      if regexp_count(line,'[0-9]+(\.[0-9]+)?\s*(min(ute)?s?|h(ou)?rs?|hours?)\M')<>1 then continue; end if;
      duration:=regexp_match(line,'\m(?:after|past|longer than|more than|exceeds?|exceeding|delays? of|delayed(?: for)?|waiting(?: for)?|at)\s+([0-9]{1,4}(?:\.[0-9]{1,2})?)\s*(min(ute)?s?|h(ou)?rs?|hours?)\M');
      if duration is null then continue; end if;
      minutes:=(duration[1]::numeric * case when left(duration[2],1)='h' then 60 else 1 end)::int;
      if minutes not between 1 and 1440 then continue; end if;
      if result is not null and result<>minutes then return null; end if;
      result:=minutes;
    end loop;
    if result is not null then return result; end if;
  end loop;
  return null;
end $$;

-- Resolve only currently assigned, open freight stops. Match by the exact route key
-- or the same unambiguous one-stop legacy correction used by the arrival projection.
create function rr_lease_private.detention_stops(p_load_id uuid,p_user_id uuid)
returns table(arrival_id uuid,load_id uuid,operator_id uuid,user_id uuid,stop_key text,
  original_at timestamptz,check_in_at timestamptz,notice_minutes int,broker_rule boolean,
  notify_at timestamptz,contacted_at timestamptz,check_in_corrected boolean)
language sql stable set search_path='' as $$
  select a.id,l.id,o.id,a.actor,s.stop->>'key',least(a.arrived_at,a.reported_at),t.check_in,
    coalesce(t.minutes,90),t.minutes is not null,t.check_in+make_interval(mins=>coalesce(t.minutes,90)),
    u.contacted_at,u.check_in_at is not null
  from public.rr_lease_loads l
  join public.rr_lease_operators o on o.id=l.operator_id
  join rr_lease_private.driver_stop_arrivals a on a.load_id=l.id and a.carrier_user_id=o.carrier_user_id
    and a.actor=case o.workspace_kind when 'leased' then o.driver_user_id when 'carrier' then o.carrier_user_id end
    and (o.arrival_driver_changed_at is null or a.arrived_at>=o.arrival_driver_changed_at)
  left join rr_lease_private.detention_stop_updates u on u.arrival_id=a.id
  cross join lateral (select stop,count(*) over(partition by stop->>'kind') as kind_count
    from rr_lease_private.route_stops(l) stop) s
  cross join lateral (select coalesce(u.check_in_at,least(a.arrived_at,a.reported_at)) as check_in,
    rr_lease_private.detention_notice_minutes(l.broker_rules,l.steps,s.stop) as minutes) t
  where (p_load_id is null or l.id=p_load_id) and (p_user_id is null or a.actor=p_user_id)
    and l.load_type='FREIGHT' and l.status in ('assigned','picked_up') and s.stop->>'kind'=a.kind
    and (s.stop->>'key'=a.stop_key or (a.sole_legacy and s.kind_count=1
      and not exists(select from rr_lease_private.driver_stop_arrivals other where other.load_id=l.id and other.kind=a.kind and other.id<>a.id)
      and not exists(select from jsonb_array_elements(l.steps) step where nullif(step->>'id','') is not null
        and md5(a.kind||':'||lower(step->>'id'))=split_part(s.stop->>'key','-',1))))
    and not (l.status='picked_up' and a.kind='pickup' and s.kind_count=1)
    and not exists(select from rr_lease_private.ratecon_test_loads test where test.load_id=l.id)
    and not exists(select from rr_lease_private.driver_stop_completions c where c.load_id=l.id and c.stop_key in (s.stop->>'key',a.stop_key))
    and not exists(select from rr_lease_private.driver_stop_pods p where p.load_id=l.id and p.stop_key in (s.stop->>'key',a.stop_key))
    and not exists(select from rr_lease_private.driver_stop_arrivals later where later.load_id=l.id and later.actor=a.actor
      and least(later.arrived_at,later.reported_at)>least(a.arrived_at,a.reported_at))
$$;

create function public.rr_driver_detention_stops(p_load_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('stopKey',s.stop_key,'checkInAt',s.check_in_at,
    'noticeMinutes',s.notice_minutes,'noticeSource',case when s.broker_rule then 'broker' else 'company' end,
    'notifyAt',s.notify_at,'remindAt',greatest(s.check_in_at,s.notify_at-interval '15 minutes'),
    'contactedAt',s.contacted_at,'checkInCorrected',s.check_in_corrected) order by s.stop_key),'[]'::jsonb)
  from rr_lease_private.detention_stops(p_load_id,auth.uid()) s
  where p_load_id is not null and auth.uid() is not null
$$;

create function public.rr_update_driver_detention(p_load_id uuid,p_stop_key text,p_check_in_at timestamptz default null,p_contacted boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s record; actor_id uuid:=auth.uid();
begin
  if actor_id is null or p_load_id is null then raise exception 'Assigned stop unavailable' using errcode='42501'; end if;
  if (p_check_in_at is not null) = coalesce(p_contacted,false) then
    raise exception 'Choose a check-in correction or confirm broker contact' using errcode='22023'; end if;
  perform 1 from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and actor_id=case o.workspace_kind when 'leased' then o.driver_user_id when 'carrier' then o.carrier_user_id end
    for no key update of l for share of o;
  if not found then raise exception 'Assigned stop unavailable' using errcode='42501'; end if;
  select * into s from rr_lease_private.detention_stops(p_load_id,actor_id) d where d.stop_key=p_stop_key;
  if not found then raise exception 'This stop is no longer active. Refresh the load.' using errcode='22023'; end if;
  if p_check_in_at is not null and (not isfinite(p_check_in_at) or p_check_in_at>s.original_at or p_check_in_at>clock_timestamp()) then
    raise exception 'Use an actual check-in time at or before the recorded arrival.' using errcode='22023'; end if;
  insert into rr_lease_private.detention_stop_updates as u(arrival_id,check_in_at,contacted_at)
    values(s.arrival_id,p_check_in_at,case when p_contacted then clock_timestamp() end)
    on conflict(arrival_id) do update set check_in_at=coalesce(excluded.check_in_at,u.check_in_at),
      contacted_at=coalesce(u.contacted_at,excluded.contacted_at);
  return (select item from jsonb_array_elements(public.rr_driver_detention_stops(p_load_id)) item where item->>'stopKey'=p_stop_key);
end $$;

create function rr_lease_private.due_detention_stops()
returns table(arrival_id uuid,load_id uuid,operator_id uuid,user_id uuid,stop_key text,notify_at timestamptz)
language sql stable set search_path='' as $$
  select d.arrival_id,d.load_id,d.operator_id,d.user_id,d.stop_key,d.notify_at
  from rr_lease_private.detention_stops(null,null) d
  where d.contacted_at is null and d.original_at>=now()-interval '48 hours'
    and d.notify_at between now()-interval '24 hours' and now()+interval '15 minutes'
$$;

revoke all on function rr_lease_private.detention_notice_minutes(jsonb,jsonb,jsonb),rr_lease_private.detention_stops(uuid,uuid),
  rr_lease_private.due_detention_stops(),public.rr_driver_detention_stops(uuid),public.rr_update_driver_detention(uuid,text,timestamptz,boolean)
  from public,anon,authenticated,service_role;
grant execute on function public.rr_driver_detention_stops(uuid),public.rr_update_driver_detention(uuid,text,timestamptz,boolean) to authenticated;
notify pgrst,'reload schema';
commit;
