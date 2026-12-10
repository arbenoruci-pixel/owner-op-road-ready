begin;
set local lock_timeout = '4s';

-- Keep the Graph handoff timestamp. A later NDR or a direct broker acknowledgment
-- is a separate event and must never cause an automatic second submission.
alter table rr_lease_private.arrival_pod_mail
  add column returned_at timestamptz,
  add column returned_by uuid,
  add column broker_received_at timestamptz,
  add column broker_received_by uuid;

create function public.rr_pod_delivery_outcomes(p_load_id uuid,p_stop_key text,p_attempt uuid default null,p_action text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare actor uuid:=auth.uid(); office boolean; rows jsonb;
begin
  select rr_lease_private.company_access(o.carrier_user_id,actor) into office
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    join auth.users u on u.id=actor and u.email_confirmed_at is not null and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false)
    where l.id=p_load_id and l.load_type='FREIGHT' and l.status in ('assigned','picked_up','delivered','closed')
      and (rr_lease_private.company_access(o.carrier_user_id,actor) or (o.workspace_kind='leased' and o.driver_user_id=actor))
      and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id);
  if not found then raise insufficient_privilege using message='Load unavailable'; end if;
  if p_attempt is not null or p_action is not null then
    if office is not true or p_attempt is null or p_action is null or p_action not in ('returned','received') then
      raise insufficient_privilege using message='An authorized dispatcher must review this email'; end if;
    perform pg_advisory_xact_lock(hashtextextended('pod-mail:'||p_load_id::text||':'||p_stop_key,0));
    -- Only a previously accepted attempt, selected by exact server ID, can be returned.
    if p_action='returned' then
      update rr_lease_private.arrival_pod_mail set status='review',returned_at=clock_timestamp(),returned_by=actor
      where id=p_attempt and load_id=p_load_id and stop_key=p_stop_key and purpose='delivery_review'
        and status='accepted' and returned_at is null;
    else
      update rr_lease_private.arrival_pod_mail set status='accepted',broker_received_at=clock_timestamp(),broker_received_by=actor
      where id=p_attempt and load_id=p_load_id and stop_key=p_stop_key and purpose='delivery_review'
        and status='review' and returned_at is not null and broker_received_at is null;
    end if;
    if not found then
      -- Repeating the same action after a lost response is safe.
      perform from rr_lease_private.arrival_pod_mail where id=p_attempt and load_id=p_load_id and stop_key=p_stop_key and purpose='delivery_review'
        and returned_at is not null and ((p_action='returned' and broker_received_at is null) or (p_action='received' and broker_received_at is not null));
      if not found then raise exception 'Refresh the submission before recording the outcome'; end if;
    end if;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'recipient',m.recipient,'submittedAt',m.changed_at,
    'documentIds',m.document_ids,'returnedAt',m.returned_at,'brokerReceivedAt',m.broker_received_at,'canReport',office)
    order by m.changed_at desc),'[]'::jsonb) into rows from rr_lease_private.arrival_pod_mail m
    where m.load_id=p_load_id and m.stop_key=p_stop_key and m.purpose='delivery_review'
      and (m.status='accepted' or m.returned_at is not null)
      and (office or not exists(select from unnest(m.document_ids) as original(id)
        where not exists(select from public.rr_lease_documents d where d.id=original.id
          and d.load_id=m.load_id and d.kind='pod' and d.is_ready and d.operator_visible)));
  return rows;
end $$;
revoke all on function public.rr_pod_delivery_outcomes(uuid,text,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_pod_delivery_outcomes(uuid,text,uuid,text) to authenticated;
notify pgrst,'reload schema';
commit;
