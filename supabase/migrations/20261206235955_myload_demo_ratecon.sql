begin;
set local lock_timeout='4s';

-- Training material only. No links or triggers to dispatched loads, financial
-- records, notifications or live document storage. No client write surface.
create table rr_lease_private.demo_ratecons (
  owner_id uuid primary key references auth.users(id) on delete cascade,
  details jsonb not null check (jsonb_typeof(details)='object' and not details ? 'pdf'
    and details ? 'stops' and jsonb_typeof(details->'stops')='array' and jsonb_array_length(details->'stops')=6),
  training_pdf bytea not null check (substring(training_pdf from 1 for 5)=decode('255044462d','hex'))
);
alter table rr_lease_private.demo_ratecons enable row level security;
revoke all on rr_lease_private.demo_ratecons from public,anon,authenticated,service_role;

create function public.rr_my_demo_ratecon(p_with_pdf boolean default true)
returns jsonb language sql stable security definer set search_path='' as $$
  select d.details || case when p_with_pdf
    then jsonb_build_object('pdf',replace(encode(d.training_pdf,'base64'),chr(10),''))
    else '{}'::jsonb end
  from rr_lease_private.demo_ratecons d
  join auth.users u on u.id=d.owner_id
  where d.owner_id=auth.uid() and lower(u.email)='nartaexpress@hotmail.com'
    and u.email_confirmed_at is not null
    and exists(select from public.rr_lease_operators o where o.carrier_user_id=d.owner_id
      and o.workspace_kind='carrier' and o.company_archived_at is null);
$$;
revoke all on function public.rr_my_demo_ratecon(boolean) from public,anon,authenticated,service_role;
grant execute on function public.rr_my_demo_ratecon(boolean) to authenticated;
notify pgrst, 'reload schema';
commit;
