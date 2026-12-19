-- Driver reminder and scheduled push use the same clock. Reviewed stop
-- settings retain priority over inferred rate confirmation wording.
CREATE OR REPLACE FUNCTION rr_lease_private.detention_notice_minutes(rules jsonb, steps jsonb, stop jsonb)
 RETURNS integer
 LANGUAGE plpgsql
 IMMUTABLE
 SET search_path TO ''
AS $function$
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
  -- Require a single, explicit free period paired with a single notice
  -- lead. Do not infer a clock from the hourly rate or the claim deadline.
  source:=lower(left(rules->>'detention',12000));
  if source is not null and source !~ '\m(unless|except|pickup|delivery|receiver|shipper|loading|unloading|appointment|fcfs|do not|must not|never|no detention)\M'
    and regexp_count(source,'\m(notify|call|email|contact|notification)\M')=1
    and regexp_count(source,'\m(free|before|prior)\M')=2
    and coalesce(stop->>'note','') !~* '\m(detention|waiting time|detention notice)\M' then
    duration:=regexp_match(source,
      '(?:^|[.;]\s*)(?:first\s+)?([0-9]{1,3}(?:\.[0-9]{1,2})?)\s*(hours?|hrs?|minutes?|mins?)\s+free[.;,]\s*(?:notify|call|contact|email)\s+[a-z0-9&. -]{1,50}?\s+(?:at least\s+)?([0-9]{1,3}(?:\.[0-9]{1,2})?)\s*(hours?|hrs?|minutes?|mins?)\s+(?:before|prior to)\s+(?:detention|charges?)\s+(?:begin|start|accrue)s?\s*([.;,]|$)');
    if duration is not null then
      minutes:=floor(duration[1]::numeric * case when left(duration[2],1)='h' then 60 else 1 end
                 - duration[3]::numeric * case when left(duration[4],1)='h' then 60 else 1 end)::int;
      if minutes between 0 and 1440 then return minutes; end if;
    end if;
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
end $function$
;

CREATE OR REPLACE FUNCTION rr_lease_private.detention_stops(p_load_id uuid, p_user_id uuid)
 RETURNS TABLE(arrival_id uuid, load_id uuid, operator_id uuid, user_id uuid, stop_key text, original_at timestamp with time zone, check_in_at timestamp with time zone, notice_minutes integer, broker_rule boolean, notify_at timestamp with time zone, contacted_at timestamp with time zone, check_in_corrected boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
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
  left join rr_lease_private.terminal_stop_progress progress on progress.load_id=l.id and progress.stop_key=s.stop->>'key'
  cross join lateral (select coalesce(u.check_in_at,progress.checked_in_at,least(a.arrived_at,a.reported_at)) as check_in,
    rr_lease_private.detention_notice_minutes(l.broker_rules,l.steps,s.stop) as minutes) t
  where (p_load_id is null or l.id=p_load_id) and (p_user_id is null or a.actor=p_user_id)
    and l.load_type='FREIGHT' and l.status in ('assigned','picked_up') and s.stop->>'kind'=a.kind
    and (s.stop->>'key'=a.stop_key or (a.sole_legacy and s.kind_count=1
      and not exists(select from rr_lease_private.driver_stop_arrivals other where other.load_id=l.id and other.kind=a.kind and other.id<>a.id)
      and not exists(select from jsonb_array_elements(l.steps) step where nullif(step->>'id','') is not null
        and md5(a.kind||':'||lower(step->>'id'))=split_part(s.stop->>'key','-',1))))
    -- No payment notice for an explicit exclusion. Keep arrival records intact.
    and (t.minutes is not null or not (
      trim(coalesce(l.broker_rules->>'detention','')) ~* '^(customer |broker |shipper )?(does not pay detention|no detention( paid| pay| allowed)?|detention (is )?not paid)[.!]?$'
      or (coalesce(s.stop->>'schedule','') ~* '\mFCFS\M'
        and coalesce(s.stop->>'schedule','') !~* '\m(appointment|appt|except|unless|not)\M'
        and coalesce(l.broker_rules->>'detention','') ~* '\m(no detention (on |for )?FCFS|FCFS[ :,-]+no detention)\M')
    ))
    and not (l.status='picked_up' and a.kind='pickup' and s.kind_count=1)
    and not exists(select from rr_lease_private.ratecon_test_loads test where test.load_id=l.id)
    and not exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=l.id and g.stop_key=s.stop->>'key' and g.handled_at is not null)
    and not exists(select from rr_lease_private.driver_stop_completions c where c.load_id=l.id and c.stop_key in (s.stop->>'key',a.stop_key))
    and not exists(select from rr_lease_private.driver_stop_pods p where p.load_id=l.id and p.stop_key in (s.stop->>'key',a.stop_key))
    and not exists(select from rr_lease_private.driver_stop_arrivals later where later.load_id=l.id and later.actor=a.actor
      and least(later.arrived_at,later.reported_at)>least(a.arrived_at,a.reported_at))
$function$
;

CREATE OR REPLACE FUNCTION public.rr_driver_detention_stops(p_load_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object('stopKey',s.stop_key,'arrivedAt',s.original_at,'checkInAt',s.check_in_at,
    'noticeMinutes',s.notice_minutes,'noticeSource',case when s.broker_rule then 'broker' else 'company' end,
    'notifyAt',s.notify_at,'remindAt',greatest(s.check_in_at,s.notify_at-interval '15 minutes'),
    'contactedAt',s.contacted_at,'checkInCorrected',s.check_in_corrected) order by s.stop_key),'[]'::jsonb)
  from rr_lease_private.detention_stops(p_load_id,auth.uid()) s
  where p_load_id is not null and auth.uid() is not null
$function$
;
