-- Replay approved learning on existing evidence. Paid classifications are
-- attempted once per company-scoped normalized pattern; ambiguous results
-- remain for manual review. Original quotes and operational facts are retained.
begin;
set local lock_timeout='4s';
create table rr_dispatch_private.broker_pattern_attempts(
  owner_id uuid not null references auth.users(id) on delete cascade,
  pattern_key text not null check(pattern_key~'^[a-f0-9]{64}$'),
  batch_id uuid not null,
  lease_id uuid not null,
  attempted_at timestamptz not null default clock_timestamp(),
  completed_at timestamptz,
  category text check(category in ('pickup_ref','appointment','tracking','driver_hours','truck_photos','pre_cool','temperature','count_check','securement','loaded_documents','scale','updates','delay','delivery','pod','lumper','detention','fee','billing','dispatch','other')),
  primary key(owner_id,pattern_key),
  check(category is null or completed_at is not null)
);
create index broker_pattern_batch on rr_dispatch_private.broker_pattern_attempts(owner_id,batch_id);
alter table rr_dispatch_private.broker_pattern_attempts enable row level security;
revoke all on rr_dispatch_private.broker_pattern_attempts from public,anon,authenticated,service_role;

create function rr_dispatch_private.broker_quote_is_noise(p_quote text)
returns boolean language sql immutable security invoker set search_path='' as $fn$
  select coalesce(btrim(p_quote) ~* '^(latest message from[[:space:]]*(ai|driver[[:space:]]*via[[:space:]]*sms|team member)|if you do not want to receive these emails, please update your notification settings from settings[[:space:]]*>[[:space:]]*profile)[.!]?[[:space:]]*$',false)
$fn$;

create function rr_dispatch_private.broker_local_category(p_quote text)
returns text language sql immutable security invoker set search_path='' as $fn$
  select case when p_quote ~* '\m(pics|pictures|photos|images)\M.{0,120}\m(boxes|cases|cartons|produce|product|cargo|pallets)\M' then 'count_check' end
$fn$;

create function rr_dispatch_private.broker_pattern_replay(p_lease uuid)
returns integer language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); n integer;
begin
  if office is null then return 0;end if;
  with candidates as (
    select a.owner_id,a.load_id,a.message_id,
      jsonb_agg(case when x.category is not null then i.item||jsonb_build_object('category',x.category,'origin',x.origin)
        else i.item end order by i.ord) items
    from rr_dispatch_private.broker_operational_review a
    join public.rr_lease_loads l on l.id=a.load_id
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
    cross join lateral jsonb_array_elements(a.items) with ordinality i(item,ord)
    left join rr_dispatch_private.broker_requirement_memory m on m.owner_id=office and m.pattern_key=i.item->>'key'
    left join rr_dispatch_private.broker_pattern_attempts p on p.owner_id=office and p.pattern_key=i.item->>'key' and p.completed_at is not null
    cross join lateral (select case when i.item->>'origin' in ('unclassified','ai') and not rr_dispatch_private.broker_quote_is_noise(i.item->>'quote')
      then coalesce(m.category,rr_dispatch_private.broker_local_category(i.item->>'quote'),p.category) end category,
      case when m.category is not null then 'learned' when rr_dispatch_private.broker_local_category(i.item->>'quote') is not null then 'local' else 'ai' end origin) x
    where a.owner_id=office and a.analyzed_at is not null and a.received_at>clock_timestamp()-interval '7 days'
      and o.company_archived_at is null and l.cancelled_at is null and l.load_type='FREIGHT'
      and (l.status in ('assigned','picked_up') or (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days'))
    group by a.owner_id,a.load_id,a.message_id,a.items
    having bool_or(x.category is not null and (x.category is distinct from i.item->>'category' or x.origin is distinct from i.item->>'origin'))
    order by max(a.received_at) desc limit 100
  )
  update rr_dispatch_private.broker_operational_review a set items=c.items
    from candidates c where a.owner_id=c.owner_id and a.load_id=c.load_id and a.message_id=c.message_id;
  get diagnostics n=row_count;
  return n;
end $fn$;

create function rr_dispatch_private.broker_pattern_eligible(p_owner uuid)
returns table(pattern_key text,quote text,received_at timestamptz)
language sql stable security invoker set search_path='' as $fn$
  select distinct on (i->>'key') i->>'key',i->>'quote',a.received_at
  from rr_dispatch_private.broker_operational_review a
  join public.rr_lease_loads l on l.id=a.load_id
  join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=p_owner
  cross join lateral jsonb_array_elements(a.items) i
  where a.owner_id=p_owner and a.analyzed_at is not null and a.received_at>clock_timestamp()-interval '48 hours'
    and l.load_type='FREIGHT' and l.cancelled_at is null and o.company_archived_at is null
    and (l.status in ('assigned','picked_up') or (l.status='delivered' and l.updated_at>clock_timestamp()-interval '7 days'))
    and i->>'category'='' and i->>'origin'='unclassified' and i->>'key'~'^[a-f0-9]{64}$'
    and not rr_dispatch_private.broker_quote_is_noise(i->>'quote')
    and rr_dispatch_private.broker_local_category(i->>'quote') is null
    and not exists(select 1 from rr_dispatch_private.broker_requirement_memory m where m.owner_id=p_owner and m.pattern_key=i->>'key')
    and not exists(select 1 from rr_dispatch_private.broker_pattern_attempts t where t.owner_id=p_owner and t.pattern_key=i->>'key')
  order by i->>'key',a.received_at desc
$fn$;
create function rr_dispatch_private.broker_pattern_candidates(p_lease uuid)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease);
begin
  if office is null or not exists(select 1 from rr_ai_private.control c where c.owner_id=office and c.enabled) then return '[]';end if;
  return coalesce((select jsonb_agg(jsonb_build_object('key',s.pattern_key,'quote',s.quote) order by s.received_at desc,s.pattern_key)
    from (select * from rr_dispatch_private.broker_pattern_eligible(office) order by received_at desc,pattern_key limit 12) s),'[]');
end $fn$;
create function rr_dispatch_private.broker_pattern_claim(p_lease uuid,p_keys text[],p_hash text)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); ticket text; bid uuid:=gen_random_uuid(); n integer;
begin
  if office is null or p_keys is null or cardinality(p_keys) not between 1 and 12 or coalesce(p_hash,'')!~'^[a-f0-9]{64}$'
    or exists(select 1 from unnest(p_keys) k where k is null or k!~'^[a-f0-9]{64}$')
    or (select count(distinct k) from unnest(p_keys) k)<>cardinality(p_keys) then return null;end if;
  perform pg_advisory_xact_lock(hashtextextended('broker-pattern-attempt:'||office::text,0));
  if (select count(*) from rr_dispatch_private.broker_pattern_eligible(office) e where e.pattern_key=any(p_keys))<>cardinality(p_keys) then return null;end if;
  ticket:=rr_dispatch_private.broker_operational_ai_issue(p_lease,p_hash);
  if ticket is null then return null;end if;
  insert into rr_dispatch_private.broker_pattern_attempts(owner_id,pattern_key,batch_id,lease_id)
    select office,k,bid,p_lease from unnest(p_keys) k on conflict do nothing;
  get diagnostics n=row_count;
  if n<>cardinality(p_keys) then raise exception 'Pattern claim conflict';end if;
  return jsonb_build_object('ticket',ticket,'batchId',bid);
end $fn$;
create function rr_dispatch_private.broker_pattern_finish(p_lease uuid,p_batch uuid,p_suggestions jsonb)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); n int;
begin
  if office is null or p_batch is null or jsonb_typeof(p_suggestions) is distinct from 'object' or octet_length(p_suggestions::text)>6000 then return false;end if;
  if exists(select 1 from jsonb_each(p_suggestions) j where jsonb_typeof(j.value)<>'string'
    or j.value#>>'{}' not in ('pickup_ref','appointment','tracking','driver_hours','truck_photos','pre_cool','temperature','count_check','securement','loaded_documents','scale','updates','delay','delivery','pod','lumper','detention','fee','billing','dispatch','other')
    or not exists(select 1 from rr_dispatch_private.broker_pattern_attempts t where t.owner_id=office and t.batch_id=p_batch and t.lease_id=p_lease and t.pattern_key=j.key and t.completed_at is null)) then return false;end if;
  update rr_dispatch_private.broker_pattern_attempts t set completed_at=clock_timestamp(),category=p_suggestions->>t.pattern_key
    where t.owner_id=office and t.batch_id=p_batch and t.lease_id=p_lease and t.completed_at is null;
  get diagnostics n=row_count;
  if n=0 then return false;end if;
  perform rr_dispatch_private.broker_pattern_replay(p_lease);
  return true;
end $fn$;

create function public.rr_broker_pattern_replay(p_lease uuid) returns integer language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_pattern_replay(p_lease) $fn$;
create function public.rr_broker_pattern_candidates(p_lease uuid) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_pattern_candidates(p_lease) $fn$;
create function public.rr_broker_pattern_claim(p_lease uuid,p_keys text[],p_hash text) returns jsonb language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_pattern_claim(p_lease,p_keys,p_hash) $fn$;
create function public.rr_broker_pattern_finish(p_lease uuid,p_batch uuid,p_suggestions jsonb) returns boolean language sql security invoker set search_path='' as $fn$ select rr_dispatch_private.broker_pattern_finish(p_lease,p_batch,p_suggestions) $fn$;
revoke all on function rr_dispatch_private.broker_quote_is_noise(text),rr_dispatch_private.broker_local_category(text),rr_dispatch_private.broker_pattern_eligible(uuid),
 rr_dispatch_private.broker_pattern_replay(uuid),rr_dispatch_private.broker_pattern_candidates(uuid),rr_dispatch_private.broker_pattern_claim(uuid,text[],text),rr_dispatch_private.broker_pattern_finish(uuid,uuid,jsonb),
 public.rr_broker_pattern_replay(uuid),public.rr_broker_pattern_candidates(uuid),public.rr_broker_pattern_claim(uuid,text[],text),public.rr_broker_pattern_finish(uuid,uuid,jsonb) from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.broker_pattern_replay(uuid),rr_dispatch_private.broker_pattern_candidates(uuid),rr_dispatch_private.broker_pattern_claim(uuid,text[],text),rr_dispatch_private.broker_pattern_finish(uuid,uuid,jsonb),
 public.rr_broker_pattern_replay(uuid),public.rr_broker_pattern_candidates(uuid),public.rr_broker_pattern_claim(uuid,text[],text),public.rr_broker_pattern_finish(uuid,uuid,jsonb) to service_role;
create or replace function rr_dispatch_private.broker_operational_inbox()
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(false);
begin
  if office is distinct from auth.uid() then raise exception 'Office owner required' using errcode='42501';end if;
  return coalesce((select jsonb_agg(to_jsonb(x) order by x."receivedAt" desc) from (
    select distinct on (a.load_id,lower(i->>'quote')) a.load_id as "loadId",l.load_number as "loadNumber",l.operator_id as "operatorId",o.driver_name as "driverName",
      a.message_id as "messageId",a.sender,a.received_at as "receivedAt",i->>'quote' as quote,i->>'key' as key,
      i->>'category' as category,i->>'origin' as origin
    from rr_dispatch_private.broker_operational_review a join public.rr_lease_loads l on l.id=a.load_id
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=office
    cross join lateral jsonb_array_elements(a.items) i
    where a.owner_id=office and a.analyzed_at is not null and a.received_at>clock_timestamp()-interval '7 days'
      and o.company_archived_at is null and l.cancelled_at is null
      and not rr_dispatch_private.broker_quote_is_noise(i->>'quote') and
      not exists(select from jsonb_array_elements(coalesce(l.steps,'[]')) s where (s->'brokerRequirementReview'->'messageIds') ? a.message_id)
    order by a.load_id,lower(i->>'quote'),a.received_at desc
  ) x),'[]');
end $fn$;
notify pgrst,'reload schema';
commit;
