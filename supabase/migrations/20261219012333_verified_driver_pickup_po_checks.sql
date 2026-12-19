-- A pickup check is an internal driver task. It never edits route data,
-- asserts receipt, starts a broker reply, or marks a stop complete.
create table rr_dispatch_private.po_check_drivers (
  owner_id uuid not null references auth.users(id) on delete cascade,
  driver_id uuid not null references auth.users(id) on delete cascade,
  enabled_at timestamptz not null default clock_timestamp(),
  primary key(owner_id,driver_id)
);
alter table rr_dispatch_private.po_check_drivers enable row level security;
revoke all on rr_dispatch_private.po_check_drivers from public,anon,authenticated;

create or replace function rr_dispatch_private.pickup_po_candidates(office uuid)
returns table(load_id uuid,load_no text,broker text,driver_id uuid,operator_id uuid,
  stop_key text,action_key text,appointment text,due boolean,document_id uuid,enabled_at timestamptz)
language sql stable set search_path='' as $$
  select l.id,l.load_number,b.email,u.id,o.id,r.key,k.action_key,l.pickup_number,
    coalesce((b.email like '%@triplettransport.com' or r.instructions) and
      (l.pickup_at between now()-interval '12 hours' and now()+interval '90 minutes'
       or exists(select from rr_lease_private.driver_stop_arrivals a where a.load_id=l.id
         and a.stop_key=r.key and a.kind='pickup' and a.arrived_at>now()-interval '12 hours')),false),
    (select case when count(*)=1 then min(d.id::text)::uuid end
     from public.rr_lease_documents d where d.load_id=l.id and d.kind='ratecon'
       and d.is_current and d.is_ready and d.operator_visible),
    greatest(p.enabled_at,s.enabled_at)
  from rr_dispatch_private.po_check_drivers p
  join rr_dispatch_private.broker_driver_auto_settings s on s.owner_id=p.owner_id and s.enabled
  join public.rr_lease_operators o on o.carrier_user_id=p.owner_id and o.driver_user_id=p.driver_id
  join auth.users u on u.id=o.driver_user_id
  join public.rr_lease_loads l on l.operator_id=o.id
  cross join lateral (select rr_lease_private.pickup_bol_recipient(l) as email) b
  cross join lateral (
    select min(st->>'key') filter(where st->>'kind'='pickup') as key,
      bool_or(st->>'note' ~* '\m(check|confirm|match|verify|compare|receive)\M[^.!?]{0,76}\m(POs?|purchase orders?)\M') as instructions
    from rr_lease_private.route_stops(l) st
    having count(*) filter(where st->>'kind'='pickup')=1
  ) r
  cross join lateral (select encode(extensions.digest('pickup-po-check-v1:'||u.id::text||':'||r.key,'sha256'),'hex') as action_key) k
  where p.owner_id=office and o.company_archived_at is null and o.workspace_kind='leased'
    and u.email_confirmed_at is not null and u.deleted_at is null and not coalesce(u.is_anonymous,false)
    and coalesce(u.banned_until<=now(),true) and l.load_type='FREIGHT' and l.status='assigned'
    and l.cancelled_at is null and l.load_number !~* '^TEST[-_]' and b.email is not null and r.key is not null
    and l.load_number ~ '^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$'
    and (l.pickup_at is null or l.pickup_at>now()-interval '24 hours')
    and not exists(select from rr_lease_private.driver_stop_completions c where c.load_id=l.id and c.stop_key=r.key)
    and not exists(select from rr_dispatch_private.broker_driver_requirements t
       where t.owner_id=office and t.load_id=l.id and t.action_key=k.action_key)
$$;
revoke all on function rr_dispatch_private.pickup_po_candidates(uuid) from public,anon,authenticated;

create or replace function public.rr_broker_pickup_po(p_lease uuid,p_input jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  office uuid:=rr_dispatch_private.rate_mail_lease(p_lease);
  job record; stamp timestamptz:=clock_timestamp(); ref text; sent_at timestamptz;
  notice jsonb:=p_input->'notice'; nums jsonb:=p_input->'orders'; task text; result jsonb; n int;
begin
  if office is null or coalesce(octet_length(p_input::text),0) not between 2 and 10000 then return null;end if;
  if p_input->>'op'='list' then
    select coalesce(jsonb_agg(to_jsonb(x)),'[]'::jsonb) into result from (
      select load_id as id,load_no as number,broker as "brokerEmail",due,document_id as doc,stop_key as stop
      from rr_dispatch_private.pickup_po_candidates(office) order by due desc,load_id limit 8
    ) x;
    return result;
  end if;
  select * into job from rr_dispatch_private.pickup_po_candidates(office)
    where load_id::text=p_input->>'id' and stop_key=p_input->>'stop'
    and document_id::text is not distinct from p_input->>'doc'
    and load_no=p_input->>'number' and broker=p_input->>'brokerEmail';
  if not found then return null;end if;
  if notice is not null and notice<>'null'::jsonb then
    ref:=notice->>'id';sent_at:=(notice->>'at')::timestamptz;
    if coalesce(length(ref),0) not between 1 and 2048 or sent_at is null or sent_at<job.enabled_at
       or sent_at<stamp-interval '24 hours' or sent_at>stamp+interval '5 minutes'
       or not coalesce(notice->>'sender'=job.broker or
        (notice->>'sender'='chaintracking@triplettransport.com' and job.broker like '%@triplettransport.com'),false)
       then return null;end if;
  elsif job.due then
    ref:='ratecon-po:'||coalesce(job.document_id,job.load_id)::text;sent_at:=stamp;
  else return null;end if;
  if p_input->>'op'='read' then
    if job.broker like '%@triplettransport.com' then
      select jsonb_build_object('hash',d.sha256,'appointment',job.appointment,
        'data',encode(string_agg(c.bytes,''::bytea order by c.chunk_index),'base64')) into result
      from public.rr_lease_documents d join rr_lease_private.document_chunks c on c.document_id=d.id
      where d.id=job.document_id and d.load_id=job.load_id and d.kind='ratecon' and d.is_current
        and d.operator_visible and d.is_ready and d.mime_type='application/pdf'
        and d.storage_backend='database' and d.byte_size between 1 and 2000000
      group by d.id having count(*)=d.chunk_count and sum(octet_length(c.bytes))=d.byte_size;
    end if;
    return coalesce(result,'{}'::jsonb);
  end if;
  if p_input->>'op' is distinct from 'queue' or jsonb_typeof(nums) is distinct from 'array' then return null;end if;
  n:=jsonb_array_length(nums);
  if n>0 and (job.broker not like '%@triplettransport.com' or job.document_id is null or n>24
     or not exists(select from public.rr_lease_documents d where d.id=job.document_id and d.sha256=p_input->>'hash')
     or exists(select from jsonb_array_elements(nums) a where jsonb_typeof(a)<>'string'
          or (a#>>'{}')!~'^[0-9]{10}$' or (a#>>'{}')=job.appointment)
     or (select count(distinct value) from jsonb_array_elements_text(nums))<>n)
    then return null;end if;
  task:='Para se me dalë prej shipperit, kontrolloji krejt PO-të e rate con-it në BOL dhe me shipperin. '||
    case when n>0 then n::text||' PO: '||(select string_agg(v,', ' order by i) from jsonb_array_elements_text(nums) with ordinality t(v,i))||'. '
      else 'Hape rate con-in për listën e plotë. ' end||
    'Nëse mungon ndonjë ose ke paqartësi, lajmëro Nartën para nisjes. Konfirmo vetëm pasi t’i kesh verifiku krejt.';
  if length(task)>500 then return null;end if;
  insert into rr_dispatch_private.broker_driver_requirements(owner_id,load_id,operator_id,driver_id,
    message_id,source_received_at,phase,action_text,action_key,stop_key,source_pattern_key,source_category)
  values (office,job.load_id,job.operator_id,job.driver_id,ref,sent_at,'pickup',task,job.action_key,
    job.stop_key,encode(extensions.digest('verified-pickup-po-reminder-v1','sha256'),'hex'),'count_check')
  on conflict(owner_id,load_id,action_key) do nothing;
  return to_jsonb(found);
end $$;
revoke all on function public.rr_broker_pickup_po(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.rr_broker_pickup_po(uuid,jsonb) to service_role;
notify pgrst,'reload schema';
