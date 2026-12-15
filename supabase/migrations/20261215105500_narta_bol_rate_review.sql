-- Compare new stop-linked BOLs to the current rate confirmation, independently
-- of packet submission. No backfill, no document edits, no triggers on billing.
begin;
set local lock_timeout='4s';

create table rr_ai_private.bol_rate_checks(
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null,
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  stop_key text not null,
  bol_id uuid not null references public.rr_lease_documents(id) on delete cascade,
  rate_id uuid references public.rr_lease_documents(id) on delete cascade,
  bol_hash text not null, rate_hash text,
  status text not null check(status in ('pending','reading','missing_rate','clear','unclear','review','budget','unavailable')),
  ticket_hash bytea unique, claim uuid unique, issues jsonb not null default '[]',
  created_at timestamptz not null default clock_timestamp(),
  unique nulls not distinct (owner_id,load_id,stop_key,bol_id,rate_id)
);
alter table rr_ai_private.bol_rate_checks enable row level security;
revoke all on rr_ai_private.bol_rate_checks from public,anon,authenticated,service_role;
create index bol_rate_by_load on rr_ai_private.bol_rate_checks(load_id,stop_key);

-- Only current, effective filings count. Older uploads retain immutable originals
-- even when their visible type changes. BOLs need not carry is_current.
create view rr_ai_private.active_bol_rate with(security_invoker=true) as
 select j.*,o.driver_user_id,
  case when j.status in ('pending','reading') and j.created_at<now()-interval '2 minutes'
    then 'unavailable' else j.status end as display_status
 from rr_ai_private.bol_rate_checks j
 join public.rr_lease_loads l on l.id=j.load_id and l.cancelled_at is null
 join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=j.owner_id and o.company_archived_at is null
 join public.rr_lease_documents b on b.id=j.bol_id and b.load_id=l.id and b.is_ready and b.sha256=j.bol_hash
 left join public.rr_lease_documents r on r.load_id=l.id and r.kind='ratecon' and r.is_current and r.is_ready
 where r.id is not distinct from j.rate_id and r.sha256 is not distinct from j.rate_hash
 and exists(select from rr_lease_private.pickup_effective_filings f where f.document_id=b.id
          and f.stop_key=j.stop_key and f.attachment_kind='bol');
revoke all on rr_ai_private.active_bol_rate from public,anon,authenticated,service_role;

create function rr_ai_private.enqueue_bol_rate(p_doc uuid,p_stop text)
returns void language plpgsql security invoker set search_path='' as $$
declare ticket text:=encode(extensions.gen_random_bytes(32),'hex'); task rr_ai_private.bol_rate_checks;
begin
  insert into rr_ai_private.bol_rate_checks(owner_id,load_id,stop_key,bol_id,rate_id,bol_hash,rate_hash,status,ticket_hash)
  select c.owner_id,l.id,p_stop,b.id,r.id,b.sha256,r.sha256,
    case when r.id is null then 'missing_rate'
      when not c.enabled or b.storage_backend<>'database' or r.storage_backend<>'database'
        or greatest(b.byte_size,r.byte_size)>4194304 then 'unavailable'
      else 'pending' end,extensions.digest(ticket,'sha256')
  from public.rr_lease_documents b
  join public.rr_lease_loads l on l.id=b.load_id and l.cancelled_at is null
  join public.rr_lease_operators o on o.id=l.operator_id and o.company_archived_at is null
  join rr_ai_private.control c on c.singleton and c.owner_id=o.carrier_user_id
  left join public.rr_lease_documents r on r.load_id=l.id and r.kind='ratecon' and r.is_ready and r.is_current
  where b.id=p_doc and b.kind in ('bol','supporting') and b.is_ready
    and exists(select from rr_lease_private.pickup_effective_filings f where f.document_id=b.id and f.stop_key=p_stop and f.attachment_kind='bol')
  order by r.revision desc limit 1 on conflict do nothing returning * into task;
  if task.status='pending' then
    begin
      -- Dispatch after commit. No documents, credentials or driver data in the webhook.
      perform net.http_post(url:='https://owner-op-road-ready.vercel.app/api/bol-review',
        body:=jsonb_build_object('ticket',ticket),timeout_milliseconds:=65000);
    exception when others then
      update rr_ai_private.bol_rate_checks set status='unavailable',ticket_hash=null where id=task.id;
    end;
  end if;
end $$;
revoke all on function rr_ai_private.enqueue_bol_rate(uuid,text) from public,anon,authenticated,service_role;

create function rr_ai_private.bol_rate_event() returns trigger language plpgsql security definer set search_path='' as $$
declare item record;
begin
  if tg_table_name='rr_lease_documents' then
    -- Late or revised RateCon. Only revisit new checks, never historical loads.
    for item in select distinct bol_id,stop_key from rr_ai_private.bol_rate_checks
      where load_id=new.load_id and created_at>now()-interval '7 days'
    loop perform rr_ai_private.enqueue_bol_rate(item.bol_id,item.stop_key);end loop;
  else
    perform rr_ai_private.enqueue_bol_rate(new.document_id,new.stop_key);
  end if;
  return null;
exception when others then
  -- An advisory lookup must never roll back the driver's upload.
  raise warning 'BOL review could not be scheduled (%)',sqlstate;
  return null;
end $$;
revoke all on function rr_ai_private.bol_rate_event() from public,anon,authenticated,service_role;

create trigger narta_new_bol after insert on rr_lease_private.pickup_bol_filings
 for each row when (new.attachment_kind='bol') execute function rr_ai_private.bol_rate_event();
create trigger narta_corrected_bol after insert or update of attachment_kind on rr_lease_private.pickup_attachment_classifications
 for each row when (new.attachment_kind='bol') execute function rr_ai_private.bol_rate_event();
create trigger narta_new_rate after insert or update of is_ready,is_current on public.rr_lease_documents
 for each row when (new.kind='ratecon' and new.is_ready and new.is_current) execute function rr_ai_private.bol_rate_event();

create function rr_ai_private.bol_rate_file(p_id uuid,p_hash text) returns jsonb
language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('sha256',d.sha256,'mime',d.mime_type,'base64',replace(encode(x.raw,'base64'),chr(10),''))
 from public.rr_lease_documents d
 cross join lateral (select string_agg(c.bytes,''::bytea order by c.chunk_index) raw,count(*) n
                     from rr_lease_private.document_chunks c where c.document_id=d.id) x
 where d.id=p_id and d.sha256=p_hash and d.is_ready and d.byte_size between 1 and 4194304
  and x.n=d.chunk_count and octet_length(x.raw)=d.byte_size and encode(extensions.digest(x.raw,'sha256'),'hex')=p_hash
$$;
revoke all on function rr_ai_private.bol_rate_file(uuid,text) from public,anon,authenticated,service_role;

-- Server-only endpoints require both the control secret and a one-time work
-- capability. Neither a guessed document id nor a signed-in driver can read files.
create function rr_ai_private.bol_rate_claim(p_ticket text,p_token text,p_claim uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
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
 return jsonb_build_object('ownerId',j.owner_id,'bol',b,'rate',r);
end $$;
create function public.rr_bol_rate_claim(p_ticket text,p_token text,p_claim uuid)
returns jsonb language sql security invoker set search_path='' as $$select rr_ai_private.bol_rate_claim(p_ticket,p_token,p_claim)$$;
revoke all on function public.rr_bol_rate_claim(text,text,uuid),rr_ai_private.bol_rate_claim(text,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_bol_rate_claim(text,text,uuid),rr_ai_private.bol_rate_claim(text,text,uuid) to anon;

create function rr_ai_private.bol_rate_finish(p_claim uuid,p_token text,p_status text,p_issues jsonb)
returns boolean language plpgsql security definer set search_path='' as $$
begin
 if coalesce(p_token,'')!~'^[0-9a-f]{64}$' or coalesce(p_status,'') not in ('review','clear','unclear','budget','unavailable')
   or jsonb_typeof(p_issues) is distinct from 'array' then return false;end if;
 if jsonb_array_length(p_issues)>8 or (p_status='review')<>(jsonb_array_length(p_issues)>0)
  or exists(select from jsonb_array_elements(p_issues) x where jsonb_typeof(x)<>'object'
   or not (x ?& array['field','bol','rate','bolPage','ratePage'])
   or x-array['field','bol','rate','bolPage','ratePage']<>'{}'::jsonb
   or coalesce(x->>'field','') not in ('pickup','delivery','shipper','consignee','load_number','po_number','bol_number','commodity','weight','pallets','ship_date','equipment','document_type')
   or jsonb_typeof(x->'bol')<>'string' or jsonb_typeof(x->'rate')<>'string'
   or length(trim(x->>'bol')) not between 1 and 100 or length(trim(x->>'rate')) not between 1 and 100
   or coalesce(x->>'bolPage','')!~'^[1-9][0-9]{0,2}$' or coalesce(x->>'ratePage','')!~'^[1-9][0-9]{0,2}$'
   or (x->>'bolPage')::int>500 or (x->>'ratePage')::int>500)
 then return false;end if;
 update rr_ai_private.bol_rate_checks t set status=p_status,issues=p_issues
 where t.claim=p_claim and t.status='reading' and t.created_at>now()-interval '2 minutes'
  and exists(select from rr_ai_private.control c where c.singleton and c.owner_id=t.owner_id and c.token_hash=extensions.digest(p_token,'sha256'))
  and exists(select from rr_ai_private.active_bol_rate a where a.id=t.id);
 return found;
end $$;
create function public.rr_bol_rate_finish(p_claim uuid,p_token text,p_status text,p_issues jsonb)
returns boolean language sql security invoker set search_path='' as $$select rr_ai_private.bol_rate_finish(p_claim,p_token,p_status,p_issues)$$;
revoke all on function public.rr_bol_rate_finish(uuid,text,text,jsonb),rr_ai_private.bol_rate_finish(uuid,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rr_bol_rate_finish(uuid,text,text,jsonb),rr_ai_private.bol_rate_finish(uuid,text,text,jsonb) to anon;

-- Owners see the competing values. Driver responses only include the mismatch
-- category, never private RateCon terms, raw originals, tickets or other stops.
create function rr_ai_private.bol_rate_alerts() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',id,'loadId',load_id,'stopKey',stop_key,'status',display_status,
   'issues',issues,'createdAt',created_at) order by created_at desc),'[]'::jsonb)
 from rr_ai_private.active_bol_rate where owner_id=auth.uid()
  and display_status in ('review','unclear','unavailable','missing_rate','budget')
$$;
create function public.rr_bol_rate_alerts() returns jsonb language sql stable security invoker set search_path='' as $$
 select rr_ai_private.bol_rate_alerts()
$$;
create function rr_ai_private.bol_rate_status(p_load_id uuid,p_stop_key text) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('documentId',bol_id,'sha256',bol_hash,'status',display_status,
  'fields',(select coalesce(jsonb_agg(x->>'field'),'[]'::jsonb) from jsonb_array_elements(issues) x))),'[]'::jsonb)
 from rr_ai_private.active_bol_rate where auth.uid() in (driver_user_id,owner_id) and load_id=p_load_id and stop_key=p_stop_key
$$;
create function public.rr_bol_rate_status(p_load_id uuid,p_stop_key text) returns jsonb language sql stable security invoker set search_path='' as $$
 select rr_ai_private.bol_rate_status(p_load_id,p_stop_key)
$$;
revoke all on function public.rr_bol_rate_status(uuid,text),rr_ai_private.bol_rate_status(uuid,text),
 public.rr_bol_rate_alerts(),rr_ai_private.bol_rate_alerts() from public,anon,authenticated,service_role;
grant execute on function public.rr_bol_rate_status(uuid,text),rr_ai_private.bol_rate_status(uuid,text),
 public.rr_bol_rate_alerts(),rr_ai_private.bol_rate_alerts() to authenticated;
notify pgrst,'reload schema';
commit;
