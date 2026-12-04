begin;
set local lock_timeout='4s';

-- Separate physical work, broker clearance and stop completion. Historical
-- PODs and legacy completion receipts never manufacture these timestamps.
create table rr_lease_private.terminal_stop_progress (
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  stop_key text not null,
  checked_in_at timestamptz,
  handled_at timestamptz,
  broker_ok_at timestamptz,
  manually_sent_document_id uuid,
  manually_sent_at timestamptz,
  manually_sent_recipient text,
  primary key(load_id,stop_key)
);
alter table rr_lease_private.terminal_stop_progress enable row level security;
revoke all on rr_lease_private.terminal_stop_progress from public,anon,authenticated,service_role;

create function rr_lease_private.start_terminal_stop() returns trigger language plpgsql set search_path='' as $$
begin
  insert into rr_lease_private.terminal_stop_progress(load_id,stop_key) values(new.load_id,new.stop_key)
    on conflict do nothing;
  return new;
end $$;
revoke all on function rr_lease_private.start_terminal_stop() from public,anon,authenticated,service_role;
create trigger begin_terminal_steps after insert on rr_lease_private.driver_stop_arrivals
  for each row when (new.broker_status is not null) execute function rr_lease_private.start_terminal_stop();

-- Use explicit stop-scoped dispatch fields when present. Recognize common
-- clearance/attachment instructions on reviewed rate confirmations. A rule
-- for delivery 2 must never hold a driver at delivery 1.
create function rr_lease_private.terminal_stop_rules(l public.rr_lease_loads,s jsonb)
returns jsonb language sql stable set search_path='' as $$
  with candidates as (
    select s->>'note' as body
    union all
    select l.broker_rules->>'podDeadline' where s->>'kind'='delivery'
    union all
    select concat_ws(' ',step->>'title',step->>'detail') from jsonb_array_elements(l.steps) step
    where lower(coalesce(step->>'kind',step->>'type',split_part(split_part(step->>'title','·',1),'|',1),'')) !~ '^[[:space:]]*(final )?(pick[ -]?up|delivery|drop([ -]?off)?)[[:space:]]*(#?[[:space:]]*[0-9]+)?[[:space:]]*$'
      and coalesce(step->>'stopKey',step->>'stop_key',s->>'key')=s->>'key'
      and coalesce(step->>'appliesTo',s->>'kind')=s->>'kind'
      and not (s->>'kind'='pickup' and lower(coalesce(step->>'title','')) ~ '^(at )?(delivery|drop)\M'
            or s->>'kind'='delivery' and lower(coalesce(step->>'title','')) ~ '^(at )?pick[ -]?up\M')
      and coalesce(substring(lower(step->>'title') from '^(?:at )?(?:pick[ -]?up|delivery|drop)[[:space:]]*#?[[:space:]]*([0-9]+)\M'),s->>'number')=s->>'number'
  ), clauses as (
    select lower(btrim(piece)) as rule from candidates, lateral regexp_split_to_table(body,E'[.;\n]+') piece
  ), scoped as (
    select rule from clauses where not (s->>'kind'='pickup' and rule ~ '\m(at|after|before|from) (the )?(delivery|receiver|drop)\M'
      or s->>'kind'='delivery' and rule ~ '\m(at|after|before|from) (the )?(pickup|shipper)\M')
  )
  select jsonb_build_object(
    'sendDocument',coalesce(bool_or(rule ~ '\m(send|email|e-mail|forward|submit|provide|share)\M' and
      rule ~ case when s->>'kind'='pickup' then '\m(bol[s]?|bill[s]? of lading)\M' else '\m(pod[s]?|proof of delivery)\M' end
      and rule !~ '\m(do not|never|no need to|optional|not required)\M'),false),
    'awaitBrokerOk',coalesce(bool_or(rule ~ '\m(broker|dispatch|booking agent)\M'
      and rule ~ '\m(ok(ay)?|approv(al|ed|e)|clearance|releas(e|ed)|confirmation|permission|go[ -]ahead)\M'
      and rule ~ '\m(await|wait|until|before (leaving|departing|departure)|prior to (leaving|departure)|must (get|obtain|receive))\M'
      and rule !~ '\m(no need to|not required|do not wait|optional)\M'),false)
  ) from scoped
$$;
revoke all on function rr_lease_private.terminal_stop_rules(public.rr_lease_loads,jsonb) from public,anon,authenticated,service_role;

create or replace function public.rr_lease_driver_route(p_load_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select rr_lease_private.add_arrival_state(p_load_id,
    coalesce(jsonb_agg(s.stop||jsonb_build_object('doneAt',c.done_at,'pods',coalesce(p.docs,'[]'::jsonb),
      'terminalWorkflow',g.load_id is not null,'terminalRules',rr_lease_private.terminal_stop_rules(l,s.stop),
      'terminalProgress',case when g.load_id is not null then jsonb_build_object('checkedInAt',g.checked_in_at,
        'handledAt',g.handled_at,'brokerOkAt',g.broker_ok_at,
        'manuallySentDocumentId',case when g.manually_sent_recipient is not distinct from rr_lease_private.pickup_bol_recipient(l) then g.manually_sent_document_id end,
        'manuallySentAt',g.manually_sent_at) end,
      'bolFiles',coalesce(b.docs,'[]'::jsonb)) order by s.ord),'[]'::jsonb))
  from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
  cross join lateral (select item as stop,ord,count(*) filter(where item->>'kind'='pickup') over() as pickup_count
    from rr_lease_private.route_stops(l) with ordinality raw(item,ord)) s
  left join rr_lease_private.driver_stop_completions c on c.load_id=l.id and c.stop_key=s.stop->>'key'
  left join rr_lease_private.terminal_stop_progress g on g.load_id=l.id and g.stop_key=s.stop->>'key'
  left join lateral (
    select jsonb_agg(jsonb_build_object('id',x.document_id,'name',coalesce(d.file_name,a.file_name),
      'attachedAt',x.attached_at,'original',coalesce(d.is_ready and d.operator_visible,false),
      'rejected',e.rejected_at is not null) order by x.attached_at,x.document_id) docs
    from rr_lease_private.driver_stop_pods x left join public.rr_lease_documents d on d.id=x.document_id and d.load_id=x.load_id
    left join public.rr_lease_mail_events e on e.document_id=d.id
    left join rr_lease_private.pod_addenda a on a.document_id=x.document_id and a.load_id=x.load_id
    where x.load_id=l.id and x.stop_key=s.stop->>'key'
  ) p on true
  left join lateral (
    select jsonb_agg(jsonb_build_object('id',d.id,'name',d.file_name,'attachedAt',d.created_at,'original',true)
      order by d.created_at,d.id) docs
    from public.rr_lease_documents d
    where s.stop->>'kind'='pickup' and d.load_id=l.id and d.kind='bol' and d.is_ready
      and (d.operator_visible or (o.workspace_kind='carrier' and o.carrier_user_id=auth.uid()))
      and (exists(select from rr_lease_private.pickup_bol_filings f where f.document_id=d.id and f.stop_key=s.stop->>'key')
        or (s.pickup_count=1 and not exists(select from rr_lease_private.pickup_bol_filings f where f.document_id=d.id)))
  ) b on true
  where l.id=p_load_id and (o.carrier_user_id=auth.uid() or (l.status<>'staging' and o.workspace_kind='leased' and o.driver_user_id=auth.uid()))
$$;

-- Keep a driver's unfinished terminal visit visible when accounting has already
-- marked the freight delivered; do not read every historical route on startup.
create function public.rr_driver_open_terminal_loads(p_operator_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(l.id order by l.id),'[]'::jsonb)
  from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
  where l.operator_id=p_operator_id and l.load_type='FREIGHT' and l.status in ('assigned','picked_up','delivered')
    and (o.carrier_user_id=auth.uid() or (o.workspace_kind='leased' and o.driver_user_id=auth.uid()))
    and exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=l.id
      and not exists(select from rr_lease_private.driver_stop_completions c where c.load_id=l.id and c.stop_key=g.stop_key)
      and exists(select from rr_lease_private.route_stops(l) s where s->>'key'=g.stop_key))
$$;
revoke all on function public.rr_driver_open_terminal_loads(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_driver_open_terminal_loads(uuid) to authenticated;

create function public.rr_driver_terminal_step(p_load_id uuid,p_stop_key text,p_action text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  l public.rr_lease_loads; s jsonb; route jsonb; g rr_lease_private.terminal_stop_progress;
  arrived uuid; actor uuid:=auth.uid(); action_time timestamptz; valid_docs jsonb; review_sent boolean; recipient text;
begin
  select t.* into l from public.rr_lease_loads t join public.rr_lease_operators o on o.id=t.operator_id
    where t.id=p_load_id and t.load_type='FREIGHT' and t.status in ('assigned','picked_up','delivered')
    and (o.carrier_user_id=actor or (o.workspace_kind='leased' and o.driver_user_id=actor))
    for no key update of t for share of o;
  if not found then raise exception 'Assigned load unavailable' using errcode='42501'; end if;
  route:=public.rr_lease_driver_route(l.id);
  select x into s from jsonb_array_elements(route) x where x->>'key'=p_stop_key;
  if s is null or s->>'arrivedAt' is null or (s->>'arrivalNeedsReview')::boolean then
    raise exception 'Confirm arrival at this stop first.' using errcode='22023';
  end if;
  if p_action is null or (p_action not in ('check_in','handled','broker_ok','complete') and p_action !~ '^sent:[a-f0-9-]{36}$') then
    raise exception 'Unknown stop action.' using errcode='22023';
  end if;
  if s->>'doneAt' is not null then
    if p_action='complete' then return s; end if;
    raise exception 'This stop is already complete.' using errcode='22023';
  end if;
  insert into rr_lease_private.terminal_stop_progress(load_id,stop_key) values(l.id,p_stop_key) on conflict do nothing;
  select * into strict g from rr_lease_private.terminal_stop_progress where load_id=l.id and stop_key=p_stop_key for update;
  action_time:=clock_timestamp();
  if p_action='check_in' and g.checked_in_at is null then
    update rr_lease_private.terminal_stop_progress set checked_in_at=action_time where load_id=l.id and stop_key=p_stop_key;
    select d.arrival_id into arrived from rr_lease_private.detention_stops(l.id,actor) d where d.stop_key=p_stop_key;
    if arrived is not null then
      insert into rr_lease_private.detention_stop_updates(arrival_id,check_in_at) values(arrived,action_time)
        on conflict(arrival_id) do update set check_in_at=excluded.check_in_at
        where rr_lease_private.detention_stop_updates.check_in_at is null and rr_lease_private.detention_stop_updates.contacted_at is null;
    end if;
  elsif p_action='handled' and g.handled_at is null then
    if g.checked_in_at is null then raise exception 'Confirm check-in first.' using errcode='22023'; end if;
    update rr_lease_private.terminal_stop_progress set handled_at=action_time where load_id=l.id and stop_key=p_stop_key;
  elsif p_action in ('broker_ok','complete') or p_action like 'sent:%' then
    if g.handled_at is null then raise exception 'Confirm loading or unloading first.' using errcode='22023'; end if;
    valid_docs:=case when s->>'kind'='pickup' then s->'bolFiles' else
      (select coalesce(jsonb_agg(doc),'[]'::jsonb) from jsonb_array_elements(s->'pods') doc where coalesce((doc->>'rejected')::boolean,false)=false) end;
    recipient:=rr_lease_private.pickup_bol_recipient(l);
    if jsonb_array_length(valid_docs)=0 and (s->'terminalRules'->>'sendDocument'='true' or (s->>'kind'='delivery' and l.billing_channel='FIRSTLINE_FACTORED')) then
      raise exception 'File the required document for this stop first.' using errcode='22023';
    end if;
    if p_action like 'sent:%' then
      if not exists(select from jsonb_array_elements(valid_docs) d where d->>'id'=substring(p_action from 6)) then
        raise exception 'Refresh and confirm the document for this stop.' using errcode='22023';
      end if;
      update rr_lease_private.terminal_stop_progress set manually_sent_document_id=substring(p_action from 6)::uuid,
        manually_sent_at=action_time,manually_sent_recipient=recipient where load_id=l.id and stop_key=p_stop_key
        and (manually_sent_document_id is distinct from substring(p_action from 6)::uuid or manually_sent_recipient is distinct from recipient);
    else
      if s->'terminalRules'->>'sendDocument'='true' then
        select exists(select from jsonb_array_elements(valid_docs) d where
          (d->>'id'=g.manually_sent_document_id::text and g.manually_sent_recipient is not distinct from recipient)
          or exists(select from jsonb_array_elements(public.rr_driver_stop_mail_receipts(l.id)) r
            where r->>'stopKey'=p_stop_key and r->>'status'='accepted' and r->>'documentId'=d->>'id')) into review_sent;
        if not review_sent then raise exception 'Send the document to the broker first.' using errcode='22023'; end if;
      end if;
      if p_action='broker_ok' then
        if not (s->'terminalRules'->>'awaitBrokerOk')::boolean then raise exception 'Broker clearance is not required at this stop.' using errcode='22023'; end if;
        update rr_lease_private.terminal_stop_progress set broker_ok_at=coalesce(broker_ok_at,action_time) where load_id=l.id and stop_key=p_stop_key;
      else
        if s->'terminalRules'->>'awaitBrokerOk'='true' and g.broker_ok_at is null then
          raise exception 'Confirm the broker has cleared you to leave.' using errcode='22023';
        end if;
        insert into rr_lease_private.driver_stop_completions(load_id,stop_key,actor) values(l.id,p_stop_key,actor)
          on conflict(load_id,stop_key) do nothing;
      end if;
    end if;
  end if;
  return (select x from jsonb_array_elements(public.rr_lease_driver_route(l.id)) x where x->>'key'=p_stop_key);
end $$;
revoke all on function public.rr_driver_terminal_step(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_driver_terminal_step(uuid,text,text) to authenticated;
create or replace function public.rr_lease_driver_stop_done(p_load_id uuid, p_stop_key text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid := auth.uid();
  assigned public.rr_lease_loads;
begin
  select l.* into assigned
    from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id = l.operator_id
   where l.id = p_load_id and l.load_type = 'FREIGHT'
     and l.status in ('assigned', 'picked_up', 'delivered')
     and (o.carrier_user_id = actor_id
       or (o.workspace_kind = 'leased' and o.driver_user_id = actor_id))
   for no key update of l for share of o;

  if not found then
    raise exception 'Assigned load unavailable' using errcode = '42501';
  end if;
  if not exists (select from rr_lease_private.route_stops(assigned) s where s->>'key' = p_stop_key) then
    raise exception 'Route changed. Refresh the load.' using errcode = '22023';
  end if;

  -- A phone running an older release can retry a receipt, but it cannot
  -- finish a guided stop while paperwork or broker clearance is pending.
  if exists(select from rr_lease_private.terminal_stop_progress where load_id=assigned.id and stop_key=p_stop_key) then
    return (public.rr_driver_terminal_step(assigned.id,p_stop_key,'complete')->>'doneAt') is not null;
  end if;
  insert into rr_lease_private.driver_stop_completions(load_id, stop_key, actor)
    values (assigned.id, p_stop_key, actor_id)
    on conflict (load_id, stop_key) do nothing;
  return true;
end $$;

create or replace function rr_lease_private.detention_stops(p_load_id uuid,p_user_id uuid)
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
    and not exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=l.id and g.stop_key=s.stop->>'key' and g.handled_at is not null)
    and not exists(select from rr_lease_private.driver_stop_completions c where c.load_id=l.id and c.stop_key in (s.stop->>'key',a.stop_key))
    and not exists(select from rr_lease_private.driver_stop_pods p where p.load_id=l.id and p.stop_key in (s.stop->>'key',a.stop_key))
    and not exists(select from rr_lease_private.driver_stop_arrivals later where later.load_id=l.id and later.actor=a.actor
      and least(later.arrived_at,later.reported_at)>least(a.arrived_at,a.reported_at))
$$;

create or replace function public.rr_update_driver_detention(p_load_id uuid,p_stop_key text,p_check_in_at timestamptz default null,p_contacted boolean default false)
returns jsonb language plpgsql security definer set search_path='' as $$
declare s record; actor_id uuid:=auth.uid(); upper_bound timestamptz;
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
  select checked_in_at into upper_bound from rr_lease_private.terminal_stop_progress where load_id=p_load_id and stop_key=p_stop_key;
  if p_check_in_at is not null and (not isfinite(p_check_in_at) or p_check_in_at>coalesce(upper_bound,s.original_at) or p_check_in_at>clock_timestamp()) then
    raise exception 'Use an actual check-in time at or before the recorded check-in.' using errcode='22023'; end if;
  insert into rr_lease_private.detention_stop_updates as u(arrival_id,check_in_at,contacted_at)
    values(s.arrival_id,p_check_in_at,case when p_contacted then clock_timestamp() end)
    on conflict(arrival_id) do update set check_in_at=coalesce(excluded.check_in_at,u.check_in_at),
      contacted_at=coalesce(u.contacted_at,excluded.contacted_at);
  return (select item from jsonb_array_elements(public.rr_driver_detention_stops(p_load_id)) item where item->>'stopKey'=p_stop_key);
end $$;

notify pgrst,'reload schema';
commit;
