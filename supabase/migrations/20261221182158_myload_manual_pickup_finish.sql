-- The ordinary terminal receipt still identifies one BOL. Retain the exact
-- set dispatch confirmed so a later scan cannot inherit an earlier receipt.
create table rr_dispatch_private.manual_pickup_bols (
  load_id uuid not null, stop_key text not null, recorded_by uuid not null,
  recorded_at timestamptz not null, manifest jsonb not null,
  primary key(load_id,stop_key,recorded_at),
  foreign key(load_id,stop_key) references rr_lease_private.terminal_stop_progress(load_id,stop_key) on delete cascade
);
alter table rr_dispatch_private.manual_pickup_bols enable row level security;
revoke all on rr_dispatch_private.manual_pickup_bols from public,anon,authenticated;

-- Private helper shared by the office preview, locked confirmation and the
-- read-only driver check. Never expose storage paths or email credentials.
create function rr_dispatch_private.manual_pickup_context(p_load_id uuid,p_stop_key text)
returns jsonb language plpgsql stable security invoker set search_path='' as $$
declare
  l public.rr_lease_loads; o public.rr_lease_operators; q rr_lease_private.pickup_mail_packets;
  s jsonb; m jsonb; docs jsonb; bols jsonb; files jsonb; handled timestamptz;
begin
  select * into l from public.rr_lease_loads where id=p_load_id and load_type='FREIGHT'
    and status in ('assigned','picked_up','delivered','closed') and cancelled_at is null;
  if not found then return null; end if;
  select * into o from public.rr_lease_operators where id=l.operator_id and company_archived_at is null
    and (carrier_user_id=auth.uid() or (workspace_kind='leased' and driver_user_id=auth.uid()));
  if not found then return null; end if;
  select x into s from jsonb_array_elements(public.rr_lease_driver_route(l.id)) x
    where x->>'key'=p_stop_key and x->>'kind'='pickup';
  handled:=(s#>>'{terminalProgress,handledAt}')::timestamptz;
  if s is null or handled is null or s->>'arrivedAt' is null or s#>>'{terminalProgress,checkedInAt}' is null
    or (s->>'arrivalNeedsReview')::boolean or (s->>'pickupReopened')::boolean
    or handled<greatest(l.workflow_route_changed_at,o.arrival_driver_changed_at) then return null;end if;
  m:=rr_lease_private.pickup_mail_state(auth.uid(),l.id,p_stop_key,null);
  if nullif(m->>'recipient','') is null or nullif(m->>'cc','') is null or m->>'loadNumber' is distinct from l.load_number
    or not coalesce((m->>'status' in ('ready','retry') and m->>'sentParts'='0')
      or (m->>'status'='accepted' and m->>'source'='manual' and m->>'sentParts'='1' and m->>'parts'='1'),false)
    then return null; end if;
  select * into q from rr_lease_private.pickup_mail_packets where load_id=l.id and stop_key=p_stop_key;
  if found and (q.source<>'app' or q.status<>'retry' or q.sent_parts<>0 or q.changed_at<handled
    or q.recipient is distinct from m->>'recipient' or q.cc is distinct from m->>'cc'
    or (q.actor is distinct from o.driver_user_id and q.actor is distinct from o.carrier_user_id))
    then return null; end if;

  docs:=public.rr_pickup_attachments(l.id,p_stop_key);
  select jsonb_agg(jsonb_build_object('id',d->>'id','name',d->>'file_name','sha256',d->>'sha256','kind',d->>'attachment_kind')
                   order by d->>'id'),
         jsonb_agg(d->>'id' order by d->>'id') filter(where d->>'kind'='bol')
  into files,bols from jsonb_array_elements(docs) d
  where (q.id is null or (d->>'id')::uuid=any(q.document_ids))
    and d->>'is_ready'='true' and d->>'operator_visible'='true' and d->>'sha256' ~ '^[0-9a-f]{64}$'
    and not exists(select from public.rr_lease_mail_events e where e.document_id=(d->>'id')::uuid and e.rejected_at is not null);
  if bols is null or jsonb_array_length(bols)<>(select count(*) from jsonb_array_elements(docs) d where d->>'kind'='bol')
    or (q.id is not null and jsonb_array_length(files)<>cardinality(q.document_ids)) then return null; end if;
  return jsonb_build_object('manifest',jsonb_build_object(
    'loadId',l.id,'operatorId',o.id,'loadNumber',l.load_number,'stopKey',p_stop_key,'jobId',q.id,
    'routeVersion',s->>'workflowRouteVersion','driverVersion',s->>'workflowDriverVersion',
    'recipient',m->>'recipient','cc',m->>'cc','bolIds',bols,'files',files,'packetIds',q.document_ids,
    'awaitBrokerOk',m->'awaitBrokerOk','handledAt',handled),
    'status',m->>'status','sentAt',m->>'sentAt','sentId',m#>>'{documentIds,0}',
    'manualId',s#>>'{terminalProgress,manuallySentDocumentId}','doneAt',s->>'doneAt');
end $$;
revoke all on function rr_dispatch_private.manual_pickup_context(uuid,text) from public,anon,authenticated;

-- NULL confirmation = preview. A generic "handled" click never records a send.
create function rr_dispatch_private.office_manual_pickup(p_load_id uuid,p_stop_key text,p_job_id uuid,p_confirm jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  k text:=p_stop_key; ctx jsonb; expected jsonb; receipt jsonb; stamp timestamptz; v_actor uuid:=auth.uid();
begin
  perform 1 from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=v_actor and o.company_archived_at is null
      and l.status in ('assigned','picked_up') and l.cancelled_at is null
    for no key update of l for share of o;
  if not found then return null; end if;
  if p_job_id is not null then
    select q.stop_key into k from rr_lease_private.pickup_mail_packets q
      join rr_dispatch_private.broker_mail_holds h on h.job_id=q.id and h.load_id=q.load_id
      where q.id=p_job_id and q.load_id=p_load_id and h.event='pickup_documents' and h.owner_id=v_actor
        and (p_stop_key is null or q.stop_key=p_stop_key);
  end if;
  if k is null then return null;end if;
  perform pg_advisory_xact_lock(hashtextextended('pickup-mail:'||p_load_id||':'||k,0));
  ctx:=rr_dispatch_private.manual_pickup_context(p_load_id,k);
  expected:=ctx->'manifest';
  if expected is null or ctx->>'doneAt' is not null or ctx->>'status' not in ('ready','retry')
    or (p_job_id is not null and expected->>'jobId' is distinct from p_job_id::text)
    then return null;end if;
  if p_confirm is null then return expected;end if;
  if p_confirm is distinct from expected then return null;end if;
  receipt:=public.rr_driver_terminal_step(p_load_id,k,'sent:'||(expected#>>'{bolIds,0}'));
  stamp:=(receipt#>>'{terminalProgress,manuallySentAt}')::timestamptz;
  if stamp is null or receipt#>>'{terminalProgress,manuallySentDocumentId}' is distinct from expected#>>'{bolIds,0}'
    then raise exception 'Refresh the pickup before confirming.' using errcode='22023';end if;
  insert into rr_dispatch_private.manual_pickup_bols(load_id,stop_key,recorded_by,recorded_at,manifest)
    values(p_load_id,k,v_actor,stamp,expected);
  update rr_dispatch_private.broker_mail_holds set handled_at=clock_timestamp()
    where owner_id=v_actor and load_id=p_load_id and event='pickup_documents' and job_id=(expected->>'jobId')::uuid and handled_at is null;
  return jsonb_build_object('status','recorded','sentAt',stamp,'bolIds',expected->'bolIds');
end $$;

-- This path is read-only. Only a matching receipt can release an existing
-- Finish dependency. Never infer submission from a dismissed hold or doneAt.
create function rr_dispatch_private.driver_manual_pickup(p_load_id uuid,p_stop_key text)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare ctx jsonb; snapshot jsonb; saved jsonb;
begin
  if not exists(select from rr_lease_private.terminal_stop_progress g
     join public.rr_lease_loads l on l.id=g.load_id join public.rr_lease_operators o on o.id=l.operator_id
     where g.load_id=p_load_id and g.stop_key=p_stop_key and g.manually_sent_at>=g.handled_at
       and (o.driver_user_id=auth.uid() and o.workspace_kind='leased' or o.carrier_user_id=auth.uid() and o.workspace_kind='carrier'))
    then return null;end if;
  ctx:=rr_dispatch_private.manual_pickup_context(p_load_id,p_stop_key);
  snapshot:=ctx->'manifest';
  if ctx is null or ctx->>'status' is distinct from 'accepted' or ctx->>'sentAt' is null
    or ctx->>'sentId' is distinct from snapshot#>>'{bolIds,0}' or ctx->>'manualId' is distinct from ctx->>'sentId'
    or snapshot->>'awaitBrokerOk' is distinct from 'false' then return null;end if;
  select manifest into saved from rr_dispatch_private.manual_pickup_bols
    where load_id=p_load_id and stop_key=p_stop_key and recorded_at=(ctx->>'sentAt')::timestamptz;
  -- Existing single-document manual receipts predate the office action.
  if (saved is null and jsonb_array_length(snapshot->'bolIds')<>1)
     or (saved is not null and snapshot is distinct from saved) then return null;end if;
  return snapshot||jsonb_build_object('status','accepted','source','manual','sentAt',ctx->>'sentAt');
end $$;

create function public.rr_office_manual_pickup(p_load_id uuid,p_stop_key text,p_job_id uuid,p_confirm jsonb)
returns jsonb language sql security invoker set search_path='' as $$
  select rr_dispatch_private.office_manual_pickup(p_load_id,p_stop_key,p_job_id,p_confirm)
$$;
create function public.rr_driver_manual_pickup(p_load_id uuid,p_stop_key text)
returns jsonb language sql stable security invoker set search_path='' as $$
  select rr_dispatch_private.driver_manual_pickup(p_load_id,p_stop_key)
$$;
revoke all on function rr_dispatch_private.office_manual_pickup(uuid,text,uuid,jsonb),
  rr_dispatch_private.driver_manual_pickup(uuid,text), public.rr_office_manual_pickup(uuid,text,uuid,jsonb),
  public.rr_driver_manual_pickup(uuid,text) from public,anon;
grant execute on function rr_dispatch_private.office_manual_pickup(uuid,text,uuid,jsonb),
  rr_dispatch_private.driver_manual_pickup(uuid,text), public.rr_office_manual_pickup(uuid,text,uuid,jsonb),
  public.rr_driver_manual_pickup(uuid,text) to authenticated;
