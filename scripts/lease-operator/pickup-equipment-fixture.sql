-- Disposable Postgres test fixture. Never run against a real project.
create role anon nologin;
create role authenticated nologin;
create role service_role nologin;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
create schema rr_lease_private;
create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid not null,driver_user_id uuid,workspace_kind text,company_archived_at timestamptz);
create table public.rr_lease_loads(id uuid primary key,operator_id uuid references public.rr_lease_operators(id),load_type text,status text,route jsonb);
create function rr_lease_private.company_access(carrier uuid,actor uuid) returns boolean language sql stable as $$select carrier=actor$$;
create function public.rr_lease_driver_route(p_load_id uuid) returns jsonb language sql stable security definer set search_path='' as $$
  select l.route from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
  where l.id=p_load_id and (o.carrier_user_id=auth.uid() or o.driver_user_id=auth.uid())
$$;
insert into public.rr_lease_operators values('00000000-0000-4000-8000-000000000010','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000002','leased',null);
insert into public.rr_lease_loads values('00000000-0000-4000-8000-000000000020','00000000-0000-4000-8000-000000000010','FREIGHT','assigned',
  '[{"key":"pickup-1","kind":"pickup","arrivedAt":"2026-12-13T12:00:00Z","workflowRouteVersion":"initial","workflowDriverVersion":"initial"},{"key":"pickup-2","kind":"pickup","workflowRouteVersion":"initial","workflowDriverVersion":"initial"},{"key":"delivery-1","kind":"delivery","workflowRouteVersion":"initial","workflowDriverVersion":"initial"}]');
