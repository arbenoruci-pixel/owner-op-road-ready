-- Separate owner consent for deterministic internal office alerts. A
-- shadow observation, approved rule or model response grants no send authority.
begin;
set local lock_timeout='4s';
create table rr_ai_private.ops_office_control(
 owner_id uuid primary key references auth.users(id) on delete cascade,
 enabled boolean not null default false,enabled_at timestamptz
);
create table rr_ai_private.ops_office_notices(
 id uuid primary key default gen_random_uuid(),owner_id uuid not null references auth.users(id) on delete cascade,
 kind text not null check(kind in ('urgent','routine')),
 status text not null check(status in ('submitting','accepted','failed','unknown')),
 case_count integer not null check(case_count between 1 and 8),
 claim_lease uuid not null,claimed_at timestamptz not null default clock_timestamp(),
 finished_at timestamptz,provider_id uuid,
 check((status='accepted')=(provider_id is not null))
);
create table rr_ai_private.ops_office_notice_cases(
 notice_id uuid not null references rr_ai_private.ops_office_notices(id) on delete cascade,
 case_id uuid not null references rr_ai_private.ops_cases(id) on delete cascade,
 episode integer not null check(episode>0),
 primary key(case_id,episode)
);
create index ops_office_notice_owner on rr_ai_private.ops_office_notices(owner_id,claimed_at desc);
alter table rr_ai_private.ops_office_control enable row level security;
alter table rr_ai_private.ops_office_notices enable row level security;
alter table rr_ai_private.ops_office_notice_cases enable row level security;
revoke all on rr_ai_private.ops_office_control,rr_ai_private.ops_office_notices,rr_ai_private.ops_office_notice_cases from public,anon,authenticated,service_role;

create function rr_ai_private.ops_office_set(p_enabled boolean)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false);
begin
 if office is null or office is distinct from auth.uid() or p_enabled is null then return false;end if;
 if p_enabled and office is distinct from rr_dispatch_private.broker_watch_owner() then return false;end if;
 insert into rr_ai_private.ops_office_control as c(owner_id,enabled,enabled_at)
 values(office,p_enabled,case when p_enabled then clock_timestamp() end)
 on conflict(owner_id) do update set enabled=excluded.enabled,enabled_at=case when c.enabled=excluded.enabled then c.enabled_at else excluded.enabled_at end;
 return true;
end $fn$;
create function rr_ai_private.ops_office_claim(p_lease uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); stamp timestamptz:=clock_timestamp();
 local_day date; local_hour int; cfg rr_ai_private.ops_office_control; data jsonb;
 rows_ jsonb; kind_ text; notice uuid; recipient_ text; routine_ok boolean;
begin
 if office is null then return null;end if;
 perform pg_advisory_xact_lock(hashtextextended('narta-office-notice:'||office::text,0));
 select * into cfg from rr_ai_private.ops_office_control where owner_id=office and enabled for share;
 if not found or cfg.enabled_at is null then return null;end if;
 select mailbox into recipient_ from rr_dispatch_private.broker_watch_authorization where owner_id=office;
 if recipient_ is distinct from 'nartaexpress@hotmail.com' then return null;end if;
 local_day:=(stamp at time zone 'America/Chicago')::date;
 local_hour:=extract(hour from stamp at time zone 'America/Chicago')::int;
 if (select count(*) from rr_ai_private.ops_office_notices where owner_id=office and (claimed_at at time zone 'America/Chicago')::date=local_day)>=4
  or exists(select 1 from rr_ai_private.ops_office_notices where owner_id=office and claimed_at>=stamp-interval '30 minutes') then return null;end if;
 routine_ok:=local_hour between 8 and 17 and not exists(select 1 from rr_ai_private.ops_office_notices where owner_id=office and kind='routine' and (claimed_at at time zone 'America/Chicago')::date=local_day);
 data:=rr_ai_private.ops_snapshot_data(office,stamp);
 -- Recheck every exact case against current source evidence. A stale, archived,
 -- cancelled, reassigned or rejected case never becomes a new notification.
 with eligible as materialized (
  select c.id,c.episode,e.rule_code,cat.priority,l.load_number,e.deadline,e.amount_cents
  from rr_ai_private.ops_evaluate(data,stamp) e
  join rr_ai_private.ops_catalog() cat on cat.code=e.rule_code
  join rr_ai_private.ops_cases c on c.owner_id=office and c.load_id=e.load_id and c.operator_id=e.operator_id and c.rule_code=e.rule_code
    and c.rule_version=cat.version and c.source_key=e.source_key and c.state='open'
  join public.rr_lease_loads l on l.id=c.load_id and l.operator_id=c.operator_id
  join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office and o.company_archived_at is null
  where e.state='issue' and c.last_seen>=greatest(cfg.enabled_at,stamp-interval '45 minutes')
   and l.load_number~'^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$'
   and e.rule_code in ('ratecon_missing','temperature_conflict','appointment_review','detention_contact','broker_task_unconfirmed',
     'clearance_pending','stop_finish_pending','bol_unlinked','pod_unlinked','lumper_unapproved','invoice_not_submitted','factor_receipt_pending','payment_deadline')
   and not exists(select 1 from rr_ai_private.ops_rule_reviews rev where rev.owner_id=office and rev.rule_code=e.rule_code and rev.rule_version=cat.version and rev.decision='rejected')
   and not exists(select 1 from rr_ai_private.ops_office_notice_cases n where n.case_id=c.id and n.episode=c.episode)
 ), chosen as (
  select * from eligible where priority=1 or routine_ok or exists(select 1 from eligible where priority=1)
  order by priority,deadline nulls last,load_number,rule_code,id limit 8
 )
 select coalesce(jsonb_agg(jsonb_build_object('caseId',id,'episode',episode,'ruleCode',rule_code,'loadNumber',load_number,
  'deadline',deadline,'amountCents',amount_cents) order by priority,deadline nulls last,load_number,rule_code,id),'[]'::jsonb),
  case when bool_or(priority=1) then 'urgent' else 'routine' end
 into rows_,kind_ from chosen;
 if jsonb_array_length(rows_)=0 then return null;end if;
 insert into rr_ai_private.ops_office_notices(owner_id,kind,status,case_count,claim_lease,claimed_at)
 values(office,kind_,'submitting',jsonb_array_length(rows_),p_lease,stamp) returning id into notice;
 insert into rr_ai_private.ops_office_notice_cases(notice_id,case_id,episode)
 select notice,(v->>'caseId')::uuid,(v->>'episode')::int from jsonb_array_elements(rows_) v;
 return jsonb_build_object('id',notice,'recipient',recipient_,'kind',kind_,'cases',rows_);
end $fn$;
create function rr_ai_private.ops_office_finish(p_lease uuid,p_id uuid,p_status text,p_provider_id uuid)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease);
begin
 if office is null or p_status is null or p_status not in ('accepted','failed','unknown') or (p_status='accepted')<>(p_provider_id is not null) then return false;end if;
 update rr_ai_private.ops_office_notices set status=p_status,provider_id=p_provider_id,finished_at=clock_timestamp()
 where id=p_id and owner_id=office and claim_lease=p_lease and status='submitting';
 return found;
end $fn$;
create function rr_ai_private.ops_office_status()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false); cfg rr_ai_private.ops_office_control; rows_ jsonb;
begin
 if office is null or office is distinct from auth.uid() then raise insufficient_privilege;end if;
 select * into cfg from rr_ai_private.ops_office_control where owner_id=office;
 select coalesce(jsonb_agg(to_jsonb(q) order by q."claimedAt" desc),'[]') into rows_ from (
 select id,kind,case_count as "caseCount",claimed_at as "claimedAt",
 case when status='submitting' and claimed_at<clock_timestamp()-interval '3 minutes' then 'unknown' else status end status
 from rr_ai_private.ops_office_notices where owner_id=office order by claimed_at desc,id limit 20) q;
 return jsonb_build_object('enabled',coalesce(cfg.enabled,false),'mailboxAvailable',coalesce(office=rr_dispatch_private.broker_watch_owner(),false),'recent',rows_);
end $fn$;
create function public.rr_company_ops_office_set(p_enabled boolean) returns boolean language sql security invoker set search_path='' as $fn$ select rr_ai_private.ops_office_set(p_enabled) $fn$;
create function public.rr_company_ops_office_status() returns jsonb language sql security invoker set search_path='' as $fn$ select rr_ai_private.ops_office_status() $fn$;
create function public.rr_ops_office_claim(p_lease uuid) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_ai_private.ops_office_claim(p_lease) $fn$;
create function public.rr_ops_office_finish(p_lease uuid,p_id uuid,p_status text,p_provider_id uuid) returns boolean language sql security invoker set search_path='' as $fn$ select rr_ai_private.ops_office_finish(p_lease,p_id,p_status,p_provider_id) $fn$;
revoke all on function rr_ai_private.ops_office_set(boolean),rr_ai_private.ops_office_claim(uuid),rr_ai_private.ops_office_finish(uuid,uuid,text,uuid),rr_ai_private.ops_office_status(),
 public.rr_company_ops_office_set(boolean),public.rr_company_ops_office_status(),public.rr_ops_office_claim(uuid),public.rr_ops_office_finish(uuid,uuid,text,uuid)
 from public,anon,authenticated,service_role;
grant execute on function rr_ai_private.ops_office_set(boolean),rr_ai_private.ops_office_status(),public.rr_company_ops_office_set(boolean),public.rr_company_ops_office_status() to authenticated;
grant execute on function rr_ai_private.ops_office_claim(uuid),rr_ai_private.ops_office_finish(uuid,uuid,text,uuid),public.rr_ops_office_claim(uuid),public.rr_ops_office_finish(uuid,uuid,text,uuid) to service_role;
notify pgrst,'reload schema';
commit;
