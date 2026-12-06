begin;
set local lock_timeout='4s';

-- One internal request per trip. This never creates or updates a billing
-- record, changes dispatch status, or schedules a delivery to the factor.
create table rr_lease_private.invoice_requests (
  load_id uuid primary key references public.rr_lease_loads(id) on delete cascade,
  claim_id uuid not null unique,
  requested_by uuid not null,
  requested_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  status text not null check (status in ('sending','accepted','review','retry'))
);
alter table rr_lease_private.invoice_requests enable row level security;
revoke all on rr_lease_private.invoice_requests from public,anon,authenticated,service_role;

-- Called only inside the two definer functions below. The status endpoint
-- supplies auth.uid(). The service claim supplies the actor verified by Auth.
create function rr_lease_private.invoice_request_context(p_load_id uuid,p_actor uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  carrier constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
  trip public.rr_lease_loads;
  request rr_lease_private.invoice_requests;
  declared_total int; has_draft boolean; pod_count int; complete boolean;
begin
  -- company_access is bound to auth.uid(). A service call has no user JWT,
  -- so recheck the same live membership and owner exclusion for that path.
  if p_actor is null or (case when auth.uid() is not null then
      rr_lease_private.company_access(carrier,p_actor)
    else p_actor=carrier or (
      exists(select from rr_lease_private.company_admin_memberships m
        where m.owner_id=carrier and m.member_id=p_actor and m.status='active')
      and not exists(select from public.rr_lease_operators o where o.carrier_user_id=p_actor)
    ) end) is not true then return '{"status":"denied"}'; end if;

  select l.* into trip from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id=l.operator_id
    where l.id=p_load_id and o.carrier_user_id=carrier;
  if not found then return '{"status":"denied"}'; end if;
  if exists(select from public.rr_lease_factoring f where f.load_id=trip.id)
    or exists(select from public.rr_lease_documents d where d.load_id=trip.id
      and d.kind='invoice' and d.is_current and d.is_ready) then
    return '{"status":"invoiced"}';
  end if;

  select * into request from rr_lease_private.invoice_requests where load_id=trip.id;
  if found and request.status<>'retry' then
    -- An expired send may already have reached Outlook. Keep it locked.
    return jsonb_build_object('status',case when request.status='sending'
      and request.updated_at <= now()-interval '5 minutes' then 'review' else request.status end);
  end if;
  if trip.load_type is distinct from 'FREIGHT' or trip.billing_channel is distinct from 'FIRSTLINE_FACTORED'
      or trip.status not in ('assigned','picked_up','delivered','closed') or trip.cancelled_at is not null then
    return '{"status":"ineligible"}';
  end if;

  select d.delivery_total into declared_total from rr_lease_private.pod_invoice_drafts d where d.load_id=trip.id;
  has_draft:=found;
  -- A receipt linked to a current drop can support a request for office
  -- review before billing approval. Mail transport status is independent.
  -- Exclude pending unlinked notices, corrections and rejected originals.
  -- Only a single delivery can use a legacy receipt with no stop association.
  with route as materialized (
    select s->>'key' stop_key,s->>'kind' kind,(s->>'number')::int stop_number,ord,
      count(*) filter(where s->>'kind'='delivery') over() drops,
      max(ord) filter(where s->>'kind'='delivery') over() last_drop,
      count(*) filter(where s->>'kind'='pickup') over() pickups
    from rr_lease_private.route_stops(trip) with ordinality raw(s,ord)
  ), receipts as materialized (
    select d.id,m.verified_for_billing,m.source_kind
    from public.rr_lease_documents d
    left join public.rr_lease_mail_events m on m.document_id=d.id
    left join rr_lease_private.pod_mail_outbox q on q.document_id=d.id
    where d.load_id=trip.id and d.kind='pod' and d.is_current and d.is_ready
      and m.rejected_at is null and (m.document_id is null or
        (m.load_id=trip.id and m.carrier_user_id=carrier and m.sha256=d.sha256))
      and (q.document_id is null or (not q.addendum and (m.verified_for_billing or exists(
        select from rr_lease_private.driver_stop_pods x join route r on r.stop_key=x.stop_key
        where x.load_id=trip.id and x.document_id=d.id and r.kind='delivery'
      ))))
  ), links as (
    select distinct on (b.delivery) b.delivery,b.document_id
    from rr_lease_private.pod_delivery_links b where b.load_id=trip.id
    order by b.delivery,b.revision desc
  )
  select (select count(*) from receipts),
    count(*) filter(where r.kind='delivery')>0
    and bool_and((declared_total is null or declared_total=r.drops)
      and (g.load_id is null or c.done_at is not null)
      and (r.ord<=r.last_drop or c.done_at is not null or trip.status in ('delivered','closed')
        or (trip.status='picked_up' and r.pickups=1))
      and (r.kind<>'delivery' or exists (
        select from receipts d where r.drops=1
          or exists(select from rr_lease_private.driver_stop_pods x
            where x.load_id=trip.id and x.stop_key=r.stop_key and x.document_id=d.id)
          or (d.verified_for_billing and exists(select from links b
              where b.delivery=r.stop_number and b.document_id=d.id)
            and (d.source_kind<>'driver_upload' or exists(
              select from rr_lease_private.step2b_pod_decisions z where z.document_id=d.id and z.decision='APPROVE')))
      )))
    into pod_count,complete
    from route r
    left join rr_lease_private.driver_stop_completions c on c.load_id=trip.id and c.stop_key=r.stop_key
    left join rr_lease_private.terminal_stop_progress g on g.load_id=trip.id and g.stop_key=r.stop_key;
  if complete is not true then return '{"status":"ineligible"}'; end if;
  return jsonb_build_object('status',coalesce(request.status,'eligible'),
    'carrier_user_id',carrier,'load_id',trip.id,'load_number',trip.load_number,
    'driver',(select o.driver_name from public.rr_lease_operators o where o.id=trip.operator_id),
    'broker',trip.broker_name,'gross_cents',trip.gross_cents,'pickup_address',trip.pickup_address,
    'delivery_address',trip.delivery_address,'pod_count',pod_count,'has_draft',has_draft);
end $$;
revoke all on function rr_lease_private.invoice_request_context(uuid,uuid) from public,anon,authenticated,service_role;

create function public.rr_company_invoice_request_status(p_load_id uuid)
returns text language sql stable security definer set search_path='' as $$
  select rr_lease_private.invoice_request_context(p_load_id,auth.uid())->>'status'
$$;

create function public.rr_company_invoice_claim(p_load_id uuid,p_actor uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  job jsonb; token uuid;
begin
  job:=rr_lease_private.invoice_request_context(p_load_id,p_actor);
  if job->>'status' not in ('eligible','retry') then return job; end if;
  -- PostgreSQL arbitrates simultaneous taps on the unique load key. Only
  -- a confirmed refusal may be retried, always with a fresh claim token.
  insert into rr_lease_private.invoice_requests as r(load_id,claim_id,requested_by,status)
    values(p_load_id,gen_random_uuid(),p_actor,'sending')
    on conflict(load_id) do update set claim_id=excluded.claim_id,requested_by=excluded.requested_by,
      requested_at=excluded.requested_at,updated_at=excluded.updated_at,status='sending'
      where r.status='retry' and job->>'status'='retry'
    returning claim_id into token;
  if token is null then
    return jsonb_build_object('status',coalesce((select status from rr_lease_private.invoice_requests
      where load_id=p_load_id),'review'));
  end if;
  return job||jsonb_build_object('status','claimed','claim_id',token);
end $$;

create function public.rr_company_invoice_finish(p_load_id uuid,p_claim_id uuid,p_status text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_status is null or p_status not in ('accepted','retry','review') then return false; end if;
  update rr_lease_private.invoice_requests set status=p_status,updated_at=clock_timestamp()
    where load_id=p_load_id and claim_id=p_claim_id and status='sending';
  return found;
end $$;

revoke all on function public.rr_company_invoice_request_status(uuid),public.rr_company_invoice_claim(uuid,uuid),
  public.rr_company_invoice_finish(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_invoice_request_status(uuid) to authenticated;
grant execute on function public.rr_company_invoice_claim(uuid,uuid),
  public.rr_company_invoice_finish(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
