-- A driver may learn only whether dispatch holds this exact unsent delivery
-- packet. No message content, recipient list or office action is exposed.
create function rr_dispatch_private.delivery_mail_held(
  p_load_id uuid, p_stop_key text, p_recipient text, p_document_ids uuid[]
) returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from rr_lease_private.arrival_pod_mail m
    join rr_dispatch_private.broker_mail_holds h
      on h.job_id=m.id and h.event='pod' and h.load_id=m.load_id
    join public.rr_lease_loads l on l.id=m.load_id and h.load_number=l.load_number
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=h.owner_id
    join auth.users u on u.id=auth.uid() and u.id=m.actor
    join rr_lease_private.terminal_stop_progress g on g.load_id=m.load_id and g.stop_key=m.stop_key
    cross join lateral rr_lease_private.route_stops(l) s
    where m.load_id=p_load_id and m.stop_key=p_stop_key and m.recipient=p_recipient
      and m.purpose='delivery_review' and m.status='retry' and m.arrived_at is null
      and cardinality(p_document_ids) between 1 and 29
      and m.document_ids=array(select id from unnest(p_document_ids) t(id) order by id)
      and g.handled_at is not null and g.handled_at<=m.changed_at
      and u.email_confirmed_at is not null and u.deleted_at is null and not coalesce(u.is_anonymous,false)
      and (u.banned_until is null or u.banned_until<=now())
      and o.company_archived_at is null and
        ((o.workspace_kind='leased' and o.driver_user_id=u.id) or
         (o.workspace_kind='carrier' and o.carrier_user_id=u.id))
      and l.cancelled_at is null and l.load_type='FREIGHT'
      and l.status in ('assigned','picked_up','delivered')
      and m.changed_at>=coalesce(greatest(l.workflow_route_changed_at,o.arrival_driver_changed_at),'-infinity'::timestamptz)
      and m.recipient=rr_lease_private.pickup_bol_recipient(l)
      and s->>'key'=m.stop_key and s->>'kind'='delivery'
      and rr_lease_private.terminal_stop_rules(l,s) @> '{"sendDocument":false,"awaitBrokerOk":false}'::jsonb
      and not rr_lease_private.delivery_review_overlap(m.load_id,m.stop_key,m.document_ids,m.id)
      and (h.handled_at is null or exists (
        select from rr_lease_private.driver_stop_completions c
        where c.load_id=m.load_id and c.stop_key=m.stop_key and c.done_at is not null))
  )
$$;
revoke all on function rr_dispatch_private.delivery_mail_held(uuid,text,text,uuid[]) from public,anon;
grant execute on function rr_dispatch_private.delivery_mail_held(uuid,text,text,uuid[]) to authenticated;

create function public.rr_driver_delivery_mail_held(
  p_load_id uuid, p_stop_key text, p_recipient text, p_document_ids uuid[]
) returns boolean language sql stable security invoker set search_path = '' as $$
  select rr_dispatch_private.delivery_mail_held(p_load_id,p_stop_key,p_recipient,p_document_ids)
$$;
revoke all on function public.rr_driver_delivery_mail_held(uuid,text,text,uuid[]) from public,anon;
grant execute on function public.rr_driver_delivery_mail_held(uuid,text,text,uuid[]) to authenticated;
