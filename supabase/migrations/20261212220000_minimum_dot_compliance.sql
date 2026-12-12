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
 ('medical_variance','office',false,true),('limited_consent','driver',true,true),('hos_archive','office',false,false);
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
 mime_type text not null check(mime_type in ('application/pdf','image/jpeg','image/png','image/webp','application/zip','text/csv','text/plain','application/octet-stream')),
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
 and (requirement='hos_archive' or mime_type in ('application/pdf','image/jpeg','image/png','image/webp')));
insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values
 ('rr-compliance-private','rr-compliance-private',false,33554432,array['application/pdf','image/jpeg','image/png','image/webp','application/zip','text/csv','text/plain','application/octet-stream']);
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
commit;
