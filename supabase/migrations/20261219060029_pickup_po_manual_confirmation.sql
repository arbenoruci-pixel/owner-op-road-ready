-- Keep the driver's paper check separate from the automatic comparison.
-- Historical office resolutions remain office resolutions.
alter table rr_ai_private.po_notices
  add column confirmed_by uuid,
  add column confirmed_at timestamptz,
  add column confirmed_name text,
  add column confirmed_revision text,
  add constraint po_driver_attestation check (
    (confirmed_by is null and confirmed_at is null and confirmed_name is null and confirmed_revision is null)
    or (confirmed_by is not null and confirmed_by=driver_id and confirmed_at is not null
        and confirmed_name is not null and confirmed_revision is not null and resolved_at is not null)
  );

-- Withdraw a queued ticket, including failed retries, without rewriting
-- accepted receipts or a provider request which has already been claimed.
create function rr_ai_private.po_notice_close() returns trigger
language plpgsql set search_path='' as $$
begin
  if new.resolved_at is not null and new.status in ('queued','failed') then
    new.status:='obsolete';
    new.ticket_hash:=null;
    new.changed_at:=clock_timestamp();
  end if;
  return new;
end $$;
revoke all on function rr_ai_private.po_notice_close() from public,anon,authenticated;
create trigger po_notice_resolved before insert or update on rr_ai_private.po_notices
  for each row execute function rr_ai_private.po_notice_close();

-- The version seen on the phone also binds the authenticated assignment,
-- submitted BOLs, current rate confirmation and the exact server result.
create function rr_ai_private.po_revision(s rr_ai_private.po_submissions)
returns text language sql stable set search_path='' as $$
  select encode(extensions.digest(jsonb_build_array(s.load_id,s.stop_key,s.driver_id,s.owner_id,s.bol_ids,
    extract(epoch from s.submitted_at),extract(epoch from s.updated_at),s.result,
    (select jsonb_agg(jsonb_build_array(d.id,d.sha256) order by d.id)
      from public.rr_lease_documents d
      where d.load_id=s.load_id and d.kind='ratecon' and d.is_ready and d.is_current and d.operator_visible)
    )::text,'sha256'),'hex')
$$;
revoke all on function rr_ai_private.po_revision(rr_ai_private.po_submissions) from public,anon,authenticated;

-- A different submitted packet starts in "checking". Even when both packets
-- produce the same warning, do not inherit the first packet's notice. A
-- repeat refresh of unchanged evidence keeps its existing fingerprint.
CREATE OR REPLACE FUNCTION rr_ai_private.po_refresh(p_load uuid, p_stop text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare s rr_ai_private.po_submissions; result_ jsonb; notice uuid;
begin
  select * into s from rr_ai_private.po_submissions
    where load_id=p_load and stop_key=p_stop for update;
  if not found then return;end if;
  result_:=rr_ai_private.po_current(s);
  if (s.result-'reviewKey') is distinct from result_ or exists (
    select 1 from rr_ai_private.po_notices n where n.load_id=p_load and n.stop_key=p_stop
      and n.driver_id=s.driver_id and n.fingerprint=extensions.digest(s.result::text,'sha256')
      and n.confirmed_revision is not null and n.confirmed_revision<>rr_ai_private.po_revision(s)
  ) then
    if result_->>'status' in ('missing','unclear') then
      result_:=result_||jsonb_build_object('reviewKey',gen_random_uuid());
    end if;
    update rr_ai_private.po_submissions set result=result_,updated_at=clock_timestamp()
      where load_id=p_load and stop_key=p_stop;
  else
    result_:=s.result;
  end if;
  if result_->>'status' in ('missing','unclear') and s.submitted_at>now()-interval '90 minutes' then
    insert into rr_ai_private.po_notices(load_id,stop_key,driver_id,fingerprint)
      values(p_load,p_stop,s.driver_id,extensions.digest(result_::text,'sha256'))
      on conflict do nothing returning id into notice;
    if notice is not null then perform rr_ai_private.po_dispatch(notice);end if;
  end if;
end $function$;

-- Both sides can read the receipt. Do not present an office dismissal as
-- either a driver action or a positive scan match.
create or replace function public.rr_pickup_po_status(p_load_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  with scope as (
    select l.id,o.carrier_user_id as owner_id,o.driver_user_id as driver_id,
      l.status in ('assigned','picked_up') and l.load_type='FREIGHT'
      and l.load_number !~* '^TEST[-_]' and not exists(
        select 1 from rr_lease_private.ratecon_test_loads t where t.load_id=l.id) as active
    from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id=l.operator_id and o.company_archived_at is null and o.workspace_kind='leased'
    join rr_dispatch_private.po_check_drivers p on p.owner_id=o.carrier_user_id and p.driver_id=o.driver_user_id
    where l.id=p_load_id and l.cancelled_at is null and auth.uid() in (p.owner_id,p.driver_id)
  ), items as (
    select s.*,w.active,rr_ai_private.po_revision(s) as revision,n.confirmed_at,n.confirmed_name,
      n.confirmed_revision,n.resolved_at
    from scope w join rr_ai_private.po_submissions s
      on s.load_id=w.id and s.driver_id=w.driver_id and s.owner_id=w.owner_id
    join public.rr_lease_loads l on l.id=s.load_id
    left join rr_ai_private.po_notices n on n.load_id=s.load_id and n.stop_key=s.stop_key
      and n.driver_id=s.driver_id and n.fingerprint=extensions.digest(s.result::text,'sha256')
    where exists(select from rr_lease_private.route_stops(l) st where st->>'kind'='pickup' and st->>'key'=s.stop_key)
  )
  select case when exists(select from scope) then coalesce(jsonb_agg(
    (result-'reviewKey')||jsonb_build_object('stopKey',stop_key,'updatedAt',updated_at,
      'revision',revision,'canConfirm',false)||
    case when confirmed_revision=revision then jsonb_build_object('status','manual',
      'confirmedAt',confirmed_at,'confirmedBy',confirmed_name)
    when result->>'status' in ('missing','unclear') then jsonb_build_object(
      'status',case when resolved_at is not null and confirmed_at is null and resolved_at>=updated_at
          then 'dismissed' else result->>'status' end,
      'canConfirm',active and auth.uid()=driver_id and driver_id<>owner_id and confirmed_revision is null)
    else '{}'::jsonb end order by updated_at desc),'[]'::jsonb) else null end from items
$$;

create function public.rr_confirm_pickup_pos(p_load_id uuid,p_stop_key text,p_revision text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  s rr_ai_private.po_submissions;
  named text;
  stamp timestamptz;
  receipt jsonb;
begin
  if actor is null or p_revision is null or p_revision !~ '^[a-f0-9]{64}$' then return null; end if;
  select v.* into s from rr_ai_private.po_submissions v
    where v.load_id=p_load_id and v.stop_key=p_stop_key and v.driver_id=actor and v.owner_id<>actor
    for update;
  if not found or coalesce(s.result->>'status','') not in ('missing','unclear')
     or rr_ai_private.po_revision(s) is distinct from p_revision then return null; end if;

  select coalesce(nullif(btrim(o.driver_name),''),'Driver') into named
    from public.rr_lease_loads l
    join public.rr_lease_operators o on o.id=l.operator_id and o.company_archived_at is null and o.workspace_kind='leased'
    join rr_dispatch_private.po_check_drivers p on p.owner_id=o.carrier_user_id and p.driver_id=o.driver_user_id
    where l.id=s.load_id and p.owner_id=s.owner_id and p.driver_id=actor
      and l.status in ('assigned','picked_up') and l.cancelled_at is null and l.load_type='FREIGHT'
      and l.load_number !~* '^TEST[-_]'
      and not exists(select 1 from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
      and exists(select from rr_lease_private.route_stops(l) st where st->>'kind'='pickup' and st->>'key'=s.stop_key)
    for share of l,o,p;
  if not found or rr_ai_private.po_current(s) is distinct from (s.result-'reviewKey') then return null; end if;

  stamp:=clock_timestamp();
  insert into rr_ai_private.po_notices as n(load_id,stop_key,driver_id,fingerprint,status,
      resolved_at,confirmed_by,confirmed_at,confirmed_name,confirmed_revision)
    values(s.load_id,s.stop_key,actor,extensions.digest(s.result::text,'sha256'),'obsolete',
      stamp,actor,stamp,named,p_revision)
    on conflict(load_id,stop_key,driver_id,fingerprint) do update
      set resolved_at=coalesce(n.resolved_at,excluded.resolved_at),
          confirmed_by=excluded.confirmed_by,confirmed_at=excluded.confirmed_at,
          confirmed_name=excluded.confirmed_name,confirmed_revision=excluded.confirmed_revision
      where n.confirmed_revision is null;
  select j into receipt from jsonb_array_elements(public.rr_pickup_po_status(s.load_id)) j
    where j->>'stopKey'=s.stop_key and j->>'revision'=p_revision and j->>'status'='manual';
  return receipt;
end $$;
revoke all on function public.rr_confirm_pickup_pos(uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_confirm_pickup_pos(uuid,text,text) to authenticated;
notify pgrst, 'reload schema';
