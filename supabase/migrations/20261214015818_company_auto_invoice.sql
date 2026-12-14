-- Owner opt-in for future deliveries only. Automation consumes an explicit
-- signature/charge review of exact originals and scan revisions. No inference
-- of signatures, receipt amounts, recipients, payment or settlement occurs.
begin;
set local lock_timeout='4s';

create table rr_lease_private.company_auto_invoice_settings (
 owner_id uuid primary key,
 enabled boolean not null default false,
 enabled_at timestamptz not null default clock_timestamp()
);
create table rr_lease_private.company_auto_invoice_deliveries (
 load_id uuid primary key references public.rr_lease_loads(id),
 owner_id uuid not null,
 enabled_at timestamptz not null,
 delivered_at timestamptz not null default clock_timestamp()
);
create table rr_lease_private.company_auto_invoice_reviews (
 id uuid primary key default gen_random_uuid(),
 load_id uuid not null references public.rr_lease_loads(id),
 actor uuid not null,
 sources jsonb not null,
 charges jsonb not null,
 evidence_hash text not null check(evidence_hash ~ '^[0-9a-f]{64}$'),
 reviewed_at timestamptz not null default clock_timestamp()
);
create table rr_lease_private.company_auto_invoice_jobs (
 id uuid primary key default gen_random_uuid(),
 load_id uuid not null unique references public.rr_lease_loads(id),
 owner_id uuid not null,
 review_id uuid not null references rr_lease_private.company_auto_invoice_reviews(id),
 sources jsonb not null,
 charges jsonb not null,
 evidence_hash text not null check(evidence_hash ~ '^[0-9a-f]{64}$'),
 reviewed_at timestamptz not null default clock_timestamp(),
 status text not null default 'pending' check(status in ('pending','preparing','ready','held','sending','submitted','review')),
 reason text,
 claim_lease uuid,
 claimed_at timestamptz,
 packet jsonb,
 pdf bytea,
 packet_claim_id uuid references rr_lease_private.company_packet_attempts(claim_id),
 updated_at timestamptz not null default clock_timestamp()
);
alter table rr_lease_private.company_auto_invoice_settings enable row level security;
alter table rr_lease_private.company_auto_invoice_deliveries enable row level security;
alter table rr_lease_private.company_auto_invoice_jobs enable row level security;
alter table rr_lease_private.company_auto_invoice_reviews enable row level security;
alter table rr_lease_private.company_auto_invoice_jobs alter column pdf set storage external;
revoke all on rr_lease_private.company_auto_invoice_settings,rr_lease_private.company_auto_invoice_deliveries,
 rr_lease_private.company_auto_invoice_jobs,rr_lease_private.company_auto_invoice_reviews from public,anon,authenticated,service_role;

-- Record a new delivery transition, never backfill previously delivered loads.
create function rr_lease_private.company_auto_invoice_delivery()
returns trigger language plpgsql security definer set search_path='' as $$
declare owner_ uuid; since_ timestamptz;
begin
 if new.status not in ('delivered','closed') or new.cancelled_at is not null
   or new.load_type is distinct from 'FREIGHT' or new.billing_channel is distinct from 'FIRSTLINE_FACTORED'
   or (tg_op='UPDATE' and old.status in ('delivered','closed')) then return new;end if;
 select s.owner_id,s.enabled_at into owner_,since_ from public.rr_lease_operators o
 join rr_lease_private.company_auto_invoice_settings s on s.owner_id=o.carrier_user_id and s.enabled
 where o.id=new.operator_id and o.company_archived_at is null
   and o.carrier_user_id='adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid;
 if owner_ is not null and new.actual_delivery_date>=(since_ at time zone 'America/Chicago')::date then
   insert into rr_lease_private.company_auto_invoice_deliveries(load_id,owner_id,enabled_at)
   values(new.id,owner_,since_) on conflict(load_id) do nothing;
 end if;
 return new;
end $$;
revoke all on function rr_lease_private.company_auto_invoice_delivery() from public,anon,authenticated,service_role;
create trigger company_auto_invoice_delivery after insert or update of status on public.rr_lease_loads
 for each row execute function rr_lease_private.company_auto_invoice_delivery();

-- Build metadata only. Bytes are read separately after claiming a bounded job.
create function rr_lease_private.company_auto_invoice_evidence(p_load_id uuid,p_sources jsonb,p_charges jsonb)
returns jsonb language plpgsql stable set search_path='' as $$
declare
 owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
 trip public.rr_lease_loads; draft jsonb; billing rr_lease_private.company_billing_events;
 docs jsonb:='[]'; files jsonb:='[]'; src jsonb; rec jsonb; report record;
 doc public.rr_lease_documents; scan rr_lease_private.company_scan_versions;
 packet jsonb; total_ bigint; extra_ bigint:=0; bytes_ bigint:=0; reports jsonb; snapshot jsonb;
begin
 select l.* into trip from public.rr_lease_loads l join public.rr_lease_operators o on o.id=l.operator_id
 where l.id=p_load_id and o.carrier_user_id=owner_ and o.company_archived_at is null;
 if not found then return jsonb_build_object('blocking_reasons',jsonb_build_array('owner_required'));end if;
 if not exists(select from rr_lease_private.company_auto_invoice_settings s
   join rr_lease_private.company_auto_invoice_deliveries d on d.owner_id=s.owner_id and d.enabled_at=s.enabled_at
   where s.owner_id=owner_ and s.enabled and d.load_id=trip.id and d.delivered_at>=s.enabled_at
   and exists(select from rr_lease_private.driver_stop_completions c where c.load_id=trip.id
     and c.stop_key=(select r->>'key' from rr_lease_private.route_stops(trip) r where r->>'kind'='delivery'
        order by (r->>'number')::int desc limit 1) and c.done_at between s.enabled_at and clock_timestamp())) then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('future_delivery_required'));end if;
 if trip.status not in ('delivered','closed') or trip.cancelled_at is not null or trip.actual_delivery_date is null
   or trip.actual_delivery_date>(now() at time zone 'America/Chicago')::date
   or trip.load_type is distinct from 'FREIGHT' or trip.billing_channel is distinct from 'FIRSTLINE_FACTORED'
   or coalesce(trip.gross_cents,0)<=0 or coalesce(trip.load_number,'')!~'^[A-Za-z0-9._-]{1,60}$'
   or trip.load_number ~* '^(TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)'
   or lower(coalesce(trip.broker_rules->>'testOnly','false'))='true'
   then return jsonb_build_object('blocking_reasons',jsonb_build_array('delivery_review_required'));end if;
 select * into billing from rr_lease_private.current_company_billing where load_id=trip.id;
 if coalesce(billing.status,'none')<>'none' or billing.invoice_number is not null
   or exists(select from rr_lease_private.company_packet_attempts where load_id=trip.id)
   or exists(select from rr_lease_private.company_invoice_drafts where load_id=trip.id)
   or exists(select from rr_lease_private.invoice_requests where load_id=trip.id)
   or exists(select from public.rr_lease_factoring where load_id=trip.id)
   or exists(select from public.rr_lease_documents where load_id=trip.id and kind='invoice') then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('existing_invoice_requires_review'));end if;
 draft:=rr_lease_private.packet_draft(owner_,null,1,trip.id)->0;
 if draft->>'status' is distinct from 'ready' or draft->'blocking_reasons' is distinct from '[]'::jsonb
   or draft->>'gross_cents' is distinct from trip.gross_cents::text
   or exists(select from rr_lease_private.terminal_stop_progress g where g.load_id=trip.id
      and not exists(select from rr_lease_private.driver_stop_completions c
         where c.load_id=trip.id and c.stop_key=g.stop_key and c.done_at is not null)) then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('approved_rate_and_pods_required'));end if;
 if p_sources is null or p_charges is null then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('signed_documents_and_charges_review_required'));end if;
 if jsonb_typeof(p_sources) is distinct from 'array' or jsonb_array_length(p_sources) not between 2 and 20
   or jsonb_typeof(p_charges) is distinct from 'object' or octet_length(p_charges::text)>20000
   or p_charges->>'freightCents' is distinct from trip.gross_cents::text
   or coalesce(p_charges->>'lumperDecision','') not in ('none','broker','carrier')
   or jsonb_typeof(p_charges->'lumperIncluded') is distinct from 'boolean'
   or jsonb_typeof(p_charges->'receipts') is distinct from 'array'
   or jsonb_array_length(p_charges->'receipts')>18
   or nullif(p_charges->>'revisedRateId','') is not null then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('charges_review_required'));end if;
 for rec in select value from jsonb_array_elements(p_charges->'receipts') loop
   if coalesce(rec->>'cents','')!~'^[1-9][0-9]{0,10}$'
     or rec->>'payer' is distinct from p_charges->>'lumperDecision'
     or (rec->>'treatment'='reimburse' and p_charges->'lumperIncluded'<>'false'::jsonb)
     or (rec->>'treatment'='included' and p_charges->'lumperIncluded'<>'true'::jsonb)
     or coalesce(rec->>'reference','')!~'^[ -~]{0,64}$'
     then return jsonb_build_object('blocking_reasons',jsonb_build_array('charges_review_required'));end if;
   if rec->>'treatment'='reimburse' then extra_:=extra_+(rec->>'cents')::bigint;end if;
 end loop;
 if (p_charges->>'lumperDecision'='none' and jsonb_array_length(p_charges->'receipts')<>0)
   or (p_charges->>'lumperDecision'='carrier' and jsonb_array_length(p_charges->'receipts')=0) then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('charges_review_required'));end if;
 -- Every existing driver report must agree with the exact owner-reviewed receipt.
 for report in select * from rr_lease_private.delivery_lumper_reports where load_id=trip.id loop
   if (report.payer<>'none' and (report.payer is distinct from p_charges->>'lumperDecision' or not exists(
      select from jsonb_array_elements(p_charges->'receipts') r where r->>'docId'=report.document_id::text
       and r->>'cents'=report.amount_cents::text and r->>'payer'=report.payer))) then
     return jsonb_build_object('blocking_reasons',jsonb_build_array('driver_lumper_report_changed'));end if;
 end loop;
 total_:=trip.gross_cents+extra_;
 packet:=jsonb_build_object('sources',p_sources,'receipts',p_charges->'receipts',
   'freightCents',trip.gross_cents,'totalCents',total_);
 if rr_lease_private.packet_sources_ok(trip,owner_,draft,packet) is not true then
   return jsonb_build_object('blocking_reasons',jsonb_build_array('source_changed'));end if;
 for src in select value from jsonb_array_elements(p_sources) loop
   select * into doc from public.rr_lease_documents where id=(src->>'id')::uuid and load_id=trip.id;
   if not found then return jsonb_build_object('blocking_reasons',jsonb_build_array('document_unavailable'));end if;
   select * into scan from rr_lease_private.company_scan_versions where document_id=doc.id and load_id=trip.id
     and carrier_user_id=owner_ and original_sha256=doc.sha256 order by revision desc limit 1;
   if coalesce(scan.byte_size,doc.byte_size) not between 1 and 12582912
     or (scan.sha256 is null and (doc.mime_type<>'application/pdf' or doc.storage_backend<>'database'))
     or (scan.sha256 is not null and scan.pdf is null) then
     return jsonb_build_object('blocking_reasons',jsonb_build_array('unsupported_document'));end if;
   bytes_:=bytes_+coalesce(scan.byte_size,doc.byte_size);
   docs:=docs||jsonb_build_array(to_jsonb(doc));
   files:=files||jsonb_build_array(jsonb_build_object('id',doc.id,'revision',coalesce(scan.revision,0),
     'corrected',scan.sha256 is not null,'sha256',coalesce(scan.sha256,doc.sha256),
     'size',coalesce(scan.byte_size,doc.byte_size),'mime','application/pdf','backend','inline'));
 end loop;
 if bytes_>12582912 then return jsonb_build_object('blocking_reasons',jsonb_build_array('packet_too_large'));end if;
 select coalesce(jsonb_agg(to_jsonb(r) order by r.stop_key),'[]') into reports
   from rr_lease_private.delivery_lumper_reports r where load_id=trip.id;
 snapshot:=jsonb_build_object('load',jsonb_build_object('id',trip.id,'load_number',trip.load_number,'load_type',trip.load_type,
   'billing_channel',trip.billing_channel,'status',trip.status,'cancelled_at',trip.cancelled_at,'broker_name',trip.broker_name,
   'gross_cents',trip.gross_cents,'actual_delivery_date',trip.actual_delivery_date,'final_pod_id',trip.final_pod_id,
   'pickup_address',trip.pickup_address,'delivery_address',trip.delivery_address,'broker_rules',trip.broker_rules),
   'draft',draft,'billing',jsonb_build_object('load_id',trip.id,'status','none','revision',coalesce(billing.revision,0),'invoice_number',null),
   'ratecon',docs->0,'documents',docs,'charges',p_charges,'files',files,'reports',reports);
 return jsonb_build_object('blocking_reasons','[]'::jsonb,'snapshot',snapshot,
   'evidence_hash',encode(sha256(convert_to(snapshot::text,'UTF8')),'hex'),'total_cents',total_);
exception when invalid_text_representation or numeric_value_out_of_range then
 return jsonb_build_object('blocking_reasons',jsonb_build_array('source_changed'));
end $$;
revoke all on function rr_lease_private.company_auto_invoice_evidence(uuid,jsonb,jsonb) from public,anon,authenticated,service_role;

create function public.rr_company_auto_invoice_status(p_load_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404'; s rr_lease_private.company_auto_invoice_settings; rows_ jsonb;
begin
 if auth.uid() is distinct from owner_ then return '{"owner":false,"enabled":false,"loads":[]}';end if;
 select * into s from rr_lease_private.company_auto_invoice_settings where owner_id=owner_;
 select coalesce(jsonb_agg(x.item order by x.delivered_at desc),'[]') into rows_ from (
   select d.delivered_at,jsonb_build_object('load_id',l.id,'load_number',l.load_number,
     'manual_allowed',j.id is null or (j.status='held' and j.packet_claim_id is null),
     'can_revoke',j.id is not null and j.packet_claim_id is null and j.status in ('pending','preparing','ready','held'),
     'can_review',coalesce(s.enabled and d.enabled_at=s.enabled_at and (j.id is null or (j.packet_claim_id is null and j.status not in ('sending','submitted','review'))),false),
     'status',case when a.status='accepted' then 'submitted' when j.status='sending' and j.claimed_at<now()-interval '5 minutes' then 'review' else coalesce(j.status,'none') end,
     'blocking_reasons',case when a.status='accepted' then '[]'::jsonb when j.status in ('submitted','sending','review') then
       case when j.status='review' then jsonb_build_array(coalesce(j.reason,'submission_uncertain')) else '[]'::jsonb end
       when j.reason is not null then jsonb_build_array(j.reason)
       else rr_lease_private.company_auto_invoice_evidence(l.id,j.sources,j.charges)->'blocking_reasons' end,
     'reviewed_at',j.reviewed_at,'claim_id',j.packet_claim_id) item
   from public.rr_lease_loads l left join rr_lease_private.company_auto_invoice_deliveries d on d.load_id=l.id
   join public.rr_lease_operators o on o.id=l.operator_id and o.carrier_user_id=owner_ and o.company_archived_at is null
   left join rr_lease_private.company_auto_invoice_jobs j on j.load_id=l.id
   left join rr_lease_private.company_packet_attempts a on a.claim_id=j.packet_claim_id
   where (p_load_id is not null and l.id=p_load_id) or (p_load_id is null and d.owner_id=owner_ and d.enabled_at=s.enabled_at)
   order by d.delivered_at desc limit 20
 ) x;
 return jsonb_build_object('owner',true,'enabled',coalesce(s.enabled,false),'enabled_at',s.enabled_at,
  'recipient','ffg@firstlinefundinggroup.com','future_only',true,'loads',rows_);
end $$;
create function public.rr_company_auto_invoice_set(p_enabled boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
begin
 if auth.uid() is distinct from owner_ or p_enabled is null then return '{"owner":false,"enabled":false,"loads":[]}';end if;
 perform rr_lease_private.step2c_lock_carrier(owner_);
 insert into rr_lease_private.company_auto_invoice_settings(owner_id,enabled) values(owner_,p_enabled)
 on conflict(owner_id) do update set enabled=excluded.enabled,enabled_at=case
   when excluded.enabled and not company_auto_invoice_settings.enabled then clock_timestamp() else company_auto_invoice_settings.enabled_at end;
 return public.rr_company_auto_invoice_status(null);
end $$;
create function public.rr_company_auto_invoice_review(p_load_id uuid,p_sources jsonb,p_charges jsonb,p_signed boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404'; evidence jsonb; review_ uuid;
begin
 if auth.uid() is distinct from owner_ then return '{"status":"held","blocking_reasons":["owner_required"]}';end if;
 if p_signed is not true then return '{"status":"held","blocking_reasons":["signed_documents_and_charges_review_required"]}';end if;
 perform rr_lease_private.step2c_lock_carrier(owner_);
 perform rr_lease_private.lock_company_team(owner_);
 perform 1 from public.rr_lease_loads where id=p_load_id for update;
 if jsonb_typeof(p_charges->'receipts')='array' then
   p_charges:=jsonb_set(p_charges,'{receipts}',coalesce((select jsonb_agg(r||jsonb_build_object('reference',nullif(btrim(r->>'reference'),'')))
     from jsonb_array_elements(p_charges->'receipts') r),'[]'::jsonb));
 end if;
 evidence:=rr_lease_private.company_auto_invoice_evidence(p_load_id,p_sources,p_charges);
 if evidence->'blocking_reasons'<>'[]'::jsonb then return evidence||'{"status":"held"}'::jsonb;end if;
 insert into rr_lease_private.company_auto_invoice_reviews(load_id,actor,sources,charges,evidence_hash)
 values(p_load_id,owner_,p_sources,p_charges,evidence->>'evidence_hash') returning id into review_;
 insert into rr_lease_private.company_auto_invoice_jobs(load_id,owner_id,review_id,sources,charges,evidence_hash)
 values(p_load_id,owner_,review_,p_sources,p_charges,evidence->>'evidence_hash')
 on conflict(load_id) do update set review_id=excluded.review_id,sources=excluded.sources,charges=excluded.charges,evidence_hash=excluded.evidence_hash,
   reviewed_at=clock_timestamp(),updated_at=clock_timestamp(),status='pending',reason=null,claim_lease=null,claimed_at=null,packet=null,pdf=null
 where company_auto_invoice_jobs.packet_claim_id is null and company_auto_invoice_jobs.status not in ('sending','submitted','review');
 if not found then return '{"status":"held","blocking_reasons":["existing_invoice_requires_review"]}';end if;
 return '{"status":"reviewed","blocking_reasons":[]}';
end $$;
revoke all on function public.rr_company_auto_invoice_status(uuid),public.rr_company_auto_invoice_set(boolean),
 public.rr_company_auto_invoice_review(uuid,jsonb,jsonb,boolean) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_auto_invoice_status(uuid),public.rr_company_auto_invoice_set(boolean),
 public.rr_company_auto_invoice_review(uuid,jsonb,jsonb,boolean) to authenticated;

create function public.rr_company_auto_invoice_revoke(p_load_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare owner_ constant uuid:='adfe5868-3256-4fc4-80a3-27acb7c77404';
begin
 if auth.uid() is distinct from owner_ then return '{"owner":false,"enabled":false,"loads":[]}';end if;
 perform rr_lease_private.step2c_lock_carrier(owner_);
 update rr_lease_private.company_auto_invoice_jobs set status='held',reason='owner_revoked',claim_lease=null,
   packet=null,pdf=null,updated_at=clock_timestamp()
 where owner_id=owner_ and load_id=p_load_id and packet_claim_id is null and status in ('pending','preparing','ready','held');
 return public.rr_company_auto_invoice_status(p_load_id);
end $$;
revoke all on function public.rr_company_auto_invoice_revoke(uuid) from public,anon,authenticated,service_role;
grant execute on function public.rr_company_auto_invoice_revoke(uuid) to authenticated;

create function public.rr_company_auto_invoice_next(p_lease uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); j rr_lease_private.company_auto_invoice_jobs;
 evidence jsonb; input_ jsonb; file_ jsonb; files_ jsonb:='[]'; bytes_ bytea;
begin
 if office is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return null;end if;
 perform rr_lease_private.step2c_lock_carrier(office);
 perform rr_lease_private.lock_company_team(office);
 select * into j from rr_lease_private.company_auto_invoice_jobs where owner_id=office
   and (status in ('pending','ready') or (status='preparing' and claimed_at<now()-interval '5 minutes'))
   and packet_claim_id is null order by reviewed_at limit 1 for update skip locked;
 if not found then return null;end if;
 perform 1 from public.rr_lease_loads where id=j.load_id for update;
 evidence:=rr_lease_private.company_auto_invoice_evidence(j.load_id,j.sources,j.charges);
 if evidence->'blocking_reasons'<>'[]'::jsonb or evidence->>'evidence_hash' is distinct from j.evidence_hash then
   update rr_lease_private.company_auto_invoice_jobs set status='held',reason=coalesce(evidence#>>'{blocking_reasons,0}','source_changed'),updated_at=clock_timestamp() where id=j.id;
   return jsonb_build_object('status','held','job_id',j.id);end if;
 input_:=evidence->'snapshot';
 for file_ in select value from jsonb_array_elements(input_->'files') loop
   if (file_->>'corrected')::boolean then
     select pdf into bytes_ from rr_lease_private.company_scan_versions where document_id=(file_->>'id')::uuid and revision=(file_->>'revision')::integer;
   else
     select string_agg(bytes,''::bytea order by chunk_index) into bytes_ from rr_lease_private.document_chunks where document_id=(file_->>'id')::uuid;
   end if;
   if bytes_ is null or octet_length(bytes_)<>(file_->>'size')::integer or encode(sha256(bytes_),'hex')<>file_->>'sha256'
     or substring(bytes_ from 1 for 5)<>convert_to('%PDF-','UTF8') then
     update rr_lease_private.company_auto_invoice_jobs set status='held',reason='document_unavailable',updated_at=clock_timestamp() where id=j.id;
     return jsonb_build_object('status','held','job_id',j.id);end if;
   files_:=files_||jsonb_build_array(file_||jsonb_build_object('bytes',translate(encode(bytes_,'base64'),E'\n','')));
 end loop;
 update rr_lease_private.company_auto_invoice_jobs set status='preparing',reason=null,claim_lease=p_lease,
   claimed_at=clock_timestamp(),updated_at=clock_timestamp(),packet=null,pdf=null where id=j.id;
 return jsonb_build_object('status','claimed','job_id',j.id,
   'input',(input_-'files'-'reports')||jsonb_build_object('date',to_char(now() at time zone 'America/Chicago','YYYY-MM-DD')),'files',files_);
end $$;

create function public.rr_company_auto_invoice_ready(p_lease uuid,p_job_id uuid,p_packet jsonb,p_pdf text)
returns text language plpgsql security definer set search_path='' as $$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); j rr_lease_private.company_auto_invoice_jobs;
 evidence jsonb; bytes_ bytea;
begin
 if office is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return 'stale';end if;
 perform rr_lease_private.step2c_lock_carrier(office);
 perform rr_lease_private.lock_company_team(office);
 select * into j from rr_lease_private.company_auto_invoice_jobs where id=p_job_id and owner_id=office
   and claim_lease=p_lease and status='preparing' and packet_claim_id is null for update;
 if not found then return 'stale';end if;
 perform 1 from public.rr_lease_loads where id=j.load_id for update;
 evidence:=rr_lease_private.company_auto_invoice_evidence(j.load_id,j.sources,j.charges);
 if evidence->'blocking_reasons'<>'[]'::jsonb or evidence->>'evidence_hash' is distinct from j.evidence_hash then return 'stale';end if;
 if p_pdf is null or length(p_pdf)>4194304 or jsonb_typeof(p_packet) is distinct from 'object' then return 'stale';end if;
 bytes_:=decode(p_pdf,'base64');
 if octet_length(bytes_) not between 12 and 2883584 or substring(bytes_ from 1 for 5)<>convert_to('%PDF-','UTF8')
   or position(convert_to('%%EOF','UTF8') in substring(bytes_ from greatest(1,octet_length(bytes_)-32)))=0
   or p_packet->>'sha256' is distinct from encode(sha256(bytes_),'hex')
   or p_packet->'sources' is distinct from j.sources or p_packet->'receipts' is distinct from j.charges->'receipts'
   or p_packet->>'number' is distinct from 'NEX-'||(evidence#>>'{snapshot,load,load_number}')
   or p_packet->>'date' is distinct from to_char(now() at time zone 'America/Chicago','YYYY-MM-DD')
   or p_packet->>'revision' is distinct from evidence#>>'{snapshot,billing,revision}'
   or p_packet->>'grossCents' is distinct from evidence#>>'{snapshot,load,gross_cents}'
   or p_packet->>'freightCents' is distinct from j.charges->>'freightCents'
   or p_packet->>'totalCents' is distinct from evidence->>'total_cents' then return 'stale';end if;
 update rr_lease_private.company_auto_invoice_jobs set status='ready',packet=p_packet,pdf=bytes_,updated_at=clock_timestamp() where id=j.id;
 return 'ready';
exception when invalid_parameter_value or invalid_text_representation then return 'stale';
end $$;

create function public.rr_company_auto_invoice_send_claim(p_lease uuid,p_job_id uuid,p_packet jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare office uuid:=rr_dispatch_private.rate_mail_lease(p_lease); j rr_lease_private.company_auto_invoice_jobs; evidence jsonb; result jsonb;
begin
 if office is distinct from 'adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid then return '{"status":"denied"}';end if;
 perform rr_lease_private.step2c_lock_carrier(office);
 perform rr_lease_private.lock_company_team(office);
 select * into j from rr_lease_private.company_auto_invoice_jobs where id=p_job_id and owner_id=office and claim_lease=p_lease for update;
 if not found or j.status<>'ready' or j.packet_claim_id is not null or j.packet is distinct from p_packet or j.pdf is null then return '{"status":"stale"}';end if;
 perform 1 from public.rr_lease_loads where id=j.load_id for update;
 evidence:=rr_lease_private.company_auto_invoice_evidence(j.load_id,j.sources,j.charges);
 if evidence->'blocking_reasons'<>'[]'::jsonb or evidence->>'evidence_hash' is distinct from j.evidence_hash then return '{"status":"stale"}';end if;
 result:=public.rr_company_packet_claim(office,j.load_id,p_packet);
 if result->>'status'='claimed' then
   update rr_lease_private.company_auto_invoice_jobs set status='sending',packet_claim_id=(result->>'claim_id')::uuid,
     claimed_at=clock_timestamp(),updated_at=clock_timestamp() where id=j.id;
 end if;
 return result;
end $$;

create function public.rr_company_auto_invoice_finish(p_lease uuid,p_job_id uuid,p_status text,p_reason text default null)
returns boolean language plpgsql security definer set search_path='' as $$
declare j rr_lease_private.company_auto_invoice_jobs; packet_status text;
begin
 if p_status is null or p_status not in ('held','ready','submitted','review') or (p_reason is not null and p_reason not in
 ('document_unavailable','source_changed','unsupported_document','packet_too_large','invalid_packet','stale','sender_unavailable','submission_uncertain')) then return false;end if;
 select * into j from rr_lease_private.company_auto_invoice_jobs where id=p_job_id and claim_lease=p_lease
   and owner_id='adfe5868-3256-4fc4-80a3-27acb7c77404'::uuid for update;
 if not found or j.status not in ('preparing','ready','sending') then return false;end if;
 if j.packet_claim_id is not null then
   select status into packet_status from rr_lease_private.company_packet_attempts where claim_id=j.packet_claim_id;
   if p_status='submitted' and packet_status<>'accepted' then return false;end if;
   if p_status not in ('submitted','review') then return false;end if;
 else
   if rr_dispatch_private.rate_mail_lease(p_lease) is distinct from j.owner_id
     or p_status in ('submitted','review') or (p_status='ready' and j.pdf is null) then return false;end if;
 end if;
 update rr_lease_private.company_auto_invoice_jobs set status=p_status,reason=p_reason,updated_at=clock_timestamp() where id=j.id;
 return true;
end $$;
revoke all on function public.rr_company_auto_invoice_next(uuid),public.rr_company_auto_invoice_ready(uuid,uuid,jsonb,text),
 public.rr_company_auto_invoice_send_claim(uuid,uuid,jsonb),public.rr_company_auto_invoice_finish(uuid,uuid,text,text)
 from public,anon,authenticated,service_role;
grant execute on function public.rr_company_auto_invoice_next(uuid),public.rr_company_auto_invoice_ready(uuid,uuid,jsonb,text),
 public.rr_company_auto_invoice_send_claim(uuid,uuid,jsonb),public.rr_company_auto_invoice_finish(uuid,uuid,text,text) to service_role;
notify pgrst,'reload schema';
commit;
