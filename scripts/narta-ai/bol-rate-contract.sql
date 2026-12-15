-- Empty, disposable PostgreSQL 17 only. This fixture captures HTTP requests in
-- a local table and never leaves the database. Run with ON_ERROR_STOP.
do $$begin
  if to_regnamespace('auth') is not null or to_regnamespace('net') is not null then
    raise exception 'A fresh test database is required';
  end if;
end $$;
\ir sql-fixture.sql
\ir ../../supabase/migrations/20261213160000_narta_ai_control.sql

create schema net;
create table net.requests(id bigint generated always as identity, url text, body jsonb, timeout_ms integer);
create function net.http_post(url text,body jsonb,timeout_milliseconds integer) returns bigint
language sql as $$insert into net.requests(url,body,timeout_ms) values($1,$2,$3) returning id$$;
create schema rr_lease_private;
create table public.rr_lease_loads(id uuid primary key,operator_id uuid not null references public.rr_lease_operators(id),cancelled_at timestamptz);
create table public.rr_lease_documents(
  id uuid primary key,load_id uuid references public.rr_lease_loads(id),kind text not null,
  mime_type text not null default 'application/pdf',storage_backend text not null default 'database',
  sha256 text not null,byte_size integer not null,chunk_count integer generated always as ((byte_size+49151)/49152) stored,
  revision integer not null default 1,is_ready boolean not null default false,is_current boolean not null default false);
create unique index rr_lease_current_ratecon on public.rr_lease_documents(load_id) where kind='ratecon' and is_current;
create table rr_lease_private.document_chunks(document_id uuid references public.rr_lease_documents(id),
  chunk_index integer,bytes bytea not null,primary key(document_id,chunk_index));
create table rr_lease_private.pickup_bol_filings(document_id uuid primary key references public.rr_lease_documents(id),
  stop_key text not null,attachment_kind text not null);
create table rr_lease_private.pickup_attachment_classifications(document_id uuid primary key references rr_lease_private.pickup_bol_filings(document_id),
  stop_key text not null,attachment_kind text not null);
create view rr_lease_private.pickup_effective_filings as
  select f.document_id,f.stop_key,coalesce(c.attachment_kind,f.attachment_kind) attachment_kind
  from rr_lease_private.pickup_bol_filings f left join rr_lease_private.pickup_attachment_classifications c using(document_id);
\ir ../../supabase/migrations/20261215105500_narta_bol_rate_review.sql
\ir ../../supabase/migrations/20261215121500_narta_bol_delivery_review.sql

begin;
insert into rr_ai_private.control(owner_id,enabled,token_hash)
  values('00000000-0000-4000-8000-000000000001',true,extensions.digest(repeat('a',64),'sha256'));
insert into public.rr_lease_loads(id,operator_id)
  values('00000000-0000-4000-8000-000000000005','00000000-0000-4000-8000-000000000004');
-- Staged documents and chunks mimic originals becoming ready after the last chunk.
create function pg_temp.file(p_id uuid,p_kind text,p_contents text,p_current boolean default false,p_revision integer default 1)
returns void language plpgsql as $$
declare raw_ bytea:=convert_to(p_contents,'UTF8');
begin
  insert into public.rr_lease_documents(id,load_id,kind,sha256,byte_size,revision)
  values (p_id,'00000000-0000-4000-8000-000000000005',p_kind,encode(extensions.digest(raw_,'sha256'),'hex'),octet_length(raw_),p_revision);
  insert into rr_lease_private.document_chunks values(p_id,0,raw_);
  update public.rr_lease_documents set is_ready=true,is_current=p_current where id=p_id;
end $$;

do $$
declare b uuid:='00000000-0000-4000-8000-000000000010'; rate uuid:='00000000-0000-4000-8000-000000000011';
  photo uuid:='00000000-0000-4000-8000-000000000012'; ticket text;
begin
  if has_table_privilege('authenticated','rr_ai_private.bol_rate_checks','select')
    or has_table_privilege('authenticated','rr_ai_private.active_bol_rate','select')
    or has_function_privilege('anon','rr_ai_private.bol_rate_file(uuid,text)','execute')
    or has_function_privilege('anon','public.rr_bol_rate_status(uuid,text)','execute')
    or has_function_privilege('authenticated','public.rr_bol_rate_claim(text,text,uuid)','execute')
    then raise exception 'Document or capability exposed';end if;
  perform pg_temp.file(photo,'supporting','synthetic photo');
  insert into rr_lease_private.pickup_bol_filings values(photo,'pickup-1','cargo');
  if exists(select from rr_ai_private.bol_rate_checks) then raise exception 'Ordinary photo queued';end if;
  perform pg_temp.file(b,'bol','synthetic BOL');
  insert into rr_lease_private.pickup_bol_filings values(b,'pickup-1','bol');
  if (select status from rr_ai_private.active_bol_rate) is distinct from 'missing_rate' or exists(select from net.requests)
    then raise exception 'Missing rate was not flagged locally';end if;
  perform pg_temp.file(rate,'ratecon','synthetic rate',true);
  update public.rr_lease_documents set is_current=true where id=rate;
  if (select count(*) from net.requests)<>1 or (select status from rr_ai_private.active_bol_rate) is distinct from 'pending'
    then raise exception 'Late rate not queued exactly once';end if;
  select body->>'ticket' into ticket from net.requests;
  if ticket is null or ticket!~'^[0-9a-f]{64}$' or exists(select from net.requests where body-'ticket'<>'{}'::jsonb)
    then raise exception 'Webhook leaked extra metadata or missing ticket';end if;
  perform set_config('test.ticket',ticket,true);
end $$;

set local role anon;
do $$
declare token text:=repeat('a',64); bogus text:=repeat('c',64); ticket text:=current_setting('test.ticket');
  claim_ uuid:=gen_random_uuid(); payload jsonb;
  issues jsonb:='[{"field":"pallets","bol":"22","rate":"21","bolPage":1,"ratePage":2},
    {"field":"delivery_date","bol":"04/01/26","rate":"04/02/26","bolPage":1,"ratePage":2},
    {"field":"weight_check","bol":"12000","rate":"13000 lb","bolPage":1,"ratePage":1}]';
begin
  if public.rr_bol_rate_claim(bogus,token,claim_) is not null or public.rr_bol_rate_claim(ticket,bogus,claim_) is not null
    then raise exception 'Invalid ticket or token worked';end if;
  payload:=public.rr_bol_rate_claim(ticket,token,claim_);
  if payload->>'ownerId' is distinct from '00000000-0000-4000-8000-000000000001'
     or convert_from(decode(payload#>>'{bol,base64}','base64'),'UTF8') is distinct from 'synthetic BOL'
     or convert_from(decode(payload#>>'{rate,base64}','base64'),'UTF8') is distinct from 'synthetic rate'
    then raise exception 'Current originals were not bound to this job';end if;
  if public.rr_bol_rate_claim(ticket,token,gen_random_uuid()) is not null then raise exception 'Claim replay';end if;
  if public.rr_bol_rate_finish(claim_,bogus,'review',issues)
     or public.rr_bol_rate_finish(gen_random_uuid(),token,'review',issues)
     or public.rr_bol_rate_finish(claim_,token,'clear',issues)
     or public.rr_bol_rate_finish(claim_,token,'review','[]')
     or public.rr_bol_rate_finish(claim_,token,'review',jsonb_set(issues,'{0,field}','"private_rate"'))
     or public.rr_bol_rate_finish(claim_,token,'review',jsonb_set(issues,'{0,unexpected}','"secret"'))
    then raise exception 'Invalid result accepted';end if;
  if public.rr_bol_rate_finish(claim_,token,'review',issues) is not true then raise exception 'Valid review refused';end if;
  if public.rr_bol_rate_finish(claim_,token,'clear','[]') then raise exception 'Result replay';end if;
end $$;
reset role;

set local role authenticated;
do $$
declare lid uuid:='00000000-0000-4000-8000-000000000005'; result jsonb;
begin
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  result:=public.rr_bol_rate_alerts();
  if jsonb_array_length(result)<>1 or result#>>'{0,issues,0,rate}' is distinct from '21'
    or result#>>'{0,issues,0,bol}' is distinct from '22' then raise exception 'Owner missing conflicting values';end if;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',true);
  result:=public.rr_bol_rate_status(lid,'pickup-1');
  if result#>>'{0,status}' is distinct from 'review' or result#>'{0,fields}' is distinct from '["pallets","delivery_date","weight_check"]'::jsonb
    or (result->0)-array['documentId','sha256','status','fields']<>'{}'::jsonb
    or public.rr_bol_rate_status(lid,'pickup-2')<>'[]' or public.rr_bol_rate_alerts()<>'[]'
    then raise exception 'Driver status missing or overshared';end if;
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',true);
  if public.rr_bol_rate_status(lid,'pickup-1')<>'[]' or public.rr_bol_rate_alerts()<>'[]'
    then raise exception 'Other user sees load';end if;
end $$;
reset role;

do $$
declare lid uuid:='00000000-0000-4000-8000-000000000005'; rate uuid:='00000000-0000-4000-8000-000000000013';
  photo uuid:='00000000-0000-4000-8000-000000000012'; extra uuid:='00000000-0000-4000-8000-000000000014';
  ticket text; token text:=repeat('a',64); claim_ uuid:=gen_random_uuid();
begin
  perform set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',true);
  update public.rr_lease_documents set is_current=false where kind='ratecon';
  perform pg_temp.file(rate,'ratecon','revised rate',true,2);
  if (select count(*) from net.requests)<>2 or (select rate_id from rr_ai_private.active_bol_rate) is distinct from rate
    or public.rr_bol_rate_alerts()<>'[]' then raise exception 'Revised rate did not supersede old review';end if;
  select body->>'ticket' into ticket from net.requests order by id desc limit 1;
  update rr_lease_private.document_chunks set bytes=convert_to('altered rate','UTF8') where document_id=rate;
  if public.rr_bol_rate_claim(ticket,token,claim_) is not null then raise exception 'Tampered bytes accepted';end if;
  if (select status from rr_ai_private.active_bol_rate) is distinct from 'unavailable'
    then raise exception 'Tampered job not quarantined';end if;
  update rr_lease_private.document_chunks set bytes=convert_to('revised rate','UTF8') where document_id=rate;
  insert into rr_lease_private.pickup_attachment_classifications values(photo,'pickup-1','bol');
  if (select count(*) from net.requests)<>3 then raise exception 'Reclassified BOL omitted';end if;
  select body->>'ticket' into ticket from net.requests order by id desc limit 1;
  update rr_lease_private.pickup_attachment_classifications set attachment_kind='cargo' where document_id=photo;
  if public.rr_bol_rate_claim(ticket,token,gen_random_uuid()) is not null then raise exception 'Reclassified photo remained active';end if;
  perform pg_temp.file(extra,'bol','another BOL');
  insert into rr_lease_private.pickup_bol_filings values(extra,'pickup-2','bol');
  select body->>'ticket' into ticket from net.requests order by id desc limit 1;
  claim_:=gen_random_uuid();
  if public.rr_bol_rate_claim(ticket,token,claim_) is null then raise exception 'Ready BOL with current rate was not scheduled';end if;
  if not public.rr_bol_rate_finish(claim_,token,'review','[{"field":"pallets_handwritten","bol":"?","rate":"19","bolPage":1,"ratePage":2}]') then
    raise exception 'Handwriting verification unavailable';end if;
  if public.rr_bol_rate_status(lid,'pickup-2')#>'{0,fields}' is distinct from '["pallets_handwritten"]'::jsonb
    then raise exception 'Handwriting verification missing';end if;
  perform pg_temp.file('00000000-0000-4000-8000-000000000015','bol','final BOL');
  insert into rr_lease_private.pickup_bol_filings values('00000000-0000-4000-8000-000000000015','pickup-2','bol');
  select body->>'ticket' into ticket from net.requests order by id desc limit 1;
  claim_:=gen_random_uuid();
  if public.rr_bol_rate_claim(ticket,token,claim_) is null then raise exception 'Test claim missing';end if;
  update public.rr_lease_loads set cancelled_at=now() where id=lid;
  if public.rr_bol_rate_finish(claim_,token,'clear','[]') or public.rr_bol_rate_alerts()<>'[]'
    or public.rr_bol_rate_status(lid,'pickup-1')<>'[]' then raise exception 'Cancelled load remained active';end if;
end $$;
rollback;
