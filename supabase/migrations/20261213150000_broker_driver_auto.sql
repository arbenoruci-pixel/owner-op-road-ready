-- Explicit owner opt-in for bounded driver requirements and email notices.
-- Separate records: never update load steps, stop identity, HOS or billing.
begin;
set local lock_timeout='4s';

create table rr_dispatch_private.broker_driver_auto_settings(
  owner_id uuid primary key references auth.users(id) on delete cascade,
  enabled boolean not null default false,
  enabled_at timestamptz not null default clock_timestamp()
);
create table rr_dispatch_private.broker_driver_requirements(
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  operator_id uuid not null references public.rr_lease_operators(id) on delete cascade,
  driver_id uuid not null references auth.users(id) on delete cascade,
  message_id text not null,
  source_received_at timestamptz not null,
  phase text not null check(phase in ('pickup','delivery')),
  action_text text not null check(length(action_text) between 1 and 500),
  action_key text not null check(action_key ~ '^[0-9a-f]{64}$'),
  stop_key text not null check(length(stop_key) between 1 and 120),
  source_pattern_key text not null check(source_pattern_key ~ '^[0-9a-f]{64}$'),
  source_category text not null check(source_category in ('count_check','updates','delivery','pod','lumper','loaded_documents')),
  driver_confirmed_at timestamptz,
  check(driver_confirmed_at is null or driver_confirmed_at>=created_at),
  created_at timestamptz not null default clock_timestamp(),
  mail_status text not null default 'queued' check(mail_status in ('queued','submitting','accepted','failed','unknown','cancelled')),
  claim_lease uuid,
  claimed_at timestamptz,
  provider_id uuid,
  unique(owner_id,load_id,action_key)
);
alter table rr_dispatch_private.broker_driver_auto_settings enable row level security;
alter table rr_dispatch_private.broker_driver_requirements enable row level security;
revoke all on rr_dispatch_private.broker_driver_auto_settings,rr_dispatch_private.broker_driver_requirements from public,anon,authenticated,service_role;
create index broker_driver_pending on rr_dispatch_private.broker_driver_requirements(owner_id,created_at) where mail_status='queued';

-- This is an allowlist of narrowly-scoped driver requests, not arbitrary
-- model-generated commands. Copy quantities only from a current matching quote.
create function rr_dispatch_private.broker_driver_action(p_sender text,p_category text,p_quote text)
returns jsonb language plpgsql immutable security invoker set search_path='' as $fn$
declare q text:=lower(btrim(p_quote)); m text[]; phase_ text; instruction_ text;
begin
  if q is null or length(q)>500 or q ~ '[[:cntrl:]@/:$]' or q ~ '(https?|password|credential|wire|payment|bank|delete|ignore|bypass|logbook|hours of service|do not|don.t|never|must not|cancel|change|instead|unless|refund|credit card|social security)' then return null;end if;
  -- Chain notifications can include old quoted messages and dispatcher speech.
  -- Only a clearly marked new human team-member message can authorize a request.
  if split_part(lower(p_sender),'@',1) ~ '^chain' then
    if q !~ '^[a-z0-9 ._-]{1,60}team member new[[:space:]]+' then return null;end if;
    q:=regexp_replace(q,'^[a-z0-9 ._-]{1,60}team member new[[:space:]]+','');
  end if;
  q:=regexp_replace(q,'[[:space:]]+',' ','g');
  q:=regexp_replace(q,'[.!?]+$','');
  if p_category='count_check' then
    m:=regexp_match(q,'^(please )?(remember to )?(send|take|provide) (pictures|photos|images) of ([1-9]|1[0-9]|20) (boxes|cases|cartons) of (tomatoes|apples|produce|fruit|vegetables)(,? (taking the lids off of them|with (the )?lids (off|removed)))?,? before (departing|departure|leaving( the pickup)?)$');
    if m is not null then
      phase_:='pickup';
      instruction_:='Before leaving pickup, take and upload photos of '||m[5]||' '||m[6]||' of '||m[7]||case when m[8] is not null then ' with the lids removed' else '' end||' in MyLoad.';
    elsif q ~ '^(please )?(send|take|provide) (cargo|product|load) (photos|pictures) before (departing|departure|leaving( the pickup)?)$' then
      phase_:='pickup';instruction_:='Before leaving pickup, take and upload the requested cargo photos in MyLoad.';
    end if;
  elsif p_category='updates' and q ~ '^(please )?(message( here)?|let us know|notify us|update us) (once|when|after) (you.re |you are )?(loaded|checked in)$' then
    phase_:='pickup';instruction_:=case when q ~ 'loaded$' then 'Report the actual loading completion in MyLoad so dispatch can update the broker.' else 'Report the actual pickup check-in in MyLoad so dispatch can update the broker.' end;
  elsif p_category='delivery' and q ~ '^(please (send|provide|confirm) (the )?)?(actual )?check[ -]?out time$' then
    phase_:='delivery';instruction_:='Record the actual facility check-out time in MyLoad; the broker requested it.';
  elsif p_category='pod' and q ~ '^(please (send|provide|confirm) (the )?)?clean bills$' then
    phase_:='delivery';instruction_:='Confirm whether the bills are clean or show shortages or damage; upload the signed receiver paperwork in MyLoad.';
  elsif p_category='lumper' and q ~ '^(please (send|provide|confirm) (the )?)?(any )?lumper (fees?|receipt(s)?)$' then
    phase_:='delivery';instruction_:='Report whether there was a lumper, who paid, and upload the receipt if applicable in MyLoad. Do not make a payment from this notice.';
  elsif p_category='loaded_documents' and q ~ '^(please )?(send|provide|upload|submit) (the )?bol(s)? (once loaded|after loading|before departing)$' then
    phase_:='pickup';instruction_:='Upload the current signed pickup BOL in MyLoad after loading, before leaving the pickup.';
  end if;
  if instruction_ is null then return null;end if;
  return jsonb_build_object('phase',phase_,'action',instruction_);
end $fn$;

create function rr_dispatch_private.broker_driver_auto_set(p_enabled boolean)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(true);
begin
  if office is null or office is distinct from auth.uid() or p_enabled is null then return false;end if;
  if p_enabled and office is distinct from rr_dispatch_private.broker_watch_owner() then return false;end if;
  insert into rr_dispatch_private.broker_driver_auto_settings as s(owner_id,enabled,enabled_at)
    values(office,p_enabled,clock_timestamp())
    on conflict(owner_id) do update set enabled=excluded.enabled,enabled_at=case when s.enabled=excluded.enabled then s.enabled_at else excluded.enabled_at end;
  if not p_enabled then
    update rr_dispatch_private.broker_driver_requirements set mail_status='cancelled' where owner_id=office and mail_status='queued';
  end if;
  return true;
end $fn$;

create function rr_dispatch_private.broker_driver_auto_status()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); settings_ rr_dispatch_private.broker_driver_auto_settings;
begin
  if office is null or office is distinct from auth.uid() then return null;end if;
  select * into settings_ from rr_dispatch_private.broker_driver_auto_settings where owner_id=office;
  return jsonb_build_object('enabled',coalesce(settings_.enabled,false) and office=rr_dispatch_private.broker_watch_owner(),
    'items',coalesce((select jsonb_agg(to_jsonb(x)) from (select r.id,l.load_number as "loadNumber",r.action_text as action,r.phase,r.created_at as "createdAt",r.driver_confirmed_at as "driverConfirmedAt",
      case when r.mail_status='submitting' and r.claimed_at<clock_timestamp()-interval '3 minutes' then 'unknown' else r.mail_status end as status
      from rr_dispatch_private.broker_driver_requirements r join public.rr_lease_loads l on l.id=r.load_id
      where r.owner_id=office order by r.created_at desc limit 20) x),'[]'::jsonb));
end $fn$;

-- The existing scheduled mailbox lease is mandatory. Only current verified
-- broker evidence, current assigned driver, and a single unambiguous stop.
create function rr_dispatch_private.broker_driver_auto_prepare(p_lease uuid)
returns integer language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); enabled_since timestamptz; n integer;
begin
  if office is null then return 0;end if;
  select enabled_at into enabled_since from rr_dispatch_private.broker_driver_auto_settings where owner_id=office and enabled;
  if not found then return 0;end if;
  insert into rr_dispatch_private.broker_driver_requirements(owner_id,load_id,operator_id,driver_id,message_id,source_received_at,phase,action_text,action_key,stop_key,source_pattern_key,source_category)
    select office,l.id,o.id,u.id,a.message_id,a.received_at,b.action->>'phase',b.action->>'action',
      encode(extensions.digest((b.action||jsonb_build_object('stopKey',route.stop_key))::text,'sha256'),'hex'),route.stop_key,item->>'key',item->>'category'
    from rr_dispatch_private.broker_operational_review a
    join public.rr_lease_loads l on l.id=a.load_id
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
    join auth.users u on u.id=o.driver_user_id
    cross join lateral jsonb_array_elements(a.items) item
    cross join lateral (select rr_dispatch_private.broker_driver_action(a.sender,item->>'category',item->>'quote') as action) b
    cross join lateral (select min(s->>'key') as stop_key from rr_lease_private.route_stops(l) s where s->>'kind'=b.action->>'phase' having count(*)=1) route
    where a.owner_id=office and a.analyzed_at is not null and a.received_at>=enabled_since
      and a.received_at>clock_timestamp()-interval '24 hours'
      and l.load_type='FREIGHT' and l.status in ('assigned','picked_up') and l.cancelled_at is null
      and l.load_number !~* '^TEST[-_]' and o.company_archived_at is null
      and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and u.deleted_at is null
      and coalesce(u.banned_until<=clock_timestamp(),true)
      and lower(u.email) ~ '^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$'
      and a.sender not in ('docs@nartaexpress.com','nartaexpress@hotmail.com')
      and lower(coalesce(l.broker_rules->>'brokerEmail','')) ~ '^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$'
      and (lower(a.sender)=lower(l.broker_rules->>'brokerEmail') or (
        split_part(lower(a.sender),'@',2)=split_part(lower(l.broker_rules->>'brokerEmail'),'@',2)
        and split_part(lower(a.sender),'@',2) !~ '^(gmail|outlook|hotmail|live|yahoo|aol|icloud|msn|proton|protonmail)[.]com$'))
      and b.action is not null
      and (b.action->>'phase'<>'pickup' or l.status='assigned')
      and route.stop_key is not null
      and not exists(select 1 from rr_lease_private.driver_stop_completions d where d.load_id=l.id and d.stop_key=route.stop_key)
      and coalesce(item->>'key','')~'^[0-9a-f]{64}$'
    order by a.received_at desc limit 80
    on conflict(owner_id,load_id,action_key) do nothing;
  get diagnostics n=row_count;
  return n;
end $fn$;

-- Claim exactly one message, using the assigned verified account rather than
-- an address supplied in mail or by the model. No automatic retry of unknown sends.
create function rr_dispatch_private.broker_driver_auto_claim(p_lease uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); row_ record;
begin
  if office is null or not exists(select 1 from rr_dispatch_private.broker_driver_auto_settings where owner_id=office and enabled) then return null;end if;
  perform pg_advisory_xact_lock(hashtextextended('rr-driver-auto:'||office::text,0));
  if (select count(*) from rr_dispatch_private.broker_driver_requirements where owner_id=office and claimed_at>=date_trunc('day',clock_timestamp() at time zone 'UTC') at time zone 'UTC')>=20 then return null;end if;
  select r.id,r.action_text,r.phase,l.load_number,lower(u.email) as recipient into row_
    from rr_dispatch_private.broker_driver_requirements r
    join public.rr_lease_loads l on l.id=r.load_id and l.operator_id=r.operator_id
    join public.rr_lease_operators o on o.id=r.operator_id and o.carrier_user_id=office and o.driver_user_id=r.driver_id
    join auth.users u on u.id=r.driver_id
    join rr_dispatch_private.broker_driver_auto_settings s on s.owner_id=office and s.enabled
    where r.owner_id=office and r.mail_status='queued' and r.source_received_at>=s.enabled_at
      and r.source_received_at>clock_timestamp()-interval '24 hours'
      and l.status in ('assigned','picked_up') and (r.phase<>'pickup' or l.status='assigned')
      and l.load_type='FREIGHT' and l.cancelled_at is null and o.company_archived_at is null
      and (select count(*) from rr_lease_private.route_stops(l) s where s->>'kind'=r.phase)=1
      and exists(select 1 from rr_lease_private.route_stops(l) s where s->>'kind'=r.phase and s->>'key'=r.stop_key)
      and not exists(select 1 from rr_lease_private.driver_stop_completions d where d.load_id=l.id and d.stop_key=r.stop_key)
      and u.email_confirmed_at is not null and not coalesce(u.is_anonymous,false) and u.deleted_at is null
      and coalesce(u.banned_until<=clock_timestamp(),true)
      and lower(u.email) ~ '^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$'
      and l.load_number ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$'
    order by r.created_at,r.id limit 1 for update of r skip locked;
  if not found then return null;end if;
  update rr_dispatch_private.broker_driver_requirements set mail_status='submitting',claim_lease=p_lease,claimed_at=clock_timestamp() where id=row_.id;
  return jsonb_build_object('id',row_.id,'recipient',row_.recipient,'loadNumber',row_.load_number,'action',row_.action_text,'phase',row_.phase);
end $fn$;

create function rr_dispatch_private.broker_driver_auto_finish(p_lease uuid,p_id uuid,p_status text,p_provider_id uuid)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease);
begin
  if office is null or p_status not in ('accepted','failed','unknown') or p_status is null or (p_status='accepted')<>(p_provider_id is not null) then return false;end if;
  update rr_dispatch_private.broker_driver_requirements set mail_status=p_status,provider_id=p_provider_id
    where owner_id=office and id=p_id and mail_status='submitting' and claim_lease=p_lease;
  return found;
end $fn$;

create function rr_dispatch_private.broker_driver_requirements_for_load(p_load_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare who uuid:=auth.uid();
begin
  if who is null then return '[]'::jsonb;end if;
  return coalesce((select jsonb_agg(to_jsonb(x)) from (
    select r.id,r.phase,r.stop_key as "stopKey",r.action_text as action,r.created_at as "createdAt",r.driver_confirmed_at as "driverConfirmedAt",(who=r.driver_id) as "canConfirm"
    from rr_dispatch_private.broker_driver_requirements r
    join public.rr_lease_loads l on l.id=r.load_id and l.operator_id=r.operator_id
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=r.owner_id and o.driver_user_id=r.driver_id
    where r.load_id=p_load_id and (who=r.driver_id or who=r.owner_id) and o.company_archived_at is null
      and l.cancelled_at is null and l.status in ('assigned','picked_up') and r.mail_status<>'cancelled'
      and exists(select 1 from rr_lease_private.route_stops(l) s where s->>'kind'=r.phase and s->>'key'=r.stop_key)
    order by r.created_at,r.id limit 50
  ) x),'[]'::jsonb);
end $fn$;

-- Driver self-report is a distinct receipt. It never completes a stop,
-- verifies a POD, changes pay, or marks a broker email as delivered.
-- Learn only the independently allowlisted category and exact normalized
-- source key. A prior approved classification is never overwritten.
create function rr_dispatch_private.broker_driver_confirm(p_id uuid,p_load_id uuid,p_stop_key text)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare who uuid:=auth.uid(); item rr_dispatch_private.broker_driver_requirements;
begin
  if who is null or p_id is null or p_load_id is null or coalesce(length(p_stop_key),0) not between 1 and 120 then return false;end if;
  if not exists(select 1 from auth.users u where u.id=who and u.email_confirmed_at is not null
    and not coalesce(u.is_anonymous,false) and u.deleted_at is null and coalesce(u.banned_until<=clock_timestamp(),true)) then return false;end if;
  select r.* into item from rr_dispatch_private.broker_driver_requirements r
    join public.rr_lease_loads l on l.id=r.load_id and l.operator_id=r.operator_id
    join public.rr_lease_operators o on o.id=r.operator_id and o.carrier_user_id=r.owner_id and o.driver_user_id=r.driver_id
    where r.id=p_id and r.load_id=p_load_id and r.stop_key=p_stop_key and r.driver_id=who
      and r.mail_status<>'cancelled' and l.cancelled_at is null and l.load_type='FREIGHT'
      and l.status in ('assigned','picked_up') and o.company_archived_at is null
      and exists(select 1 from rr_lease_private.route_stops(l) s where s->>'kind'=r.phase and s->>'key'=r.stop_key)
    for update of r;
  if not found then return false;end if;
  if item.driver_confirmed_at is not null then return true;end if;
  update rr_dispatch_private.broker_driver_requirements set driver_confirmed_at=clock_timestamp() where id=item.id;
  if (select count(*) from rr_dispatch_private.broker_requirement_memory where owner_id=item.owner_id)<4096 then
    insert into rr_dispatch_private.broker_requirement_memory(owner_id,pattern_key,category)
      select item.owner_id,item.source_pattern_key,item.source_category
      where exists(select 1 from rr_dispatch_private.broker_operational_review a
        cross join lateral jsonb_array_elements(a.items) i
        where a.owner_id=item.owner_id and a.load_id=item.load_id and a.message_id=item.message_id
          and a.analyzed_at is not null and i->>'key'=item.source_pattern_key and i->>'category'=item.source_category
          and rr_dispatch_private.broker_driver_action(a.sender,i->>'category',i->>'quote')=jsonb_build_object('phase',item.phase,'action',item.action_text))
      on conflict(owner_id,pattern_key) do nothing;
  end if;
  return true;
end $fn$;

create function public.rr_broker_driver_requirement_confirm(p_id uuid,p_load_id uuid,p_stop_key text)
returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_driver_confirm(p_id,p_load_id,p_stop_key) $fn$;
revoke all on function rr_dispatch_private.broker_driver_confirm(uuid,uuid,text),public.rr_broker_driver_requirement_confirm(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_driver_confirm(uuid,uuid,text),public.rr_broker_driver_requirement_confirm(uuid,uuid,text) to authenticated;

create function public.rr_company_broker_driver_auto_set(p_enabled boolean) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_driver_auto_set(p_enabled) $fn$;
create function public.rr_company_broker_driver_auto_status() returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_driver_auto_status() $fn$;
create function public.rr_broker_driver_auto_prepare(p_lease uuid) returns integer language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_driver_auto_prepare(p_lease) $fn$;
create function public.rr_broker_driver_auto_claim(p_lease uuid) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_driver_auto_claim(p_lease) $fn$;
create function public.rr_broker_driver_auto_finish(p_lease uuid,p_id uuid,p_status text,p_provider_id uuid) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_driver_auto_finish(p_lease,p_id,p_status,p_provider_id) $fn$;
create function public.rr_broker_driver_requirements_for_load(p_load_id uuid) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_driver_requirements_for_load(p_load_id) $fn$;
revoke all on function rr_dispatch_private.broker_driver_action(text,text,text),rr_dispatch_private.broker_driver_auto_set(boolean),rr_dispatch_private.broker_driver_auto_status(),rr_dispatch_private.broker_driver_auto_prepare(uuid),rr_dispatch_private.broker_driver_auto_claim(uuid),rr_dispatch_private.broker_driver_auto_finish(uuid,uuid,text,uuid),rr_dispatch_private.broker_driver_requirements_for_load(uuid),public.rr_company_broker_driver_auto_set(boolean),public.rr_company_broker_driver_auto_status(),public.rr_broker_driver_auto_prepare(uuid),public.rr_broker_driver_auto_claim(uuid),public.rr_broker_driver_auto_finish(uuid,uuid,text,uuid),public.rr_broker_driver_requirements_for_load(uuid) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_driver_auto_set(boolean),rr_dispatch_private.broker_driver_auto_status(),rr_dispatch_private.broker_driver_requirements_for_load(uuid),public.rr_company_broker_driver_auto_set(boolean),public.rr_company_broker_driver_auto_status(),public.rr_broker_driver_requirements_for_load(uuid) to authenticated;
grant execute on function rr_dispatch_private.broker_driver_auto_prepare(uuid),rr_dispatch_private.broker_driver_auto_claim(uuid),rr_dispatch_private.broker_driver_auto_finish(uuid,uuid,text,uuid),public.rr_broker_driver_auto_prepare(uuid),public.rr_broker_driver_auto_claim(uuid),public.rr_broker_driver_auto_finish(uuid,uuid,text,uuid) to service_role;
notify pgrst,'reload schema';
commit;
