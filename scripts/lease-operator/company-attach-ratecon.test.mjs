// Disposable PostgreSQL only. Exercise the production original storage helpers
// and invoice approval without a network connection or any real documents.
import assert from 'node:assert/strict';
import {createHash, randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PDFDocument} from 'pdf-lib';

const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const pg=new PGlite();
const exec=sql=>pg.exec(sql);
const value=async (expr,args=[])=>Object.values((await pg.query('select '+expr,args)).rows[0])[0];
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
function section(sql,from,to,includeEnd=false){
  const start=sql.indexOf(from),end=sql.indexOf(to,start);
  assert.ok(start>=0&&end>start,from);
  return sql.slice(start,end+(includeEnd?to.length:0));
}
const fn=(sql,name)=>section(sql,'function '+name+'(','$$;',true).replace(/^function /,'create function ');
const [owner,outsider,driver,office,trip,other,pod]=Array.from({length:7},()=>randomUUID());
const as=id=>exec("reset role; set role authenticated; set app.uid='"+id+"'");
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const pdf=await PDFDocument.create();
pdf.addPage().drawText('Rate confirmation, load 00142, Total Carrier Pay $1,250.00');
pdf.setSubject('Synthetic multi-chunk fixture. '.repeat(1900));
const bytes=Buffer.from(await pdf.save({useObjectStreams:false}));
assert.ok(bytes.length>2*49152);
const hash=digest(bytes);
const attach=({id=trip,number='00142',amount=125000,drops=1,name='signed.pdf',
  data=bytes,sha=digest(data),base64=data.toString('base64')}={})=>
  value('public.rr_company_attach_ratecon($1,$2,$3,$4,$5,$6,$7)',[id,number,amount,drops,name,sha,base64]);
const confirm=(id,sha=hash)=>value('public.rr_company_confirm_rate($1,$2,$3,125000,1)',[trip,id,sha]);
const snapshot=()=>value('jsonb_agg(to_jsonb(l) order by id) from public.rr_lease_loads l');
const workspace=await read('20261126073000_leased_operator_workspace');
const mail=await read('20261126111000_lease_mail_workflow');
const evidence=await read('20261126153937_rr_phase1_ledger_backfill_and_authoritative_settlement');
const guard=await read('20261126161056_rr_phase1_audit_remediation_phone_pod_invoice_gross_no_truncate');
try{
  await exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth; create schema rr_lease_private;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('app.uid',true),'')::uuid$$;
    create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,workspace_kind text,company_archived_at timestamptz);
    create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_number text,broker_name text default 'Fixture Broker',
      gross_cents bigint default 125000,status text default 'assigned',load_type text default 'FREIGHT',billing_channel text default 'FIRSTLINE_FACTORED',
      cancelled_at timestamptz,pickup_address text default 'From',pickup_at timestamptz,pickup_timezone text,pickup_number text,
      delivery_address text default 'To',delivery_at timestamptz,delivery_timezone text,delivery_number text,steps jsonb default '[]',
      final_pod_id uuid,settlement_id uuid,actual_delivery_date date,updated_at timestamptz default now(),ledger_mode text default 'LEGACY_TOTAL');
    create table public.rr_lease_settlements(id uuid,status text);
    create table public.rr_lease_factoring(load_id uuid,invoice_no text,status text);
    create table public.rr_lease_ledger_entries(load_id uuid,source_kind text,status text,source_id uuid,settlement_id uuid);
    create table rr_lease_private.pod_workflow_carriers(carrier_user_id uuid);
    create table rr_lease_private.pod_invoice_drafts(load_id uuid,delivery_total int,updated_at timestamptz);
    create table rr_lease_private.current_company_billing(load_id uuid,status text,carrier_user_id uuid,invoice_number text,amount_cents bigint);
    create table rr_lease_private.invoice_requests(load_id uuid,status text);
    create table rr_lease_private.company_packet_attempts(load_id uuid,owner_id uuid,invoice_number text,status text);
    create table rr_lease_private.step3_decisions(carrier_user_id uuid,kind text,entity_id uuid,payload jsonb,reason text,primary key(carrier_user_id,kind,entity_id));
    create table rr_lease_private.step2c_mail_sources(carrier_user_id uuid,archive_id uuid,source_ref text,attachment_ref text);
    create table rr_lease_private.step2c_archives(id uuid,carrier_user_id uuid,sha256 text);
    create table rr_lease_private.intake_review(carrier_user_id uuid,source_ref text,attachment_ref text,resolved_at timestamptz);
    ${section(workspace,'create table public.rr_lease_documents (','-- Carrier credentials')}
    ${section(mail,'create table public.rr_lease_mail_events (','-- One invoice identity')}
    ${section(guard,'alter table public.rr_lease_mail_events add column uploaded_by','comment on table')}
    alter table public.rr_lease_mail_events add column rejected_at timestamptz;
    ${fn(workspace,'public.rr_lease_put_chunk')}
    ${fn(workspace,'public.rr_lease_finish_original')}
    ${fn(workspace,'public.rr_lease_original_ready')}
    ${fn(evidence,'rr_lease_private.phase1_sync_load')}
    ${fn(evidence,'rr_lease_private.phase1_evidence_sync')}
    create trigger sync_original after update of is_ready,is_current on public.rr_lease_documents
      for each row execute function rr_lease_private.phase1_evidence_sync();
    create trigger sync_evidence after insert or update on public.rr_lease_mail_events
      for each row execute function rr_lease_private.phase1_evidence_sync();
    ${fn(await read('20261126173000_rr_phase1_step2a_driver_pod_replacement'),'rr_lease_private.step2a_assert_pod_review_open')}
    ${fn(await read('20261126195500_rr_phase1_step2c_mail_and_assignment'),'rr_lease_private.step2c_lock_carrier')}
    ${fn(await read('20261126200000_rr_phase1_step3_financial_bridge'),'rr_lease_private.step3_decide')}
    ${fn(await read('20261128192000_driver_route_stops'),'rr_lease_private.route_stops')}
    insert into public.rr_lease_operators values ('${office}','${owner}','carrier',null),(gen_random_uuid(),'${outsider}','carrier',null);
    insert into public.rr_lease_loads(id,operator_id,load_number,final_pod_id)
      values ('${trip}','${office}','00142','${pod}'),('${other}','${office}','00143',null);
    insert into rr_lease_private.pod_workflow_carriers values ('${owner}');
    insert into rr_lease_private.pod_invoice_drafts(load_id,delivery_total) values ('${trip}',1),('${other}',1);
  `);
  await exec(await read('20261206234500_company_invoice_review'));
  await exec(await read('20261207020000_company_attach_ratecon'));
  await exec('alter table rr_lease_private.current_company_billing add column actor uuid');
  await exec(await read('20261207040000_invoice_rate_owner_scope'));
  const before=await snapshot();
  const signature='public.rr_company_attach_ratecon(uuid,text,bigint,integer,text,text,text)';
  for(const role of ['anon','service_role','authenticated'])
    assert.equal(await value("has_function_privilege($1,$2,'execute')",[role,signature]),role==='authenticated');
  for(const actor of [outsider,driver,'']){
    await as(actor);
    await assert.rejects(()=>attach(),{code:'42501'});
  }
  await as(owner);
  for(const invalid of [{number:'142'},{amount:125001},{drops:2},{name:''},{name:'../original.pdf'},{sha:'0'.repeat(64)},
    {base64:'%%%invalid'},{data:Buffer.from('Not a PDF')},{data:bytes.subarray(0,-30)}]){
    await assert.rejects(()=>attach(invalid),err=>['22023','40001','22P02'].includes(err.code));
  }
  await exec('reset role');
  assert.equal(await value('count(*)::int from public.rr_lease_documents'),0);
  assert.equal(await value('count(*)::int from rr_lease_private.document_chunks'),0);
  const issued=randomUUID();
  await exec(`insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_path,is_ready,is_current)
    values ('${issued}','${trip}','invoice','issued.pdf','application/pdf',120,repeat('c',64),'${office}/${trip}/${issued}',true,true)`);
  await as(owner);
  await assert.rejects(()=>attach(),/invoice|billing/i);
  await exec(`reset role; delete from public.rr_lease_documents where id='${issued}';
    insert into rr_lease_private.current_company_billing(load_id,status) values ('${trip}','invoiced')`);
  await as(owner);
  await assert.rejects(()=>attach(),/billing/i);
  await exec(`reset role; delete from rr_lease_private.current_company_billing;
    insert into rr_lease_private.company_packet_attempts values ('${trip}','${owner}','NEX-00142','review')`);
  await as(owner);
  await assert.rejects(()=>attach(),/invoice|billing|submission|send/i);
  await exec(`reset role; update rr_lease_private.company_packet_attempts set load_id='${other}',invoice_number='nex-00142'`);
  await as(owner);
  await assert.rejects(()=>attach(),/invoice/i);
  // The original-storage triggers would void this stale settlement entry.
  // Upload must roll back the entire operation, including the document chunks.
  await exec(`reset role; delete from rr_lease_private.company_packet_attempts;
    insert into public.rr_lease_ledger_entries values ('${trip}','LEGACY_LOAD','DRAFT','${trip}',gen_random_uuid())`);
  await as(owner);
  await assert.rejects(()=>attach(),/ledger/i);
  await exec('reset role');
  assert.equal(await value('status from public.rr_lease_ledger_entries'),'DRAFT');
  for(const table of ['public.rr_lease_documents','rr_lease_private.document_chunks','public.rr_lease_mail_events'])
    assert.equal(await value('count(*)::int from '+table),0,table);
  await exec('delete from public.rr_lease_ledger_entries');
  await as(owner);
  const doc=await attach();
  await exec('reset role');
  assert.deepEqual(await snapshot(),before);
  assert.equal(await value(`is_ready and is_current and not operator_visible and kind='ratecon' and sha256=$2 and file_name='signed.pdf'
    and byte_size=$3 from public.rr_lease_documents where id=$1`,[doc,hash,bytes.length]),true);
  assert.equal(await value(`translate(encode(string_agg(bytes,''::bytea order by chunk_index),'base64'),chr(10),'')
    from rr_lease_private.document_chunks where document_id=$1`,[doc]),bytes.toString('base64'));
  assert.equal(await value(`not verified_for_billing and source_kind='owner_upload' and message_id='myload:invoice:'||document_id::text
    and sender_email is null and approved_by is null and sha256=$2 from public.rr_lease_mail_events where document_id=$1`,[doc,hash]),true);
  assert.equal(await value('count(*)::int from rr_lease_private.step3_decisions'),0);
  await as(owner);
  await assert.rejects(()=>attach({id:other,number:'00143'}),/original|another|already|intake|duplicate/i);
  await assert.rejects(()=>attach(),/rate|already|existing|original/i);
  await assert.rejects(()=>confirm(doc,'f'.repeat(64)),/intake/i);
  await as(outsider);
  await assert.rejects(()=>confirm(doc),{code:'42501'});
  await exec(`reset role; update public.rr_lease_mail_events set message_id='myload:invoice:'||gen_random_uuid()::text`);
  await as(owner);
  await assert.rejects(()=>confirm(doc),/intake/i);
  await exec(`reset role; update public.rr_lease_mail_events set message_id='myload:invoice:'||document_id::text`);
  await as(owner);
  assert.equal(await confirm(doc),true);
  assert.equal(await confirm(doc),true);
  await exec('reset role');
  assert.equal(await value('verified_for_billing from public.rr_lease_mail_events where document_id=$1',[doc]),true);
  assert.equal(await value("count(*)::int from rr_lease_private.step3_decisions where kind='INVOICE_RATE' and entity_id=$1",[doc]),1);
  assert.equal(await value('count(*)::int from public.rr_lease_documents'),1);
  assert.deepEqual(await snapshot(),before);
  for(const table of ['public.rr_lease_settlements','public.rr_lease_ledger_entries','public.rr_lease_factoring',
    'rr_lease_private.current_company_billing','rr_lease_private.company_packet_attempts','rr_lease_private.invoice_requests'])
    assert.equal(await value('count(*)::int from '+table),0,table);
  console.log('Passed missing rate attachment, original integrity, duplicate and billing locks, owner approval and dispatch isolation.');

  // Reproduce a dispatched rate PDF saved before invoice filing was available.
  // All data below is synthetic in this disposable database.
  await exec(`delete from rr_lease_private.step3_decisions;
    delete from public.rr_lease_mail_events;
    update public.rr_lease_documents set operator_visible=true where id='${doc}';
    alter table rr_lease_private.intake_review add column load_document_id uuid;
    create table rr_lease_private.step2b_upload_intents(document_id uuid);`);
  const dispatch=await read('20261207052952_company_rate_dispatch');
  await exec(section(dispatch,'do $source$','end $source$;',true));
  await as(owner);
  await assert.rejects(()=>confirm(doc),/File and verify this rate confirmation in Intake/);
  await exec('reset role');
  await exec(await read('20261208135912_company_verify_saved_rate'));
  for(const role of ['anon','service_role','authenticated'])
    assert.equal(await value("has_function_privilege($1,$2,'execute')",
      [role,'public.rr_company_confirm_rate(uuid,uuid,text,bigint,integer)']),role==='authenticated');
  for(const actor of [driver,outsider,'']){
    await as(actor);
    await assert.rejects(()=>confirm(doc),{code:'42501'});
  }
  await as(owner);
  await assert.rejects(()=>confirm(doc,'f'.repeat(64)),/changed or is unavailable/);
  await assert.rejects(()=>value('public.rr_company_confirm_rate($1,$2,$3,125001,1)',[trip,doc,hash]),/current rate/);
  await assert.rejects(()=>value('public.rr_company_confirm_rate($1,$2,$3,125000,2)',[trip,doc,hash]),/delivery count/);
  await assert.rejects(()=>value('public.rr_company_confirm_rate($1,$2,$3,125000,1)',[other,doc,hash]),/changed or is unavailable/);
  await exec('reset role');
  const insertEvent=(message,rejected='null')=>`insert into public.rr_lease_mail_events
      (carrier_user_id,load_id,document_id,sha256,source_kind,evidence,message_id,rejected_at)
      values ('${owner}','${trip}','${doc}','${hash}','owner_upload','Fixture','${message}',${rejected})`;
  const twin=randomUUID();
  for(const [sql,pattern] of [
    [insertEvent('myload:invoice:'+randomUUID()),/conflicting source/],
    [insertEvent('myload:dispatch:'+doc,'now()'),/conflicting source/],
    ['update public.rr_lease_documents set revision=2',/conflicting source/],
    ['update public.rr_lease_documents set is_current=false',/changed or is unavailable/],
    [`insert into rr_lease_private.step2b_upload_intents values ('${doc}')`,/conflicting source/],
    [`insert into rr_lease_private.step2c_archives values(gen_random_uuid(),'${owner}','${hash}')`,/conflicting source/],
    [`insert into public.rr_lease_documents(id,load_id,kind,file_name,mime_type,byte_size,sha256,storage_path)
      values ('${twin}','${other}','ratecon','same.pdf','application/pdf',${bytes.length},'${hash}','${office}/${other}/${twin}')`,/conflicting source/],
    [`insert into rr_lease_private.company_packet_attempts values ('${trip}','${owner}','NEX-00142','sending')`,/submission/],
    [`insert into public.rr_lease_ledger_entries(load_id,source_kind,status) values ('${trip}','MANUAL','DRAFT')`,/amendments/],
    [`delete from rr_lease_private.document_chunks where chunk_index=1`,/incomplete or changed/],
    [`update rr_lease_private.document_chunks set bytes=set_byte(bytes,20,255) where chunk_index=0`,/incomplete or changed/],
    [`create function public.stop_approval() returns trigger language plpgsql as $$
       begin raise exception 'decision failed'; end $$;
       create trigger stop_approval before insert on rr_lease_private.step3_decisions
       for each row execute function public.stop_approval()`,/decision failed/],
  ]){
    await exec('begin; '+sql+'; savepoint attempt');
    await as(owner);
    await assert.rejects(()=>confirm(doc),pattern);
    await exec('rollback to attempt; reset role');
    assert.equal(await value('count(*)::int from public.rr_lease_mail_events where verified_for_billing'),0);
    assert.equal(await value('count(*)::int from rr_lease_private.step3_decisions'),0);
    await exec('rollback');
  }
  for(const prefix of ['myload:invoice:','myload:dispatch:','chat:']){
    await exec('begin; '+insertEvent(prefix+doc));
    await as(owner);
    assert.equal(await confirm(doc),true);
    await exec('reset role');
    assert.equal(await value('message_id from public.rr_lease_mail_events'),prefix+doc);
    await exec('rollback');
  }
  assert.equal(await value('count(*)::int from public.rr_lease_mail_events'),0);
  await as(owner);
  assert.equal(await confirm(doc),true);
  assert.equal(await confirm(doc),true);
  await exec('reset role');
  assert.equal(await value(`count(*)::int from public.rr_lease_mail_events where document_id=$1 and sha256=$2
    and verified_for_billing and sender_email is null and message_id='myload:filing:'||document_id::text`,[doc,hash]),1);
  assert.equal(await value("count(*)::int from rr_lease_private.step3_decisions where kind='INVOICE_RATE' and entity_id=$1",[doc]),1);
  assert.equal(await value('count(*)::int from public.rr_lease_documents'),1);
  assert.deepEqual(await snapshot(),before);
  for(const table of ['public.rr_lease_settlements','public.rr_lease_ledger_entries','public.rr_lease_factoring',
    'rr_lease_private.current_company_billing','rr_lease_private.company_packet_attempts','rr_lease_private.invoice_requests'])
    assert.equal(await value('count(*)::int from '+table),0,table);
  console.log('Passed saved rate filing, original byte integrity, provenance, billing conflicts, atomic rollback and exact retry.');
}finally{await pg.close();}
