-- Read-only observation of existing workflows; no financial, load, email,
-- document or HOS mutations and no AI provider calls. Every learned outcome
-- requires an explicit positive state for the same evidence identity.
begin;
set local lock_timeout='4s';

create table rr_ai_private.health_state(
  owner_id uuid primary key references auth.users(id) on delete cascade,
  started_at timestamptz not null default clock_timestamp(),
  last_scan timestamptz,
  observations integer not null default 0,
  truncated boolean not null default false
);
create table rr_ai_private.health_cases(
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  module text not null,
  source_id uuid not null,
  load_id uuid,
  reason text not null,
  state text not null check(state in ('open','recovered')),
  episode integer not null default 1 check(episode>0),
  first_seen timestamptz not null,
  last_seen timestamptz not null,
  recovered_at timestamptz,
  proof text,
  unique(owner_id,module,source_id),
  check((state='recovered')=(recovered_at is not null and proof is not null))
);
create table rr_ai_private.health_recoveries(
  case_id uuid not null references rr_ai_private.health_cases(id) on delete cascade,
  episode integer not null,
  owner_id uuid not null references auth.users(id) on delete cascade,
  module text not null,
  reason text not null,
  proof text not null,
  verified_at timestamptz not null,
  primary key(case_id,episode)
);
create index health_cases_owner on rr_ai_private.health_cases(owner_id,state,last_seen desc);
create index health_recovery_owner on rr_ai_private.health_recoveries(owner_id,module,reason,verified_at desc);
alter table rr_ai_private.health_state enable row level security;
alter table rr_ai_private.health_cases enable row level security;
alter table rr_ai_private.health_recoveries enable row level security;
revoke all on rr_ai_private.health_state,rr_ai_private.health_cases,rr_ai_private.health_recoveries from public,anon,authenticated,service_role;

-- Proof values intentionally describe what the underlying receipt establishes,
-- rather than claiming that a recipient read an email or that a bill was paid.
-- Driver notice checks are optional during the additive backend rollout.
-- Missing automation tables are not mistaken for completed notices.
create function rr_ai_private.health_driver_notice_observations(p_owner uuid,p_now timestamptz)
returns table(module text,source_id uuid,load_id uuid,reason text,proof text)
language plpgsql stable security invoker set search_path='' as $fn$
begin
  if to_regclass('rr_dispatch_private.broker_driver_requirements') is null then return;end if;
  return query select 'driver_notice'::text,r.id,r.load_id,
    case when r.mail_status in ('failed','unknown') then r.mail_status when r.mail_status='submitting' and r.claimed_at<p_now-interval '3 minutes' then 'stale_submission'
         when r.mail_status='queued' and r.created_at<p_now-interval '30 minutes' then 'queued_notice' end,
    case when r.mail_status='accepted' and r.provider_id is not null then 'driver_notice_accepted' end
  from rr_dispatch_private.broker_driver_requirements r
  join public.rr_lease_loads l on l.id=r.load_id
  join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner
  where r.owner_id=p_owner and o.company_archived_at is null and l.load_type='FREIGHT' and l.cancelled_at is null
    and l.load_number !~* '^TEST[-_]' and (r.created_at>=p_now-interval '14 days' or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='driver_notice' and h.source_id=r.id and h.state='open'));
end $fn$;

create function rr_ai_private.health_observations(p_owner uuid,p_now timestamptz)
returns table(module text,source_id uuid,load_id uuid,reason text,proof text)
language sql stable security invoker set search_path='' as $fn$
with mine as materialized (
  select l.id from public.rr_lease_loads l
  join public.rr_lease_operators o on o.id=l.operator_id
  where o.carrier_user_id=p_owner and o.company_archived_at is null
    and l.load_type='FREIGHT' and l.cancelled_at is null and l.load_number !~* '^TEST[-_]'
), confirmed_resends as materialized (
  select d.previous_claim_id,d.load_id,max(r.changed_at) delivered_at
  from rr_lease_private.company_invoice_resend_drafts d
  join mine m on m.id=d.load_id
  join public.rr_lease_factoring f on f.load_id=d.load_id and f.claim_id=d.claim_id and f.status in ('sent','funded')
  join rr_lease_private.company_resend_invoice_receipts r on r.load_id=d.load_id and r.claim_id=d.claim_id
  where d.owner_id=p_owner and d.previous_claim_id is not null and d.status='sent' and r.provider_status='delivered'
  group by d.previous_claim_id,d.load_id
), bounces as materialized (
  select b.claim_id,b.load_id,max(b.received_at) bounced_at
  from rr_lease_private.company_invoice_bounce_evidence b join mine m on m.id=b.load_id
  group by b.claim_id,b.load_id
), invoices as materialized (
  select r.claim_id,r.load_id,r.provider_status,r.submitted_at,r.changed_at,b.bounced_at
  from rr_lease_private.company_resend_invoice_receipts r join mine m on m.id=r.load_id
  left join bounces b on b.claim_id=r.claim_id and b.load_id=r.load_id
  union all
  select b.claim_id,b.load_id,null::text,null::timestamptz,null::timestamptz,b.bounced_at
  from bounces b where not exists(select 1 from rr_lease_private.company_resend_invoice_receipts r where r.claim_id=b.claim_id and r.load_id=b.load_id)
), candidates as (
  select 'invoice_delivery'::text module,r.claim_id source_id,r.load_id,
    case when r.bounced_at is not null then 'bounce_recorded'
         when r.provider_status in ('delayed','bounced','complained') then r.provider_status
         when r.provider_status='submitted' and r.submitted_at<p_now-interval '2 hours' then 'awaiting_provider' end reason,
    case when exists(select 1 from confirmed_resends x where x.previous_claim_id=r.claim_id and x.load_id=r.load_id
            and x.delivered_at>greatest(r.bounced_at,r.changed_at)) then 'linked_resend_delivered'
         when r.provider_status='delivered' and r.bounced_at is null then 'provider_delivered' end proof
  from invoices r
  where greatest(r.changed_at,r.bounced_at)>=p_now-interval '30 days'
    or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='invoice_delivery' and h.source_id=r.claim_id and h.state='open')
  union all
  select 'pickup_mail',r.id,r.load_id,
    case when r.status in ('review','retry') then r.status when r.status in ('preparing','sending') and r.changed_at<p_now-interval '15 minutes' then 'stale_submission' end,
    case when r.status='accepted' then 'existing_packet_accepted' end
  from rr_lease_private.pickup_mail_packets r join mine m on m.id=r.load_id
  where r.source='app' and (r.changed_at>=p_now-interval '14 days' or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='pickup_mail' and h.source_id=r.id and h.state='open'))
  union all
  select 'pod_mail',r.document_id,r.load_id,
    case when r.status in ('review','retry') then r.status when r.status in ('pending','processing','sending') and r.changed_at<p_now-interval '15 minutes' then 'stale_submission' end,
    case when r.status='accepted' then 'existing_notice_accepted' end
  from rr_lease_private.pod_mail_outbox r join mine m on m.id=r.load_id
  where r.carrier_user_id=p_owner and (r.changed_at>=p_now-interval '14 days' or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='pod_mail' and h.source_id=r.document_id and h.state='open'))
  union all
  select 'broker_arrival',r.id,r.load_id,
    case when r.broker_status in ('missing','review','retry') then r.broker_status when r.broker_status in ('pending','processing','sending') and r.arrived_at<p_now-interval '15 minutes' then 'stale_submission' end,
    case when r.broker_status='accepted' then 'existing_arrival_accepted' end
  from rr_lease_private.driver_stop_arrivals r join mine m on m.id=r.load_id
  where r.carrier_user_id=p_owner and (r.arrived_at>=p_now-interval '14 days' or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='broker_arrival' and h.source_id=r.id and h.state='open'))
  union all
  select 'lumper_request',r.id,r.load_id,
    case when r.status in ('review','retry') then r.status when r.status in ('pending','sending') and r.changed_at<p_now-interval '15 minutes' then 'stale_submission' end,
    case when r.status='accepted' then 'existing_rate_request_accepted' end
  from rr_lease_private.lumper_rate_requests r join mine m on m.id=r.load_id
  where r.changed_at>=p_now-interval '14 days' or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='lumper_request' and h.source_id=r.id and h.state='open')
  union all
  select n.module,n.source_id,n.load_id,n.reason,n.proof from rr_ai_private.health_driver_notice_observations(p_owner,p_now) n
  union all
  select 'ai_usage',r.id,null::uuid,
    case when r.settled_at is null and r.created_at<p_now-interval '10 minutes' then 'usage_unverified' end,
    case when r.settled_at is not null then 'usage_reconciled' end
  from rr_ai_private.reservations r
  where r.owner_id=p_owner and (r.created_at>=p_now-interval '35 days' or exists(select 1 from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='ai_usage' and h.source_id=r.id and h.state='open'))
  union all
  select 'broker_watch',p_owner,null::uuid,
    case when w.error_code is not null then 'mailbox_error'
         when w.last_success is null or w.next_run<p_now-interval '30 minutes' then 'checkpoint_stale' end,
    case when w.error_code is null and w.last_success is not null and w.next_run>=p_now-interval '30 minutes'
      and w.last_success>coalesce((select h.first_seen from rr_ai_private.health_cases h where h.owner_id=p_owner and h.module='broker_watch' and h.source_id=p_owner and h.state='open'),'-infinity'::timestamptz) then 'new_mailbox_checkpoint' end
  from rr_dispatch_private.broker_watch_state w
  where w.owner_id=p_owner and exists(select 1 from rr_dispatch_private.broker_watch_authorization a where a.owner_id=p_owner)
)
select distinct on (c.module,c.source_id) c.module,c.source_id,c.load_id,
  case when c.proof is null then c.reason end,c.proof
from candidates c
where c.source_id is not null and (c.reason is not null or c.proof is not null)
order by c.module,c.source_id,(c.proof is not null) desc,c.reason,c.proof
$fn$;

create function rr_ai_private.refresh_health(p_owner uuid)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare stamp timestamptz:=clock_timestamp(); r record; old rr_ai_private.health_cases; observed int:=0; clipped boolean:=false;
begin
  if p_owner is null or not exists(select 1 from auth.users u where u.id=p_owner and u.email_confirmed_at is not null
    and not coalesce((to_jsonb(u)->>'is_anonymous')::boolean,false) and to_jsonb(u)->>'deleted_at' is null
    and coalesce((to_jsonb(u)->>'banned_until')::timestamptz<=clock_timestamp(),true)) then return false;end if;
  if not pg_try_advisory_xact_lock(hashtextextended('narta-health:'||p_owner::text,0)) then return false;end if;
  for r in select * from rr_ai_private.health_observations(p_owner,stamp)
    order by (reason is not null) desc,module,source_id limit 2001
  loop
    observed:=observed+1;
    if observed>2000 then clipped:=true;exit;end if;
    select * into old from rr_ai_private.health_cases where owner_id=p_owner and module=r.module and source_id=r.source_id;
    if r.reason is not null then
      insert into rr_ai_private.health_cases as h(owner_id,module,source_id,load_id,reason,state,first_seen,last_seen)
        values(p_owner,r.module,r.source_id,r.load_id,r.reason,'open',stamp,stamp)
      on conflict(owner_id,module,source_id) do update set
        reason=excluded.reason,load_id=excluded.load_id,state='open',
        episode=case when h.state='recovered' then h.episode+1 else h.episode end,
        first_seen=case when h.state='recovered' then stamp else h.first_seen end,
        last_seen=stamp,recovered_at=null,proof=null;
    elsif r.proof is not null and old.id is not null and old.state='open' and old.first_seen<stamp then
      insert into rr_ai_private.health_recoveries(case_id,episode,owner_id,module,reason,proof,verified_at)
        values(old.id,old.episode,p_owner,old.module,old.reason,r.proof,stamp) on conflict do nothing;
      update rr_ai_private.health_cases set state='recovered',recovered_at=stamp,last_seen=stamp,proof=r.proof where id=old.id;
    end if;
  end loop;
  insert into rr_ai_private.health_state(owner_id,last_scan,observations,truncated) values(p_owner,stamp,least(observed,2000),clipped)
    on conflict(owner_id) do update set last_scan=excluded.last_scan,observations=excluded.observations,truncated=excluded.truncated;
  return true;
end $fn$;

-- An owner may refresh diagnostics even without an AI key. After the first
-- check (or explicit AI provisioning) a single DB job keeps checking.
create function rr_ai_private.health_tick()
returns integer language plpgsql security definer set search_path='' as $fn$
declare who uuid; n int:=0;
begin
  for who in select owner_id from rr_ai_private.health_state union select owner_id from rr_ai_private.control
  loop
    if rr_ai_private.refresh_health(who) then n:=n+1;end if;
  end loop;
  return n;
end $fn$;
create function rr_ai_private.company_health_refresh()
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false);
begin
  if office is null or office is distinct from auth.uid() then return false;end if;
  return rr_ai_private.refresh_health(office);
end $fn$;
create function rr_ai_private.company_health_status()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); h rr_ai_private.health_state; issues jsonb; learned jsonb; open_count bigint;
begin
  if office is null or office is distinct from auth.uid() then raise exception 'Company owner required' using errcode='42501';end if;
  select * into h from rr_ai_private.health_state where owner_id=office;
  select count(*) into open_count from rr_ai_private.health_cases where owner_id=office and state='open';
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into issues from (
    select c.id,c.module,c.reason,c.load_id as "loadId",l.load_number as "loadNumber",c.first_seen as "firstSeen",c.last_seen as "lastSeen",
      (h.last_scan is not null and c.last_seen<h.last_scan) as "sourceNotRechecked",
      (select count(*) from rr_ai_private.health_recoveries r where r.owner_id=office and r.module=c.module and r.reason=c.reason) as "previousRecoveries"
    from rr_ai_private.health_cases c left join public.rr_lease_loads l on l.id=c.load_id
    where c.owner_id=office and c.state='open' order by c.last_seen desc,c.id limit 30
  ) x;
  select coalesce(jsonb_agg(to_jsonb(x)),'[]') into learned from (
    select module,reason,proof,count(*) as recoveries,max(verified_at) as "lastVerifiedAt"
    from rr_ai_private.health_recoveries where owner_id=office group by module,reason,proof order by max(verified_at) desc limit 40
  ) x;
  return jsonb_build_object('lastScan',h.last_scan,'truncated',coalesce(h.truncated,false),'observations',coalesce(h.observations,0),'openCount',open_count,'issues',issues,'learned',learned,
    'verifiedRecoveries',(select count(*) from rr_ai_private.health_recoveries where owner_id=office));
end $fn$;
create function public.rr_company_health_refresh() returns boolean language sql security invoker set search_path='' as $fn$ select rr_ai_private.company_health_refresh() $fn$;
create function public.rr_company_health_status() returns jsonb language sql security invoker set search_path='' as $fn$ select rr_ai_private.company_health_status() $fn$;
revoke all on function rr_ai_private.health_driver_notice_observations(uuid,timestamptz),rr_ai_private.health_observations(uuid,timestamptz),rr_ai_private.refresh_health(uuid),rr_ai_private.health_tick(),rr_ai_private.company_health_refresh(),rr_ai_private.company_health_status(),public.rr_company_health_refresh(),public.rr_company_health_status() from public,anon,authenticated,service_role;
grant execute on function rr_ai_private.company_health_refresh(),rr_ai_private.company_health_status(),public.rr_company_health_refresh(),public.rr_company_health_status() to authenticated;
-- Job runs in PostgreSQL and never calls a paid AI provider or sends mail.
select cron.schedule('rr-narta-system-health','*/15 * * * *','select rr_ai_private.health_tick()');
notify pgrst,'reload schema';
commit;
