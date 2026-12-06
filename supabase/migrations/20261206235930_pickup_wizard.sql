begin;
set local lock_timeout='4s';

-- A pickup has one outbound packet regardless of the device, selected pages
-- or caller. A lost response after handoff never opens another send window.
create table rr_lease_private.pickup_mail_packets (
  id uuid primary key default gen_random_uuid(),
  load_id uuid not null references public.rr_lease_loads(id) on delete cascade,
  stop_key text not null,
  actor uuid not null,
  recipient text not null,
  cc text not null,
  status text not null check(status in ('preparing','sending','accepted','review','retry')),
  source text not null default 'app' check(source in ('app','outlook')),
  document_ids uuid[] not null default '{}',
  context_hash bytea,
  claim uuid not null default gen_random_uuid(),
  changed_at timestamptz not null default clock_timestamp(),
  external_reference text unique,
  external_files text[] not null default '{}',
  unique(load_id,stop_key),
  check ((source='app' and cardinality(document_ids)>0 and context_hash is not null and external_reference is null)
    or (source='outlook' and status='accepted' and nullif(btrim(external_reference),'') is not null
      and cardinality(external_files)>0 and cardinality(document_ids)=0))
);
alter table rr_lease_private.pickup_mail_packets enable row level security;
revoke all on rr_lease_private.pickup_mail_packets from public,anon,authenticated,service_role;

-- A cached older app can still try to send a single BOL. Serialize it with
-- the packet claim and prevent that channel from sending a second copy.
create function rr_lease_private.guard_legacy_pickup_mail() returns trigger
language plpgsql set search_path='' as $$
declare lid uuid;
begin
  select load_id into strict lid from public.rr_lease_documents where id=new.document_id;
  perform pg_advisory_xact_lock(hashtextextended('pickup-mail:'||lid||':'||new.stop_key,0));
  if exists(select from rr_lease_private.pickup_mail_packets q
      where q.load_id=lid and q.stop_key=new.stop_key and q.status<>'retry') then
    raise exception 'Check the pickup email receipt before sending.' using errcode='22023';
  end if;
  return new;
end $$;
revoke all on function rr_lease_private.guard_legacy_pickup_mail() from public,anon,authenticated,service_role;
create trigger guard_pickup_packet before insert on rr_lease_private.pickup_bol_mail
  for each row when (new.status='preparing') execute function rr_lease_private.guard_legacy_pickup_mail();

-- Both the preflight and the last check before Microsoft get the addresses
-- from the current assignment. No entered address or generic office role
-- grants permission to send. Do not disclose a previous driver's mailbox.
create function rr_lease_private.pickup_mail_state(p_actor uuid,p_load_id uuid,p_stop_key text,p_ignore uuid default null)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  l public.rr_lease_loads; o public.rr_lease_operators; g rr_lease_private.terminal_stop_progress;
  s jsonb; packet rr_lease_private.pickup_mail_packets; old rr_lease_private.pickup_bol_mail;
  driver uuid; broker text; mailbox text; phase text:='ready'; issue text; via text;
  sent_at timestamptz; docs uuid[]:='{}'; file_count int:=0;
begin
  select src.* into l from public.rr_lease_loads src
    join public.rr_lease_operators op on op.id=src.operator_id
    join auth.users u on u.id=p_actor and u.email_confirmed_at is not null and u.deleted_at is null
      and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<=now())
    where src.id=p_load_id and src.load_type='FREIGHT' and src.status in ('assigned','picked_up','delivered','closed')
      and op.company_archived_at is null and (op.carrier_user_id=p_actor or (op.workspace_kind='leased' and op.driver_user_id=p_actor))
      and not exists(select from rr_lease_private.ratecon_test_loads t where t.load_id=src.id);
  if not found then raise insufficient_privilege using message='Assigned pickup unavailable.'; end if;
  select * into strict o from public.rr_lease_operators where id=l.operator_id;
  select x into s from rr_lease_private.route_stops(l) x where x->>'key'=p_stop_key and x->>'kind'='pickup';
  if s is null then raise invalid_parameter_value using message='Refresh the pickup.'; end if;
  driver:=case o.workspace_kind when 'leased' then o.driver_user_id when 'carrier' then o.carrier_user_id end;
  select lower(u.email) into mailbox from auth.users u where u.id=driver and u.email_confirmed_at is not null
    and u.deleted_at is null and not coalesce(u.is_anonymous,false) and (u.banned_until is null or u.banned_until<=now())
    and length(u.email)<=254 and lower(u.email) ~ '^[a-z0-9._%+-]+@[a-z0-9.-]+[.][a-z]{2,}$'
    and (o.workspace_kind='carrier' or exists(select from rr_lease_private.operator_invites i
      where i.operator_id=o.id and i.email=lower(u.email)));
  broker:=rr_lease_private.pickup_bol_recipient(l);
  select * into g from rr_lease_private.terminal_stop_progress where load_id=l.id and stop_key=p_stop_key;
  select * into packet from rr_lease_private.pickup_mail_packets m
    where m.load_id=l.id and m.stop_key=p_stop_key and m.id is distinct from p_ignore;
  if found then
    phase:=case
      when packet.status='preparing' and packet.changed_at<now()-interval '2 minutes' then 'retry'
      when packet.status='sending' and packet.changed_at<now()-interval '2 minutes' then 'review'
      when packet.status='preparing' then 'sending' else packet.status end;
    if phase<>'retry' then
      via:=packet.source;
      if packet.recipient is distinct from broker or packet.cc is distinct from mailbox then
        phase:='review'; issue:='Contact changed. Check Sent Items before continuing.';
      elsif phase='accepted' then
        sent_at:=packet.changed_at; docs:=packet.document_ids;
        file_count:=cardinality(docs)+cardinality(packet.external_files);
      end if;
    end if;
  end if;
  if phase in ('ready','retry') then
    select m.* into old from rr_lease_private.pickup_bol_mail m join public.rr_lease_documents d on d.id=m.document_id
      where d.load_id=l.id and m.stop_key=p_stop_key and rr_lease_private.pickup_bol_mail_state(m)<>'retry'
      order by (m.status='accepted') desc,m.changed_at desc limit 1;
    if found then
      phase:=case when old.recipient is distinct from broker then 'review' else rr_lease_private.pickup_bol_mail_state(old) end;
      via:='legacy';
      if phase='accepted' then sent_at:=old.changed_at; docs:=array[old.document_id]; file_count:=1; end if;
    elsif g.manually_sent_at is not null then
      via:='manual';
      phase:=case when g.manually_sent_recipient is distinct from broker then 'review' else 'accepted' end;
      if phase='accepted' then sent_at:=g.manually_sent_at; docs:=array[g.manually_sent_document_id]; file_count:=1; end if;
    else
      issue:=case
        when o.carrier_user_id is distinct from rr_lease_private.pod_office_mail_carrier() then 'Office email unavailable.'
        when broker is null then 'Ask dispatch to confirm the broker email.'
        when mailbox is null then 'Ask dispatch to confirm the driver email.'
        when broker in (mailbox,'nartaexpress@hotmail.com') then 'Ask dispatch to check the broker email.'
        when l.status not in ('assigned','picked_up') or l.final_pod_id is not null then 'This load is no longer active.'
        when g.handled_at is null or g.checked_in_at is null then 'Confirm loading first.'
        when not exists(select from rr_lease_private.driver_stop_arrivals a where a.load_id=l.id and a.stop_key=p_stop_key
          and a.kind='pickup' and a.carrier_user_id=o.carrier_user_id and a.actor=driver
          and (o.arrival_driver_changed_at is null or a.arrived_at>=o.arrival_driver_changed_at))
          then 'Refresh and confirm the assigned pickup.'
        when exists(select from rr_lease_private.driver_stop_arrivals a where a.load_id=l.id and a.stop_key<>p_stop_key
          and (a.kind='delivery' or a.arrived_at>g.handled_at)) then 'The trip has moved to another stop.'
      end;
      if issue is not null then phase:='unavailable'; end if;
    end if;
  end if;
  return jsonb_build_object('status',phase,'recipient',broker,'cc',mailbox,'sentAt',sent_at,'documentIds',docs,
    'source',via,'count',file_count,'reason',issue,'loadNumber',l.load_number,
    'awaitBrokerOk',rr_lease_private.terminal_stop_rules(l,s)->'awaitBrokerOk');
end $$;
create function public.rr_pickup_mail_status(p_load_id uuid,p_stop_key text)
returns jsonb language sql stable security definer set search_path='' as $$
  select rr_lease_private.pickup_mail_state(auth.uid(),p_load_id,p_stop_key)
$$;

-- Only the selected originals are included. An untagged BOL is unambiguous
-- only on a single-pickup route. Generic supporting files never qualify.
create function rr_lease_private.pickup_mail_context(p_actor uuid,p_load_id uuid,p_stop_key text,
  p_document_ids uuid[],p_recipient text,p_cc text,p_ignore uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  context jsonb; files jsonb; total bigint; has_bol boolean; single_pickup boolean; l public.rr_lease_loads;
begin
  select src.* into strict l from public.rr_lease_loads src join public.rr_lease_operators op on op.id=src.operator_id
    where src.id=p_load_id for no key update of src for share of op;
  perform pg_advisory_xact_lock(hashtextextended('pickup-mail:'||l.id||':'||p_stop_key,0));
  context:=rr_lease_private.pickup_mail_state(p_actor,l.id,p_stop_key,p_ignore);
  if context->>'status' not in ('ready','retry') then return context; end if;
  if context->>'recipient' is distinct from p_recipient or context->>'cc' is distinct from p_cc then
    raise invalid_parameter_value using message='Refresh and review the recipients.';
  end if;
  if coalesce(cardinality(p_document_ids),0) not between 1 and 25 or array_ndims(p_document_ids)<>1
    or (select count(distinct id) from unnest(p_document_ids) ids(id))<>cardinality(p_document_ids) then
    raise invalid_parameter_value using message='Review the selected pickup pages.';
  end if;
  select count(*)=1 into single_pickup from rr_lease_private.route_stops(l) x where x->>'kind'='pickup';
  select jsonb_agg(jsonb_build_object('id',d.id,'name',d.file_name,'mime',d.mime_type,'size',d.byte_size,
           'sha256',d.sha256,'backend',d.storage_backend,'path',d.storage_path,'kind',d.attachment_kind) order by d.pos),
      sum(d.byte_size),bool_or(d.kind='bol') into files,total,has_bol
    from (
      select doc.*,ids.pos,coalesce(f.attachment_kind,'bol') as attachment_kind
      from unnest(p_document_ids) with ordinality ids(id,pos)
      join public.rr_lease_documents doc on doc.id=ids.id and doc.load_id=l.id
      join public.rr_lease_operators op on op.id=l.operator_id
      left join lateral (
        select r.stop_key,r.attachment_kind from rr_lease_private.pickup_bol_filings r
          where r.document_id=doc.id order by r.filed_at,r.request_id limit 1
      ) f on true
      where doc.is_ready and (doc.operator_visible or op.workspace_kind='carrier')
        and doc.mime_type in ('application/pdf','image/jpeg','image/png','image/webp')
        and not exists(select from public.rr_lease_mail_events e where e.document_id=doc.id and e.rejected_at is not null)
        and ((f.stop_key=p_stop_key and ((doc.kind='bol' and f.attachment_kind='bol')
          or (doc.kind='supporting' and f.attachment_kind in ('cargo','seal'))))
          or (single_pickup and doc.kind='bol' and f.stop_key is null))
      for share of doc
    ) d;
  if coalesce(jsonb_array_length(files),0)<>cardinality(p_document_ids) or has_bol is not true then
    raise insufficient_privilege using message='Select a BOL and files from this pickup only.';
  end if;
  if total>2900000 then
    return context||jsonb_build_object('status','unavailable','reason','Choose fewer files or smaller photos for this email.');
  end if;
  return context||jsonb_build_object('status','preparing','documentIds',p_document_ids,'count',cardinality(p_document_ids),'files',files);
end $$;

-- Only the authenticated Edge worker can claim and advance a packet.
-- Cache a hash of the complete reviewed metadata, never another file copy.
create function public.rr_claim_pickup_mail(p_actor uuid,p_load_id uuid,p_stop_key text,
  p_document_ids uuid[],p_recipient text,p_cc text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare context jsonb; packet rr_lease_private.pickup_mail_packets; payload jsonb;
begin
  context:=rr_lease_private.pickup_mail_context(p_actor,p_load_id,p_stop_key,p_document_ids,p_recipient,p_cc,null);
  if context->>'status'<>'preparing' then return context; end if;
  insert into rr_lease_private.pickup_mail_packets as q(load_id,stop_key,actor,recipient,cc,status,document_ids,context_hash)
    values(p_load_id,p_stop_key,p_actor,p_recipient,p_cc,'preparing',p_document_ids,sha256(convert_to(context::text,'UTF8')))
    on conflict(load_id,stop_key) do update set actor=excluded.actor,recipient=excluded.recipient,cc=excluded.cc,status='preparing',
      document_ids=excluded.document_ids,context_hash=excluded.context_hash,claim=gen_random_uuid(),changed_at=clock_timestamp()
    where q.status='retry' or (q.status='preparing' and q.changed_at<clock_timestamp()-interval '2 minutes')
    returning * into packet;
  if not found then return rr_lease_private.pickup_mail_state(p_actor,p_load_id,p_stop_key); end if;
  select jsonb_agg(f.item||jsonb_build_object('bytes',case when f.item->>'backend'='database' then
      (select translate(encode(string_agg(c.bytes,''::bytea order by c.chunk_index),'base64'),E'\n','')
       from rr_lease_private.document_chunks c where c.document_id=(f.item->>'id')::uuid) end) order by f.pos)
    into payload from jsonb_array_elements(context->'files') with ordinality f(item,pos);
  return context||jsonb_build_object('jobId',packet.id,'claim',packet.claim,'files',payload);
end $$;

create function public.rr_advance_pickup_mail(p_job uuid,p_claim uuid,p_status text)
returns boolean language plpgsql security definer set search_path='' as $$
declare packet rr_lease_private.pickup_mail_packets; context jsonb;
begin
  select * into packet from rr_lease_private.pickup_mail_packets where id=p_job and claim=p_claim and source='app';
  if not found then return false; end if;
  if p_status='sending' then
    if packet.status<>'preparing' then return false; end if;
    context:=rr_lease_private.pickup_mail_context(packet.actor,packet.load_id,packet.stop_key,packet.document_ids,
      packet.recipient,packet.cc,packet.id);
    if context->>'status'<>'preparing' or sha256(convert_to(context::text,'UTF8')) is distinct from packet.context_hash then
      return false;
    end if;
  end if;
  update rr_lease_private.pickup_mail_packets set status=p_status,changed_at=clock_timestamp()
    where id=p_job and claim=p_claim and source='app' and (
      (status='preparing' and p_status='sending' and changed_at>=clock_timestamp()-interval '2 minutes')
      or (status='sending' and p_status in ('accepted','review'))
      or (p_status='retry' and status in ('preparing','sending')));
  return found;
end $$;

-- Feed only accepted BOL originals into existing completion and clearance
-- checks. The original role, recipient, rejection and delivery filters remain.
do $migration$
declare
  definition text:=pg_get_functiondef('public.rr_driver_stop_mail_receipts(uuid)'::regprocedure);
  original text:=$src$select x.stop_key,d.id,'pod',m.changed_at$src$;
  expanded text:=$src$select m.stop_key,d.id,'bol',m.changed_at
    from allowed l join rr_lease_private.pickup_mail_packets m
      on m.load_id=l.id and m.recipient=l.recipient and m.status='accepted' and m.source='app'
    join public.rr_lease_documents d on d.id=any(m.document_ids) and d.load_id=l.id and d.kind='bol'
      and d.is_ready and (d.operator_visible or l.workspace_kind='carrier')
    union all
    select x.stop_key,d.id,'pod',m.changed_at$src$;
begin
  if length(definition)-length(replace(definition,original,''))<>length(original) then
    raise exception 'Unexpected broker receipt definition';
  end if;
  execute replace(definition,original,expanded);
end $migration$;

revoke all on function rr_lease_private.pickup_mail_state(uuid,uuid,text,uuid),
  rr_lease_private.pickup_mail_context(uuid,uuid,text,uuid[],text,text,uuid),
  public.rr_pickup_mail_status(uuid,text),public.rr_claim_pickup_mail(uuid,uuid,text,uuid[],text,text),
  public.rr_advance_pickup_mail(uuid,uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.rr_pickup_mail_status(uuid,text) to authenticated;
grant execute on function public.rr_claim_pickup_mail(uuid,uuid,text,uuid[],text,text),
  public.rr_advance_pickup_mail(uuid,uuid,text) to service_role;
notify pgrst,'reload schema';
commit;
