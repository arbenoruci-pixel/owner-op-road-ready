// Disposable PostgreSQL fixture. Uses repository migrations; an optional read-only
// live function snapshot can additionally check current deployed patch anchors.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
const exec=sql=>db.exec(sql);
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const value=async (sql,params=[])=>Object.values((await db.query('select '+sql,params)).rows[0])[0];
const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const [admin,other,operator,load,rate,pod,receipt,otherLoad,lease]=Array.from({length:9},()=>randomUUID());
const user=id=>exec(`reset role; set role authenticated; set app.uid='${id}';`);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
try{
  await exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema rr_lease_private; create schema vault;
    create table vault.secrets(name text);
    create table vault.decrypted_secrets(name text,decrypted_secret text);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('app.uid',true),'')::uuid$$;
    create function rr_lease_private.company_access(uuid,uuid) returns boolean language sql stable
      as $$ select $1=$2 or $2='${admin}'::uuid $$;
    create function rr_lease_private.step2c_lock_carrier(uuid) returns void language sql as $$select pg_advisory_xact_lock(hashtext($1::text))$$;
    create function rr_lease_private.lock_company_team(uuid) returns void language sql as $$select pg_advisory_xact_lock(hashtext($1::text))$$;
    create function rr_lease_private.invoice_request_context(uuid,uuid) returns jsonb language sql as $$select '{}'::jsonb$$;
    create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,driver_name text,company_archived_at timestamptz);
    create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_type text default 'FREIGHT',
      billing_channel text default 'FIRSTLINE_FACTORED',status text default 'delivered',cancelled_at timestamptz,
      load_number text,broker_name text default 'Broker',pickup_address text,delivery_address text,gross_cents bigint default 420000,
      actual_delivery_date date default current_date-1,final_pod_id uuid,updated_at timestamptz default now(),settlement_id uuid);
    create function rr_lease_private.route_stops(public.rr_lease_loads) returns setof jsonb language sql
      as $$select '{"key":"D","kind":"delivery","number":1}'::jsonb$$;
    create table public.rr_lease_audit_events(operator_id uuid, entity_type text, entity_id uuid,
      event_type text, actor_id uuid, db_role text, after_data jsonb,created_at timestamptz default clock_timestamp());
    create table public.rr_lease_factoring(load_id uuid,invoice_no text,amount_cents bigint,status text,
      sent_reference text,sent_at timestamptz,funding_reference text,funded_at timestamptz);
    create table public.rr_lease_factoring_events(id uuid default gen_random_uuid(),load_id uuid,operator_id uuid,carrier_user_id uuid,
      invoice_reference text,amount_cents bigint,event_type text,event_at timestamptz default now(),review_status text,reverses_id uuid);
    create table rr_lease_private.invoice_requests(load_id uuid,claim_id uuid,status text);
    create table rr_lease_private.terminal_stop_progress(load_id uuid,stop_key text);
    create table rr_lease_private.driver_stop_completions(load_id uuid,stop_key text,done_at timestamptz);
    create table rr_lease_private.driver_stop_pods(load_id uuid,document_id uuid,stop_key text);
    create table public.rr_lease_documents(id uuid primary key,load_id uuid,kind text,sha256 text,is_ready boolean default true,
      is_current boolean default true,file_name text);
    create table public.rr_lease_mail_events(document_id uuid,load_id uuid,verified_for_billing boolean,carrier_user_id uuid,sha256 text,
      source_kind text,rejected_at timestamptz,approved_at timestamptz);
    create table rr_lease_private.company_scan_versions(document_id uuid,revision int,original_sha256 text,load_id uuid,carrier_user_id uuid);
    create table rr_lease_private.pod_invoice_drafts(load_id uuid,delivery_total int,id uuid default gen_random_uuid(),
      received_at timestamptz default now(),updated_at timestamptz default now());
    create table rr_lease_private.pod_workflow_carriers(carrier_user_id uuid);
    create table rr_lease_private.pod_delivery_links(load_id uuid,delivery int,revision int,document_id uuid);
    create table rr_lease_private.pod_mail_outbox(load_id uuid,document_id uuid,carrier_user_id uuid,status text,
      received_at timestamptz default now(),reason text,addendum boolean default false,assigned_upload boolean default true,changed_at timestamptz);
    create table rr_lease_private.pod_addenda(document_id uuid,load_id uuid,sha256 text,file_name text);
    create table rr_lease_private.step2b_pod_decisions(document_id uuid,decision text,set_as_final boolean);
    insert into public.rr_lease_operators values('${operator}','${owner}','Test Driver');
    insert into public.rr_lease_loads(id,operator_id,load_number,final_pod_id) values
      ('${load}','${operator}','00123','${pod}'),('${otherLoad}','${operator}','00124',null);
    insert into public.rr_lease_documents values
      ('${rate}','${load}','ratecon',repeat('a',64)),('${pod}','${load}','pod',repeat('b',64)),('${receipt}','${load}','supporting',repeat('c',64));
    insert into public.rr_lease_mail_events values ('${rate}','${load}',true,'${owner}',repeat('a',64),'office'),
      ('${pod}','${load}',true,'${owner}',repeat('b',64),'driver_upload');
    insert into rr_lease_private.pod_workflow_carriers values('${owner}');
    insert into rr_lease_private.pod_invoice_drafts values('${load}',1);
    insert into rr_lease_private.pod_delivery_links values('${load}',1,1,'${pod}');
    insert into rr_lease_private.pod_mail_outbox values('${load}','${pod}','${owner}','accepted');
    insert into rr_lease_private.step2b_pod_decisions values('${pod}','APPROVE',true);
    insert into rr_lease_private.company_scan_versions values('${pod}',2,repeat('b',64),'${load}','${owner}');
    alter table public.rr_lease_documents alter column is_ready set default false;
    alter table public.rr_lease_documents alter column is_current set default false;
    alter table public.rr_lease_documents add column mime_type text default 'application/pdf',
      add column byte_size int,add column storage_backend text default 'database',add column storage_path text,
      add column operator_visible boolean default false,
      add column chunk_count int generated always as ((byte_size+49151)/49152) stored,
      add constraint original_hash unique(load_id,kind,sha256);
    create table rr_lease_private.document_chunks(document_id uuid references public.rr_lease_documents(id),
      chunk_index int,bytes bytea,primary key(document_id,chunk_index));
  `);
  const documentSql=await read('20261126073000_leased_operator_workspace');
  const originalStart=documentSql.indexOf('create function public.rr_lease_put_chunk(');
  await exec(documentSql.slice(originalStart,documentSql.indexOf('create function public.rr_lease_original_ready(',originalStart)));
  const draft=await read('20261127012000_pod_invoice_workflow');
  const start=draft.indexOf('create function public.rr_lease_pod_invoice_drafts(');
  await exec(draft.slice(start,draft.indexOf('$$;',start)+3).replace('o.carrier_user_id=auth.uid()',
    'o.company_archived_at is null and rr_lease_private.company_access(o.carrier_user_id,auth.uid())'));
  await exec(await read('20261206230000_company_billing_status'));
  await exec(await read('20261207010000_company_packet_send'));
  await exec(await read('20261208151743_company_delivery_status'));
  await exec(await read('20261210191417_company_invoice_archive'));
  await exec(await read('20261210215923_company_invoice_resend'));
  await exec(await read('20261212085000_company_resend_invoice_transport'));
  await exec(await read('20261214015813_company_packet_receipt_guard'));
  await exec(`
    alter table public.rr_lease_loads add column broker_rules jsonb;
    create schema rr_dispatch_private;
    create table rr_dispatch_private.broker_watch_state(owner_id uuid,lease_id uuid,lease_until timestamptz);
    create function rr_dispatch_private.broker_watch_owner() returns uuid language sql as $$select '${owner}'::uuid$$;
    create function rr_dispatch_private.rate_mail_lease(p_lease uuid) returns uuid language sql stable as $$
      select owner_id from rr_dispatch_private.broker_watch_state where owner_id=rr_dispatch_private.broker_watch_owner()
        and lease_id=p_lease and lease_until>clock_timestamp()$$;
    insert into rr_dispatch_private.broker_watch_state values('${owner}','${lease}',now()+interval '1 hour');
    create table rr_lease_private.company_invoice_drafts(load_id uuid);
    create table rr_lease_private.delivery_lumper_reports(load_id uuid,stop_key text,payer text,amount_cents bigint,document_id uuid);
    alter table rr_lease_private.company_scan_versions add column sha256 text,add column byte_size int,add column pdf bytea;
    update public.rr_lease_loads set status='picked_up',actual_delivery_date=(now() at time zone 'America/Chicago')::date
      where id='${load}';
  `);
  // Use real, distinct parseable PDFs, then verify the DB bytes through the real builder.
  const hashes={};
  for(const [id,label] of [[rate,'Signed rate confirmation'],[pod,'Signed receiver POD'],[receipt,'Lumper receipt']]){
    const pdf=await PDFDocument.create();pdf.addPage().drawText(label);
    const bytes=Buffer.from(await pdf.save());hashes[id]=sha(bytes);
    await db.query('update public.rr_lease_documents set sha256=$2,byte_size=$3 where id=$1',[id,sha(bytes),bytes.length]);
    await db.query('update public.rr_lease_mail_events set sha256=$2 where document_id=$1',[id,sha(bytes)]);
    await db.query('insert into rr_lease_private.document_chunks values($1,0,$2)',[id,bytes]);
    await db.query('update rr_lease_private.company_scan_versions set original_sha256=$2 where document_id=$1',[id,sha(bytes)]);
  }
  await exec(await read('20261214015818_company_auto_invoice'));
  await exec(await read('20261214020730_company_auto_invoice_office_status'));
  const extract=async (name,fn)=>{
    const sql=await read(name),match=new RegExp('create(?: or replace)? function '+fn.replaceAll('.','\\.')+'\\(','i').exec(sql);
    assert.ok(match,fn);const body=sql.slice(match.index),delimiter=body.match(/\$(?:function)?\$/)[0];
    return body.slice(0,body.indexOf(delimiter,body.indexOf(delimiter)+delimiter.length)+delimiter.length)+';';
  };
  await exec(`
    alter table public.rr_lease_operators add column workspace_kind text default 'carrier';
    alter table public.rr_lease_documents add column created_at timestamptz default now();
    create table rr_lease_private.load_supplements(document_id uuid primary key,category text,created_at timestamptz default now());
    create table rr_lease_private.final_pod_queue(load_id uuid primary key,document_id uuid,submitted timestamptz,due timestamptz,state text,
      decision_tx bigint,reason text,updated_at timestamptz,review_id uuid);
    create table rr_lease_private.arrival_pod_mail(load_id uuid,purpose text,status text,stop_key text);
    create function rr_lease_private.invoice_finished(uuid) returns boolean language sql stable as $$select true$$;
    create function rr_lease_private.product_return_open(uuid) returns boolean language sql stable as $$select false$$;
    create function rr_lease_private.lumper_revised_doc(uuid,uuid) returns boolean language sql stable as $$select false$$;
    create function rr_lease_private.lumper_packet_ok(public.rr_lease_loads,jsonb) returns boolean language sql stable as $$select true$$;
    create function rr_lease_private.lumper_current_approval(uuid) returns jsonb language sql stable as $$select null::jsonb$$;
  `);
  // Apply the same source-only guards used by the existing lumper migration.
  const lumper=await read('20261213133000_lumper_revised_rate');
  const patchStart=lumper.indexOf('do $patch$');
  await exec(lumper.slice(patchStart,lumper.indexOf('end;$patch$;',patchStart)+12));
  await exec(await extract('20261126073000_leased_operator_workspace','public.rr_lease_original_ready'));
  await exec(await extract('20261218074000_firstline_quiet_hour','rr_lease_private.process_final_pod'));
  await exec(await extract('20261218074000_firstline_quiet_hour','rr_lease_private.company_auto_invoice_evidence'));
  let checker=await extract('20261210190000_company_invoice_outlook_drafts','rr_lease_private.invoice_draft_check');
  // This fixture's preceding draft projection uses the repository's older schema.
  // Retain the version-pin comparison, binding it to that exact fixture projection.
  const pin=await value("md5(prosrc) from pg_proc where oid='public.rr_lease_pod_invoice_drafts(uuid,integer,uuid)'::regprocedure");
  checker=checker.replace('e62a8bd3e02b079727eee0ecf44360ae',pin);
  await exec(checker);
  if(process.env.INVOICE_FUNCTION_SNAPSHOT){
    for(const row of JSON.parse(await readFile(process.env.INVOICE_FUNCTION_SNAPSHOT,'utf8'))){
      if(row.signature.includes('rr_lease_pod_invoice_drafts'))continue;
      const definition=row.signature.includes('invoice_draft_check')?row.definition.replace('595e637783ec75f6b681a4b95451f141',pin):row.definition;
      await exec(definition);
    }
  }
  await exec(`insert into rr_lease_private.company_auto_invoice_settings(owner_id,enabled,enabled_at) values('${owner}',true,now()-interval '2 hours');
    insert into rr_lease_private.driver_stop_completions values('${load}','D',clock_timestamp());
    update public.rr_lease_loads set status='delivered' where id='${load}';`);
  const baseSources=[{id:rate,sha256:hashes[rate],revision:0},{id:pod,sha256:hashes[pod],revision:2}];
  const baseCharges={freightCents:420000,lumperDecision:'none',lumperIncluded:false,receipts:[]};
  const baseEvidence=()=>value('rr_lease_private.company_auto_invoice_evidence($1,$2,$3)',[load,JSON.stringify(baseSources),JSON.stringify(baseCharges)]);
  const before=await baseEvidence();assert.deepEqual(before.blocking_reasons,[]);
  await exec(await read('20261218162742_invoice_supplement_packet'));
  assert.deepEqual(await baseEvidence(),before,'Existing packets without supplements retain exact snapshot and evidence hash');
  const [supp,photo,wrong,foreign]=Array.from({length:4},()=>randomUUID());
  const raw=Buffer.from('%PDF-1.7\nOriginal returned goods receipt\n%%EOF');
  await db.query(`insert into public.rr_lease_documents(id,load_id,kind,sha256,is_ready,is_current,file_name,mime_type,byte_size,storage_backend)
    values($1,$2,'supporting',$3,true,false,'Return receipt.pdf','application/pdf',$4,'database')`,[supp,load,sha(raw),raw.length]);
  await db.query('insert into rr_lease_private.document_chunks values($1,0,$2)',[supp,raw]);
  await db.query("insert into rr_lease_private.load_supplements(document_id,category) values($1,'pod')",[supp]);
  await db.query(`insert into public.rr_lease_documents(id,load_id,kind,sha256,is_ready,is_current,mime_type,byte_size)
    values($1,$2,'supporting',repeat('9',64),true,false,'image/jpeg',50),
    ($3,$2,'pod',repeat('8',64),true,false,'application/pdf',50),
    ($4,$5,'supporting',repeat('7',64),true,false,'application/pdf',50)`,[photo,load,wrong,foreign,otherLoad]);
  await db.query("insert into rr_lease_private.load_supplements(document_id,category) values($1,'photo'),($2,'pod'),($3,'document')",[photo,wrong,foreign]);
  await db.query(`insert into rr_lease_private.company_scan_versions(document_id,revision,original_sha256,load_id,carrier_user_id,sha256,byte_size,pdf)
    values($1,3,$2,$3,$4,repeat('d',64),12,convert_to('edited','UTF8'))`,[supp,sha(raw),load,owner]);
  await user(other);await assert.rejects(()=>value('public.rr_company_invoice_supplements($1)',[load]),/privilege/);
  await user(owner);
  assert.deepEqual((await value('public.rr_company_invoice_supplements($1)',[load])).map(d=>d.id),[supp]);
  await exec('reset role');
  assert.equal(await value("has_function_privilege('authenticated','rr_lease_private.invoice_supplement_original_ok(uuid)','execute')"),false);
  assert.equal(await value('rr_lease_private.invoice_supplement_original_ok($1)',[supp]),true);
  const sources=[{id:rate,sha256:hashes[rate],revision:0},{id:pod,sha256:hashes[pod],revision:2},{id:supp,sha256:sha(raw),revision:0}];
  const packet={number:'NEX-00123',date:await value("to_char(now() at time zone 'America/Chicago','YYYY-MM-DD')"),
    grossCents:420000,freightCents:420000,totalCents:420000,revision:0,sources,receipts:[]};
  const charges={freightCents:420000,lumperDecision:'none',lumperIncluded:false,receipts:[]};
  await exec(`insert into rr_lease_private.delivery_lumper_reports values('${load}','D','none',0,null);`);
  const checkSources=p=>value('rr_lease_private.packet_sources_ok(l,$2,rr_lease_private.packet_draft($2,null,1,l.id)->0,$3) from public.rr_lease_loads l where l.id=$1',[load,owner,JSON.stringify(p)]);
  const attachments=[{id:'invoice',kind:'invoice',type:'application/pdf',sha256:'f'.repeat(64),bytes:1000},
    {id:supp,kind:'supporting',type:'application/pdf',sha256:sha(raw),bytes:raw.length}];
  const checkDraft=(a=attachments,p=packet)=>value('rr_lease_private.invoice_draft_check($1,$2,$3,$4)',[owner,load,JSON.stringify(p),JSON.stringify(a)]);
  assert.equal(await checkSources(packet),true);
  assert.equal(await checkSources({...packet,sources:sources.slice(0,2)}),false,'Every supplement must be named in source manifest');
  assert.equal(await checkSources({...packet,sources:[...sources,{id:foreign,sha256:'7'.repeat(64),revision:0}]}),false,'Foreign-load originals cannot enter packet');
  assert.equal(await checkSources({...packet,sources:[...sources,sources[2]]}),false,'Duplicate supplementary sources fail');
  assert.equal(await checkSources({...packet,sources:[...sources.slice(0,2),{...sources[2],revision:3}]}),false,'Supplement scan revision never substitutes original');
  assert.equal(await checkDraft(), 'valid');
  assert.equal(await checkDraft(attachments.slice(0,1)),'invalid','Named supplement must also be actually attached');
  assert.equal(await checkDraft([attachments[0],{...attachments[1],sha256:'d'.repeat(64),bytes:12}]),'stale','Edited scan cannot replace original');
  assert.equal(await checkDraft(attachments,{...packet,totalCents:420001}),'stale','Totals guard preserved');
  assert.equal(await checkDraft(attachments,{...packet,revision:1}),'stale','Billing version guard preserved');
  const evidence=src=>value('rr_lease_private.company_auto_invoice_evidence($1,$2,$3)',[load,JSON.stringify(src),JSON.stringify(charges)]);
  let ev=await evidence(sources);assert.deepEqual(ev.blocking_reasons,[]);
  const supplementalFile=ev.snapshot.files.find(d=>d.id===supp);
  assert.equal(supplementalFile.revision,0);assert.equal(supplementalFile.corrected,false);assert.equal(supplementalFile.sha256,sha(raw));
  assert.equal(ev.snapshot.documents.find(d=>d.id===supp).invoice_supplement,true);
  assert.equal((await evidence(sources.slice(0,2))).blocking_reasons[0],'source_changed');
  const originalEvidenceHash=ev.evidence_hash;
  await db.query("update rr_lease_private.document_chunks set bytes=convert_to('corrupt','UTF8') where document_id=$1",[supp]);
  assert.equal(await value('rr_lease_private.invoice_supplement_original_ok($1)',[supp]),false);
  assert.equal(await checkSources(packet),false);assert.equal(await checkDraft(),'stale');
  assert.equal((await evidence(sources)).blocking_reasons[0],'source_changed');
  await db.query('update rr_lease_private.document_chunks set bytes=$2 where document_id=$1',[supp,raw]);
  await db.query('update rr_lease_private.document_chunks set chunk_index=1 where document_id=$1',[supp]);
  assert.equal(await value('rr_lease_private.invoice_supplement_original_ok($1)',[supp]),false,'Shifted chunk numbering fails');
  await db.query('update rr_lease_private.document_chunks set chunk_index=0 where document_id=$1',[supp]);
  await db.query('update public.rr_lease_documents set is_ready=false where id=$1',[supp]);
  assert.equal(await checkSources(packet),false);assert.equal(await checkDraft(),'stale');
  await db.query('update public.rr_lease_documents set is_ready=true where id=$1',[supp]);
  const additional=randomUUID(),additionalRaw=Buffer.from('%PDF-1.7\nSecond return receipt\n%%EOF');
  await db.query(`insert into public.rr_lease_documents(id,load_id,kind,sha256,is_ready,is_current,mime_type,byte_size)
    values($1,$2,'supporting',$3,true,false,'application/pdf',$4)`,[additional,load,sha(additionalRaw),additionalRaw.length]);
  await db.query('insert into rr_lease_private.document_chunks values($1,0,$2)',[additional,additionalRaw]);
  await db.query("insert into rr_lease_private.load_supplements(document_id,category) values($1,'document')",[additional]);
  assert.equal((await evidence(sources)).blocking_reasons[0],'source_changed','New receipt invalidates old evidence');
  sources.push({id:additional,sha256:sha(additionalRaw),revision:0});
  ev=await evidence(sources);assert.deepEqual(ev.blocking_reasons,[]);assert.notEqual(ev.evidence_hash,originalEvidenceHash);
  await exec(`insert into rr_lease_private.final_pod_queue(load_id,document_id,submitted,due,state)
    values('${load}','${pod}',now()-interval '90 minutes',now()-interval '30 minutes','waiting');`);
  await db.query("update rr_lease_private.document_chunks set bytes=convert_to('corrupt','UTF8') where document_id=$1",[supp]);
  assert.match(await value('rr_lease_private.process_final_pod($1)',[load]),/^delivered; held: Invoice check:/,'Producer holds corrupt supplemental originals');
  assert.equal(await value('count(*) from rr_lease_private.company_auto_invoice_jobs where load_id=$1',[load]),0);
  await db.query('update rr_lease_private.document_chunks set bytes=$2 where document_id=$1',[supp,raw]);
  await db.query("update rr_lease_private.final_pod_queue set state='waiting' where load_id=$1",[load]);
  assert.equal(await value('rr_lease_private.process_final_pod($1)',[load]),'queued','Actual quiet-hour producer accepts required supplement sources');
  const queued=await value('sources from rr_lease_private.company_auto_invoice_jobs where load_id=$1',[load]);
  assert.deepEqual(queued.map(d=>d.id).sort(),[rate,pod,supp,additional].sort());
  assert.equal(queued.find(d=>d.id===supp).revision,0,'Producer pins supplement raw original');
  assert.equal(await value('final_pod_id from public.rr_lease_loads where id=$1',[load]),pod,'Supplement does not become final POD');
  console.log('Supplement SQL passed: actual packet/draft/evidence/quiet-hour producer; required attachments, raw checksum, stale set, access, photo and coverage guards.');
}catch(error){console.error(error.message,error.where||'',error.stack?.split('\n').slice(1,3).join('\n'));process.exitCode=1;}
finally{await db.close();}
