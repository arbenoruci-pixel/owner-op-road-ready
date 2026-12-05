begin;

-- Immutable source originals. Each row is owned by a carrier's personal RoadReady
-- account, independent of MyLoad driver/delegate access and active logbook devices.
create table rr_lease_private.owner_gateway_sources (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id),
  original_name text not null check (length(original_name) between 1 and 240 and original_name ~* '[.]csv$'
    and original_name !~ '[[:cntrl:]/]' and position(chr(92) in original_name)=0),
  source_label text not null check (length(trim(source_label)) between 1 and 160),
  provenance text not null check (length(trim(provenance)) between 1 and 1200),
  period_start date, period_end date, reported_at date,
  staged_at timestamptz not null default now(),
  original_bytes bytea not null check (octet_length(original_bytes) between 1 and 4194304),
  sha256 text not null check (sha256 = encode(sha256(original_bytes),'hex')),
  check ((period_start is null and period_end is null) or
    (period_start is not null and period_end is not null and isfinite(period_start) and isfinite(period_end) and period_start<=period_end)),
  check (reported_at is null or isfinite(reported_at)),
  unique (owner_id, sha256)
);
alter table rr_lease_private.owner_gateway_sources enable row level security;
revoke all on rr_lease_private.owner_gateway_sources from public,anon,authenticated,service_role;
comment on table rr_lease_private.owner_gateway_sources is 'Private source attachments for owner review. One immutable original per account and SHA-256. No mileage or logbook projection.';

create function public.rr_stage_owner_gateway_source(
  p_owner_id uuid,p_original_name text,p_expected_sha256 text,p_original_base64 text,
  p_source_label text,p_provenance text,p_period_start date default null,p_period_end date default null,p_reported_at date default null
) returns uuid language plpgsql security definer set search_path='' as $$
declare
  bytes bytea; existing rr_lease_private.owner_gateway_sources; saved_id uuid;
begin
  if not exists(select 1 from public.rr_lease_operators where carrier_user_id=p_owner_id and workspace_kind='carrier') then
    raise exception 'Verified RoadReady carrier owner required' using errcode='22023';
  end if;
  if p_expected_sha256 is null or p_expected_sha256 !~ '^[a-f0-9]{64}$' or p_original_base64 is null
      or length(p_original_base64) not between 4 and 5700000 then
    raise exception 'Invalid source checksum or size' using errcode='22023';
  end if;
  bytes:=decode(p_original_base64,'base64');
  if encode(sha256(bytes),'hex')<>p_expected_sha256 then
    raise exception 'Original checksum mismatch' using errcode='22023';
  end if;
  perform convert_from(bytes,'UTF8');
  insert into rr_lease_private.owner_gateway_sources
    (owner_id,original_name,sha256,original_bytes,source_label,provenance,period_start,period_end,reported_at)
    values(p_owner_id,p_original_name,p_expected_sha256,bytes,p_source_label,p_provenance,p_period_start,p_period_end,p_reported_at)
    on conflict(owner_id,sha256) do nothing returning id into saved_id;
  if saved_id is not null then return saved_id; end if;
  select * into strict existing from rr_lease_private.owner_gateway_sources where owner_id=p_owner_id and sha256=p_expected_sha256;
  if row(existing.original_name,existing.source_label,existing.provenance,existing.period_start,existing.period_end,existing.reported_at)
       is distinct from row(p_original_name,p_source_label,p_provenance,p_period_start,p_period_end,p_reported_at) then
    raise exception 'Original already archived with different provenance or dates; review the existing record' using errcode='23505';
  end if;
  return existing.id;
end $$;

create function public.rr_owner_gateway_sources()
returns table(id uuid,original_name text,source_label text,provenance text,period_start date,period_end date,
  reported_at date,staged_at timestamptz,byte_size integer,sha256 text)
language sql stable security definer set search_path='' as $$
  select s.id,s.original_name,s.source_label,s.provenance,s.period_start,s.period_end,s.reported_at,s.staged_at,octet_length(s.original_bytes),s.sha256
  from rr_lease_private.owner_gateway_sources s
  where s.owner_id=(select auth.uid())
    and coalesce(((select public.owner_op_access_v1())->>'approved')::boolean,false)
    and exists(select 1 from public.rr_lease_operators o where o.carrier_user_id=s.owner_id and o.workspace_kind='carrier')
  order by s.staged_at desc,s.id desc
$$;

create function public.rr_owner_gateway_source_original(p_id uuid)
returns table(id uuid,original_name text,byte_size integer,sha256 text,original_base64 text)
language sql stable security definer set search_path='' as $$
  select s.id,s.original_name,octet_length(s.original_bytes),s.sha256,encode(s.original_bytes,'base64')
  from rr_lease_private.owner_gateway_sources s
  where s.id=p_id and s.owner_id=(select auth.uid())
    and coalesce(((select public.owner_op_access_v1())->>'approved')::boolean,false)
    and exists(select 1 from public.rr_lease_operators o where o.carrier_user_id=s.owner_id and o.workspace_kind='carrier')
$$;

revoke all on function public.rr_stage_owner_gateway_source(uuid,text,text,text,text,text,date,date,date),
  public.rr_owner_gateway_sources(),public.rr_owner_gateway_source_original(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_stage_owner_gateway_source(uuid,text,text,text,text,text,date,date,date) to service_role;
grant execute on function public.rr_owner_gateway_sources(),public.rr_owner_gateway_source_original(uuid) to authenticated;
commit;
