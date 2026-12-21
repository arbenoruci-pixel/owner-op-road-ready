-- Limit this change to the read-only office projection. Never edit a charge,
-- an email, a stop, or a broker's original evidence when an alarm expires.
do $update$
declare
  target regprocedure := 'rr_ai_private.myload_dispatch(public.rr_lease_loads)'::regprocedure;
  body text;
  previous text := $previous$    select bool_or(item->>'quote' ~* '\mdetention\M') as detention, bool_or(item->>'quote' ~* '\mlayover\M') as layover
    from rr_dispatch_private.broker_operational_review a
    join rr_dispatch_private.broker_watch_messages w on w.owner_id=a.owner_id and w.load_id=a.load_id
      and w.message_id=a.message_id and w.sender_matched and w.sender=a.sender and w.received_at=a.received_at
    cross join lateral jsonb_array_elements(a.items) item
    where a.owner_id=c.owner_id and a.load_id=($1).id and a.analyzed_at is not null
      and not c.paid and a.received_at between greatest(c.current_since,now()-interval '7 days') and now()
      and not rr_dispatch_private.broker_quote_is_noise(item->>'quote')
      and item->>'quote' ~* '\m(layover|detention)\M'
      and item->>'quote' ~* '\m(denied|approved|declined|rejected|requested|request|confirmed|revised|send|agreed|refused)\M'
      and not exists(select from jsonb_array_elements(coalesce(($1).steps,'[]')) s where (s->'brokerRequirementReview'->'messageIds') ? a.message_id)$previous$;
  replacement text := $replacement$    with excerpts as (
      select a.received_at, btrim(item->>'quote') as q,
        (item->>'origin'='local' and item->>'category'='detention') is true as direct,
        (c.billed and not c.driving and ($1).status in ('delivered','closed')) as finished
      from rr_dispatch_private.broker_operational_review a
      join rr_dispatch_private.broker_watch_messages w on w.owner_id=a.owner_id and w.load_id=a.load_id
        and w.message_id=a.message_id and w.sender_matched and w.sender=a.sender and w.received_at=a.received_at
      cross join lateral jsonb_array_elements(a.items) item
      where a.owner_id=c.owner_id and a.load_id=($1).id and a.analyzed_at is not null
        and not c.paid and a.received_at between greatest(c.current_since,now()-interval '7 days') and now()
        and not rr_dispatch_private.broker_quote_is_noise(item->>'quote')
        and item->>'quote' ~* '\m(layover|detention)\M'
        and not exists(select from jsonb_array_elements(coalesce(($1).steps,'[]')) s where (s->'brokerRequirementReview'->'messageIds') ? a.message_id)
    ), tagged as (
      select *,
        q ~* '\m(denied|approved|declined|rejected|requested|request|confirmed|revised|send|agreed|refused)\M' as matched,
        finished and direct and q ~* '^detention (has been |was |is )?(denied|declined|rejected|refused)[.!]?$' as final_no,
        direct and q ~* '\m(send|provide|request|requested)\M.*\mdetention (dollar )?amount\M'
          and q !~* '\m(approved|confirmed|revised|agreed|paid|pay|payment|pending|disputed?|appeal|pickup|delivery|stop|reopen|reconsider)\M' as amount_ask
      from excerpts
    ), ordered as (
      select *, max(received_at) filter(where final_no) over() as denied_at from tagged
    )
    select bool_or(q ~* '\mdetention\M' and not final_no
             and (matched or (denied_at is not null and q ~* '\m(appeal|disputed?|reopen|reconsider|pending|payment|resubmit|submit|provide)\M'))
             and not (amount_ask and received_at < denied_at and denied_at is not null)) as detention,
           bool_or(final_no) as denial, bool_or(matched and q ~* '\mlayover\M') as layover
    from ordered$replacement$;
  sample record;
  result jsonb;
begin
  select prosrc into strict body from pg_catalog.pg_proc
    where oid=target and not prosecdef and provolatile='s' and prorettype='jsonb'::regtype;
  if position(replacement in body)>0 and position('inbox.denial' in body)>0 then
    return;
  end if;
  if md5(body)<>'c34dee7db2a6a61d11b5e992660dfc2f' or position(previous in body)=0 then
    raise exception 'MyLoad dispatch checks have changed. Reconcile the office projection before updating.';
  end if;
  body := replace(body,previous,replacement);
  body := replace(body,'inbox.detention, inbox.layover','inbox.detention, inbox.denial, inbox.layover');
  body := replace(body,$old$when detention then 'review' else 'na'$old$,
                       $new$when detention then 'review' when denial then 'denied' else 'na'$new$);
  execute 'create or replace function rr_ai_private.myload_dispatch(l public.rr_lease_loads)
           returns jsonb language sql stable security invoker set search_path='''' as ' || quote_literal(body);

  -- Smoke test on existing freight with recent detention mail, including any
  -- denial. Preserve current stop timers and never show both states at once.
  for sample in
    select l as trip from public.rr_lease_loads l
    where l.load_type='FREIGHT' and exists (
      select from rr_dispatch_private.broker_operational_review a
      where a.load_id=l.id and a.received_at between now()-interval '7 days' and now()
        and a.items::text ~* '\mdetention\M')
    order by l.updated_at desc limit 50
  loop
    result := rr_ai_private.myload_dispatch(sample.trip);
    if result->>'detention'='denied' and (result->>'detentionAt' is not null
       or (result->'actions') ? 'Review the broker’s detention response') then
      raise exception 'Conflicting detention review state';
    end if;
  end loop;
end
$update$;
do $guard$
begin
  if (select md5(prosrc) from pg_proc where oid='rr_lease_private.detention_stops(uuid,uuid)'::regprocedure)
     not in ('281c93c483e78428d8efcf2484ec47c4','7cef10bdf6b6abc42c89148f882fde71') then
    raise exception 'Detention timing changed. Verify the current stop rules first.';
  end if;
end
$guard$;
-- The stop timer feeds the driver card, push notifications and office reviews.
create or replace function rr_lease_private.detention_stops(p_load_id uuid,p_user_id uuid)
returns table(arrival_id uuid,load_id uuid,operator_id uuid,user_id uuid,stop_key text,
  original_at timestamptz,check_in_at timestamptz,notice_minutes int,broker_rule boolean,
  notify_at timestamptz,contacted_at timestamptz,check_in_corrected boolean)
language sql stable set search_path='' as $$
  select a.id,l.id,o.id,a.actor,s.stop->>'key',least(a.arrived_at,a.reported_at),t.check_in,
    coalesce(t.minutes,90),t.minutes is not null,
    -- Keep the actual check-in and any broker notice. Only the company fallback
    -- waits for a fixed appointment when the driver checked in early.
    case
      when t.minutes is not null then t.check_in+make_interval(mins=>t.minutes)
      else greatest(t.check_in,case
        when s.stop->>'at' ~ '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}([.]\d{1,6})?)?([Zz]|[+-]\d{2}:\d{2})$'
          and pg_input_is_valid(s.stop->>'at','timestamptz')
          and coalesce(s.stop->>'schedule','') !~* '\m(FCFS|first[ -]+come|window|open|between|TBD|pending|flexible|anytime)\M'
          and coalesce(s.stop->>'schedule','') !~* '(\d:\d\d\s*([ap][.]?m[.]?)?|\d\s*[ap][.]?m[.]?)\s*([-–—]|\mto\M|\muntil\M)\s*(\d|noon|midnight)|\m\d{4}\s*[-–—]\s*\d{4}\M|\m\d{1,2}\s*[-–—]\s*\d{1,2}\s*[ap]m\M'
        then (s.stop->>'at')::timestamptz end)+interval '90 minutes'
    end,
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
$$;
-- Extend only the owner review read model. Retain all mail records and permissions.
do $guard$
begin
  if (select md5(prosrc) from pg_proc where oid='rr_ai_private.myload_checks(uuid)'::regprocedure)
     not in ('20d0e2fff84d115a70606d1f509c4088','7a530ae0fd191f7853dae1919c379e3a') then
    raise exception 'MyLoad review has changed. Check the new projection first.';
  end if;
end
$guard$;
CREATE OR REPLACE FUNCTION rr_ai_private.myload_checks(p_owner uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
with scope as materialized (
  select rr_ai_private.ops_snapshot_data(p_owner, now()) as data
), cases as materialized (
  select e.load_id, e.operator_id, array_agg(distinct e.rule_code order by e.rule_code) codes
  from scope s cross join lateral rr_ai_private.ops_review_checks(p_owner,s.data,now()) e
  where e.state='issue' group by 1,2
), trips as materialized (
  select l as trip, i, c.codes, o.driver_name, o.workspace_kind, o.driver_user_id,
    rr_ai_private.myload_dispatch(l) dispatch, rr_ai_private.myload_finance(l) money,
    rr_lease_private.product_return_open(l.id) open_return,
    greatest(o.arrival_driver_changed_at,l.workflow_route_changed_at,'-infinity'::timestamptz) epoch
  from scope s cross join lateral jsonb_array_elements(s.data->'loads') i
  join public.rr_lease_loads l on l.id=(i->>'id')::uuid and l.operator_id=(i->>'operatorId')::uuid
  join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner and o.company_archived_at is null
  left join cases c on c.load_id=l.id and c.operator_id=o.id
  where l.billing_channel='FIRSTLINE_FACTORED' and l.load_type='FREIGHT' and l.cancelled_at is null
    and l.load_number !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
    and coalesce(l.broker_rules->>'testOnly','false')<>'true'
    and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
), details as (
 select t.*,
   (select jsonb_build_object('pickups',count(*) filter(where stop->>'kind'='pickup'),
     'bols',count(*) filter(where stop->>'kind'='pickup' and (stop->>'bolLinked')::boolean),
     'drops',count(*) filter(where stop->>'kind'='delivery'),
     'pods',count(*) filter(where stop->>'kind'='delivery' and (stop->>'podLinked')::boolean),
     'terminalOpen',coalesce(bool_or((stop->>'terminalWorkflow')::boolean and stop->>'doneAt' is null),false))
    from jsonb_array_elements(t.i->'stops') stop) coverage,
   exists(select 1 from rr_ai_private.current_dispatch_checks b where b.owner_id=p_owner and b.load_id=(t.trip).id
     and b.display_status in ('review','unclear','unavailable','missing_rate','budget')) bol_review,
   exists(select 1 from rr_ai_private.po_submissions s join rr_ai_private.po_notices n
      on n.load_id=s.load_id and n.stop_key=s.stop_key and n.driver_id=s.driver_id
        and n.fingerprint=extensions.digest(s.result::text,'sha256')
      where s.owner_id=p_owner and s.load_id=(t.trip).id and s.driver_id=t.driver_user_id
        and n.resolved_at is null and s.result->>'status' in ('unclear','missing')) po_review,
   exists(select 1 from public.rr_lease_mail_events m join public.rr_lease_documents d
      on d.load_id=m.load_id and m.document_id=d.id and m.sha256=d.sha256
      where d.load_id=(t.trip).id and m.carrier_user_id=p_owner and d.is_current and d.is_ready
        and d.kind in ('ratecon','pod','bol') and m.rejected_at is not null) correction,
   (exists(select from rr_lease_private.arrival_pod_mail a where a.load_id=(t.trip).id and a.changed_at>=t.epoch
       and a.status='review' and a.broker_received_at is null and not exists(
         select from rr_lease_private.arrival_pod_mail x where x.load_id=a.load_id and x.stop_key=a.stop_key
            and x.purpose=a.purpose and x.status='accepted' and x.changed_at>a.changed_at and x.document_ids @> a.document_ids))
    or exists(select from rr_lease_private.pickup_bol_mail m join public.rr_lease_documents d
       on d.id=m.document_id and d.load_id=(t.trip).id and d.is_current and d.is_ready
       where m.status='review' and m.changed_at>=t.epoch and not exists(
          select from rr_lease_private.pickup_bol_mail x where x.document_id=m.document_id and x.stop_key=m.stop_key
          and x.status='accepted' and x.changed_at>m.changed_at))
    or exists(select from rr_lease_private.driver_stop_arrivals a where a.load_id=(t.trip).id and a.carrier_user_id=p_owner
        and a.arrived_at>=t.epoch and a.broker_status in ('missing','review','failed','unknown')
        and not exists(select from rr_lease_private.driver_stop_arrivals x where x.load_id=a.load_id and x.stop_key=a.stop_key
          and x.broker_status='accepted' and x.arrived_at>=a.arrived_at))) mail_review,
   -- A delivery arrival can still be held after dispatch handled the POD.
   -- Match that one original job. Leave its audit trail and all send gates intact.
   case when t.dispatch->>'holds'='1' and t.i->>'status' in ('delivered','closed')
     and t.money->>'invoiceCents' is not null and not t.open_return then (
     select h.job_id from rr_dispatch_private.broker_mail_holds h
     join rr_lease_private.driver_stop_arrivals a on a.id=h.job_id and a.load_id=h.load_id
       and a.carrier_user_id=h.owner_id and a.kind='delivery' and a.arrived_at>=t.epoch
     join rr_lease_private.driver_stop_completions c on c.load_id=a.load_id and c.stop_key=a.stop_key
       and c.done_at>=a.arrived_at
     where h.load_id=(t.trip).id and h.owner_id=p_owner and h.event='delivery_arrival' and h.handled_at is null
       and not exists(select from rr_lease_private.driver_stop_arrivals x where x.load_id=h.load_id
         and x.id<>a.id and x.arrived_at>=t.epoch and x.broker_status in ('missing','review','failed','unknown'))
       and not exists(select from rr_lease_private.pickup_bol_mail b join public.rr_lease_documents bd
         on bd.id=b.document_id and bd.load_id=h.load_id where bd.is_current
         and b.changed_at>=t.epoch and b.status='review')
       and not exists(select from rr_lease_private.arrival_pod_mail b where b.load_id=h.load_id
         and b.changed_at>=t.epoch and (b.status in ('review','failed','returned') or b.returned_at is not null))
       and exists(
         select from rr_lease_private.arrival_pod_mail m
         join rr_dispatch_private.broker_mail_holds pod on pod.job_id=m.id and pod.load_id=h.load_id
           and pod.owner_id=h.owner_id and pod.event='pod' and pod.created_at>=h.created_at
           and pod.handled_at>=pod.created_at
         where m.load_id=a.load_id and m.stop_key=a.stop_key and m.purpose='delivery_review'
           and m.returned_at is null and m.changed_at<=pod.handled_at
           and exists(select from rr_lease_private.driver_stop_pods p join public.rr_lease_documents d
             on d.id=p.document_id and d.load_id=p.load_id and d.kind='pod' and d.is_current and d.is_ready
             where p.load_id=a.load_id and p.stop_key=a.stop_key and p.document_id=any(m.document_ids))
           and not exists(select from rr_lease_private.driver_stop_pods p join public.rr_lease_documents d
             on d.id=p.document_id and d.load_id=p.load_id and d.is_current
             where p.load_id=a.load_id and p.stop_key=a.stop_key and
               (not (p.document_id=any(m.document_ids)) or p.attached_at>pod.handled_at)))
   ) end as prior_arrival_job,
   case when open_return then 'return'
        when t.money->>'invoiceCents' is not null then 'submitted'
        else coalesce(job.status,q.state,'none') end queue_state,
   case when not open_return and t.money->>'invoiceCents' is null and q.state in ('queued','waiting') then q.due end due
 from trips t
 left join rr_lease_private.final_pod_queue q on q.load_id=(t.trip).id
 left join rr_lease_private.company_auto_invoice_jobs job on job.load_id=(t.trip).id and job.owner_id=p_owner
)
select jsonb_build_object('at',now(),'truncated',(select (data->>'truncated')::boolean from scope),
 'rows',coalesce(jsonb_agg(jsonb_build_object(
   'id',(trip).id,'operatorId',(trip).operator_id,'number',(trip).load_number,'broker',(trip).broker_name,
   'driver',driver_name,'trip',i->>'status','actualDate',(trip).actual_delivery_date,'coverage',coverage,
   'docs',i->'docs','partial',i->'routeTruncated','rules',coalesce(to_jsonb(codes),'[]'::jsonb),
   'bolReview',bol_review,'poReview',po_review,'correction',correction,'mailReview',mail_review,'priorArrivalJob',prior_arrival_job,
   'returnOpen',open_return,'queue',queue_state,'due',due,'money',money,'dispatch',dispatch
 ) order by (trip).updated_at desc,(trip).id),'[]'::jsonb)) from details
$function$;

-- Re-read the office projection inside this transaction, before rollout.
do $check$
declare rec record; snapshot jsonb;
begin
  for rec in select owner_id from rr_ai_private.ops_scan_state limit 5 loop
    snapshot:=rr_ai_private.myload_checks(rec.owner_id);
    if jsonb_typeof(snapshot->'rows') is distinct from 'array' or exists(
      select from jsonb_array_elements(snapshot->'rows') r
      where r->>'priorArrivalJob' is not null and
        (r->>'trip' not in ('delivered','closed') or (r->'dispatch'->>'holds')::int<>1
          or r->'money'->>'invoiceCents' is null or (r->>'returnOpen')::boolean)
    ) then raise exception 'Unexpected MyLoad arrival history'; end if;
  end loop;
end
$check$;
