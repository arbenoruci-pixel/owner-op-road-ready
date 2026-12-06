-- A company working copy. The driver upload, stop, review, invoice and any
-- packet already sent continue to reference the immutable original.
begin;
set local lock_timeout='4s';

create table rr_lease_private.company_scan_versions (
  document_id uuid not null,
  revision integer not null check (revision>0),
  load_id uuid not null references public.rr_lease_loads(id),
  carrier_user_id uuid not null,
  original_sha256 text not null,
  actor uuid not null,
  saved_at timestamptz not null default clock_timestamp(),
  sha256 text check (sha256 ~ '^[0-9a-f]{64}$'),
  byte_size integer check (byte_size between 1 and 25165824),
  pdf bytea,
  primary key(document_id,revision),
  check ((sha256 is null)=(byte_size is null)),
  check (pdf is null or (byte_size is not null and octet_length(pdf)=byte_size))
);
-- Range reads should not decompress the entire file.
alter table rr_lease_private.company_scan_versions alter column pdf set storage external;

-- One in-progress upload per person and document. It never appears in reads.
create table rr_lease_private.company_scan_parts (
  document_id uuid not null,
  actor uuid not null,
  upload_id uuid not null,
  chunk_index integer not null check (chunk_index between 0 and 63),
  bytes bytea not null check (octet_length(bytes) between 1 and 393216),
  started_at timestamptz not null default clock_timestamp(),
  primary key(document_id,actor,chunk_index)
);
create index company_scan_expiry on rr_lease_private.company_scan_parts(started_at);
alter table rr_lease_private.company_scan_parts enable row level security;
alter table rr_lease_private.company_scan_versions enable row level security;
revoke all on rr_lease_private.company_scan_parts,rr_lease_private.company_scan_versions from public,anon,authenticated,service_role;

-- Resolve ownership only from the server's source record. No wallet or
-- financial document can be selected. Addenda must belong to the POD inbox.
create function rr_lease_private.company_scan_source(p_document_id uuid)
returns table(load_id uuid,carrier_user_id uuid,original_sha256 text)
language sql stable security definer set search_path='' as $$
  select l.id,o.carrier_user_id,s.sha256 from (
    select d.load_id,d.sha256 from public.rr_lease_documents d
      where d.id=p_document_id and d.is_ready and d.kind in ('pod','bol','supporting','ratecon')
    union all
    select a.load_id,a.sha256 from rr_lease_private.pod_addenda a
      join rr_lease_private.pod_mail_outbox m on m.load_id=a.load_id and m.document_id=a.document_id and m.addendum
      join rr_lease_private.pod_workflow_carriers c on c.carrier_user_id=m.carrier_user_id
      where a.document_id=p_document_id
  ) s join public.rr_lease_loads l on l.id=s.load_id
      join public.rr_lease_operators o on o.id=l.operator_id
  where o.company_archived_at is null and rr_lease_private.company_access(o.carrier_user_id,auth.uid());
$$;
revoke all on function rr_lease_private.company_scan_source(uuid) from public,anon,authenticated,service_role;

create function public.rr_company_scan_read(p_document_id uuid,p_revision integer default null,p_index integer default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare src record; v record; body text;
begin
  select * into src from rr_lease_private.company_scan_source(p_document_id);
  if not found then raise exception 'Company document unavailable' using errcode='42501'; end if;
  select revision,byte_size,sha256 into v from rr_lease_private.company_scan_versions
    where document_id=p_document_id and load_id=src.load_id and carrier_user_id=src.carrier_user_id
      and original_sha256=src.original_sha256 order by revision desc limit 1;
  if p_index is null and p_revision is null then
    return jsonb_build_object('revision',coalesce(v.revision,0),'corrected',v.sha256 is not null,
      'bytes',v.byte_size,'sha256',v.sha256);
  end if;
  if p_revision is null or v.revision is distinct from p_revision then
    raise exception 'Scan changed. Open the document again.' using errcode='40001';
  end if;
  if p_index is null or p_index not between 0 and 63 or v.sha256 is null or p_index*393216 >= v.byte_size then
    raise exception 'Invalid scan chunk' using errcode='22023';
  end if;
  select translate(encode(substring(pdf from p_index*393216+1 for 393216),'base64'),E'\n','') into body
    from rr_lease_private.company_scan_versions where document_id=p_document_id and revision=v.revision;
  return jsonb_build_object('body',body);
end $$;

-- Every chunk rechecks office membership and the revision shown in the viewer.
-- A failed / interrupted upload leaves the current copy untouched. Only a
-- complete file with a matching hash can advance the revision.
create function public.rr_company_scan_write(p_document_id uuid,p_revision integer,
  p_index integer default null,p_body text default null,p_sha256 text default null,
  p_bytes integer default null,p_upload_id uuid default null,p_restore boolean default false)
returns integer language plpgsql security definer set search_path='' as $$
declare src record; actor_id uuid:=auth.uid(); current_revision integer; current_hash text;
  part bytea; result bytea; total integer; parts integer;
begin
  select * into src from rr_lease_private.company_scan_source(p_document_id);
  if not found then raise exception 'Company document unavailable' using errcode='42501'; end if;
  perform rr_lease_private.lock_company_team(src.carrier_user_id);
  if not exists(select from rr_lease_private.company_scan_source(p_document_id) s
       where (s.load_id,s.carrier_user_id,s.original_sha256)=(src.load_id,src.carrier_user_id,src.original_sha256)) then
    raise exception 'Company document unavailable' using errcode='42501';
  end if;
  select revision,sha256 into current_revision,current_hash from rr_lease_private.company_scan_versions
    where document_id=p_document_id and load_id=src.load_id and carrier_user_id=src.carrier_user_id
      and original_sha256=src.original_sha256 order by revision desc limit 1;
  if p_revision is distinct from coalesce(current_revision,0) then
    raise exception 'Scan changed. Open the document again.' using errcode='40001';
  end if;
  if p_restore is true then
    if current_hash is null or num_nonnulls(p_index,p_body,p_sha256,p_bytes,p_upload_id)<>0 then
      raise exception 'No corrected copy to restore' using errcode='22023';
    end if;
  else
    if p_upload_id is null or p_bytes is null or p_bytes not between 1 and 25165824
       or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' or p_body is null or octet_length(p_body)>524288
       or p_index is null or p_index not between 0 and 63 then
      raise exception 'Invalid scan upload' using errcode='22023';
    end if;
    total:=(p_bytes+393215)/393216;
    part:=decode(p_body,'base64');
    if p_index>=total or octet_length(part)<>least(393216,p_bytes-p_index*393216) then
      raise exception 'Unexpected scan chunk size' using errcode='22023';
    end if;
    if p_index=0 then
      if substring(part from 1 for 5)<>'%PDF-'::bytea then raise exception 'Expected PDF' using errcode='22023'; end if;
      delete from rr_lease_private.company_scan_parts where (document_id=p_document_id and actor=actor_id)
        or started_at < clock_timestamp()-interval '24 hours';
    elsif not exists(select from rr_lease_private.company_scan_parts
      where document_id=p_document_id and actor=actor_id and upload_id=p_upload_id and chunk_index=0) then
      raise exception 'Upload interrupted. Open the document again.' using errcode='40001';
    end if;
    insert into rr_lease_private.company_scan_parts(document_id,actor,upload_id,chunk_index,bytes)
      values (p_document_id,actor_id,p_upload_id,p_index,part);
    if p_index<total-1 then return 0; end if;
    select count(*),string_agg(bytes,''::bytea order by chunk_index) into parts,result
      from rr_lease_private.company_scan_parts where document_id=p_document_id and actor=actor_id and upload_id=p_upload_id;
    if parts<>total or octet_length(result)<>p_bytes or encode(sha256(result),'hex')<>p_sha256
      or position('%%EOF'::bytea in substring(result from greatest(p_bytes-1023,1)))=0 then
      raise exception 'Incomplete PDF or checksum mismatch' using errcode='22023';
    end if;
  end if;
  -- Keep revision metadata, the current working PDF, and the source original.
  update rr_lease_private.company_scan_versions set pdf=null where document_id=p_document_id and revision=p_revision;
  insert into rr_lease_private.company_scan_versions(document_id,revision,load_id,carrier_user_id,
    original_sha256,actor,sha256,byte_size,pdf)
    values(p_document_id,p_revision+1,src.load_id,src.carrier_user_id,src.original_sha256,actor_id,p_sha256,p_bytes,result);
  delete from rr_lease_private.company_scan_parts where document_id=p_document_id;
  return p_revision+1;
end $$;
revoke all on function public.rr_company_scan_read(uuid,integer,integer),
  public.rr_company_scan_write(uuid,integer,integer,text,text,integer,uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_scan_read(uuid,integer,integer),
  public.rr_company_scan_write(uuid,integer,integer,text,text,integer,uuid,boolean) to authenticated;
notify pgrst, 'reload schema';
commit;
