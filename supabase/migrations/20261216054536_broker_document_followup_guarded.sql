create table rr_dispatch_private.broker_document_followup_scope (
 owner_id uuid primary key, enabled_at timestamptz not null default clock_timestamp(), enabled boolean not null default true
);
alter table rr_dispatch_private.broker_document_followup_scope enable row level security;
insert into rr_dispatch_private.broker_document_followup_scope(owner_id)
 select rr_dispatch_private.broker_watch_owner() where rr_dispatch_private.broker_watch_owner() is not null;
create table rr_dispatch_private.broker_document_followups (
 id uuid primary key default gen_random_uuid(), owner_id uuid not null, load_id uuid not null, message_id text not null,
 kind text not null check(kind in ('bol','pod')), status text not null check(status in ('held','claimed','accepted','unknown')),
 reason text, document_ids uuid[], original_at timestamptz, original_recipient text, provider_id uuid,
 created_at timestamptz not null default clock_timestamp(), changed_at timestamptz not null default clock_timestamp(),
 unique(owner_id,load_id,message_id,kind)
);
alter table rr_dispatch_private.broker_document_followups enable row level security;
create unique index broker_document_followup_one_send on rr_dispatch_private.broker_document_followups(owner_id,load_id,kind)
 where status in ('claimed','accepted','unknown');
create function public.rr_broker_document_followup_claim(p_lease uuid,p_load_id uuid,p_message_id text,p_kind text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); a rr_dispatch_private.broker_operational_review%rowtype;
 l public.rr_lease_loads%rowtype; r rr_dispatch_private.broker_mail_routes%rowtype;
 j uuid; ids uuid[]; original_time timestamptz; recipient text; rt jsonb; oldrt jsonb; original_job uuid;
 files jsonb; hold_reason text:='unverified_document'; n int; total bigint;
begin
 if office is null or p_kind not in ('bol','pod') then return null; end if;
 select * into a from rr_dispatch_private.broker_operational_review where owner_id=office and load_id=p_load_id and message_id=p_message_id
 and analyzed_at is not null and received_at>clock_timestamp()-interval '24 hours'
 and received_at >= (select enabled_at from rr_dispatch_private.broker_document_followup_scope where owner_id=office and enabled);
 if not found then return null;end if;
 select x.* into l from public.rr_lease_loads x join public.rr_lease_operators o on o.id=x.operator_id 
 where x.id=p_load_id and o.carrier_user_id=office and o.company_archived_at is null and x.cancelled_at is null and x.load_type='FREIGHT' and x.load_number !~* '^TEST[-_]';
 if not found then return null;end if;
 insert into rr_dispatch_private.broker_document_followups(owner_id,load_id,message_id,kind,status,reason)
 values(office,l.id,p_message_id,p_kind,'held','verification_pending') on conflict do nothing returning id into j;
 if j is null then return null;end if;
 select * into r from rr_dispatch_private.broker_mail_routes where load_id=l.id and owner_id=office and load_number=l.load_number;
 rt:=r.settings->(case when p_kind='pod' then 'pod' else 'pickup_documents' end);
 if rt->>'mode' is distinct from 'thread' or not (
 a.sender=r.broker_email or coalesce(rt->'thread'->'to','[]') ? a.sender or coalesce(rt->'thread'->'cc','[]') ? a.sender
 ) then hold_reason:='unverified_team';
 elsif p_kind='pod' then
   select count(*) into n from rr_lease_private.arrival_pod_mail where load_id=l.id and purpose='delivery_review' and status='accepted';
   if n=1 and l.status='delivered' and l.final_pod_id is not null then
    select id,document_ids,changed_at,lower(arrival_pod_mail.recipient) into original_job,ids,original_time,recipient
    from rr_lease_private.arrival_pod_mail where load_id=l.id and purpose='delivery_review' and status='accepted'
     and returned_at is null and broker_received_at is null;
    if ids is distinct from array[l.final_pod_id] then ids:=null; end if;
   end if;
 else
   select count(*) into n from rr_lease_private.pickup_mail_packets where load_id=l.id and status='accepted';
   if n=1 and l.status in ('picked_up','delivered') then
    select id,document_ids,changed_at,lower(pickup_mail_packets.recipient) into original_job,ids,original_time,recipient
    from rr_lease_private.pickup_mail_packets where load_id=l.id and status='accepted';
   end if;
 end if;
 if ids is not null and cardinality(ids) between 1 and 12 and original_time<a.received_at and recipient=r.broker_email then
  select count(*),sum(d.byte_size),jsonb_agg(jsonb_build_object('id',d.id,'name',d.file_name,'mime',d.mime_type,'size',d.byte_size,'sha256',d.sha256,
    'bytes',replace(encode((select string_agg(c.bytes,''::bytea order by c.chunk_index) from rr_lease_private.document_chunks c where c.document_id=d.id),'base64'), E'\n','')) order by d.id)
   into n,total,files from public.rr_lease_documents d where d.id=any(ids) and d.load_id=l.id and d.kind=p_kind and d.is_current and d.is_ready and d.storage_backend='database'
    and d.mime_type='application/pdf' and d.byte_size between 1 and 5000000 and d.sha256 ~ '^[a-f0-9]{64}$'
    and (select count(*) from rr_lease_private.document_chunks c where c.document_id=d.id)=d.chunk_count;
  if n=cardinality(ids) and total<=5000000 and (select count(*) from public.rr_lease_documents d where d.load_id=l.id and d.kind=p_kind and d.is_current and d.is_ready)=n then
   begin
    update rr_dispatch_private.broker_document_followups set status='claimed',reason=null,document_ids=ids,original_at=original_time,original_recipient=recipient,changed_at=clock_timestamp() where id=j;
   exception when unique_violation then
    update rr_dispatch_private.broker_document_followups set reason='already_attempted' where id=j;return jsonb_build_object('id',j,'status','held','reason','already_attempted','loadNumber',l.load_number,'kind',p_kind);
   end;
   select route into oldrt from rr_dispatch_private.broker_mail_route_snapshots where load_id=l.id and job_id=original_job and event=(case when p_kind='pod' then 'pod' else 'pickup_documents' end);
   return jsonb_build_object('id',j,'status','claimed','loadNumber',l.load_number,'kind',p_kind,'recipient',recipient,'route',rt,'originalAt',original_time,'originalRoute',oldrt,'files',files);
  end if;
 end if;
 update rr_dispatch_private.broker_document_followups set reason=hold_reason,changed_at=clock_timestamp() where id=j;
 return jsonb_build_object('id',j,'status','held','reason',hold_reason,'loadNumber',l.load_number,'kind',p_kind);
end $$;
create function public.rr_broker_document_followup_finish(p_lease uuid,p_id uuid,p_status text,p_provider_id uuid,p_reason text)
returns boolean language plpgsql security definer set search_path='' as $$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease);
begin
 if office is null or p_status not in ('accepted','unknown','held') or (p_status='accepted')<>(p_provider_id is not null) then return false;end if;
 update rr_dispatch_private.broker_document_followups set status=p_status,provider_id=p_provider_id,reason=p_reason,changed_at=clock_timestamp() where id=p_id and owner_id=office and status='claimed';
 return found;
end $$;
revoke all on function public.rr_broker_document_followup_claim(uuid,uuid,text,text) from public,anon,authenticated;
revoke all on function public.rr_broker_document_followup_finish(uuid,uuid,text,uuid,text) from public,anon,authenticated;
grant execute on function public.rr_broker_document_followup_claim(uuid,uuid,text,text) to service_role;
grant execute on function public.rr_broker_document_followup_finish(uuid,uuid,text,uuid,text) to service_role;