-- The office supplies a digest of the exact PDF, page and reader contract.
-- Reconstruct suggestions from that page only. Never store its text or image.
begin;
set local lock_timeout='4s';

create function rr_dispatch_private.valid_rate_check(p_result jsonb)
returns boolean language plpgsql immutable strict security invoker set search_path='' as $fn$
declare span jsonb;
begin
  if octet_length(p_result::text)>1024 or jsonb_typeof(p_result)<>'object' then return false; end if;
  if p_result-array['textHash','spans','omitted']<>'{}'::jsonb
    or jsonb_typeof(p_result->'textHash') is distinct from 'string'
    or p_result->>'textHash' !~ '^[0-9a-f]{64}$'
    or jsonb_typeof(p_result->'omitted') is distinct from 'boolean'
    or jsonb_typeof(p_result->'spans') is distinct from 'array' then return false; end if;
  if jsonb_array_length(p_result->'spans')>8 then return false; end if;
  for span in select value from jsonb_array_elements(p_result->'spans') loop
    if jsonb_typeof(span)<>'array' then return false; end if;
    if jsonb_array_length(span)<>5 or exists (
      select from jsonb_array_elements(span) n
      where jsonb_typeof(n.value)<>'number' or n.value::text !~ '^[0-9]{1,7}$'
    ) then return false; end if;
    -- Field index, absolute quote start, quote length, relative value start, value length.
    if (span->>0)::int>10 or (span->>1)::int>1000000
      or (span->>2)::int not between 1 and 240 or (span->>4)::int not between 1 and 180
      or (span->>3)::int+(span->>4)::int>(span->>2)::int then return false; end if;
  end loop;
  return true;
end $fn$;
revoke all on function rr_dispatch_private.valid_rate_check(jsonb) from public,anon,authenticated,service_role;

create table rr_dispatch_private.rate_checks (
  owner_id uuid not null references auth.users(id) on delete cascade,
  page_key text not null check (page_key ~ '^[0-9a-f]{64}$'),
  claimant uuid,
  lease_token uuid,
  lease_until timestamptz,
  completed_at timestamptz,
  result jsonb check (rr_dispatch_private.valid_rate_check(result)),
  primary key(owner_id,page_key),
  check ((result is null and completed_at is null and claimant is not null and lease_token is not null and lease_until is not null)
      or (result is not null and completed_at is not null and claimant is null and lease_token is null and lease_until is null))
);
create index rate_checks_pending on rr_dispatch_private.rate_checks(owner_id,lease_until) where result is null;
create index rate_checks_recent on rr_dispatch_private.rate_checks(owner_id,completed_at desc,page_key) where result is not null;
alter table rr_dispatch_private.rate_checks enable row level security;
revoke all on rr_dispatch_private.rate_checks from public,anon,authenticated,service_role;

-- layout_owner resolves auth.uid(), locks the office on writes and rechecks access.
-- No transaction or database lock remains open during an AI request.
create function rr_dispatch_private.rate_check(p_key text,p_claim boolean)
returns jsonb language plpgsql security definer set search_path='' as $fn$
declare
  office uuid:=rr_dispatch_private.layout_owner(p_claim is true);
  stamp timestamptz:=clock_timestamp();
  saved jsonb;
  token uuid;
begin
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' or p_claim is null then
    raise exception 'Invalid rate check.' using errcode='22023';
  end if;
  select c.result into saved from rr_dispatch_private.rate_checks c
    where c.owner_id=office and c.page_key=p_key and (c.result is not null or c.lease_until>stamp);
  if found then
    if saved is null then return jsonb_build_object('state','busy'); end if;
    return jsonb_build_object('state','ready','result',saved);
  end if;
  if not p_claim then return jsonb_build_object('state','miss'); end if;

  delete from rr_dispatch_private.rate_checks where owner_id=office and result is null and lease_until<=stamp;
  if (select count(*) from rr_dispatch_private.rate_checks where owner_id=office and result is null)>=32 then
    return jsonb_build_object('state','busy');
  end if;
  token:=gen_random_uuid();
  insert into rr_dispatch_private.rate_checks(owner_id,page_key,claimant,lease_token,lease_until)
    values(office,p_key,auth.uid(),token,stamp+interval '90 seconds');
  return jsonb_build_object('state','claimed','token',token);
end $fn$;

create function rr_dispatch_private.finish_rate_check(p_key text,p_token uuid,p_result jsonb)
returns boolean language plpgsql security definer set search_path='' as $fn$
declare office uuid:=rr_dispatch_private.layout_owner(true);
begin
  if p_key is null or p_key !~ '^[0-9a-f]{64}$' or p_token is null then
    raise exception 'Invalid rate check.' using errcode='22023';
  end if;
  if p_result is null then
    delete from rr_dispatch_private.rate_checks where owner_id=office and page_key=p_key
      and claimant=auth.uid() and lease_token=p_token and result is null and lease_until>clock_timestamp();
    return found;
  end if;
  if not rr_dispatch_private.valid_rate_check(p_result) then
    raise exception 'Invalid rate check positions.' using errcode='22023';
  end if;
  update rr_dispatch_private.rate_checks set result=p_result,completed_at=clock_timestamp(),
    claimant=null,lease_token=null,lease_until=null
    where owner_id=office and page_key=p_key and claimant=auth.uid()
      and lease_token=p_token and result is null and lease_until>clock_timestamp();
  if not found then return false; end if;
  -- Keep this page and the 2,047 most recent other completed pages. Pending
  -- leases have a separate budget and can never be evicted by completion.
  delete from rr_dispatch_private.rate_checks where owner_id=office and page_key in (
    select c.page_key from rr_dispatch_private.rate_checks c
      where c.owner_id=office and c.result is not null and c.page_key<>p_key
      order by c.completed_at desc,c.page_key offset 2047
  );
  return true;
end $fn$;

create function public.rr_company_rate_check(p_key text,p_claim boolean)
returns jsonb language sql security invoker set search_path='' as $api$
  select rr_dispatch_private.rate_check(p_key,p_claim)
$api$;
create function public.rr_company_finish_rate_check(p_key text,p_token uuid,p_result jsonb)
returns boolean language sql security invoker set search_path='' as $api$
  select rr_dispatch_private.finish_rate_check(p_key,p_token,p_result)
$api$;
revoke all on function rr_dispatch_private.rate_check(text,boolean),rr_dispatch_private.finish_rate_check(text,uuid,jsonb),
  public.rr_company_rate_check(text,boolean),public.rr_company_finish_rate_check(text,uuid,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function rr_dispatch_private.rate_check(text,boolean),rr_dispatch_private.finish_rate_check(text,uuid,jsonb),
  public.rr_company_rate_check(text,boolean),public.rr_company_finish_rate_check(text,uuid,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
