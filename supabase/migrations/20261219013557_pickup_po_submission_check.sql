-- One PO comparison per submitted pickup. Per-file reads may finish before or
-- after Submit. They only become actionable against the full submitted set.
create table rr_ai_private.po_rate_lists (
  document_id uuid primary key references public.rr_lease_documents on delete cascade,
  sha256 text not null, orders text[] not null check(cardinality(orders) between 1 and 100)
);
create table rr_ai_private.po_transcripts (
  check_id uuid primary key references rr_ai_private.bol_rate_checks on delete cascade,
  bol text[] not null, rate text[] not null, bol_complete boolean not null, rate_complete boolean not null
);
create table rr_ai_private.po_submissions (
  load_id uuid not null references public.rr_lease_loads on delete cascade,
  stop_key text not null, owner_id uuid not null, driver_id uuid not null,
  bol_ids uuid[] not null, submitted_at timestamptz not null default clock_timestamp(),
  result jsonb not null default '{"status":"checking"}', updated_at timestamptz not null default clock_timestamp(),
  primary key(load_id,stop_key)
);
create table rr_ai_private.po_notices (
  id uuid primary key default gen_random_uuid(), load_id uuid not null, stop_key text not null,
  driver_id uuid not null, fingerprint bytea not null, ticket_hash bytea unique, created_at timestamptz not null default clock_timestamp(),
  status text not null default 'queued' check(status in ('queued','submitting','failed','accepted','unknown','obsolete')),
  provider_id uuid, resolved_at timestamptz, attempts int not null default 0, changed_at timestamptz not null default clock_timestamp(),
  unique(load_id,stop_key,driver_id,fingerprint),
  foreign key(load_id,stop_key) references rr_ai_private.po_submissions on delete cascade
);
alter table rr_ai_private.po_rate_lists enable row level security;
alter table rr_ai_private.po_transcripts enable row level security;
alter table rr_ai_private.po_submissions enable row level security;
alter table rr_ai_private.po_notices enable row level security;
revoke all on rr_ai_private.po_rate_lists,rr_ai_private.po_transcripts,rr_ai_private.po_submissions,rr_ai_private.po_notices from public,anon,authenticated;
create index po_check_pending on rr_ai_private.po_submissions(updated_at) where result->>'status'='checking';
create index po_notice_pending on rr_ai_private.po_notices(changed_at) where status in ('queued','submitting','failed');

-- Verified lists are tied to one document hash, never to a broker name or a
-- remembered load number. Numeric POs remain strings throughout.
create function rr_ai_private.po_clean(ids text[]) returns text[] language sql immutable set search_path='' as $$
  select coalesce(array_agg(distinct upper(x) order by upper(x)),'{}'::text[]) from unnest(ids) x
$$;
create function rr_ai_private.po_valid(ids text[]) returns boolean language sql immutable set search_path='' as $$
  select ids is not null and cardinality(ids)<=60 and coalesce(array_ndims(ids),1)=1 and not exists(
    select from unnest(ids) x where x is null or x !~ '^[A-Za-z0-9][A-Za-z0-9._/-]{0,39}$' or x !~ '[0-9]')
$$;

-- Only a live, one-use review claim can record OCR findings, and only for
-- the assigned, opted-in driver. No authenticated client chooses the identifiers.
create function public.rr_bol_po_evidence(p_token text,p_claim uuid,p_bol text[],p_rate text[],p_bol_complete boolean,p_rate_complete boolean)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if coalesce(p_token,'')!~'^[0-9a-f]{64}$' or p_claim is null or p_bol_complete is null or p_rate_complete is null
    or not rr_ai_private.po_valid(p_bol) or not rr_ai_private.po_valid(p_rate) then return false;end if;
  insert into rr_ai_private.po_transcripts(check_id,bol,rate,bol_complete,rate_complete)
    select a.id,rr_ai_private.po_clean(p_bol),rr_ai_private.po_clean(p_rate),p_bol_complete,p_rate_complete
    from rr_ai_private.active_bol_rate a
    join rr_ai_private.control c on c.singleton and c.owner_id=a.owner_id and c.enabled
    join rr_dispatch_private.po_check_drivers p on p.owner_id=a.owner_id and p.driver_id=a.driver_user_id
    where a.claim=p_claim and a.status='reading' and a.created_at>now()-interval '2 minutes'
      and c.token_hash=extensions.digest(p_token,'sha256')
  on conflict do nothing;
  return found;
end $$;
revoke all on function public.rr_bol_po_evidence(text,uuid,text[],text[],boolean,boolean) from public,anon,authenticated;
grant execute on function public.rr_bol_po_evidence(text,uuid,text[],text[],boolean,boolean) to anon;

CREATE OR REPLACE FUNCTION rr_ai_private.bol_rate_claim(p_ticket text, p_token text, p_claim uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare j rr_ai_private.bol_rate_checks; b jsonb; r jsonb;
begin
 if p_claim is null or coalesce(p_ticket,'')!~'^[0-9a-f]{64}$' or coalesce(p_token,'')!~'^[0-9a-f]{64}$' then return null;end if;
 update rr_ai_private.bol_rate_checks t set claim=p_claim,ticket_hash=null,status='reading'
 where t.ticket_hash=extensions.digest(p_ticket,'sha256') and t.status='pending' and t.created_at>now()-interval '50 seconds'
  and exists(select from rr_ai_private.control c where c.singleton and c.enabled and c.owner_id=t.owner_id and c.token_hash=extensions.digest(p_token,'sha256'))
  and exists(select from rr_ai_private.active_bol_rate a where a.id=t.id)
 returning * into j;
 if not found then return null;end if;
 b:=rr_ai_private.bol_rate_file(j.bol_id,j.bol_hash);
 r:=rr_ai_private.bol_rate_file(j.rate_id,j.rate_hash);
 if b is null or r is null then
  update rr_ai_private.bol_rate_checks set status='unavailable' where id=j.id;
  return null;
 end if;
 return jsonb_build_object('ownerId',j.owner_id,'bol',b,'rate',r,'poCheck',exists(
     select from rr_ai_private.active_bol_rate a join rr_dispatch_private.po_check_drivers p
       on p.owner_id=a.owner_id and p.driver_id=a.driver_user_id where a.id=j.id));
end $function$
;

CREATE OR REPLACE FUNCTION public.rr_broker_pickup_po(p_lease uuid, p_input jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  if not found then return 'false'::jsonb;end if;
  if n>0 then
    insert into rr_ai_private.po_rate_lists(document_id,sha256,orders)
    values(job.document_id,p_input->>'hash',rr_ai_private.po_clean(array(select jsonb_array_elements_text(nums))))
    on conflict(document_id) do nothing;
  end if;
  return 'true'::jsonb;
end $function$
;


-- Compare a union of BOL identifiers against one consistent rate confirmation.
-- Never compare a single page against the whole order or turn illegible pages
-- into a claim that freight is missing.
create function rr_ai_private.po_compare(p_expected text[],p_found text[],p_complete boolean)
returns jsonb language plpgsql immutable set search_path='' as $$
declare required_ text[]:=rr_ai_private.po_clean(p_expected); found_ text[]:=rr_ai_private.po_clean(p_found);
  absent text[]; extra text[]; state_ text;
begin
  absent:=array(select x from unnest(required_) x where not x=any(found_) order by x);
  extra:=array(select x from unnest(found_) x where not x=any(required_) order by x);
  state_:=case
    when not coalesce(p_complete,false) then 'unclear'
    when cardinality(required_)=0 and cardinality(found_)=0 then 'no_po'
    when cardinality(required_)=0 or cardinality(found_)=0 then 'unclear'
    when cardinality(absent)>0 then 'missing'
    when cardinality(extra)>0 then 'unclear'
    else 'clear' end;
  return jsonb_build_object('status',state_,'expected',required_,'found',found_,
    'missing',case when cardinality(found_)>0 then absent else '{}'::text[] end,
    'extra',case when cardinality(required_)>0 then extra else '{}'::text[] end);
end $$;

create function rr_ai_private.po_current(s rr_ai_private.po_submissions)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  fixed_ text[]; required_ text[]; found_ text[]; pending boolean; ok_bol boolean; ok_rate boolean;
  rate_count integer; n_pickups int; current_rate uuid; originals int;
begin
  select count(*),min(d.id::text)::uuid into rate_count,current_rate from public.rr_lease_documents d
   where d.load_id=s.load_id and d.kind='ratecon' and d.is_ready and d.is_current and d.operator_visible;
  select p.orders into fixed_ from rr_ai_private.po_rate_lists p join public.rr_lease_documents d
    on p.document_id=d.id and p.sha256=d.sha256 where d.id=current_rate and rate_count=1;
  select count(*) into n_pickups from public.rr_lease_loads l cross join lateral rr_lease_private.route_stops(l) st
    where l.id=s.load_id and st->>'kind'='pickup';
  with docs as (
    select id from rr_lease_private.pickup_bol_documents(s.driver_id,s.load_id,s.stop_key) d
    where d.id=any(s.bol_ids) and not exists (select from public.rr_lease_mail_events m
      where m.load_id=s.load_id and m.document_id=d.id and m.rejected_at is not null)
  ), readings as (
    select d.id,a.status,a.created_at,t.bol,t.rate,t.bol_complete,t.rate_complete
    from docs d left join rr_ai_private.active_bol_rate a
      on a.load_id=s.load_id and a.stop_key=s.stop_key and a.bol_id=d.id and a.driver_user_id=s.driver_id
        and a.owner_id=s.owner_id and a.rate_id=current_rate
    left join rr_ai_private.po_transcripts t on t.check_id=a.id
  )
  select count(*),
    coalesce(bool_or(status in ('pending','reading') and created_at>now()-interval '65 seconds'),false),
    bool_and(coalesce(bol_complete,false)),bool_and(coalesce(rate_complete,false)) and count(distinct rate)=1,
    (select rate from readings where rate is not null limit 1),
    array(select distinct x from readings r cross join lateral unnest(r.bol) x order by x)
  into originals,pending,ok_bol,ok_rate,required_,found_ from readings;
  if pending then return jsonb_build_object('status','checking','expected',coalesce(fixed_,'{}'::text[]),
    'found',found_,'missing','[]'::jsonb,'extra','[]'::jsonb);end if;
  if fixed_ is not null then required_:=fixed_;ok_rate:=true;
  elsif not coalesce(ok_rate,false) then required_:='{}';end if;
  return rr_ai_private.po_compare(required_,found_,ok_bol and ok_rate and rate_count=1 and n_pickups=1
    and originals>0 and originals=cardinality(s.bol_ids));
end $$;

create function rr_ai_private.po_dispatch(p_id uuid) returns void
language plpgsql set search_path='' as $$
declare token text:=encode(extensions.gen_random_bytes(32),'hex');
begin
  update rr_ai_private.po_notices set status='queued',ticket_hash=extensions.digest(token,'sha256'),
    attempts=attempts+1,changed_at=clock_timestamp()
    where id=p_id and status in ('queued','failed') and attempts<3;
  if not found then return;end if;
  begin
    perform net.http_post(url:='https://ghwkcgczuwctzxsxmqzx.supabase.co/functions/v1/rr-pickup-po-alert',
      body:=jsonb_build_object('ticket',token),timeout_milliseconds:=42000);
  exception when others then
    update rr_ai_private.po_notices set status='failed',ticket_hash=null where id=p_id;
  end;
end $$;

create function rr_ai_private.po_refresh(p_load uuid,p_stop text)
returns void language plpgsql security definer set search_path='' as $$
declare s rr_ai_private.po_submissions; result_ jsonb; notice uuid;
begin
  select * into s from rr_ai_private.po_submissions
    where load_id=p_load and stop_key=p_stop for update;
  if not found then return;end if;
  result_:=rr_ai_private.po_current(s);
  if s.result is distinct from result_ then
    update rr_ai_private.po_submissions set result=result_,updated_at=clock_timestamp()
      where load_id=p_load and stop_key=p_stop;
  end if;
  if result_->>'status' in ('missing','unclear') and s.submitted_at>now()-interval '90 minutes' then
    insert into rr_ai_private.po_notices(load_id,stop_key,driver_id,fingerprint)
      values(p_load,p_stop,s.driver_id,extensions.digest(result_::text,'sha256'))
      on conflict do nothing returning id into notice;
    if notice is not null then perform rr_ai_private.po_dispatch(notice);end if;
  end if;
end $$;

-- Only the complete app selection or a confirmed pickup completion starts
-- the comparison. An upload alone cannot send a partial-list warning.
create function rr_ai_private.po_submit(p_load uuid,p_stop text,p_files uuid[])
returns void language plpgsql security definer set search_path='' as $$
declare scope_ record; ids uuid[];
begin
  select o.carrier_user_id as owner_id,o.driver_user_id as driver_id into scope_
    from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
    join rr_dispatch_private.po_check_drivers p on p.owner_id=o.carrier_user_id and p.driver_id=o.driver_user_id
    where l.id=p_load and l.load_type='FREIGHT' and l.cancelled_at is null and l.status in ('assigned','picked_up')
    and o.company_archived_at is null and o.workspace_kind='leased' and l.load_number !~* '^TEST[-_]'
    and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=l.id)
    and exists(select from rr_lease_private.route_stops(l) st where st->>'kind'='pickup' and st->>'key'=p_stop);
  if not found then return;end if;
  select coalesce(array_agg(distinct d.id order by d.id),'{}') into ids
    from rr_lease_private.pickup_bol_documents(scope_.driver_id,p_load,p_stop) d
    where (p_files is null or d.id=any(p_files))
    and not exists(select from public.rr_lease_mail_events m where m.load_id=p_load
        and m.document_id=d.id and m.rejected_at is not null);
  insert into rr_ai_private.po_submissions as s(load_id,stop_key,owner_id,driver_id,bol_ids)
    values(p_load,p_stop,scope_.owner_id,scope_.driver_id,ids)
    on conflict(load_id,stop_key) do update set bol_ids=excluded.bol_ids,driver_id=excluded.driver_id,
      owner_id=excluded.owner_id,submitted_at=clock_timestamp(),updated_at=clock_timestamp(),result='{"status":"checking"}'
    where s.bol_ids<>excluded.bol_ids or s.driver_id<>excluded.driver_id;
  perform rr_ai_private.po_refresh(p_load,p_stop);
end $$;

create function rr_ai_private.po_event() returns trigger language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='pickup_mail_packets' then
    perform rr_ai_private.po_submit(new.load_id,new.stop_key,new.document_ids);
  elsif tg_table_name='pickup_loading' then
    -- A reopened pickup may add missing pages. Keep the original selection
    -- and the new scans without reintroducing previously excluded files.
    if exists(select from rr_ai_private.po_submissions s where s.load_id=new.load_id and s.stop_key=new.stop_key) then
      perform rr_ai_private.po_submit(new.load_id,new.stop_key,(
        select s.bol_ids||array(select f.document_id from rr_lease_private.pickup_effective_filings f
          join public.rr_lease_documents d on d.id=f.document_id and d.load_id=s.load_id
          where f.stop_key=s.stop_key and f.attachment_kind='bol' and f.filed_at>=new.opened_at)
        from rr_ai_private.po_submissions s where s.load_id=new.load_id and s.stop_key=new.stop_key));
    else perform rr_ai_private.po_submit(new.load_id,new.stop_key,null);
    end if;
  elsif tg_table_name='driver_stop_completions' then
    if not exists(select from rr_ai_private.po_submissions s where s.load_id=new.load_id and s.stop_key=new.stop_key) then
      perform rr_ai_private.po_submit(new.load_id,new.stop_key,null);
    end if;
  else
    perform rr_ai_private.po_refresh(new.load_id,new.stop_key);
  end if;
  return null;
exception when others then
  raise warning 'PO advisory failed (%)',sqlstate;
  return null;
end $$;
create trigger po_packet_submitted after insert or update of document_ids on rr_lease_private.pickup_mail_packets
  for each row when (new.source='app') execute function rr_ai_private.po_event();
create trigger po_reopened_finished after update of closed_at on rr_lease_private.pickup_loading
  for each row when (old.closed_at is null and new.closed_at is not null) execute function rr_ai_private.po_event();
create trigger po_pickup_completed after insert on rr_lease_private.driver_stop_completions
  for each row execute function rr_ai_private.po_event();
create trigger po_reader_finished after insert or update of status on rr_ai_private.bol_rate_checks
  for each row execute function rr_ai_private.po_event();


-- Return only order identifiers and the comparison outcome to the current
-- assigned driver and fleet owner. Do not expose documents or other contacts.
create function public.rr_pickup_po_status(p_load_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select case when exists(select from rr_dispatch_private.po_check_drivers p join public.rr_lease_operators o
    on p.driver_id=o.driver_user_id and p.owner_id=o.carrier_user_id and o.company_archived_at is null
    join public.rr_lease_loads l on l.operator_id=o.id and l.id=p_load_id and l.cancelled_at is null
    where auth.uid() in (p.owner_id,p.driver_id)) then coalesce(jsonb_agg(s.result||jsonb_build_object('stopKey',s.stop_key,'updatedAt',s.updated_at) order by s.updated_at desc),'[]'::jsonb) else null end
    from rr_ai_private.po_submissions s
    join public.rr_lease_loads l on l.id=s.load_id and l.cancelled_at is null
    join public.rr_lease_operators o on o.id=l.operator_id and o.company_archived_at is null
      and o.carrier_user_id=s.owner_id and o.driver_user_id=s.driver_id
    join rr_dispatch_private.po_check_drivers p on p.driver_id=s.driver_id and p.owner_id=s.owner_id
    where s.load_id=p_load_id and auth.uid() in (s.driver_id,s.owner_id)
      and exists(select from rr_lease_private.route_stops(l) t where t->>'kind'='pickup' and t->>'key'=s.stop_key)
$$;
revoke all on function public.rr_pickup_po_status(uuid) from public,anon,authenticated;
grant execute on function public.rr_pickup_po_status(uuid) to authenticated;

create function public.rr_pickup_po_alert_claim(p_ticket text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare item rr_ai_private.po_notices; payload jsonb;
begin
  if coalesce(p_ticket,'')!~'^[0-9a-f]{64}$' then return null;end if;
  select * into item from rr_ai_private.po_notices where ticket_hash=extensions.digest(p_ticket,'sha256')
    and status='queued' and changed_at>now()-interval '90 seconds' for update;
  if not found then return null;end if;
  select s.result||jsonb_build_object('id',item.id,'recipient',lower(d.email),'office',lower(a.email),'loadNumber',l.load_number)
    into payload from rr_ai_private.po_submissions s
    join public.rr_lease_loads l on l.id=s.load_id and l.cancelled_at is null and l.status in ('assigned','picked_up')
    join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=s.owner_id and o.driver_user_id=s.driver_id
       and o.company_archived_at is null and o.workspace_kind='leased'
    join rr_dispatch_private.po_check_drivers p on p.owner_id=s.owner_id and p.driver_id=s.driver_id
    join auth.users d on d.id=s.driver_id and d.email_confirmed_at is not null and d.deleted_at is null
       and not coalesce(d.is_anonymous,false) and coalesce(d.banned_until<=now(),true)
    join auth.users a on a.id=s.owner_id and lower(a.email)='nartaexpress@hotmail.com'
       and a.email_confirmed_at is not null and a.deleted_at is null
    where s.load_id=item.load_id and s.stop_key=item.stop_key and s.driver_id=item.driver_id
      and exists(select from rr_lease_private.operator_invites i where i.operator_id=o.id and i.email=lower(d.email))
      and exists(select from rr_lease_private.route_stops(l) st where st->>'kind'='pickup' and st->>'key'=s.stop_key)
      and s.result->>'status' in ('missing','unclear') and item.fingerprint=extensions.digest(s.result::text,'sha256')
      and s.submitted_at>now()-interval '90 minutes'
      and not exists(select from rr_lease_private.driver_stop_arrivals t where t.load_id=s.load_id
        and t.kind='delivery' and t.arrived_at>=s.submitted_at);
  update rr_ai_private.po_notices set status=case when payload is null then 'obsolete' else 'submitting' end,
    ticket_hash=null,changed_at=clock_timestamp() where id=item.id;
  return payload;
end $$;
create function public.rr_pickup_po_alert_finish(p_id uuid,p_status text,p_provider_id uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if p_status is null or p_status not in ('accepted','failed','unknown') or (p_status='accepted')<>(p_provider_id is not null) then return false;end if;
  update rr_ai_private.po_notices set status=p_status,provider_id=p_provider_id,changed_at=clock_timestamp()
   where id=p_id and status='submitting';
  return found;
end $$;
revoke all on function public.rr_pickup_po_alert_claim(text),public.rr_pickup_po_alert_finish(uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.rr_pickup_po_alert_claim(text),public.rr_pickup_po_alert_finish(uuid,text,uuid) to service_role;

-- Guard against lost OCR callbacks and a race between concurrent filing and
-- submit. Only retry definite failures and unclaimed tickets. A provider
-- timeout can mean submitted, so it must never be replayed.
create function rr_ai_private.po_reconcile() returns void language plpgsql security definer set search_path='' as $$
declare r record;
begin
  for r in select load_id,stop_key from rr_ai_private.po_submissions where result->>'status'='checking'
    and updated_at<now()-interval '8 seconds' order by updated_at limit 40
  loop perform rr_ai_private.po_refresh(r.load_id,r.stop_key);end loop;
  for r in select id from rr_ai_private.po_notices where status in ('failed','queued') and attempts<3
    and changed_at<now()-interval '45 seconds' and created_at>now()-interval '8 minutes' limit 10 for update skip locked
  loop perform rr_ai_private.po_dispatch(r.id);end loop;
  update rr_ai_private.po_notices set status='unknown',changed_at=clock_timestamp()
    where status='submitting' and changed_at<now()-interval '2 minutes';
end $$;
revoke all on function rr_ai_private.po_clean(text[]),rr_ai_private.po_valid(text[]),
 rr_ai_private.po_compare(text[],text[],boolean),rr_ai_private.po_current(rr_ai_private.po_submissions),
 rr_ai_private.po_dispatch(uuid),rr_ai_private.po_refresh(uuid,text),rr_ai_private.po_submit(uuid,text,uuid[]),
 rr_ai_private.po_event(),rr_ai_private.po_reconcile() from public,anon,authenticated;
select cron.schedule('rr-pickup-po-reconcile','30 seconds','select rr_ai_private.po_reconcile()');
notify pgrst,'reload schema';

CREATE OR REPLACE FUNCTION rr_ai_private.bol_rate_alerts()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
 select coalesce((select jsonb_agg(jsonb_build_object('id',n.id,'loadId',s.load_id,'stopKey',s.stop_key,
   'status','review','issues','[]'::jsonb,'poCheck',s.result,'createdAt',s.updated_at) order by s.updated_at desc)
   from rr_ai_private.po_submissions s join rr_ai_private.po_notices n
    on n.load_id=s.load_id and n.stop_key=s.stop_key and n.driver_id=s.driver_id and n.fingerprint=extensions.digest(s.result::text,'sha256')
   join public.rr_lease_loads l on l.id=s.load_id and l.status in ('assigned','picked_up') and l.cancelled_at is null
   join public.rr_lease_operators o on o.id=l.operator_id and o.driver_user_id=s.driver_id and o.carrier_user_id=s.owner_id and o.company_archived_at is null
   where s.owner_id=auth.uid() and n.resolved_at is null and s.result->>'status' in ('missing','unclear')),'[]'::jsonb)
 || coalesce(jsonb_agg(jsonb_build_object('id',id,'loadId',load_id,'stopKey',stop_key,'status',display_status,
   'issues',issues,'createdAt',created_at) order by created_at desc),'[]'::jsonb)
 from rr_ai_private.current_dispatch_checks where owner_id=auth.uid()
  and display_status in ('review','unclear','unavailable','missing_rate','budget')
$function$
;
CREATE OR REPLACE FUNCTION public.rr_resolve_bol_alert(p_check_id uuid, p_load_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
update rr_ai_private.po_notices n set resolved_at=clock_timestamp()
from rr_ai_private.po_submissions s where n.id=p_check_id and n.load_id=p_load_id and s.load_id=n.load_id
  and s.stop_key=n.stop_key and s.owner_id=auth.uid() and s.driver_id=n.driver_id
  and n.fingerprint=extensions.digest(s.result::text,'sha256');
if found then return true;end if;
insert into rr_ai_private.bol_check_resolutions(check_id,owner_id,issues)
select a.id,a.owner_id,a.issues from rr_ai_private.active_bol_rate a where a.id=p_check_id and a.owner_id=auth.uid() and a.load_id=p_load_id and a.display_status in ('review','unclear','unavailable','missing_rate','budget')
on conflict(check_id) do update set issues=excluded.issues,resolved_at=now() where rr_ai_private.bol_check_resolutions.owner_id=auth.uid();
return found;
end $function$
;
