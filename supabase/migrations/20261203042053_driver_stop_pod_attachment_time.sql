begin;
set local lock_timeout = '4s';

-- The load's billing receipt is its earliest POD. Preserve each delivery's attachment time in its route.
create or replace function public.rr_lease_driver_route(p_load_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select rr_lease_private.add_arrival_state(p_load_id,
    coalesce(jsonb_agg(s.stop||jsonb_build_object('doneAt',c.done_at,'pods',coalesce(p.docs,'[]'::jsonb)) order by s.ord),'[]'::jsonb))
  from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
  cross join lateral rr_lease_private.route_stops(l) with ordinality s(stop,ord)
  left join rr_lease_private.driver_stop_completions c on c.load_id=l.id and c.stop_key=s.stop->>'key'
  left join lateral (
    select jsonb_agg(jsonb_build_object('id',x.document_id,'name',coalesce(d.file_name,a.file_name),
      'attachedAt',x.attached_at,
      'original',coalesce(d.is_ready and d.operator_visible,false),'rejected',e.rejected_at is not null) order by x.attached_at,x.document_id) docs
    from rr_lease_private.driver_stop_pods x left join public.rr_lease_documents d on d.id=x.document_id and d.load_id=x.load_id
    left join public.rr_lease_mail_events e on e.document_id=d.id
    left join rr_lease_private.pod_addenda a on a.document_id=x.document_id and a.load_id=x.load_id
    where x.load_id=l.id and x.stop_key=s.stop->>'key'
  ) p on true
  where l.id=p_load_id and (o.carrier_user_id=auth.uid() or (l.status<>'staging' and o.workspace_kind='leased' and o.driver_user_id=auth.uid()))
$$;

commit;
