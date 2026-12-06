-- Invoice review for existing dispatched loads. Do not activate new loads,
-- edit dispatch fields, release settlements or create any send intent here.
begin;
set local lock_timeout='4s';

-- Both decisions are made against the same locked trip and live draft.
create function rr_lease_private.company_review_trip(p_load_id uuid,p_total integer)
returns public.rr_lease_loads language plpgsql set search_path='' as $$
declare trip public.rr_lease_loads; known integer;
begin
  perform rr_lease_private.step2c_lock_carrier(auth.uid());
  select l.* into trip from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id=l.operator_id
    join rr_lease_private.pod_workflow_carriers c on c.carrier_user_id=o.carrier_user_id
   where o.carrier_user_id=auth.uid() and o.company_archived_at is null and l.id=p_load_id
     and l.billing_channel='FIRSTLINE_FACTORED' and l.load_type='FREIGHT'
     and l.cancelled_at is null and l.status in ('assigned','picked_up','delivered')
     and nullif(btrim(l.load_number),'') is not null and btrim(l.load_number) !~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
   for update of l for share of o,c;
  if not found then raise exception 'Open this load as its carrier owner.' using errcode='42501'; end if;
  perform rr_lease_private.step2a_assert_pod_review_open(trip.id);
  if exists(select from rr_lease_private.current_company_billing where load_id=trip.id and status<>'none')
    or exists(select from rr_lease_private.invoice_requests where load_id=trip.id and status='sending') then
    raise exception 'Billing changed. Refresh the load.' using errcode='40001';
  end if;
  select delivery_total into known from rr_lease_private.pod_invoice_drafts where load_id=trip.id for update;
  if not found or p_total is null or p_total not between 1 and 100 or known<>p_total or
     p_total<>(select count(*) from rr_lease_private.route_stops(trip) s where s->>'kind'='delivery') then
    raise exception 'Check the delivery count on the current rate confirmation.' using errcode='22023';
  end if;
  return trip;
end $$;
revoke all on function rr_lease_private.company_review_trip(uuid,integer) from public,anon,authenticated,service_role;

-- This action confirms an amount already dispatched from a filed original.
-- A pending intake, replacement, changed amount or amendment needs the full
-- dispatch review. No new document source or mail evidence is synthesized.
create function public.rr_company_confirm_rate(p_load_id uuid,p_document_id uuid,p_sha256 text,p_gross_cents bigint,p_total integer)
returns boolean language plpgsql security definer set search_path='' as $$
declare trip public.rr_lease_loads; event_id uuid;
begin
  trip:=rr_lease_private.company_review_trip(p_load_id,p_total);
  if p_gross_cents is null or p_gross_cents not between 1 and 100000000000
    or trip.gross_cents is distinct from p_gross_cents or nullif(btrim(trip.broker_name),'') is null
    or nullif(btrim(trip.pickup_address),'') is null or nullif(btrim(trip.delivery_address),'') is null then
    raise exception 'Check the broker, route and current rate before approving.' using errcode='22023';
  end if;
  select m.id into event_id from public.rr_lease_documents d
    join public.rr_lease_mail_events m on m.document_id=d.id and m.load_id=d.load_id and m.sha256=d.sha256
    where d.id=p_document_id and d.load_id=trip.id and d.kind='ratecon' and d.is_current and d.is_ready
      and d.sha256=p_sha256 and p_sha256 ~ '^[a-f0-9]{64}$' and public.rr_lease_original_ready(d.id)
      and m.carrier_user_id=auth.uid() and m.rejected_at is null and nullif(btrim(m.evidence),'') is not null
      and nullif(btrim(m.message_id),'') is not null
      and ((m.source_kind='email' and nullif(btrim(m.sender_email),'') is not null)
        or (m.source_kind='owner_upload' and m.sender_email is null and m.message_id like 'chat:_%'))
    for share of d for update of m;
  if not found then raise exception 'File and verify this rate confirmation in Intake first.' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text||':'||p_sha256,0));
  if exists(select from public.rr_lease_documents d where d.load_id=trip.id and d.kind='ratecon' and d.is_current and d.id<>p_document_id)
    or exists(select from public.rr_lease_mail_events e where e.carrier_user_id=auth.uid() and e.sha256=p_sha256 and e.load_id<>trip.id)
    or exists(select from public.rr_lease_ledger_entries where load_id=trip.id and source_kind='MANUAL' and status<>'VOID')
    or exists(select from rr_lease_private.step2c_mail_sources src
        join rr_lease_private.step2c_archives a on a.id=src.archive_id and a.carrier_user_id=src.carrier_user_id
        join rr_lease_private.intake_review r on r.carrier_user_id=src.carrier_user_id and r.source_ref=src.source_ref and r.attachment_ref=src.attachment_ref
        where src.carrier_user_id=auth.uid() and a.sha256=p_sha256 and r.resolved_at is null) then
    raise exception 'Check the original and any amendments in Intake first.' using errcode='22023';
  end if;
  -- Non-driver sources cannot use the driver-only approved_by columns.
  -- The existing immutable decision registry retains owner, time and amount.
  perform rr_lease_private.step3_decide(auth.uid(),'INVOICE_RATE',p_document_id,
    jsonb_build_object('loadId',trip.id,'sha256',p_sha256,'gross_cents',p_gross_cents,'deliveries',p_total),
    'Owner confirmed the agreed amount and delivery count against the signed rate confirmation.');
  update public.rr_lease_mail_events set verified_for_billing=true where id=event_id and not verified_for_billing;
  update rr_lease_private.pod_invoice_drafts set delivery_total=p_total,updated_at=clock_timestamp()
    where load_id=trip.id and delivery_total is null;
  return true;
end $$;

-- The same transaction checks the route, records an explicit driver-POD
-- decision, and links its evidence to just the selected delivery. A conflict
-- during coverage rolls back the decision, including the final-POD pointer.
create function public.rr_company_confirm_pod(p_load_id uuid,p_document_id uuid,p_sha256 text,
  p_delivery integer,p_total integer,p_previous_document_id uuid default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare trip public.rr_lease_loads; selected_stop text; approved boolean;
begin
  trip:=rr_lease_private.company_review_trip(p_load_id,p_total);
  select s->>'key' into selected_stop from rr_lease_private.route_stops(trip) s
    where s->>'kind'='delivery' and (s->>'number')::integer=p_delivery;
  if selected_stop is null then raise exception 'Choose a delivery on this load.' using errcode='22023'; end if;
  select m.verified_for_billing into approved from public.rr_lease_documents d
    join public.rr_lease_mail_events m on m.document_id=d.id and m.load_id=d.load_id and m.sha256=d.sha256
    join rr_lease_private.pod_mail_outbox q on q.document_id=d.id and q.load_id=d.load_id and q.carrier_user_id=m.carrier_user_id
    where d.id=p_document_id and d.load_id=trip.id and d.kind='pod' and d.is_current and d.is_ready
      and d.sha256=p_sha256 and p_sha256 ~ '^[a-f0-9]{64}$' and public.rr_lease_original_ready(d.id)
      and m.carrier_user_id=auth.uid() and m.source_kind='driver_upload' and m.rejected_at is null
      and q.assigned_upload and not q.addendum
    for share of d for update of m;
  if not found then raise exception 'Check the load assignment and current driver POD.' using errcode='22023'; end if;
  if exists(select from rr_lease_private.driver_stop_pods a where a.document_id=p_document_id
             and (a.load_id<>trip.id or a.stop_key<>selected_stop))
    or exists(select from (select distinct on (delivery) delivery,document_id from rr_lease_private.pod_delivery_links
      where load_id=trip.id order by delivery,revision desc) x where x.document_id=p_document_id and x.delivery<>p_delivery) then
    raise exception 'This file belongs to another delivery. Review the stop first.' using errcode='22023';
  end if;
  if approved then
    if not exists(select from rr_lease_private.step2b_pod_decisions z where z.document_id=p_document_id
      and z.carrier_user_id=auth.uid() and z.decision='APPROVE' and z.set_as_final=(p_delivery=p_total))
      or (p_delivery=p_total and trip.final_pod_id is distinct from p_document_id) then
      raise exception 'Check the existing final POD decision.' using errcode='22023';
    end if;
  else
    perform public.rr_lease_step2b_review_pod(p_document_id,true,p_delivery=p_total,
      format('Owner confirmed signed POD for delivery %s of %s on load %s.',p_delivery,p_total,trip.load_number));
  end if;
  return public.rr_lease_pod_cover_delivery(trip.id,p_delivery,p_total,p_document_id,p_previous_document_id);
end $$;
revoke all on function public.rr_company_confirm_rate(uuid,uuid,text,bigint,integer),
  public.rr_company_confirm_pod(uuid,uuid,text,integer,integer,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_confirm_rate(uuid,uuid,text,bigint,integer),
  public.rr_company_confirm_pod(uuid,uuid,text,integer,integer,uuid) to authenticated;
commit;
