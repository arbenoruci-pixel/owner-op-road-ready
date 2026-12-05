begin;
set local lock_timeout='4s';

-- Preserve the identity of each verified office account that submitted an original.
create table rr_lease_private.company_report_submitters (
  archive_id uuid not null references rr_lease_private.step2c_archives(id),
  actor_id uuid not null references auth.users(id),
  submitted_at timestamptz not null default clock_timestamp(),
  primary key (archive_id,actor_id)
);
alter table rr_lease_private.company_report_submitters enable row level security;
revoke all on rr_lease_private.company_report_submitters from public,anon,authenticated,service_role;

-- The Next server verifies the bearer with Auth and parses the report. The
-- caller's browser cannot choose an actor or send pre-parsed financial rows.
create function public.rr_company_import_report(
  p_owner uuid,p_actor uuid,p_kind text,p_format text,p_bytes text,p_sha256 text,p_rows jsonb,p_summary jsonb
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  company_owner uuid;
  receipt jsonb;
begin
  select o.carrier_user_id into company_owner from public.rr_lease_operators o
    where o.carrier_user_id=p_owner and o.workspace_kind='carrier' for share;
  if company_owner is null or p_actor is null then raise exception 'Company unavailable' using errcode='42501'; end if;
  if p_actor <> company_owner then
    -- Keep a concurrent removal ordered with this import, including invalid files held for review.
    perform 1 from rr_lease_private.company_admin_memberships m
      where m.owner_id=company_owner and m.member_id=p_actor and m.status='active'
        and not exists(select 1 from public.rr_lease_operators o where o.carrier_user_id=p_actor) for share;
    if not found then raise exception 'Company unavailable' using errcode='42501'; end if;
  end if;
  if p_rows is null and p_summary is null then
    receipt:=public.rr_lease_step2c_hold_report(company_owner,p_kind,p_format,p_bytes,p_sha256);
  else
    receipt:=public.rr_lease_step2c_import_report(company_owner,p_kind,p_format,p_bytes,p_sha256,p_rows,p_summary);
  end if;
  insert into rr_lease_private.company_report_submitters(archive_id,actor_id)
    values ((receipt->>'archiveId')::uuid,p_actor) on conflict do nothing;
  return receipt;
end $$;
revoke all on function public.rr_company_import_report(uuid,uuid,text,text,text,text,jsonb,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_import_report(uuid,uuid,text,text,text,text,jsonb,jsonb) to service_role;
notify pgrst,'reload schema';
commit;
