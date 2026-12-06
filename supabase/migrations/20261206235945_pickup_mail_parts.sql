begin;
set local lock_timeout='4s';

-- Each entry is the last file position in a provider message. Existing receipts
-- and in-flight single messages retain their original hash and claim.
alter table rr_lease_private.pickup_mail_packets
  add column part_ends integer[] not null default '{}',
  add column sent_parts integer not null default 0,
  add constraint pickup_mail_part_cursor check (
    sent_parts>=0 and (sent_parts<greatest(1,cardinality(part_ends))
      or (sent_parts=greatest(1,cardinality(part_ends)) and status='accepted'))
  );

-- The transport limit applies to one message. Only that message's bytes will
-- be materialized. The complete ordered manifest stays fixed across requests.
create function rr_lease_private.pickup_mail_boundaries(files jsonb)
returns integer[] language plpgsql immutable set search_path='' as $$
declare
  ends integer[]:='{}'; file_bytes integer; n integer:=0; used integer:=0; in_part integer:=0;
begin
  for file_bytes in select (f->>'size')::integer from jsonb_array_elements(files) f loop
    if file_bytes is null or file_bytes not between 1 and 2900000 then
      raise invalid_parameter_value using message='Rescan the large original in smaller pages.';
    end if;
    if in_part=25 or used+file_bytes>2900000 then
      ends:=array_append(ends,n); used:=0; in_part:=0;
    end if;
    n:=n+1; used:=used+file_bytes; in_part:=in_part+1;
  end loop;
  return array_append(ends,n);
end $$;
revoke all on function rr_lease_private.pickup_mail_boundaries(jsonb) from public,anon,authenticated,service_role;

-- Preserve the exact access, mailbox, terminal and legacy receipt checks.
alter function rr_lease_private.pickup_mail_state(uuid,uuid,text,uuid) rename to pickup_mail_eligibility;
create function rr_lease_private.pickup_mail_state(p_actor uuid,p_load_id uuid,p_stop_key text,p_ignore uuid default null)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  result jsonb; q rr_lease_private.pickup_mail_packets; total integer; sent integer; current_part integer;
begin
  result:=rr_lease_private.pickup_mail_eligibility(p_actor,p_load_id,p_stop_key,p_ignore);
  select * into q from rr_lease_private.pickup_mail_packets
    where load_id=p_load_id and stop_key=p_stop_key and id is distinct from p_ignore;
  if not found or q.source<>'app' or (q.sent_parts=0 and result->>'source' in ('manual','legacy')) then
    return result||jsonb_build_object('parts',1,'part',1,'offset',0,
      'sentParts',case when result->>'status'='accepted' then 1 else 0 end);
  end if;
  total:=greatest(cardinality(q.part_ends),1);
  sent:=case when q.status='accepted' then total else q.sent_parts end;
  current_part:=least(sent+1,total);
  if sent>0 and q.status<>'accepted' then
    -- A recipient change, lost assignment or disputed continuation can never
    -- release a partial packet into a new send or a manual success.
    if q.recipient is distinct from result->>'recipient' or q.cc is distinct from result->>'cc'
       or result->>'status' not in ('retry','sending','review')
       or exists(select from unnest(q.document_ids) idx(id)
          left join public.rr_lease_documents d on d.id=idx.id and d.load_id=q.load_id and d.is_ready
          where d.id is null or exists(select from public.rr_lease_mail_events e where e.document_id=d.id and e.rejected_at is not null)) then
      result:=result||jsonb_build_object('status','review','reason','Pickup changed. Check the sent parts with dispatch.');
    end if;
    result:=result||jsonb_build_object('documentIds',q.document_ids,'count',cardinality(q.document_ids),'source','app','sentAt',null);
  end if;
  return result||jsonb_build_object('part',current_part,'parts',total,'sentParts',sent,'offset',coalesce(q.part_ends[current_part-1],0));
end $$;
revoke all on function rr_lease_private.pickup_mail_state(uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
create or replace function public.rr_pickup_mail_status(p_load_id uuid,p_stop_key text)
returns jsonb language sql stable security definer set search_path='' as $$
  select rr_lease_private.pickup_mail_state(auth.uid(),p_load_id,p_stop_key)
$$;

-- No older single-document mail, "sent manually", departure or paperwork
-- close action may report a partially handed-off packet as complete.
create or replace function rr_lease_private.guard_legacy_pickup_mail() returns trigger
language plpgsql set search_path='' as $$
declare lid uuid;
begin
  if tg_table_name='pickup_bol_mail' then
    select load_id into strict lid from public.rr_lease_documents where id=new.document_id;
  else
    lid:=new.load_id;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('pickup-mail:'||lid||':'||new.stop_key,0));
  if exists(select from rr_lease_private.pickup_mail_packets q
      where q.load_id=lid and q.stop_key=new.stop_key and (
        (q.status='accepted' and tg_table_name='pickup_bol_mail')
        or (q.status<>'accepted' and (q.sent_parts>0 or q.status in ('sending','review')
          or (q.status='preparing' and q.changed_at>=clock_timestamp()-interval '2 minutes'))))) then
    raise exception 'Check the pickup email receipt before continuing.' using errcode='22023';
  end if;
  return new;
end $$;
create trigger guard_pickup_packet_manual before update of manually_sent_at,broker_ok_at
  on rr_lease_private.terminal_stop_progress for each row
  when (old.manually_sent_at is distinct from new.manually_sent_at or old.broker_ok_at is distinct from new.broker_ok_at)
  execute function rr_lease_private.guard_legacy_pickup_mail();
create trigger guard_pickup_packet_done before insert on rr_lease_private.driver_stop_completions
  for each row execute function rr_lease_private.guard_legacy_pickup_mail();
create trigger guard_pickup_packet_close before update of closed_at on rr_lease_private.pickup_loading
  for each row when (new.closed_at is not null) execute function rr_lease_private.guard_legacy_pickup_mail();

-- Only the selected originals are included. An untagged BOL is unambiguous
-- only on a single-pickup route. Generic supporting files never qualify.
create or replace function rr_lease_private.pickup_mail_context(p_actor uuid,p_load_id uuid,p_stop_key text,
  p_document_ids uuid[],p_recipient text,p_cc text,p_ignore uuid)
returns jsonb language plpgsql set search_path='' as $$
declare
  context jsonb; files jsonb; distinct_files integer; ordered_ids uuid[]; has_bol boolean; single_pickup boolean; l public.rr_lease_loads;
begin
  select src.* into strict l from public.rr_lease_loads src join public.rr_lease_operators op on op.id=src.operator_id
    where src.id=p_load_id for no key update of src for share of op;
  perform pg_advisory_xact_lock(hashtextextended('pickup-mail:'||l.id||':'||p_stop_key,0));
  context:=rr_lease_private.pickup_mail_state(p_actor,l.id,p_stop_key,p_ignore);
  if context->>'status' not in ('ready','retry') then return context; end if;
  if context->>'recipient' is distinct from p_recipient or context->>'cc' is distinct from p_cc then
    raise invalid_parameter_value using message='Refresh and review the recipients.';
  end if;
  if coalesce(cardinality(p_document_ids),0) <1 or array_ndims(p_document_ids)<>1
    or (select count(distinct id) from unnest(p_document_ids) ids(id))<>cardinality(p_document_ids) then
    raise invalid_parameter_value using message='Review the selected pickup pages.';
  end if;
  select count(*)=1 into single_pickup from rr_lease_private.route_stops(l) x where x->>'kind'='pickup';
  select jsonb_agg(jsonb_build_object('id',d.id,'name',d.file_name,'mime',d.mime_type,'size',d.byte_size,
           'sha256',d.sha256,'backend',d.storage_backend,'path',d.storage_path,'kind',d.attachment_kind) order by d.rank,d.pos),
      count(distinct d.sha256),array_agg(d.id order by d.rank,d.pos),bool_or(d.kind='bol')
      into files,distinct_files,ordered_ids,has_bol
    from (
      select doc.*,ids.pos,coalesce(f.attachment_kind,'bol') as attachment_kind,
        case when p_ignore is not null and exists(select from rr_lease_private.pickup_mail_packets p
              where p.id=p_ignore and cardinality(p.part_ends)=0) then 0
          when doc.kind='bol' then 1 when f.attachment_kind='cargo' then 2 else 3 end as rank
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
  if distinct_files<>cardinality(p_document_ids) then
    raise invalid_parameter_value using message='Remove duplicate pickup files.';
  end if;
  -- The hash excludes progress. A new claim by the other authorized actor
  -- must still match the entire reviewed email, route, addresses and files.
  return (context-array['part','offset','parts','sentParts'])||jsonb_build_object(
    'status','preparing','source',null,'sentAt',null,'reason',null,
    'documentIds',ordered_ids,'count',cardinality(ordered_ids),'files',files);
end $$;

create or replace function public.rr_claim_pickup_mail(p_actor uuid,p_load_id uuid,p_stop_key text,
  p_document_ids uuid[],p_recipient text,p_cc text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  context jsonb; packet rr_lease_private.pickup_mail_packets; payload jsonb;
  manifest uuid[]; ends integer[]; first_file integer; part integer; fingerprint bytea;
begin
  begin
    context:=rr_lease_private.pickup_mail_context(p_actor,p_load_id,p_stop_key,p_document_ids,p_recipient,p_cc,null);
    if context->>'status'<>'preparing' then return context; end if;
    ends:=rr_lease_private.pickup_mail_boundaries(context->'files');
  exception when invalid_parameter_value or insufficient_privilege then
    -- Recheck authorization before disclosing any snapshot to this caller.
    context:=rr_lease_private.pickup_mail_state(p_actor,p_load_id,p_stop_key);
    if (context->>'sentParts')::integer>0 and context->>'status'<>'accepted' then
      return context||jsonb_build_object('status','review','reason','Check the original selection with dispatch.');
    end if;
    raise;
  end;
  fingerprint:=sha256(convert_to(context::text,'UTF8'));
  select array_agg(id::uuid order by pos) into manifest
    from jsonb_array_elements_text(context->'documentIds') with ordinality chosen(id,pos);
  -- Load and advisory locks were acquired by pickup_mail_context. The lease
  -- token is rotated for each individual part, including safe retries.
  insert into rr_lease_private.pickup_mail_packets as q(load_id,stop_key,actor,recipient,cc,status,document_ids,context_hash,part_ends)
    values(p_load_id,p_stop_key,p_actor,p_recipient,p_cc,'preparing',manifest,fingerprint,ends)
    on conflict(load_id,stop_key) do update set actor=excluded.actor,recipient=excluded.recipient,cc=excluded.cc,status='preparing',
      document_ids=excluded.document_ids,context_hash=excluded.context_hash,part_ends=excluded.part_ends,
      claim=gen_random_uuid(),changed_at=clock_timestamp()
    where (q.status='retry' or (q.status='preparing' and q.changed_at<clock_timestamp()-interval '2 minutes'))
      and (q.sent_parts=0 or (q.document_ids=excluded.document_ids and q.recipient=excluded.recipient
        and q.cc=excluded.cc and q.context_hash=excluded.context_hash and q.part_ends=excluded.part_ends))
    returning * into packet;
  if not found then
    context:=rr_lease_private.pickup_mail_state(p_actor,p_load_id,p_stop_key);
    if context->>'status'='retry' then
      return context||jsonb_build_object('status','review','reason','Continue with the same pickup files and contacts.');
    end if;
    return context;
  end if;
  part:=packet.sent_parts+1;
  first_file:=coalesce(ends[part-1],0)+1;
  select jsonb_agg(f.item||jsonb_build_object('bytes',case when f.item->>'backend'='database' then
      (select translate(encode(string_agg(c.bytes,''::bytea order by c.chunk_index),'base64'),E'\n','')
       from rr_lease_private.document_chunks c where c.document_id=(f.item->>'id')::uuid) end) order by f.pos)
    into payload from jsonb_array_elements(context->'files') with ordinality f(item,pos)
    where f.pos between first_file and ends[part];
  return context||jsonb_build_object('jobId',packet.id,'claim',packet.claim,'files',payload,
    'part',part,'parts',cardinality(ends),'sentParts',packet.sent_parts,'offset',first_file-1);
end $$;

create or replace function public.rr_advance_pickup_mail(p_job uuid,p_claim uuid,p_status text)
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
  -- Accepted nonfinal parts are resumable, never pickup-level receipts.
  -- An uncertain provider result remains held for office review.
  update rr_lease_private.pickup_mail_packets set
      status=case when p_status='accepted' and sent_parts+1<cardinality(part_ends) then 'retry' else p_status end,
      sent_parts=sent_parts+case when p_status='accepted' then 1 else 0 end,changed_at=clock_timestamp()
    where id=p_job and claim=p_claim and source='app' and (
      (status='preparing' and p_status='sending' and changed_at>=clock_timestamp()-interval '2 minutes')
      or (status='sending' and p_status in ('accepted','review'))
      or (p_status='retry' and status in ('preparing','sending')));
  return found;
end $$;

notify pgrst,'reload schema';
commit;
