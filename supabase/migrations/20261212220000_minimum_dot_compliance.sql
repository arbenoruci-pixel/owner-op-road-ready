-- Additive compliance module; no changes to duty events, signatures, MyLoad, pay or invoices.
begin;
create schema rr_compliance_private;
revoke all on schema rr_compliance_private from public,anon,authenticated;
grant usage on schema rr_compliance_private to authenticated;
create table public.rr_compliance_rules (
 key text primary key, responsible text not null check(responsible in ('driver','office')),
 restricted boolean not null, conditional boolean not null
);
insert into public.rr_compliance_rules values
 ('cdl','driver',false,false),('application','driver',false,false),('medical','office',false,false),
 ('mvr_initial','office',false,false),('prior_employer','office',false,false),('road_test','office',false,false),
 ('mvr_annual','office',false,false),('mvr_review','office',false,false),('drug_pre','office',true,false),
 ('clearinghouse_pre','office',true,false),('clearinghouse_annual','office',true,false),('random_pool','office',true,false),
 ('drug_policy','driver',false,false),('lease','driver',false,false),('previous7','driver',false,true),
 ('medical_variance','office',false,true),('limited_consent','driver',true,true),('hos_archive','office',false,false),('owner_snapshot','office',true,false);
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
create table public.rr_compliance_evidence (
 id uuid primary key, operator_id uuid not null references public.rr_lease_operators(id),
 requirement text not null references public.rr_compliance_rules(key),
 created_by uuid not null default auth.uid(), created_at timestamptz not null default now(),
 file_name text not null check(length(btrim(file_name)) between 1 and 255),
 mime_type text not null check(mime_type in ('application/pdf','image/jpeg','image/png','image/webp','application/zip','text/csv','text/plain','application/octet-stream','application/json')),
 byte_size integer not null check(byte_size between 1 and 33554432),
 sha256 text not null check(sha256 ~ '^[0-9a-f]{64}$'),
 object_path text generated always as (operator_id::text||'/'||id::text) stored,
 wallet_document_id uuid,
 foreign key(operator_id,wallet_document_id) references public.rr_lease_wallet_documents(operator_id,id),
 unique(operator_id,requirement,sha256)
);
create index rr_compliance_evidence_operator on public.rr_compliance_evidence(operator_id,requirement,created_at desc);
alter table public.rr_compliance_evidence enable row level security;
revoke all on public.rr_compliance_evidence from public,anon,authenticated;
grant select on public.rr_compliance_evidence to authenticated;
grant insert(id,operator_id,requirement,file_name,mime_type,byte_size,sha256,wallet_document_id) on public.rr_compliance_evidence to authenticated;
create policy rr_compliance_evidence_read on public.rr_compliance_evidence for select to authenticated using (
 exists(select 1 from public.rr_lease_operators o where o.id=operator_id and
 (o.carrier_user_id=(select auth.uid()) or (o.driver_user_id=(select auth.uid()) and o.company_archived_at is null and created_by=(select auth.uid())))));
create policy rr_compliance_evidence_insert on public.rr_compliance_evidence for insert to authenticated with check (
 created_by=(select auth.uid())
 and exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.company_archived_at is null and
 (o.carrier_user_id=(select auth.uid()) or (o.driver_user_id=(select auth.uid()) and wallet_document_id is null
 and exists(select 1 from public.rr_compliance_rules r where r.key=requirement and r.responsible='driver'))))
 and (wallet_document_id is null or exists(select 1 from public.rr_lease_wallet_documents w where w.id=wallet_document_id
 and w.operator_id=rr_compliance_evidence.operator_id and w.is_ready and w.sha256=rr_compliance_evidence.sha256
 and w.byte_size=rr_compliance_evidence.byte_size and w.file_name=rr_compliance_evidence.file_name and w.mime_type=rr_compliance_evidence.mime_type))
 and ((requirement='owner_snapshot' and mime_type='application/json' and exists(select 1 from public.rr_lease_operators o where o.id=operator_id and o.workspace_kind='carrier' and o.carrier_user_id=(select auth.uid()))) or (requirement='hos_archive' and mime_type<>'application/json') or (requirement not in ('hos_archive','owner_snapshot') and mime_type in ('application/pdf','image/jpeg','image/png','image/webp'))));
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values
 ('rr-compliance-private','rr-compliance-private',false,33554432,array['application/pdf','image/jpeg','image/png','image/webp','application/zip','text/csv','text/plain','application/octet-stream','application/json']);
create policy rr_compliance_storage_read on storage.objects for select to authenticated using (
 bucket_id='rr-compliance-private' and exists(select 1 from public.rr_compliance_evidence e where e.object_path=name and e.wallet_document_id is null));
create policy rr_compliance_storage_insert on storage.objects for insert to authenticated with check (
 bucket_id='rr-compliance-private' and exists(select 1 from public.rr_compliance_evidence e where e.object_path=name and e.wallet_document_id is null
 and e.created_by=(select auth.uid()) and exists(select 1 from public.rr_lease_operators o where o.id=e.operator_id and o.company_archived_at is null
 and (o.carrier_user_id=(select auth.uid()) or o.driver_user_id=(select auth.uid())))));
-- No client UPDATE/DELETE on originals, submissions or review history.
create table public.rr_compliance_reviews (
 id uuid primary key default gen_random_uuid(), evidence_id uuid not null references public.rr_compliance_evidence(id),
 decision text not null check(decision in ('verified','rejected')),
 document_on date, due_on date, coverage_start date, coverage_end date,
 note text not null default '' check(length(note)<=2000),
 created_by uuid not null default auth.uid(), created_at timestamptz not null default now(),
 check(due_on is null or document_on is null or due_on>=document_on),
 check((coverage_start is null and coverage_end is null) or (coverage_start is not null and coverage_end is not null and coverage_end>=coverage_start))
);
create index rr_compliance_reviews_latest on public.rr_compliance_reviews(evidence_id,created_at desc,id);
alter table public.rr_compliance_reviews enable row level security;
revoke all on public.rr_compliance_reviews from public,anon,authenticated;
grant select on public.rr_compliance_reviews to authenticated;
grant insert(evidence_id,decision,document_on,due_on,coverage_start,coverage_end,note) on public.rr_compliance_reviews to authenticated;
create policy rr_compliance_review_read on public.rr_compliance_reviews for select to authenticated using (
 exists(select 1 from public.rr_compliance_evidence e join public.rr_lease_operators o on o.id=e.operator_id where e.id=evidence_id and o.carrier_user_id=(select auth.uid())));
create policy rr_compliance_review_insert on public.rr_compliance_reviews for insert to authenticated with check (
 created_by=(select auth.uid()) and exists(select 1 from public.rr_compliance_evidence e join public.rr_lease_operators o on o.id=e.operator_id
 where e.id=evidence_id and o.carrier_user_id=(select auth.uid())
 and (decision='rejected' or ((e.wallet_document_id is not null or exists(select 1 from storage.objects s where s.bucket_id='rr-compliance-private' and s.name=e.object_path))
 and document_on is not null and document_on <= (now() at time zone 'America/Chicago')::date
 and (e.requirement not in ('cdl','medical','random_pool','medical_variance') or due_on is not null)
 and (e.requirement<>'hos_archive' or (coverage_start is not null and coverage_end is not null))))));
-- Explicit scope check before accessing private information. Driver receives status only for office records.
create function rr_compliance_private.summary(p_operator_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare o public.rr_lease_operators%rowtype; owner_view boolean; caller uuid:=auth.uid();
 entries jsonb; conditions jsonb; wallet jsonb; src jsonb; cutoff date:=((now() at time zone 'America/Chicago')::date-interval '6 months')::date;
begin
 select * into o from public.rr_lease_operators where id=p_operator_id;
 if caller is null or o.id is null or (caller is distinct from o.carrier_user_id and (caller is distinct from o.driver_user_id or o.company_archived_at is not null)) then
 raise exception 'Compliance access denied' using errcode='42501'; end if;
 owner_view:=caller=o.carrier_user_id;
 select coalesce(jsonb_agg(jsonb_build_object('id',e.id,'requirement',e.requirement,'uploaded',
 (e.wallet_document_id is not null or exists(select 1 from storage.objects s where s.bucket_id='rr-compliance-private' and s.name=e.object_path)),
 'decision',r.decision,'document_on',r.document_on,'due_on',r.due_on,'coverage_start',r.coverage_start,'coverage_end',r.coverage_end,
 'verified_on',(r.created_at at time zone 'America/Chicago')::date,'reviewed_at',r.created_at)
 || case when owner_view or e.created_by=caller then jsonb_build_object('file_name',e.file_name,'mime_type',e.mime_type,
 'byte_size',e.byte_size,'sha256',e.sha256,'object_path',e.object_path,'wallet_document_id',e.wallet_document_id) else '{}'::jsonb end
 || case when owner_view then jsonb_build_object('note',r.note) else '{}'::jsonb end order by e.created_at desc,e.id),'[]'::jsonb)
 into entries from public.rr_compliance_evidence e left join lateral
 (select v.* from public.rr_compliance_reviews v where v.evidence_id=e.id order by v.created_at desc,v.id desc limit 1) r on true
 where e.operator_id=o.id;
 select coalesce(jsonb_agg(a.requirement),'[]'::jsonb) into conditions from (
 select distinct on (requirement) requirement,required from public.rr_compliance_applicability where operator_id=o.id order by requirement,created_at desc,id desc) a where a.required;
 select coalesce(jsonb_agg(jsonb_build_object('id',w.id,'operator_id',w.operator_id,'category',w.category,'title',w.title,'file_name',w.file_name,
 'mime_type',w.mime_type,'byte_size',w.byte_size,'sha256',w.sha256,'chunk_count',w.chunk_count,'is_ready',w.is_ready,'is_current',w.is_current,
 'issued_on',w.issued_on,'expires_on',w.expires_on) order by w.created_at desc),'[]'::jsonb) into wallet
 from public.rr_lease_wallet_documents w where w.operator_id=o.id and w.is_ready and w.category in ('license','medical','lease');
 if owner_view then
 select jsonb_build_object('loads',(select count(*) from public.rr_lease_loads l where l.operator_id=o.id and l.status not in ('staging','cancelled') and coalesce(l.actual_delivery_date,(l.pickup_at at time zone 'America/Chicago')::date)>=cutoff),
 'load_originals',(select count(*) from public.rr_lease_documents d join public.rr_lease_loads l on l.id=d.load_id where l.operator_id=o.id and d.is_ready and d.created_at>=cutoff),
 'maintenance',(select count(*) from public.rr_driver_tool_records t where t.operator_id=o.id and t.kind='maintenance' and t.record_date>=cutoff),
 'owner_logbook',case when o.workspace_kind='carrier' then (select jsonb_build_object('revision',w.revision,'updated_at',w.updated_at,'day_records',
 (select count(*) from jsonb_object_keys(w.payload->'records') k where k like '["day","driver_primary",%')) from public.road_ready_account_workspaces w where w.user_id=o.carrier_user_id) else null end)
 into src;
 end if;
 return jsonb_build_object('entries',entries,'conditions',conditions,'wallet',wallet,'sources',src,'office',owner_view);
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

-- Append-only observed source issues and later review decisions. These are internal review flags, not legal findings.
create table public.rr_compliance_findings(
 id uuid primary key default gen_random_uuid(),
 operator_id uuid not null references public.rr_lease_operators(id),
 source text not null check(source='owner_logbook_snapshot'), source_revision bigint not null check(source_revision>0),
 record_day date not null, code text not null check(code in ('missing_day_record','certification_needs_review','missing_raw_events','invalid_raw_event','raw_coverage_gap','raw_coverage_overlap','reconstructed_event_needs_evidence')),
 observed_by uuid not null default auth.uid(), observed_at timestamptz not null default now(),
 unique(operator_id,source,source_revision,record_day,code)
);
alter table public.rr_compliance_findings enable row level security;
revoke all on public.rr_compliance_findings from public,anon,authenticated;
grant select on public.rr_compliance_findings to authenticated;
grant insert(operator_id,source,source_revision,record_day,code) on public.rr_compliance_findings to authenticated;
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

commit;
