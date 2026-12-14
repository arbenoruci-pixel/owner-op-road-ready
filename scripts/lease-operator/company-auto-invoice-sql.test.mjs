// Isolated SQL plus the actual background PDF builder: no network or real sends.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {buildAutomaticInvoice} from '../../supabase/functions/_shared/automatic-invoice.js';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
const exec=sql=>db.exec(sql);
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const value=async (sql,params=[])=>Object.values((await db.query('select '+sql,params)).rows[0])[0];
const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const [admin,other,operator,load,rate,pod,receipt,otherLoad,lease]=Array.from({length:9},()=>randomUUID());
const user=id=>exec(`reset role; set role authenticated; set app.uid='${id}';`);
const service=()=>exec("reset role; set role service_role; set app.uid='';");
const rpc=(name,args=[])=>value('public.rr_company_auto_invoice_'+name+'('+args.map((_,i)=>'$'+(i+1)).join(',')+')',args);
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
  const sources=[{id:rate,sha256:hashes[rate],revision:0},{id:pod,sha256:hashes[pod],revision:2}];
  const charges={freightCents:420000,lumperDecision:'none',lumperIncluded:false,receipts:[]};
  const review=(src=sources,ch=charges,signed=true)=>rpc('review',[load,JSON.stringify(src),JSON.stringify(ch),signed]);
  const next=(id=lease)=>rpc('next',[id]);
  const status=()=>rpc('status',[load]);
  const ready=(j,packet,pdf)=>rpc('ready',[lease,j.job_id,JSON.stringify(packet),pdf]);
  const send=(j,packet)=>rpc('send_claim',[lease,j.job_id,JSON.stringify(packet)]);
  const build=async j=>{const {loadId,approved,pdf,...packet}=await buildAutomaticInvoice(j);return {loadId,approved,pdf,packet};};
  await user(other);
  assert.deepEqual(await rpc('set',[true]),{owner:false,enabled:false,loads:[]});
  assert.equal((await review()).blocking_reasons[0],'owner_required');
  await user(admin);
  let office=await status();
  assert.equal(office.owner,false,'Office admin cannot opt in or review owner sending.');
  assert.equal(office.loads.length,1,'An authorized office reviewer sees only this accessible load.');
  assert.equal(office.loads[0].manual_allowed,true,'Existing office manual sharing stays available without an automatic job.');
  assert.equal(office.loads[0].can_review,false);assert.equal(office.loads[0].can_revoke,false);
  assert.equal(office.loads[0].claim_id,null);assert.equal(office.enabled_at,null);
  assert.deepEqual((await rpc('status',[null])).loads,[],'Office reviewer cannot browse the global automatic queue.');
  assert.deepEqual((await rpc('set',[true])).loads,[]);
  assert.equal((await review()).blocking_reasons[0],'owner_required');
  assert.deepEqual((await rpc('revoke',[load])).loads,[]);
  const foreignLoad=randomUUID(),foreignOperator=randomUUID();
  await exec(`reset role; insert into public.rr_lease_operators(id,carrier_user_id,driver_name) values('${foreignOperator}','${other}','Other carrier');
    insert into public.rr_lease_loads(id,operator_id,load_number) values('${foreignLoad}','${foreignOperator}','FOREIGN1')`);
  await user(admin);assert.deepEqual((await rpc('status',[foreignLoad])).loads,[],'Company access cannot cross the fixed owner scope.');
  await user(other);assert.deepEqual((await status()).loads,[],'Outsiders cannot inspect an owner load.');
  await user(admin);
  await assert.rejects(()=>next(),/permission denied/);
  await user(owner);
  assert.equal((await status()).loads[0].manual_allowed,true);
  assert.equal((await review()).blocking_reasons[0],'future_delivery_required');
  const setting=await rpc('set',[true]);
  assert.equal(setting.enabled,true);assert.equal(setting.future_only,true);
  assert.equal(setting.recipient,'ffg@firstlinefundinggroup.com');
  assert.equal((await rpc('set',[true])).enabled_at,setting.enabled_at,'Repeated opt-in keeps future boundary.');
  assert.equal((await rpc('status',[otherLoad])).loads[0].can_review,false,'Already delivered before opt-in stays excluded.');
  await exec(`reset role; insert into rr_lease_private.driver_stop_completions values('${load}','D',clock_timestamp());
    update public.rr_lease_loads set status='delivered' where id='${load}'`);
  await user(owner);
  assert.equal((await review(sources,charges,false)).blocking_reasons[0],'signed_documents_and_charges_review_required');
  await exec(`reset role; update rr_lease_private.driver_stop_completions set done_at=(select enabled_at-interval '1 second'
    from rr_lease_private.company_auto_invoice_settings) where load_id='${load}'`);
  await user(owner);assert.equal((await review()).blocking_reasons[0],'future_delivery_required','Same-day old delivery cannot be activated later.');
  await exec(`reset role; update rr_lease_private.driver_stop_completions set done_at=clock_timestamp() where load_id='${load}';
    update public.rr_lease_loads set broker_rules='{"testOnly":true}' where id='${load}'`);
  await user(owner);assert.equal((await review()).blocking_reasons[0],'delivery_review_required','Flagged test load cannot send with a normal-looking number.');
  await exec(`reset role; update public.rr_lease_loads set broker_rules=null where id='${load}'`);await user(owner);

  for(const bad of [{...charges,lumperDecision:''},{...charges,freightCents:420001},{...charges,revisedRateId:receipt},
      {...charges,lumperDecision:'carrier'}, {...charges,lumperIncluded:null}])
    assert.equal((await review(sources,bad)).status,'held',JSON.stringify(bad));
  assert.equal((await review([{...sources[0],revision:1},sources[1]])).blocking_reasons[0],'source_changed');
  assert.equal((await review()).status,'reviewed');
  let st=(await status()).loads[0];
  assert.equal(st.status,'pending');assert.equal(st.manual_allowed,false);assert.equal(st.can_revoke,true);
  await user(admin);office=await status();
  assert.equal(office.loads[0].status,'pending');assert.equal(office.loads[0].manual_allowed,false,'Known owner queue blocks an office handoff too.');
  assert.equal(office.loads[0].can_review,false);assert.equal(office.loads[0].can_revoke,false);
  assert.deepEqual((await rpc('revoke',[load])).loads,[]);
  await user(owner);assert.equal((await status()).loads[0].status,'pending','Office revocation cannot alter the queue.');

  await service();
  assert.equal(await next(randomUUID()),null,'Forged lease has no jobs or document bytes.');
  let job=await next();
  assert.equal(job.status,'claimed');assert.equal(job.input.billing.load_id,load);
  assert.equal(job.files.length,2);assert.equal(job.files[1].corrected,false,'Restored scan revision is not signature evidence.');
  assert.equal(await next(),null,'In-flight preparation is reserved.');
  let built=await build(job);
  assert.equal(built.loadId,load);assert.equal(built.approved,true);
  assert.equal(await ready(job,{...built.packet,totalCents:420001},built.pdf),'stale');
  assert.equal(await ready(job,built.packet,Buffer.from('not PDF').toString('base64')),'stale');
  assert.equal(await ready(job,built.packet,built.pdf),'ready');
  await user(owner);
  await rpc('set',[false]);
  await service();
  assert.equal((await send(job,built.packet)).status,'stale','Owner pause stops an already built packet.');
  await user(owner);
  st=(await rpc('revoke',[load])).loads[0];
  assert.equal(st.manual_allowed,true);assert.equal(st.can_revoke,true);assert.equal(st.status,'held');
  await user(admin);assert.equal((await status()).loads[0].manual_allowed,true,'Owner revocation restores existing office manual sharing.');

  await service();
  assert.equal((await send(job,built.packet)).status,'stale','Revocation destroys the old lease/artifact authorization.');
  await user(owner);
  const again=await rpc('set',[true]);assert.notEqual(again.enabled_at,setting.enabled_at);
  assert.equal((await review()).blocking_reasons[0],'future_delivery_required','Re-enable does not replay completed trips.');
  // Simulate a distinct future trip using the same schema/evidence while retaining
  // the old boundary assertions above; this is a disposable fixture only.
  await exec(`reset role; delete from rr_lease_private.company_auto_invoice_deliveries where load_id='${load}';
    update public.rr_lease_loads set status='picked_up' where id='${load}';
    update rr_lease_private.driver_stop_completions set done_at=clock_timestamp() where load_id='${load}';
    update public.rr_lease_loads set status='delivered' where id='${load}'`);
  await user(owner);assert.equal((await review()).status,'reviewed');
  await service();job=await next();built=await build(job);
  // A new corrected scan invalidates approval even though original hash is stable.
  await exec(`reset role; insert into rr_lease_private.company_scan_versions(document_id,revision,original_sha256,load_id,carrier_user_id)
    values('${pod}',3,'${hashes[pod]}','${load}','${owner}')`);
  await service();assert.equal(await ready(job,built.packet,built.pdf),'stale');
  await user(owner);assert.equal((await review()).blocking_reasons[0],'source_changed');
  sources[1].revision=3;
  assert.equal((await review()).status,'reviewed');
  await service();job=await next();built=await build(job);assert.equal(await ready(job,built.packet,built.pdf),'ready');
  await exec(`reset role; insert into rr_lease_private.delivery_lumper_reports values('${load}','D','carrier',14715,'${receipt}')`);
  await service();assert.equal((await send(job,built.packet)).status,'stale','New lumper report requires an explicit new owner review.');
  await user(owner);assert.equal((await review()).blocking_reasons[0],'driver_lumper_report_changed');
  const charged={...charges,lumperDecision:'carrier',receipts:[{docId:receipt,payer:'carrier',treatment:'reimburse',cents:14715,reference:''}]};
  const feeSources=[...sources,{id:receipt,sha256:hashes[receipt],revision:0}];
  assert.equal((await review(feeSources,charged)).status,'reviewed');
  await service();job=await next();
  assert.equal(job.input.charges.receipts[0].reference,null,'Blank references have one canonical representation.');
  built=await build(job);assert.equal(built.packet.totalCents,434715);
  assert.equal(await ready(job,built.packet,built.pdf),'ready');
  // Existing draft/request/attempt, even retry, can never become an automatic resend.
  for(const [table,columns,values] of [
    ['company_invoice_drafts','load_id',`'${load}'`],
    ['invoice_requests','load_id,status',`'${load}','retry'`]]){
    await exec(`reset role; insert into rr_lease_private.${table}(${columns}) values(${values})`);
    await service();assert.equal((await send(job,built.packet)).status,'stale',table);
    await exec(`reset role; delete from rr_lease_private.${table} where load_id='${load}'`);
  }
  await exec(`reset role; insert into public.rr_lease_factoring(load_id,invoice_no,status) values('${load}','NEX-00123','PAID')`);
  await service();assert.equal((await send(job,built.packet)).status,'stale','Paid/factoring history is excluded.');
  await exec(`reset role; delete from public.rr_lease_factoring where load_id='${load}';
    insert into rr_lease_private.company_packet_attempts(load_id,owner_id,invoice_number,billing_revision,gross_cents,freight_cents,total_cents,packet_sha256,sources,receipts,status)
    values('${load}','${owner}','NEX-00123',0,420000,420000,434715,'${built.packet.sha256}','${JSON.stringify(built.packet.sources)}','${JSON.stringify(built.packet.receipts)}','retry')`);
  await service();assert.equal((await send(job,built.packet)).status,'stale','Even definite older retries never auto-resend.');
  await exec(`reset role; delete from rr_lease_private.company_packet_attempts where load_id='${load}'`);
  await service();
  const claimed=await send(job,built.packet);assert.equal(claimed.status,'claimed');
  assert.equal((await send(job,built.packet)).status,'stale','The same prepared job cannot claim twice.');
  assert.equal(await next(),null,'A claimed invoice never re-enters generation.');
  assert.equal(await rpc('finish',[lease,job.job_id,'submitted',null]),false,'A worker cannot declare success before authoritative packet acceptance.');
  assert.equal(await rpc('finish',[lease,job.job_id,'held','sender_unavailable']),false,'Any claimed outcome stays reserved for reconciliation.');
  await user(owner);
  st=(await rpc('revoke',[load])).loads[0];assert.equal(st.status,'sending');assert.equal(st.can_revoke,false);assert.equal(st.manual_allowed,false);
  await user(admin);office=await status();assert.equal(office.loads[0].manual_allowed,false);
  assert.equal(office.loads[0].claim_id,null,'The owner reconciliation claim stays private.');
  await user(owner);

  assert.equal((await review(feeSources,charged)).blocking_reasons[0],'existing_invoice_requires_review');
  await service();
  assert.equal(await value('public.rr_company_packet_store($1,$2,$3,$4)',[owner,load,claimed.claim_id,built.pdf]),true);
  assert.equal(await value('public.rr_company_packet_finish($1,$2,$3)',[load,claimed.claim_id,'review']),true);
  assert.equal(await rpc('finish',[lease,job.job_id,'review','submission_uncertain']),true);
  await user(owner);st=(await status()).loads[0];assert.equal(st.status,'review');assert.equal(st.manual_allowed,false);
  await service();assert.equal(await next(),null);
  await exec('reset role');
  assert.equal(await value('count(*)::int from rr_lease_private.company_packet_attempts'),1);
  assert.equal(await value('count(*)::int from rr_lease_private.company_billing_events'),0,'Unknown submission is never invoiced or paid.');
  assert.ok(await value('count(*)::int from rr_lease_private.company_auto_invoice_reviews')>=4,'Every changed owner review retains its exact immutable evidence.');
  // Reconciliation releases only manual sending. Keep automatic evidence and
  // claim binding intact, and consult fresh reservations on every status read.
  await exec('reset role; begin');
  await db.query('insert into rr_lease_private.company_resend_invoice_receipts(claim_id,load_id,provider_message_id,provider_status) values($1,$2,gen_random_uuid()::text,$3)',[claimed.claim_id,load,'bounced']);
  await user(owner);
  assert.equal(await value('public.rr_company_packet_reconcile($1,$2,$3,$4)',[load,claimed.claim_id,false,'Owner checked original provider logs']),false,'Durable receipt blocks a false non-submission reconciliation.');
  assert.equal((await status()).loads[0].manual_allowed,false);
  await exec('reset role');await db.query('delete from rr_lease_private.company_resend_invoice_receipts where claim_id=$1',[claimed.claim_id]);
  await user(owner);
  assert.equal(await value('public.rr_company_packet_reconcile($1,$2,$3,$4)',[load,claimed.claim_id,false,'Owner verified no original submission']),true);
  st=(await status()).loads[0];assert.equal(st.manual_allowed,true);assert.equal(st.can_review,false);assert.equal(st.can_revoke,false);
  await user(admin);assert.equal((await status()).loads[0].manual_allowed,true,'Authorized office manual recovery follows the same authoritative retry state.');
  await service();assert.equal(await next(),null,'Manual recovery never requeues the original automatic job.');
  await exec('reset role');
  assert.equal(await value('status from rr_lease_private.company_auto_invoice_jobs where id=$1',[job.job_id]),'review');
  await db.query('insert into rr_lease_private.company_resend_invoice_receipts(claim_id,load_id,provider_message_id,provider_status) values($1,$2,gen_random_uuid()::text,$3)',[claimed.claim_id,load,'submitted']);
  await user(owner);assert.equal((await status()).loads[0].manual_allowed,false,'Even legacy retry state with a durable receipt remains blocked.');
  await exec('reset role');await db.query('delete from rr_lease_private.company_resend_invoice_receipts where claim_id=$1',[claimed.claim_id]);
  await service();
  const manual=await value('public.rr_company_packet_claim($1,$2,$3)',[owner,load,JSON.stringify(built.packet)]);
  assert.equal(manual.status,'claimed','Existing owner manual path can reserve the reviewed invoice after safe reconciliation.');
  await user(owner);assert.equal((await status()).loads[0].manual_allowed,false,'A new manual reservation blocks another handoff immediately.');
  await user(admin);assert.equal((await status()).loads[0].manual_allowed,false);
  await exec('reset role; rollback');
  await user(owner);assert.equal((await status()).loads[0].manual_allowed,false,'Unknown original submission stays blocked.');
  await user(owner);
  assert.equal(await value('public.rr_company_packet_reconcile($1,$2,$3,$4)',[load,claimed.claim_id,true,'Owner verified exact packet in provider records']),true);
  assert.equal((await status()).loads[0].status,'submitted','Owner reconciliation is reflected from authoritative packet status.');
  await exec('reset role');

  assert.equal(await value("has_function_privilege('authenticated','public.rr_company_auto_invoice_send_claim(uuid,uuid,jsonb)','EXECUTE')"),false);
  assert.equal(await value("has_table_privilege('service_role','rr_lease_private.company_auto_invoice_jobs','SELECT')"),false);
  console.log('Automatic invoice SQL + real PDF builder contract passed.');
}finally{await db.close();}
