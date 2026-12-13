-- Additive compliance module; no changes to duty events, signatures, MyLoad, pay or invoices.
begin;
create schema rr_compliance_private;
revoke all on schema rr_compliance_private from public,anon,authenticated;
grant usage on schema rr_compliance_private to authenticated;
create table public.rr_compliance_rules (
 key text primary key, responsible text not null check(responsible in ('driver','office')),
 restricted boolean not null, conditional boolean not null, scope text not null default 'driver' check(scope in ('driver','company','asset','event'))
);
insert into public.rr_compliance_rules(key,responsible,restricted,conditional) values
 ('cdl','driver',false,false),('application','driver',false,false),('medical','office',false,false),
 ('mvr_initial','office',false,false),('prior_employer','office',false,false),('road_test','office',false,false),
 ('mvr_annual','office',false,false),('mvr_review','office',false,false),('drug_pre','office',true,false),
 ('clearinghouse_pre','office',true,false),('clearinghouse_annual','office',true,false),('random_pool','office',true,false),
 ('drug_policy','driver',false,false),('lease','driver',false,false),('previous7','driver',false,true),
 ('medical_variance','office',false,true),('limited_consent','driver',true,true),('hos_archive','office',false,false),('owner_snapshot','office',true,false);
insert into public.rr_compliance_rules(key,responsible,restricted,conditional,scope) values
 ('company_financial','office',false,false,'company'),
 ('company_ucr','office',false,true,'company'),
 ('company_ifta','office',false,true,'company'),
 ('asset_registration','office',false,false,'asset'),
 ('asset_annual','office',false,false,'asset'),
 ('event_accident_report','office',false,false,'event'),
 ('event_roadside_report','office',false,false,'event'),
 ('event_roadside_cert','office',false,false,'event'),
 ('event_roadside_return','office',false,false,'event'),
 ('event_dvir','office',false,false,'event'),
 ('event_dvir_cert','office',false,false,'event'),
 ('event_dvir_review','office',false,false,'event');
alter table public.rr_compliance_rules enable row level security;
revoke all on public.rr_compliance_rules from public,anon,authenticated;
grant select on public.rr_compliance_rules to authenticated;
create policy rr_compliance_rules_read on public.rr_compliance_rules for select to authenticated using (true);
create table public.rr_compliance_applicability (
 id uuid primary key default gen_random_uuid(),
 operator_id uuid not null references public.rr_lease_operators(id),
 requirement text not null references public.rr_compliance_rules(key),
 required boolean not null, reason text not null check(length(btrim(reason)) between 1 and 1000),
 created_by uuid not null default auth.uid(), created_at timestamptz not null default now()
);
alter table public.rr_compliance_applicability enable row level security;
revoke all on public.rr_compliance_applicability from public,anon,authenticated;
grant select on public.rr_compliance_applicability to authenticated;
grant insert(operator_id,requirement,required,reason) on public.rr_compliance_applicability to authenticated;
create policy rr_compliance_app_read on public.rr_compliance_applicability for select to authenticated using (
 exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.carrier_user_id=(select auth.uid())));
create policy rr_compliance_app_insert on public.rr_compliance_applicability for insert to authenticated with check (
 created_by=(select auth.uid()) and exists(select 1 from public.rr_compliance_rules r where r.key=requirement and r.conditional)
 and exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.carrier_user_id=(select auth.uid())));

-- Single owner-controlled register; historical rows are retained.
create table public.rr_compliance_assets(
 id uuid primary key default gen_random_uuid(), operator_id uuid not null references public.rr_lease_operators(id),
 kind text not null check(kind in ('truck','trailer')),
 serial_number text not null check(length(btrim(serial_number)) between 1 and 50),
 unit_number text not null default '' check(length(unit_number)<=80),
 make text not null check(length(btrim(make)) between 1 and 100),
 model_year integer not null check(model_year between 1900 and 2100),
 owned boolean not null, furnished_by text not null default '' check(length(furnished_by)<=200),
 control_start date not null, created_by uuid not null default auth.uid(), created_at timestamptz not null default now(),
 check(owned or length(btrim(furnished_by))>0), unique(operator_id,id), unique(operator_id,serial_number)
);
create table public.rr_compliance_asset_releases(
 id uuid primary key default gen_random_uuid(), operator_id uuid not null, asset_id uuid not null,
 control_end date not null, created_by uuid not null default auth.uid(), created_at timestamptz not null default now(),
 foreign key(operator_id,asset_id) references public.rr_compliance_assets(operator_id,id), unique(asset_id)
);
create table public.rr_compliance_asset_services(
 id uuid primary key default gen_random_uuid(), operator_id uuid not null, asset_id uuid not null,
 record_kind text not null check(record_kind in ('schedule','performed')),
 record_date date not null, nature text not null check(length(btrim(nature)) between 1 and 1000),
 due_on date, completes_schedule_id uuid, source_record_id uuid references public.rr_driver_tool_records(id),
 created_by uuid not null default auth.uid(), created_at timestamptz not null default now(),
 foreign key(operator_id,asset_id) references public.rr_compliance_assets(operator_id,id),
 unique(operator_id,asset_id,id),
 foreign key(operator_id,asset_id,completes_schedule_id) references public.rr_compliance_asset_services(operator_id,asset_id,id),
 check((record_kind='schedule' and due_on is not null and due_on>=record_date and completes_schedule_id is null and source_record_id is null)
 or (record_kind='performed' and due_on is null)), unique(asset_id,source_record_id)
);
create table public.rr_compliance_fleet_events(
 id uuid primary key default gen_random_uuid(), operator_id uuid not null references public.rr_lease_operators(id),
 kind text not null check(kind in ('accident','roadside','dvir')), event_date date not null,
 asset_id uuid, second_asset_id uuid, driver_name text not null check(length(btrim(driver_name)) between 1 and 200),
 reference text not null default '' check(length(reference)<=200), city text not null default '' check(length(city)<=150),
 state text not null default '' check(length(state)<=30), injuries integer check(injuries>=0), fatalities integer check(fatalities>=0),
 hazmat_released boolean, reports_required boolean, return_requested boolean, safety_defect boolean not null default false,
 description text not null default '' check(length(description)<=2000),
 created_by uuid not null default auth.uid(), created_at timestamptz not null default now(),
 unique(operator_id,id),
 foreign key(operator_id,asset_id) references public.rr_compliance_assets(operator_id,id),
 foreign key(operator_id,second_asset_id) references public.rr_compliance_assets(operator_id,id),
 check(second_asset_id is null or (asset_id is not null and second_asset_id<>asset_id)),
 check((kind='accident' and length(btrim(city))>0 and length(btrim(state))>0 and injuries is not null and fatalities is not null and hazmat_released is not null and reports_required is not null and return_requested is null)
 or (kind='roadside' and length(btrim(reference))>0 and return_requested is not null and injuries is null and fatalities is null and hazmat_released is null and reports_required is null)
 or (kind='dvir' and asset_id is not null and length(btrim(description))>0 and return_requested is null and injuries is null and fatalities is null and hazmat_released is null and reports_required is null))
);
create index rr_compliance_fleet_events_operator_date on public.rr_compliance_fleet_events(operator_id,event_date desc,id);
create index rr_compliance_asset_services_asset on public.rr_compliance_asset_services(asset_id,record_date desc,id);
do $policies$
declare t text;
begin
 foreach t in array array['rr_compliance_assets','rr_compliance_asset_releases','rr_compliance_asset_services','rr_compliance_fleet_events'] loop
   execute format('alter table public.%I enable row level security',t);
   execute format('revoke all on public.%I from public,anon,authenticated',t);
   execute format('grant select on public.%I to authenticated',t);
   execute format('create policy owner_read on public.%I for select to authenticated using (exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.workspace_kind=''carrier'' and o.carrier_user_id=(select auth.uid())))',t);
 end loop;
end $policies$;
grant insert(operator_id,kind,serial_number,unit_number,make,model_year,owned,furnished_by,control_start) on public.rr_compliance_assets to authenticated;
grant insert(operator_id,asset_id,control_end) on public.rr_compliance_asset_releases to authenticated;
grant insert(operator_id,asset_id,record_kind,record_date,nature,due_on,completes_schedule_id,source_record_id) on public.rr_compliance_asset_services to authenticated;
grant insert(operator_id,kind,event_date,asset_id,second_asset_id,driver_name,reference,city,state,injuries,fatalities,hazmat_released,reports_required,return_requested,safety_defect,description) on public.rr_compliance_fleet_events to authenticated;
create policy owner_insert on public.rr_compliance_assets for insert to authenticated with check(
 created_by=(select auth.uid()) and control_start<=(now() at time zone 'America/Chicago')::date
 and exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.workspace_kind='carrier' and o.carrier_user_id=(select auth.uid()) and o.company_archived_at is null));
create policy owner_insert on public.rr_compliance_asset_releases for insert to authenticated with check(
 created_by=(select auth.uid()) and exists(select 1 from public.rr_compliance_assets a where a.id=asset_id and a.operator_id=rr_compliance_asset_releases.operator_id and control_end>=a.control_start)
 and control_end<=(now() at time zone 'America/Chicago')::date
 and exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.workspace_kind='carrier' and o.carrier_user_id=(select auth.uid())));
create policy owner_insert on public.rr_compliance_asset_services for insert to authenticated with check(
 created_by=(select auth.uid()) and record_date<=(now() at time zone 'America/Chicago')::date
 and exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.workspace_kind='carrier' and o.carrier_user_id=(select auth.uid()))
 and (source_record_id is null or exists(select 1 from public.rr_driver_tool_records r join public.rr_lease_operators o on o.id=r.operator_id where r.id=source_record_id and r.kind='maintenance' and o.carrier_user_id=(select auth.uid()) and r.record_date=rr_compliance_asset_services.record_date)));
create policy owner_insert on public.rr_compliance_fleet_events for insert to authenticated with check(
 created_by=(select auth.uid()) and event_date<=(now() at time zone 'America/Chicago')::date
 and exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.workspace_kind='carrier' and o.carrier_user_id=(select auth.uid())));
create function rr_compliance_private.check_service_completion() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if new.completes_schedule_id is not null and not exists(
  select 1 from public.rr_compliance_asset_services s where s.id=new.completes_schedule_id
   and s.operator_id=new.operator_id and s.asset_id=new.asset_id and s.record_kind='schedule' and s.record_date<=new.record_date
 ) then raise exception 'Invalid maintenance schedule completion'; end if;
 return new;
end $$;
revoke all on function rr_compliance_private.check_service_completion() from public,anon,authenticated;
create trigger rr_compliance_service_completion before insert on public.rr_compliance_asset_services for each row execute function rr_compliance_private.check_service_completion();


-- Optional cross-reference to existing evidence, not a new driver form.
create table public.rr_compliance_vehicle_links(
 id uuid primary key default gen_random_uuid(),
 operator_id uuid not null references public.rr_lease_operators(id),
 driver_operator_id uuid not null references public.rr_lease_operators(id),
 asset_id uuid not null,start_on date not null,end_on date not null,
 evidence_reference text not null check(length(btrim(evidence_reference)) between 1 and 1000),
 supersedes_id uuid,created_by uuid not null default auth.uid(),created_at timestamptz not null default now(),
 unique(operator_id,id),unique(supersedes_id),
 foreign key(operator_id,asset_id) references public.rr_compliance_assets(operator_id,id),
 foreign key(operator_id,supersedes_id) references public.rr_compliance_vehicle_links(operator_id,id),
 check(start_on<=end_on),check(supersedes_id is distinct from id)
);
create index rr_compliance_vehicle_links_scope on public.rr_compliance_vehicle_links(operator_id,driver_operator_id,start_on,end_on);
alter table public.rr_compliance_vehicle_links enable row level security;
revoke all on public.rr_compliance_vehicle_links from public,anon,authenticated;
grant select on public.rr_compliance_vehicle_links to authenticated;
grant insert(operator_id,driver_operator_id,asset_id,start_on,end_on,evidence_reference,supersedes_id) on public.rr_compliance_vehicle_links to authenticated;
create policy rr_vehicle_links_read on public.rr_compliance_vehicle_links for select to authenticated using(
 exists(select 1 from public.rr_lease_operators c where c.id=operator_id and c.workspace_kind='carrier' and c.carrier_user_id=(select auth.uid()))
);
create policy rr_vehicle_links_insert on public.rr_compliance_vehicle_links for insert to authenticated with check(
 created_by=(select auth.uid()) and end_on<=(now() at time zone 'America/Chicago')::date
 and exists(select 1 from public.rr_lease_operators c join public.rr_lease_operators d on d.carrier_user_id=c.carrier_user_id
 where c.id=rr_compliance_vehicle_links.operator_id and c.workspace_kind='carrier' and c.carrier_user_id=(select auth.uid()) and d.id=driver_operator_id)
 and exists(select 1 from public.rr_compliance_assets a where a.operator_id=rr_compliance_vehicle_links.operator_id and a.id=asset_id and a.control_start<=start_on
 and not exists(select 1 from public.rr_compliance_asset_releases x where x.asset_id=a.id and x.control_end<rr_compliance_vehicle_links.end_on))
);

create table public.rr_compliance_evidence (
 id uuid primary key, operator_id uuid not null references public.rr_lease_operators(id),
 requirement text not null references public.rr_compliance_rules(key),
 created_by uuid not null default auth.uid(), created_at timestamptz not null default now(),
 file_name text not null check(length(btrim(file_name)) between 1 and 255),
 mime_type text not null check(mime_type in ('application/pdf','image/jpeg','image/png','image/webp','application/zip','text/csv','text/plain','application/octet-stream','application/json')),
 byte_size integer not null check(byte_size between 1 and 33554432),
 sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
 object_path text generated always as (operator_id::text||'/'||id::text) stored,
 wallet_document_id uuid, wallet_operator_id uuid, asset_id uuid, event_id uuid,
 check((wallet_document_id is null)=(wallet_operator_id is null)),
 check(asset_id is null or event_id is null),
 foreign key(wallet_operator_id,wallet_document_id) references public.rr_lease_wallet_documents(operator_id,id),
 foreign key(operator_id,asset_id) references public.rr_compliance_assets(operator_id,id),
 foreign key(operator_id,event_id) references public.rr_compliance_fleet_events(operator_id,id),
 unique nulls not distinct(operator_id,asset_id,event_id,requirement,sha256)
);
create index rr_compliance_evidence_operator on public.rr_compliance_evidence(operator_id,requirement,created_at desc);
alter table public.rr_compliance_evidence enable row level security;
revoke all on public.rr_compliance_evidence from public,anon,authenticated;
grant select on public.rr_compliance_evidence to authenticated;
grant insert(id,operator_id,requirement,file_name,mime_type,byte_size,sha256,wallet_document_id,wallet_operator_id,asset_id,event_id) on public.rr_compliance_evidence to authenticated;
create policy rr_compliance_evidence_read on public.rr_compliance_evidence for select to authenticated using (
 exists(select 1 from public.rr_lease_operators o where o.id=operator_id and
 (o.carrier_user_id=(select auth.uid()) or (o.driver_user_id=(select auth.uid()) and o.company_archived_at is null and created_by=(select auth.uid())))));
create policy rr_compliance_evidence_insert on public.rr_compliance_evidence for insert to authenticated with check (
 created_by=(select auth.uid())
 and exists(select 1 from public.rr_lease_operators o where o.id=operator_id and
 (o.carrier_user_id=(select auth.uid()) or (o.company_archived_at is null and o.driver_user_id=(select auth.uid()) and wallet_document_id is null
 and exists(select 1 from public.rr_compliance_rules r where r.key=requirement and r.responsible='driver' and r.scope='driver'))))
 and exists(select 1 from public.rr_compliance_rules r where r.key=requirement and (
   (r.scope='driver' and asset_id is null and event_id is null) or
   (r.scope='company' and asset_id is null and event_id is null and exists(select 1 from public.rr_lease_operators o where o.id=rr_compliance_evidence.operator_id and o.workspace_kind='carrier' and o.carrier_user_id=(select auth.uid()))) or
   (r.scope='asset' and asset_id is not null and event_id is null) or
   (r.scope='event' and event_id is not null and asset_id is null and exists(select 1 from public.rr_compliance_fleet_events ev where ev.id=rr_compliance_evidence.event_id and ev.operator_id=rr_compliance_evidence.operator_id and ((ev.kind='accident' and r.key='event_accident_report') or (ev.kind='roadside' and r.key in ('event_roadside_report','event_roadside_cert','event_roadside_return')) or (ev.kind='dvir' and r.key in ('event_dvir','event_dvir_cert','event_dvir_review')))))))
 and (wallet_document_id is null or exists(select 1 from public.rr_lease_wallet_documents w join public.rr_lease_operators wo on wo.id=w.operator_id where w.id=rr_compliance_evidence.wallet_document_id
 and w.operator_id=rr_compliance_evidence.wallet_operator_id
 and (w.operator_id=rr_compliance_evidence.operator_id or (wo.carrier_user_id=(select auth.uid()) and exists(select 1 from public.rr_compliance_rules r where r.key=rr_compliance_evidence.requirement and r.scope in ('company','asset','event')))) and w.is_ready and w.sha256=rr_compliance_evidence.sha256
 and w.byte_size=rr_compliance_evidence.byte_size and w.file_name=rr_compliance_evidence.file_name and w.mime_type=rr_compliance_evidence.mime_type))
 and ((requirement='owner_snapshot' and mime_type='application/json' and exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.workspace_kind='carrier' and o.carrier_user_id=(select auth.uid()))) or (requirement='hos_archive' and mime_type<>'application/json') or (requirement not in ('hos_archive','owner_snapshot') and mime_type in ('application/pdf','image/jpeg','image/png','image/webp'))));
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values
 ('rr-compliance-private','rr-compliance-private',false,33554432,array['application/pdf','image/jpeg','image/png','image/webp','application/zip','text/csv','text/plain','application/octet-stream','application/json']);
create policy rr_compliance_storage_read on storage.objects for select to authenticated using (
 bucket_id='rr-compliance-private' and exists(select 1 from public.rr_compliance_evidence e where e.object_path=name and e.wallet_document_id is null));
create policy rr_compliance_storage_insert on storage.objects for insert to authenticated with check (
 bucket_id='rr-compliance-private' and exists(select 1 from public.rr_compliance_evidence e where e.object_path=name and e.wallet_document_id is null
 and e.created_by=(select auth.uid()) and exists(select 1 from public.rr_lease_operators o where o.id=e.operator_id
 and (o.carrier_user_id=(select auth.uid()) or (o.company_archived_at is null and o.driver_user_id=(select auth.uid()))))));

-- Evidence-based service history, versioned as an office-confirmed date window.
-- Unreviewed dates remain unknown. This is not a new driver form.
create function rr_compliance_private.valid_service_periods(p_from date,p_through date,p_periods jsonb)
returns boolean language plpgsql immutable security invoker set search_path='' as $$
declare x jsonb; s date; e date; previous_end date;
begin
 if p_from is null or p_through is null or p_from>p_through or jsonb_typeof(p_periods) is distinct from 'array' or jsonb_array_length(p_periods)>100 then return false;end if;
 for x in select value from jsonb_array_elements(p_periods) loop
  if jsonb_typeof(x) is distinct from 'object' or jsonb_typeof(x->'start_on') is distinct from 'string' or jsonb_typeof(x->'end_on') is distinct from 'string'
   or (x->>'start_on') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (x->>'end_on') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then return false;end if;
  s:=(x->>'start_on')::date;e:=(x->>'end_on')::date;
  if s<p_from or e>p_through or s>e or (previous_end is not null and s<=previous_end) then return false;end if;
  previous_end:=e;
 end loop;
 return true;
exception when others then return false;
end $$;
revoke all on function rr_compliance_private.valid_service_periods(date,date,jsonb) from public,anon,authenticated;
grant execute on function rr_compliance_private.valid_service_periods(date,date,jsonb) to authenticated;
create table public.rr_compliance_service_history(
 id uuid primary key default gen_random_uuid(), operator_id uuid not null references public.rr_lease_operators(id),
 reviewed_from date not null, reviewed_through date not null, periods jsonb not null,
 evidence_reference text not null check(length(btrim(evidence_reference)) between 1 and 1000),
 created_by uuid not null default auth.uid(), created_at timestamptz not null default now(),
 check(rr_compliance_private.valid_service_periods(reviewed_from,reviewed_through,periods))
);
create index rr_compliance_service_history_latest on public.rr_compliance_service_history(operator_id,created_at desc,id desc);
alter table public.rr_compliance_service_history enable row level security;
revoke all on public.rr_compliance_service_history from public,anon,authenticated;
grant select on public.rr_compliance_service_history to authenticated;
grant insert(operator_id,reviewed_from,reviewed_through,periods,evidence_reference) on public.rr_compliance_service_history to authenticated;
create policy rr_service_history_read on public.rr_compliance_service_history for select to authenticated using (
 exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.carrier_user_id=(select auth.uid())));
create policy rr_service_history_insert on public.rr_compliance_service_history for insert to authenticated with check (
 created_by=(select auth.uid()) and reviewed_through<=(now() at time zone 'America/Chicago')::date
 and exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.carrier_user_id=(select auth.uid())));
create function rr_compliance_private.valid_archive_gaps(p_start date,p_end date,p_gaps date[])
returns boolean language sql immutable security invoker set search_path='' as $$
 select p_start is not null and p_end is not null and p_start<=p_end
 and cardinality(p_gaps)<=366
 and not exists(select 1 from unnest(p_gaps) as g(day) where g.day is null or g.day<p_start or g.day>p_end)
 and cardinality(p_gaps)=(select count(distinct g.day) from unnest(p_gaps) as g(day))
$$;
revoke all on function rr_compliance_private.valid_archive_gaps(date,date,date[]) from public,anon,authenticated;
grant execute on function rr_compliance_private.valid_archive_gaps(date,date,date[]) to authenticated;

-- No client UPDATE/DELETE on originals, submissions or review history.
create table public.rr_compliance_reviews (
 id uuid primary key default gen_random_uuid(), evidence_id uuid not null references public.rr_compliance_evidence(id),
 decision text not null check(decision in ('verified','rejected')),
 document_on date, due_on date, coverage_start date, coverage_end date,
 coverage_checked boolean not null default false, coverage_gaps date[] not null default '{}',
 check((not coverage_checked and cardinality(coverage_gaps)=0) or (coverage_checked and rr_compliance_private.valid_archive_gaps(coverage_start,coverage_end,coverage_gaps))),
 note text not null default '' check(length(note)<=2000),
 created_by uuid not null default auth.uid(), created_at timestamptz not null default now(),
 check(due_on is null or document_on is null or due_on>=document_on),
 check((coverage_start is null and coverage_end is null) or (coverage_start is not null and coverage_end is not null and coverage_end>=coverage_start))
);
create index rr_compliance_reviews_latest on public.rr_compliance_reviews(evidence_id,created_at desc,id);
alter table public.rr_compliance_reviews enable row level security;
revoke all on public.rr_compliance_reviews from public,anon,authenticated;
grant select on public.rr_compliance_reviews to authenticated;
grant insert(evidence_id,decision,document_on,due_on,coverage_start,coverage_end,coverage_checked,coverage_gaps,note) on public.rr_compliance_reviews to authenticated;
create policy rr_compliance_review_read on public.rr_compliance_reviews for select to authenticated using (
 exists(select 1 from public.rr_compliance_evidence e join public.rr_lease_operators o on o.id=e.operator_id where e.id=evidence_id and o.carrier_user_id=(select auth.uid())));
create policy rr_compliance_review_insert on public.rr_compliance_reviews for insert to authenticated with check (
 created_by=(select auth.uid()) and exists(select 1 from public.rr_compliance_evidence e join public.rr_lease_operators o on o.id=e.operator_id
 where e.id=evidence_id and o.carrier_user_id=(select auth.uid())
 and (decision='rejected' or ((e.wallet_document_id is not null or exists(select 1 from storage.objects s where s.bucket_id='rr-compliance-private' and s.name=e.object_path))
 and document_on is not null and document_on <= (now() at time zone 'America/Chicago')::date
 and (e.requirement not in ('cdl','medical','random_pool','medical_variance','company_ucr','company_ifta') or due_on is not null)
 and (e.requirement<>'hos_archive' or (coverage_checked and coverage_start is not null and coverage_end is not null and coverage_end <= (now() at time zone 'America/Chicago')::date))))));
-- Explicit scope check before accessing private information. Driver receives status only for office records.
create function rr_compliance_private.summary(p_operator_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare o public.rr_lease_operators%rowtype; owner_view boolean; caller uuid:=auth.uid();
 entries jsonb; conditions jsonb; wallet jsonb; src jsonb; service_history jsonb; cutoff date:=((now() at time zone 'America/Chicago')::date-interval '6 months')::date;
begin
 select * into o from public.rr_lease_operators where id=p_operator_id;
 if caller is null or o.id is null or (caller is distinct from o.carrier_user_id and (caller is distinct from o.driver_user_id or o.company_archived_at is not null)) then
 raise exception 'Compliance access denied' using errcode='42501'; end if;
 owner_view:=caller=o.carrier_user_id;
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'requirement',e.requirement,'uploaded',
 (e.wallet_document_id is not null or exists(select 1 from storage.objects s where s.bucket_id='rr-compliance-private' and s.name=e.object_path)),
 'decision',r.decision,'document_on',r.document_on,'due_on',r.due_on,'coverage_start',r.coverage_start,'coverage_end',r.coverage_end,'coverage_checked',r.coverage_checked,'coverage_gaps',r.coverage_gaps,
 'verified_on',(r.created_at at time zone 'America/Chicago')::date,'reviewed_at',r.created_at)
 || case when owner_view or e.created_by=caller then jsonb_build_object('file_name',e.file_name,'mime_type',e.mime_type,
 'byte_size',e.byte_size,'sha256',e.sha256,'object_path',e.object_path,'wallet_document_id',e.wallet_document_id,'wallet_operator_id',e.wallet_operator_id,'asset_id',e.asset_id,'event_id',e.event_id) else '{}'::jsonb end
 || case when owner_view then jsonb_build_object('note',r.note) else '{}'::jsonb end order by e.created_at desc,e.id),'[]'::jsonb)
 into entries from public.rr_compliance_evidence e left join lateral
 (select v.* from public.rr_compliance_reviews v where v.evidence_id=e.id order by v.created_at desc,v.id desc limit 1) r on true
 where e.operator_id=o.id;
 select coalesce(jsonb_agg(a.requirement),'[]'::jsonb) into conditions from (
 select distinct on (requirement) requirement,required from public.rr_compliance_applicability where operator_id=o.id order by requirement,created_at desc,id desc) a where a.required;
 select coalesce(jsonb_agg(jsonb_build_object('id',w.id,'operator_id',w.operator_id,'slot_key',w.slot_key,'category',w.category,'title',w.title,'file_name',w.file_name,
 'mime_type',w.mime_type,'byte_size',w.byte_size,'sha256',w.sha256,'chunk_count',w.chunk_count,'is_ready',w.is_ready,'is_current',w.is_current,
 'issued_on',w.issued_on,'expires_on',w.expires_on) order by w.created_at desc),'[]'::jsonb) into wallet
 from public.rr_lease_wallet_documents w join public.rr_lease_operators wo on wo.id=w.operator_id
 where w.is_ready and ((w.operator_id=o.id and w.category in ('license','medical','lease'))
 or (owner_view and o.workspace_kind='carrier' and wo.carrier_user_id=caller and w.category in ('registration','inspection','insurance','permit','carrier_document','other','eld','lease'))
 or (owner_view and exists(select 1 from public.rr_compliance_evidence e where e.operator_id=o.id and e.wallet_document_id=w.id)));
 if owner_view then
 select to_jsonb(h) into service_history from (select id,reviewed_from,reviewed_through,periods,evidence_reference,created_at from public.rr_compliance_service_history where operator_id=o.id order by created_at desc,id desc limit 1) h;
 select jsonb_build_object('loads',(select count(*) from public.rr_lease_loads l where l.operator_id=o.id and l.status not in ('staging','cancelled') and coalesce(l.actual_delivery_date,(l.pickup_at at time zone 'America/Chicago')::date)>=cutoff),
 'load_originals',(select count(*) from public.rr_lease_documents d join public.rr_lease_loads l on l.id=d.load_id where l.operator_id=o.id and d.is_ready and d.created_at>=cutoff),
 'maintenance',(select count(*) from public.rr_driver_tool_records t where t.operator_id=o.id and t.kind='maintenance' and t.record_date>=cutoff),
 'owner_logbook',case when o.workspace_kind='carrier' then (select jsonb_build_object('revision',w.revision,'updated_at',w.updated_at,'day_records',
 (select count(*) from jsonb_object_keys(w.payload->'records') k where k like '["day","driver_primary",%')) from public.road_ready_account_workspaces w where w.user_id=o.carrier_user_id) else null end)
 into src;
 end if;
 return jsonb_build_object('entries',entries,'conditions',conditions,'wallet',wallet,'sources',src,'service_history',service_history,'office',owner_view);
end $$;
revoke all on function rr_compliance_private.summary(uuid) from public,anon,authenticated;
grant execute on function rr_compliance_private.summary(uuid) to authenticated;
create function public.rr_compliance_summary(p_operator_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$select rr_compliance_private.summary(p_operator_id)$$;
revoke all on function public.rr_compliance_summary(uuid) from public,anon,authenticated;
grant execute on function public.rr_compliance_summary(uuid) to authenticated;

-- Scope-limited, owner-only diagnostic data. Never writes to the source logbook.
create function rr_compliance_private.log_snapshot(p_operator_id uuid,p_start date,p_end date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare caller uuid:=auth.uid(); w public.road_ready_account_workspaces%rowtype; days jsonb;
begin
 if caller is null or not exists(select 1 from public.rr_lease_operators o where o.id=p_operator_id and o.carrier_user_id=caller and o.workspace_kind='carrier') then
   raise exception 'Owner logbook access denied' using errcode='42501';
 end if;
 if p_start is null or p_end is null or p_end<p_start or p_end-p_start>365 or p_end >= (now() at time zone 'America/Chicago')::date then
   raise exception 'Choose a completed date range of at most 366 days';
 end if;
 select * into w from public.road_ready_account_workspaces where user_id=caller;
 if not found or jsonb_typeof(w.payload->'records') is distinct from 'object' then return null; end if;
 select coalesce(jsonb_agg(jsonb_build_object('day',d.day,'certification',d.value->>'certifyStatus',
 'events',(select coalesce(jsonb_agg(jsonb_build_object(
 'start',case when jsonb_typeof(e->'startMin')='number' then e->'startMin' else 'null'::jsonb end,
 'end',case when jsonb_typeof(e->'endMin')='number' then e->'endMin' else 'null'::jsonb end,
 'status',e->>'status','voided',coalesce(e->>'voided','false')='true',
 'synthetic',coalesce(e->>'syntheticCoverage','false')='true' or coalesce(e->>'carriedFromPreviousDay','false')='true' or coalesce(e->>'displayOnly','false')='true' or coalesce(e->>'synthetic','false')='true' or coalesce(e->>'continuityGenerated','false')='true' or coalesce(e->>'source','') in ('timeline_continuity','carryover','display','display_timeline','carryover_derived'),
 'estimated',coalesce(e->>'source','') in ('driver_reconstruction','driver_requested_estimated_reconstruction','manual_reconstruction_from_bol_and_driver'))),'[]'::jsonb)
 from jsonb_array_elements(case when jsonb_typeof(d.value->'eventsByDay')='array' then d.value->'eventsByDay' else '[]'::jsonb end) e))
 order by d.day),'[]'::jsonb) into days
 from (select split_part(k.key,'"',6) as day,k.value from jsonb_each(w.payload->'records') k
 where k.key like '["day","driver_primary","____-__-__"]') d
 where d.day between p_start::text and p_end::text;
 return jsonb_build_object('revision',w.revision,'updated_at',w.updated_at,'days',days);
end $$;
revoke all on function rr_compliance_private.log_snapshot(uuid,date,date) from public,anon,authenticated;
grant execute on function rr_compliance_private.log_snapshot(uuid,date,date) to authenticated;
create function public.rr_compliance_log_snapshot(p_operator_id uuid,p_start date,p_end date) returns jsonb
language sql stable security invoker set search_path='' as $$select rr_compliance_private.log_snapshot(p_operator_id,p_start,p_end)$$;
revoke all on function public.rr_compliance_log_snapshot(uuid,date,date) from public,anon,authenticated;
grant execute on function public.rr_compliance_log_snapshot(uuid,date,date) to authenticated;


-- Existing check-in records are read at their original reported event time.
-- No writes to MyLoad or the active logbook. Exclude explicit rehearsal loads only.
create function rr_compliance_private.arrivals(p_operator_id uuid,p_start date,p_end date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare caller uuid:=auth.uid(); output jsonb; n integer;
begin
 if caller is null or not exists(select 1 from public.rr_lease_operators o where o.id=p_operator_id and o.carrier_user_id=caller) then
  raise exception 'Arrival records access denied' using errcode='42501';
 end if;
 if p_start is null or p_end is null or p_end<p_start or p_end-p_start>365 or p_end>(now() at time zone 'America/Chicago')::date then
  raise exception 'Choose a valid date range of at most 366 days';
 end if;
 select count(*),coalesce(jsonb_agg(to_jsonb(r) order by r.arrived_at,r.id),'[]'::jsonb) into n,output
 from (
  select a.id,a.load_id,l.load_number,a.kind,a.stop_key,a.driver_name,a.arrived_at,a.reported_at,a.status,
   coalesce(a.actor=caller,false) as owner_reported
  from rr_lease_private.driver_stop_arrivals a join public.rr_lease_loads l on l.id=a.load_id
  where l.operator_id=p_operator_id and a.carrier_user_id=caller
   and a.arrived_at>=p_start::timestamp at time zone 'America/Chicago'
   and a.arrived_at<(p_end+1)::timestamp at time zone 'America/Chicago'
   and l.status is distinct from 'staging'
   and coalesce(l.broker_rules->>'testOnly','false')<>'true'
   and coalesce(l.load_number,'') !~* '^[[:space:]]*(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
  order by a.arrived_at,a.id limit 10001
 ) r;
 if n>10000 then raise exception 'Too many arrival records; choose a shorter date range';end if;
 return output;
end $$;
revoke all on function rr_compliance_private.arrivals(uuid,date,date) from public,anon,authenticated;
grant execute on function rr_compliance_private.arrivals(uuid,date,date) to authenticated;
create function public.rr_compliance_arrivals(p_operator_id uuid,p_start date,p_end date)
returns jsonb language sql stable security invoker set search_path='' as $$select rr_compliance_private.arrivals(p_operator_id,p_start,p_end)$$;
revoke all on function public.rr_compliance_arrivals(uuid,date,date) from public,anon,authenticated;
grant execute on function public.rr_compliance_arrivals(uuid,date,date) to authenticated;

-- Append-only observed source issues and later review decisions. These are internal review flags, not legal findings.
create table public.rr_compliance_findings(
 id uuid primary key default gen_random_uuid(),
 operator_id uuid not null references public.rr_lease_operators(id),
 source text not null check(source='owner_logbook_snapshot'), source_revision bigint not null check(source_revision>0),
 record_day date not null, code text not null check(code in ('missing_day_record','certification_needs_review','missing_raw_events','invalid_raw_event','raw_coverage_gap','raw_coverage_overlap','reconstructed_event_needs_evidence','arrival_rest_status_review','arrival_no_raw_event')),
 source_ref text not null default '' check(length(source_ref)<=100), source_detail text not null default '' check(length(source_detail)<=1000),
 observed_by uuid not null default auth.uid(), observed_at timestamptz not null default now(),
 unique(operator_id,source,source_revision,record_day,code,source_ref)
);
alter table public.rr_compliance_findings enable row level security;
revoke all on public.rr_compliance_findings from public,anon,authenticated;
grant select on public.rr_compliance_findings to authenticated;
grant insert(operator_id,source,source_revision,record_day,code,source_ref,source_detail) on public.rr_compliance_findings to authenticated;
create policy rr_compliance_findings_read on public.rr_compliance_findings for select to authenticated using (
 exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.carrier_user_id=(select auth.uid())));
create policy rr_compliance_findings_insert on public.rr_compliance_findings for insert to authenticated with check (
 observed_by=(select auth.uid()) and exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.carrier_user_id=(select auth.uid()) and o.workspace_kind='carrier'));
create table public.rr_compliance_finding_reviews(
 id uuid primary key default gen_random_uuid(), finding_id uuid not null references public.rr_compliance_findings(id),
 outcome text not null check(outcome in ('open','explained','corrected','confirmed_violation')),
 explanation text not null check(length(btrim(explanation)) between 1 and 2000),
 evidence_reference text not null default '' check(length(evidence_reference)<=1000),
 reviewer uuid not null default auth.uid(), reviewed_at timestamptz not null default now(),
 check(outcome<>'corrected' or length(btrim(evidence_reference))>0)
);
alter table public.rr_compliance_finding_reviews enable row level security;
revoke all on public.rr_compliance_finding_reviews from public,anon,authenticated;
grant select on public.rr_compliance_finding_reviews to authenticated;
grant insert(finding_id,outcome,explanation,evidence_reference) on public.rr_compliance_finding_reviews to authenticated;
create policy rr_compliance_finding_reviews_read on public.rr_compliance_finding_reviews for select to authenticated using (
 exists(select 1 from public.rr_compliance_findings f join public.rr_lease_operators o on o.id=f.operator_id where f.id=finding_id and o.carrier_user_id=(select auth.uid())));
create policy rr_compliance_finding_reviews_insert on public.rr_compliance_finding_reviews for insert to authenticated with check (
 reviewer=(select auth.uid()) and exists(select 1 from public.rr_compliance_findings f join public.rr_lease_operators o on o.id=f.operator_id where f.id=finding_id and o.carrier_user_id=(select auth.uid())));


-- Raw source copy for the owner only. This preserves stored day values and does not
-- manufacture daily records, signatures, time ranges or certify a legal RODS.
create function rr_compliance_private.owner_archive(p_operator_id uuid,p_start date,p_end date)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare caller uuid:=auth.uid(); w public.road_ready_account_workspaces%rowtype; days jsonb; result jsonb;
begin
 if caller is null or not exists(select 1 from public.rr_lease_operators o where o.id=p_operator_id and o.carrier_user_id=caller and o.workspace_kind='carrier') then
   raise exception 'Owner logbook access denied' using errcode='42501';
 end if;
 if p_start is null or p_end is null or p_end<p_start or p_end-p_start>92 or p_end >= (now() at time zone 'America/Chicago')::date then
   raise exception 'Choose a completed period no longer than 93 days';
 end if;
 select * into w from public.road_ready_account_workspaces where user_id=caller;
 if not found or jsonb_typeof(w.payload->'records') is distinct from 'object' then return null; end if;
 select coalesce(jsonb_object_agg(k.key,k.value),'{}'::jsonb) into days
 from jsonb_each(w.payload->'records') k
 where k.key like '["day","driver_primary","____-__-__"]'
 and split_part(k.key,'"',6) between p_start::text and p_end::text;
 result:=jsonb_build_object('format','road_ready_owner_logbook_source_archive_v1','driver_key','driver_primary',
 'requested_start',p_start,'requested_end',p_end,'source_revision',w.revision,'source_updated_at',w.updated_at,
 'stored_day_count',(select count(*) from jsonb_object_keys(days)), 'records',days,
 'snapshot_metadata',jsonb_build_object('carrier_name',w.payload->'records'->'["state","carrierName"]',
 'dot_number',w.payload->'records'->'["state","dotNumber"]'),
 'purpose','Private source backup; not an official ELD transfer or proof of complete RODS.');
 if octet_length(result::text)>30000000 then raise exception 'Source archive is too large; export a shorter period'; end if;
 return result;
end $$;
revoke all on function rr_compliance_private.owner_archive(uuid,date,date) from public,anon,authenticated;
grant execute on function rr_compliance_private.owner_archive(uuid,date,date) to authenticated;
create function public.rr_compliance_owner_archive(p_operator_id uuid,p_start date,p_end date) returns jsonb
language sql stable security invoker set search_path='' as $$select rr_compliance_private.owner_archive(p_operator_id,p_start,p_end)$$;
revoke all on function public.rr_compliance_owner_archive(uuid,date,date) from public,anon,authenticated;
grant execute on function public.rr_compliance_owner_archive(uuid,date,date) to authenticated;


-- Daily private deadline notifications and quarter snapshots. No network calls or AI.
create table public.rr_compliance_deadline_alerts(
 id uuid primary key default gen_random_uuid(), operator_id uuid not null references public.rr_lease_operators(id),
 source_id uuid not null, requirement text not null, due_on date not null, milestone integer not null check(milestone in (-1,0,1,7,15,30,60)),
 observed_on date not null, created_at timestamptz not null default now(),
 unique(operator_id,source_id,requirement,due_on,milestone)
);
alter table public.rr_compliance_deadline_alerts enable row level security;
revoke all on public.rr_compliance_deadline_alerts from public,anon,authenticated;
grant select(operator_id,source_id,requirement,due_on,milestone,observed_on) on public.rr_compliance_deadline_alerts to authenticated;
create policy rr_compliance_deadline_read on public.rr_compliance_deadline_alerts for select to authenticated using(
 exists(select 1 from public.rr_lease_operators o where o.id=operator_id and (o.carrier_user_id=(select auth.uid()) or (o.driver_user_id=(select auth.uid()) and o.company_archived_at is null)))
);
create table rr_compliance_private.quarter_snapshots(
 id uuid primary key default gen_random_uuid(), operator_id uuid not null references public.rr_lease_operators(id),
 quarter_start date not null, quarter_end date not null, source_revision bigint not null,
 source_updated_at timestamptz not null, day_count integer not null check(day_count>0),
 content_sha256 text not null check(content_sha256 ~ '^[0-9a-f]{64}$'), records jsonb not null,
 captured_at timestamptz not null default now(),
 unique(operator_id,quarter_start,content_sha256)
);
alter table rr_compliance_private.quarter_snapshots enable row level security;
revoke all on rr_compliance_private.quarter_snapshots from public,anon,authenticated;
create function rr_compliance_private.deadline_rows(p_today date)
returns table(operator_id uuid,source_id uuid,requirement text,due_on date)
language sql stable security invoker set search_path='' as $$
 with latest as (
  select distinct on (v.evidence_id) v.* from public.rr_compliance_reviews v order by v.evidence_id,v.created_at desc,v.id desc
 ), applicable as (
  select distinct on (a.operator_id,a.requirement) a.operator_id,a.requirement,a.required
  from public.rr_compliance_applicability a order by a.operator_id,a.requirement,a.created_at desc,a.id desc
 ), valid as (
  select e.*,v.document_on,v.due_on,v.created_at as review_at
  from public.rr_compliance_evidence e join latest v on v.evidence_id=e.id
  join public.rr_lease_operators o on o.id=e.operator_id
  join public.rr_compliance_rules r on r.key=e.requirement
  left join applicable a on a.operator_id=e.operator_id and a.requirement=e.requirement
  where o.company_archived_at is null and v.decision='verified' and v.document_on<=p_today
   and (not r.conditional or coalesce(a.required,false))
   and (e.wallet_document_id is not null or exists(select 1 from storage.objects s where s.bucket_id='rr-compliance-private' and s.name=e.object_path))
   and (e.asset_id is null or not exists(select 1 from public.rr_compliance_asset_releases ar where ar.asset_id=e.asset_id and ar.control_end<=p_today))
 ), chosen as (
  select distinct on (v.operator_id,v.asset_id,v.requirement) v.* from valid v
  where v.event_id is null and v.requirement in ('cdl','medical','medical_variance','mvr_annual','mvr_review','clearinghouse_annual','random_pool','lease','limited_consent','company_financial','company_ucr','company_ifta','asset_registration','asset_annual')
  order by v.operator_id,v.asset_id,v.requirement,v.document_on desc,v.review_at desc,v.id desc
 ), document_due as (
  select c.operator_id,c.id as source_id,c.requirement,
   case when c.requirement in ('mvr_annual','mvr_review','clearinghouse_annual','asset_annual') then (c.document_on+interval '1 year')::date else c.due_on end as due_on
  from chosen c
 )
 select d.operator_id,d.source_id,d.requirement,d.due_on from document_due d where d.due_on is not null
 union all
 select s.operator_id,s.id,'asset_service'::text,s.due_on from public.rr_compliance_asset_services s
 join public.rr_lease_operators o on o.id=s.operator_id
 where o.company_archived_at is null and s.record_kind='schedule' and s.record_date<=p_today
 and not exists(select 1 from public.rr_compliance_asset_services t where t.completes_schedule_id=s.id and t.record_kind='performed' and t.record_date<=p_today)
 and not exists(select 1 from public.rr_compliance_asset_releases ar where ar.asset_id=s.asset_id and ar.control_end<=p_today)
 union all
 select ev.operator_id,ev.id,k.key,ev.event_date+15 from public.rr_compliance_fleet_events ev
 join public.rr_lease_operators o on o.id=ev.operator_id
 cross join lateral (values ('event_roadside_cert'::text,true),('event_roadside_return'::text,ev.return_requested)) k(key,required)
 where o.company_archived_at is null and ev.kind='roadside' and ev.event_date<=p_today and k.required
 and not exists(select 1 from valid v where v.event_id=ev.id and v.requirement=k.key)
$$;
revoke all on function rr_compliance_private.deadline_rows(date) from public,anon,authenticated;
create function rr_compliance_private.deadline_milestone(p_due date,p_today date)
returns integer language sql immutable security invoker set search_path='' as $$
 select case when p_due<p_today then -1 when p_due=p_today then 0 when p_due-p_today<=1 then 1 when p_due-p_today<=7 then 7
 when p_due-p_today<=15 then 15 when p_due-p_today<=30 then 30 when p_due-p_today<=60 then 60 else null end
$$;
revoke all on function rr_compliance_private.deadline_milestone(date,date) from public,anon,authenticated;

create function rr_compliance_private.run_daily(p_today date)
returns void language plpgsql security invoker set search_path='' as $$
declare q_start date; q_end date;
begin
 insert into public.rr_compliance_deadline_alerts(operator_id,source_id,requirement,due_on,milestone,observed_on)
 select d.operator_id,d.source_id,d.requirement,d.due_on,rr_compliance_private.deadline_milestone(d.due_on,p_today),p_today
 from rr_compliance_private.deadline_rows(p_today) d where d.due_on<=p_today+60 on conflict do nothing;

 -- Archive both recently closed quarters; this also backfills the previous
 -- quarter when enabling the module mid-year. Retry when the source sync changes.
 -- No source edits, reconstructed events, automatic certification or new cron.
 for q_start,q_end in
  select (date_trunc('quarter',p_today::timestamp)-make_interval(months=>n*3))::date,
   (date_trunc('quarter',p_today::timestamp)-make_interval(months=>(n-1)*3))::date-1
  from generate_series(1,2) n
 loop
  insert into rr_compliance_private.quarter_snapshots(operator_id,quarter_start,quarter_end,source_revision,source_updated_at,day_count,content_sha256,records)
  select o.id,q_start,q_end,w.revision,w.updated_at,d.n,encode(sha256(convert_to(d.records::text,'UTF8')),'hex'),d.records
  from public.rr_lease_operators o join public.road_ready_account_workspaces w on w.user_id=o.carrier_user_id
  cross join lateral (
   select count(*)::integer as n,coalesce(jsonb_object_agg(k.key,k.value),'{}'::jsonb) as records
   from jsonb_each(case when jsonb_typeof(w.payload->'records')='object' then w.payload->'records' else '{}'::jsonb end) k
   where k.key like '["day","driver_primary","____-__-__"]'
    and split_part(k.key,'"',6) between q_start::text and q_end::text
  ) d
  where o.workspace_kind='carrier' and o.company_archived_at is null and w.revision>0 and w.updated_at is not null
  and d.n>0 and octet_length(d.records::text)<=30000000
  and not exists(select 1 from rr_compliance_private.quarter_snapshots s where s.operator_id=o.id and s.quarter_start=q_start and s.source_revision=w.revision)
  on conflict do nothing;
 end loop;
end $$;
revoke all on function rr_compliance_private.run_daily(date) from public,anon,authenticated;

-- Exact caller scope, no original paths, no medical results, no private notes.
create function rr_compliance_private.deadline_overview(p_operator_id uuid,p_all boolean)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare caller uuid:=auth.uid(); o public.rr_lease_operators%rowtype; today date:=(now() at time zone 'America/Chicago')::date; result jsonb;
begin
 select * into o from public.rr_lease_operators where id=p_operator_id;
 if caller is null or o.id is null or (caller is distinct from o.carrier_user_id and (caller is distinct from o.driver_user_id or o.company_archived_at is not null))
  or (p_all and (caller is distinct from o.carrier_user_id or o.workspace_kind<>'carrier'))
 then raise exception 'Deadline access denied' using errcode='42501';end if;
 select coalesce(jsonb_agg(jsonb_build_object('operator_id',d.operator_id,'driver_name',t.driver_name,'requirement',d.requirement,
 'due_on',d.due_on,'milestone',rr_compliance_private.deadline_milestone(d.due_on,today),'subject',case when d.requirement like 'asset_%' then coalesce(a.unit_number,a.serial_number) when d.requirement like 'event_%' then ev.reference else null end)
 order by d.due_on,d.requirement,d.source_id),'[]'::jsonb) into result
 from rr_compliance_private.deadline_rows(today) d join public.rr_lease_operators t on t.id=d.operator_id
 left join public.rr_compliance_evidence e on e.id=d.source_id
 left join public.rr_compliance_asset_services s on s.id=d.source_id
 left join public.rr_compliance_assets a on a.id=coalesce(e.asset_id,s.asset_id)
 left join public.rr_compliance_fleet_events ev on ev.id=d.source_id
 where d.due_on<=today+60 and (d.operator_id=o.id or (p_all and t.carrier_user_id=o.carrier_user_id));
 return result;
end $$;
revoke all on function rr_compliance_private.deadline_overview(uuid,boolean) from public,anon,authenticated;
grant execute on function rr_compliance_private.deadline_overview(uuid,boolean) to authenticated;
create function public.rr_compliance_deadlines(p_operator_id uuid,p_all boolean default false)
returns jsonb language sql stable security invoker set search_path='' as $$select rr_compliance_private.deadline_overview(p_operator_id,p_all)$$;
revoke all on function public.rr_compliance_deadlines(uuid,boolean) from public,anon,authenticated;
grant execute on function public.rr_compliance_deadlines(uuid,boolean) to authenticated;

create function rr_compliance_private.quarter_backup(p_operator_id uuid,p_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare caller uuid:=auth.uid(); r jsonb;
begin
 if caller is null or not exists(select 1 from public.rr_lease_operators o where o.id=p_operator_id and o.carrier_user_id=caller and o.workspace_kind='carrier') then
  raise exception 'Quarter backup access denied' using errcode='42501';end if;
 if p_id is null then
  select coalesce(jsonb_agg(to_jsonb(x) order by x.quarter_start desc,x.captured_at desc),'[]'::jsonb) into r from
  (select q.id,q.quarter_start,q.quarter_end,q.source_revision,q.source_updated_at,q.day_count,q.content_sha256,q.captured_at,
    (q.quarter_end-q.quarter_start+1) as calendar_days,
    coalesce((select jsonb_agg(to_char(q.quarter_start+n,'YYYY-MM-DD') order by n) from generate_series(0,q.quarter_end-q.quarter_start) n
      where not (q.records ? ('["day","driver_primary","'||to_char(q.quarter_start+n,'YYYY-MM-DD')||'"]'))),'[]'::jsonb) as absent_days,
    (select count(*) from jsonb_each(q.records) d where d.value->>'certifyStatus'='Certified') as marked_certified_days,
    (select count(*) from jsonb_each(q.records) d where case when jsonb_typeof(d.value->'eventsByDay')='array' then jsonb_array_length(d.value->'eventsByDay')>0 else false end) as days_with_events
   from rr_compliance_private.quarter_snapshots q where q.operator_id=p_operator_id order by q.quarter_start desc,q.captured_at desc,q.source_revision desc limit 100) x;
 else
  select jsonb_build_object('format','road_ready_owner_logbook_quarter_source_v1','driver_key','driver_primary','requested_start',q.quarter_start,'requested_end',q.quarter_end,
   'source_revision',q.source_revision,'source_updated_at',q.source_updated_at,'stored_day_count',q.day_count,'content_sha256',q.content_sha256,'records',q.records,
   'purpose','Private source backup, not an independent backup or official ELD transfer.') into r from rr_compliance_private.quarter_snapshots q
  where q.operator_id=p_operator_id and q.id=p_id and q.content_sha256=encode(sha256(convert_to(q.records::text,'UTF8')),'hex');
  if r is null then raise exception 'Source backup unavailable or failed integrity check';end if;
 end if;
 return r;
end $$;
revoke all on function rr_compliance_private.quarter_backup(uuid,uuid) from public,anon,authenticated;
grant execute on function rr_compliance_private.quarter_backup(uuid,uuid) to authenticated;
create function public.rr_compliance_quarter_backup(p_operator_id uuid,p_id uuid default null)
returns jsonb language sql stable security invoker set search_path='' as $$select rr_compliance_private.quarter_backup(p_operator_id,p_id)$$;
revoke all on function public.rr_compliance_quarter_backup(uuid,uuid) from public,anon,authenticated;
grant execute on function public.rr_compliance_quarter_backup(uuid,uuid) to authenticated;

-- Activate only when the existing database already supports pg_cron. No new
-- project, paid worker, Vercel job or shared fleet notification channel.
do $schedule$
begin
 if exists(select 1 from pg_extension where extname='pg_cron') then
  execute 'select cron.schedule($1,$2,$3)' using 'rr-compliance-daily-v1','30 12 * * *',
  'select rr_compliance_private.run_daily((now() at time zone ''America/Chicago'')::date)';
 end if;
end $schedule$;


-- Owner-only source reconciliation. Return metadata only, never document bytes,
-- license numbers, signatures, medical contents or raw driver notes.
create function rr_compliance_private.smart_sources(p_operator_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare caller uuid:=auth.uid(); o public.rr_lease_operators%rowtype;
 w public.road_ready_account_workspaces%rowtype; rec jsonb:='{}'; wallet jsonb:='[]'; logs jsonb:=null;
 legacy_count integer:=0; loads jsonb:='[]'; proof jsonb:='[]'; ucr jsonb:='[]'; today date:=(now() at time zone 'America/Chicago')::date;
 cutoff date:=(today-interval '6 months')::date; 
begin
 select * into o from public.rr_lease_operators where id=p_operator_id;
 if caller is null or o.id is null or o.carrier_user_id is distinct from caller then
  raise exception 'Smart review access denied' using errcode='42501';
 end if;
 if o.workspace_kind='carrier' then
  select * into w from public.road_ready_account_workspaces where user_id=caller;
  if found and jsonb_typeof(w.payload->'records')='object' then
   rec:=w.payload->'records';
   select coalesce(jsonb_agg(jsonb_build_object('key',k.key,'present',k.value->>'present'='true',
    'expiry',nullif(k.value->>'expiresOn',''),'inspection_date',nullif(k.value->>'inspectionDate',''),
    'year',k.value->>'year','attachment',coalesce(length(k.value->>'attachmentDataUrl'),0)>0,
    'file_name',left(k.value->>'attachmentName',255)) order by k.key),'[]'::jsonb)
   into wallet from jsonb_each(case when jsonb_typeof(rec->'["state","dotWallet"]'->'documents')='object'
    then rec->'["state","dotWallet"]'->'documents' else '{}'::jsonb end) k
   where k.key in ('driver_license','medical_certificate','irp_cab_card','truck_registration','trailer_registration',
    'truck_annual_inspection','trailer_annual_inspection','insurance_card','mcs90_endorsement','ucr_registration','operating_authority','supporting_permits');
   legacy_count:=case when jsonb_typeof(rec->'["business-array","documents"]')='array' then jsonb_array_length(rec->'["business-array","documents"]') else 0 end;
   with days as (select split_part(k.key,'"',6) as day,k.value from jsonb_each(rec) k
     where k.key like '["day","driver_primary","____-__-__"]' and split_part(k.key,'"',6) between cutoff::text and (today-1)::text)
   select jsonb_build_object('revision',w.revision,'updated_at',w.updated_at,'from',cutoff,'through',today-1,
    'saved_days',count(*),'first_day',min(day),'last_day',max(day),
    'certified_days',count(*) filter(where value->>'certifyStatus'='Certified'),
    'needs_review_dates',coalesce(jsonb_agg(jsonb_build_object('day',day,'status',left(value->>'certifyStatus',80)) order by day)
      filter(where value->>'certifyStatus' is distinct from 'Certified'),'[]'::jsonb),
    'reconstructed_dates',coalesce(jsonb_agg(day order by day) filter(where exists(
       select 1 from jsonb_array_elements(case when jsonb_typeof(value->'eventsByDay')='array' then value->'eventsByDay' else '[]'::jsonb end) e
       where e->>'source' in ('driver_reconstruction','driver_requested_estimated_reconstruction','manual_reconstruction_from_bol_and_driver')
      )),'[]'::jsonb)) into logs from days;
  end if;
 end if;
 if o.workspace_kind='carrier' then
  select coalesce(jsonb_agg(jsonb_build_object('id',d.id,'slot_key',d.slot_key,'file_name',d.file_name,'issued_on',d.issued_on,'expires_on',d.expires_on,'is_ready',d.is_ready,'is_current',d.is_current) order by d.expires_on desc nulls last,d.created_at desc),'[]'::jsonb) into ucr
  from public.rr_lease_wallet_documents d where d.operator_id=o.id and d.category='permit' and d.slot_key ~ '^permit[.]ucr[.][0-9]{4}$';
 end if;
 select coalesce(jsonb_agg(jsonb_build_object('category',d.category,'count',d.n) order by d.category),'[]'::jsonb)
 into proof from (select category,count(*) n from public.rr_lease_wallet_documents where operator_id=o.id and is_ready and is_current group by category) d;
 select coalesce(jsonb_agg(to_jsonb(x) order by x.actual_delivery_date desc nulls last,x.id),'[]'::jsonb) into loads from (
  select l.id,l.load_number,l.status,l.actual_delivery_date,
   exists(select 1 from public.rr_lease_documents d where d.load_id=l.id and d.is_ready and d.kind='bol') as bol,
   exists(select 1 from public.rr_lease_documents d where d.load_id=l.id and d.is_ready and d.kind='pod') as pod
  from public.rr_lease_loads l where l.operator_id=o.id and l.status in ('assigned','delivered','closed')
    and (l.actual_delivery_date>=cutoff or l.status='assigned')
    and coalesce(l.broker_rules->>'testOnly','false')<>'true'
    and coalesce(l.load_number,'') !~* '^[[:space:]]*(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
  order by l.actual_delivery_date desc nulls last,l.id limit 1001
 ) x;
 if jsonb_array_length(loads)>1000 then raise exception 'Source review exceeds load limit';end if;
 return jsonb_build_object('legacy_wallet',wallet,'legacy_document_count',legacy_count,'logbook',logs,'loads',loads,'wallet_counts',proof,'ucr_candidates',ucr,
  'maintenance_count',(select count(*) from public.rr_driver_tool_records t where t.operator_id=o.id and t.kind='maintenance' and t.record_date>=cutoff));
end $$;
revoke all on function rr_compliance_private.smart_sources(uuid) from public,anon,authenticated;
grant execute on function rr_compliance_private.smart_sources(uuid) to authenticated;
create function public.rr_compliance_smart_sources(p_operator_id uuid) returns jsonb
language sql stable security invoker set search_path='' as $$select rr_compliance_private.smart_sources(p_operator_id)$$;
revoke all on function public.rr_compliance_smart_sources(uuid) from public,anon,authenticated;
grant execute on function public.rr_compliance_smart_sources(uuid) to authenticated;

-- A single explicit AI request per carrier account per Chicago day, across
-- instances. A failed provider request does not silently reset the budget.
create table rr_compliance_private.ai_daily_claims(
 carrier_user_id uuid not null,day date not null,claimed_at timestamptz not null default now(),primary key(carrier_user_id,day)
);
alter table rr_compliance_private.ai_daily_claims enable row level security;
revoke all on rr_compliance_private.ai_daily_claims from public,anon,authenticated;
create function rr_compliance_private.claim_ai(p_operator_id uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare caller uuid:=auth.uid(); n integer;
begin
 if caller is null or not exists(select 1 from public.rr_lease_operators o where o.id=p_operator_id and o.carrier_user_id=caller) then
  raise exception 'AI review access denied' using errcode='42501';
 end if;
 insert into rr_compliance_private.ai_daily_claims(carrier_user_id,day) values(caller,(now() at time zone 'America/Chicago')::date) on conflict do nothing;
 get diagnostics n=row_count;
 return n=1;
end $$;
revoke all on function rr_compliance_private.claim_ai(uuid) from public,anon,authenticated;
grant execute on function rr_compliance_private.claim_ai(uuid) to authenticated;
create function public.rr_compliance_claim_ai(p_operator_id uuid) returns boolean
language sql security invoker set search_path='' as $$select rr_compliance_private.claim_ai(p_operator_id)$$;
revoke all on function public.rr_compliance_claim_ai(uuid) from public,anon,authenticated;
grant execute on function public.rr_compliance_claim_ai(uuid) to authenticated;


-- Human-approved prioritization memory, scoped to the carrier. No source edits,
-- exception creation, finding suppression, or automatic legal clearance.
create table rr_compliance_private.learning_reviews(
 id uuid primary key default gen_random_uuid(),
 review_order bigint generated always as identity unique,
 carrier_user_id uuid not null,
 rule_version text not null,
 issue_signature text not null check(issue_signature ~ '^[0-9a-f]{64}$'),
 issues jsonb not null,
 plan jsonb,
 decision text not null check(decision in ('approve','revoke')),
 created_at timestamptz not null default now(),
 check((decision='approve' and plan is not null) or (decision='revoke' and plan is null))
);
create index rr_compliance_learning_latest on rr_compliance_private.learning_reviews(carrier_user_id,rule_version,issue_signature,review_order desc);
alter table rr_compliance_private.learning_reviews enable row level security;
revoke all on rr_compliance_private.learning_reviews from public,anon,authenticated;
create function rr_compliance_private.learning(p_operator_id uuid,p_version text,p_issues jsonb,p_action text,p_plan jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare caller uuid:=auth.uid(); canonical jsonb; sig text; item jsonb; seen text[]:='{}'; result jsonb; rec rr_compliance_private.learning_reviews%rowtype;
begin
 if caller is null or not exists(select 1 from public.rr_lease_operators o where o.id=p_operator_id and o.carrier_user_id=caller) then
  raise exception 'Learning review access denied' using errcode='42501';
 end if;
 if p_version is distinct from 'smart-priority-v1' or p_action is null or p_action not in ('lookup','approve','revoke')
    or jsonb_typeof(p_issues) is distinct from 'array' or jsonb_array_length(p_issues)<1 or jsonb_array_length(p_issues)>16 then
  raise exception 'Invalid learning input';
 end if;
 for item in select value from jsonb_array_elements(p_issues) loop
  if jsonb_typeof(item) is distinct from 'object'
   or (select count(*) from jsonb_object_keys(item))<>3
   or not (item ?& array['code','priority','count'])
   or jsonb_typeof(item->'code') is distinct from 'string' or item->>'code' not in ('SYNC_LOGBOOK','CERTIFICATION','SOURCE_RECONSTRUCTION','SOURCE_COVERAGE','UCR_RENEWAL','INSPECTION_PROOF','INSPECTION_DATE','DOCUMENT_EXPIRY','REUSE_WALLET','CHECK_QUALIFICATION','CHECK_BOL_POD','CHECK_LOAD_STATUS','INDEPENDENT_BACKUP','EXTERNAL_ELD','VERIFY_COMPANY','CHECK_MAINTENANCE')
   or jsonb_typeof(item->'priority') is distinct from 'string' or item->>'priority' not in ('urgent','soon','review')
   or jsonb_typeof(item->'count') is distinct from 'number'
   or (item->>'count') !~ '^[1-9][0-9]?$'
   or item->>'code'=any(seen) then raise exception 'Invalid learning issue'; end if;
  seen:=array_append(seen,item->>'code');
 end loop;
 select jsonb_agg(value order by value->>'code') into canonical from jsonb_array_elements(p_issues);
 sig:=encode(sha256(convert_to(canonical::text,'UTF8')),'hex');
 if p_action='approve' then
  if jsonb_typeof(p_plan) is distinct from 'array' or jsonb_array_length(p_plan)<>jsonb_array_length(canonical) then raise exception 'Invalid learning plan';end if;
  seen:='{}';
  for item in select value from jsonb_array_elements(p_plan) loop
   if jsonb_typeof(item) is distinct from 'object' or (select count(*) from jsonb_object_keys(item))<>2
    or not (item ?& array['code','rationale'])
    or not exists(select 1 from jsonb_array_elements(canonical) i where i->>'code'=item->>'code')
    or jsonb_typeof(item->'rationale') is distinct from 'string' or item->>'rationale' not in ('safety','deadline','recover_source','verify_before_change','avoid_duplicate','routine_review')
    or item->>'code'=any(seen) then raise exception 'Invalid learning advice';end if;
   seen:=array_append(seen,item->>'code');
  end loop;
  insert into rr_compliance_private.learning_reviews(carrier_user_id,rule_version,issue_signature,issues,plan,decision)
  values(caller,p_version,sig,canonical,p_plan,'approve');
 elsif p_action='revoke' then
  if p_plan is not null then raise exception 'Invalid revoke input';end if;
  insert into rr_compliance_private.learning_reviews(carrier_user_id,rule_version,issue_signature,issues,decision)
  values(caller,p_version,sig,canonical,'revoke');
 elsif p_plan is not null then raise exception 'Unexpected lookup plan';end if;
 select * into rec from rr_compliance_private.learning_reviews where carrier_user_id=caller and rule_version=p_version and issue_signature=sig
 order by review_order desc limit 1;
 if not found or rec.decision<>'approve' or rec.created_at<now()-interval '90 days' then return null;end if;
 return jsonb_build_object('priorities',rec.plan,'approved_at',rec.created_at,'rule_version',rec.rule_version);
end $$;
revoke all on function rr_compliance_private.learning(uuid,text,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function rr_compliance_private.learning(uuid,text,jsonb,text,jsonb) to authenticated;
create function public.rr_compliance_learning(p_operator_id uuid,p_version text,p_issues jsonb,p_action text default 'lookup',p_plan jsonb default null)
returns jsonb language sql security invoker set search_path='' as $$select rr_compliance_private.learning(p_operator_id,p_version,p_issues,p_action,p_plan)$$;
revoke all on function public.rr_compliance_learning(uuid,text,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.rr_compliance_learning(uuid,text,jsonb,text,jsonb) to authenticated;

commit;
