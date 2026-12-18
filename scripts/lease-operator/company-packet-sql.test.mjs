// Disposable PGlite only. Exercises the installed draft and billing projections,
// both provider outcomes, owner verification and existing accounting locks.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
const exec=sql=>db.exec(sql);
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const value=async (sql,params=[])=>Object.values((await db.query('select '+sql,params)).rows[0])[0];
const owner='adfe5868-3256-4fc4-80a3-27acb7c77404';
const [admin,other,operator,load,rate,pod,receipt,otherLoad]=Array.from({length:8},()=>randomUUID());
const user=id=>exec(`reset role; set role authenticated; set app.uid='${id}';`);
const service=()=>exec("reset role; set role service_role; set app.uid='';");
const claim=(p,actor=owner)=>value('public.rr_company_packet_claim($1,$2,$3)',[actor,load,JSON.stringify(p)]);
const status=()=>value('public.rr_company_packet_status($1)',[load]);
const finish=(id,s)=>value('public.rr_company_packet_finish($1,$2,$3)',[load,id,s]);
const resolve=(id,sent,proof='Owner checked Sent Items')=>value('public.rr_company_packet_reconcile($1,$2,$3,$4)',[load,id,sent,proof]);
const billing=()=>value('public.rr_company_billing_status(array[$1::uuid])->0',[load]);
const mark=(s,rev,id=load)=>value('public.rr_company_mark_billing($1,$2,$3,$4)',[id,s,rev,'NEX-00123']);
const original=Buffer.from('%PDF-1.7\n'+('Exact original invoice packet\n'.repeat(4000))+'%%EOF\n');
const originalHash=createHash('sha256').update(original).digest('hex');
const archive=(claimId,actor=owner,bytes=original)=>value('public.rr_company_packet_store($1,$2,$3,$4)',
  [actor,load,claimId,bytes.toString('base64')]);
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
  await exec(documentSql.slice(originalStart,documentSql.indexOf('create function public.rr_lease_download_chunk(',originalStart)));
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
  await exec(await read('20261218162751_invoice_submission_receipt_recovery'));
  const report=(outcome,rev=1,ref='Hotmail delivery report 10:17')=>
    value('public.rr_company_confirm_delivery($1,$2,$3,$4)',[load,rev,outcome,ref]);
  const reopen=(rev=1,ref='Owner reports this invoice was not received')=>
    value('public.rr_company_reopen_delivery($1,$2,$3)',[load,rev,ref]);
  const packet={
    number:'NEX-00123',sha256:originalHash,date:await value("to_char(now() at time zone 'America/Chicago','YYYY-MM-DD')"),
    grossCents:420000,freightCents:425000,totalCents:439715,revision:0,
    sources:[{id:rate,sha256:'a'.repeat(64),revision:0},{id:pod,sha256:'b'.repeat(64),revision:2},{id:receipt,sha256:'c'.repeat(64),revision:0}],
    receipts:[{docId:receipt,payer:'carrier',treatment:'reimburse',cents:14715,reference:'TST-123'}]
  };
  await user(other);
  assert.equal((await status()).status,'denied');
  await user(admin);
  assert.equal((await status()).owner,false);
  await user(owner);
  assert.equal((await status()).owner,true);
  assert.equal((await status()).status,'none');
  await assert.rejects(()=>claim(packet),/permission denied/);
  await assert.rejects(()=>finish(randomUUID(),'accepted'),/permission denied/);
  await service();
  assert.equal((await claim(packet,admin)).status,'denied');
  const [rateSrc,podSrc,recSrc]=packet.sources;
  const broker={...packet.receipts[0],payer:'broker',treatment:'records'};
  for(const delta of [{revision:1},{number:'NEX-BAD'},{date:'2000-01-01'},{grossCents:9},{totalCents:420000},
    {sources:[rateSrc,recSrc]},{sources:[rateSrc,{...podSrc,revision:1},recSrc]},
    {sources:[{...rateSrc,sha256:'d'.repeat(64)},podSrc,recSrc]},{receipts:[broker]},
    {receipts:[{...broker,treatment:'reimburse'}]},{receipts:[broker,broker]}]){
    assert.equal((await claim({...packet,...delta})).status,'stale',JSON.stringify(delta));
  }
  await exec('reset role; update rr_lease_private.step2b_pod_decisions set set_as_final=false');
  await service();
  assert.equal((await claim(packet)).status,'stale');
  await exec('reset role; update rr_lease_private.step2b_pod_decisions set set_as_final=true');
  await service();
  const first=await claim({...packet,receipts:[broker],totalCents:packet.freightCents});
  assert.equal(first.status,'claimed');
  assert.equal(await archive(first.claim_id,other),false);
  assert.equal(await archive(randomUUID()),false);
  assert.equal(await archive(first.claim_id,owner,Buffer.from('%PDF-1.7\nchanged original\n%%EOF')),false);
  assert.equal(await archive(first.claim_id),true);
  assert.equal(await archive(first.claim_id),true,'Storing the same reviewed packet is idempotent.');
  await exec('reset role');
  const savedId=await value('packet_document_id from rr_lease_private.company_packet_attempts where claim_id=$1',[first.claim_id]);
  assert.equal(await value('is_ready from public.rr_lease_documents where id=$1',[savedId]),true);
  assert.equal(await value('is_current from public.rr_lease_documents where id=$1',[savedId]),false);
  assert.equal(await value('operator_visible from public.rr_lease_documents where id=$1',[savedId]),false);
  assert.equal(await value("encode(sha256(string_agg(bytes,''::bytea order by chunk_index)),'hex') from rr_lease_private.document_chunks where document_id=$1",[savedId]),originalHash);
  assert.equal(await value("count(*)::int from public.rr_lease_documents where load_id=$1 and kind='invoice'",[load]),1);
  await exec(await readFile(new URL('./company-packet-receipt-guard-contract.sql',import.meta.url),'utf8'));
  await exec(await readFile(new URL('./invoice-submission-recovery-contract.sql',import.meta.url),'utf8'));
  await user(owner);
  await assert.rejects(()=>archive(first.claim_id),/permission denied/);
  await exec('reset role; set role anon');
  await assert.rejects(()=>archive(first.claim_id),/permission denied/);
  await service();
  assert.equal((await claim({...packet,revision:2})).status,'sending');
  assert.equal(await finish(randomUUID(),'accepted'),false);
  await user(owner);
  assert.equal(await resolve(first.claim_id,false),false);
  await assert.rejects(()=>mark('invoiced',0),/already submitted/);
  await assert.rejects(()=>mark('invoiced',0,otherLoad),/already submitted/);
  await exec('reset role');
  await assert.rejects(()=>exec(`insert into public.rr_lease_factoring values('${load}','NEX-00123')`),/already submitted/);
  await assert.rejects(()=>exec(`insert into rr_lease_private.invoice_requests values('${load}',gen_random_uuid(),'sending')`),/already submitted/);
  await service();
  assert.equal(await finish(first.claim_id,'review'),true);
  assert.equal((await claim(packet)).status,'review');
  await user(admin);
  assert.equal((await status()).claim_id,null);
  assert.equal(await resolve(first.claim_id,false),false);
  await user(owner);
  assert.equal((await status()).claim_id,first.claim_id);
  assert.equal(await resolve(first.claim_id,false,'ok'),false);
  assert.equal(await resolve(first.claim_id,false),true);
  assert.equal((await billing()).status,'none');
  await service();
  assert.equal(await finish(first.claim_id,'accepted'),false);
  assert.equal(await archive(first.claim_id),false,'A refused prior attempt cannot reactivate an invoice.');
  const local='local-'+randomUUID();
  const second=await claim({...packet,sources:[rateSrc,podSrc,{...recSrc,id:local}],receipts:[{...packet.receipts[0],docId:local}]});
  assert.equal(second.status,'claimed');
  assert.equal(await archive(second.claim_id),true,'A safe retry reuses the same immutable packet copy.');
  assert.equal(await finish(second.claim_id,'retry'),true);
  // Simulate loss of the final callback after an accepted provider request.
  await exec('begin');
  const lost=await claim(packet);
  assert.equal(lost.status,'claimed');
  assert.equal(await archive(lost.claim_id),true);
  await exec("reset role; update rr_lease_private.company_packet_attempts set claimed_at=now()-interval '6 minutes' where status='sending'");
  await user(owner);
  assert.equal((await status()).status,'review');
  assert.equal((await status()).claim_id,lost.claim_id);
  assert.equal(await resolve(lost.claim_id,true),true);
  assert.equal((await billing()).status,'invoiced');
  await exec('reset role');
  assert.equal(await value('is_current from public.rr_lease_documents where id=$1',[savedId]),true);
  await user(owner);
  assert.equal(await resolve(lost.claim_id,false),false);
  await exec('rollback');
  await service();
  const job=await claim(packet);
  assert.equal(job.status,'claimed');
  assert.equal(await finish(job.claim_id,'accepted'),true);
  // An old in-flight worker may have accepted without an archive. Recovering
  // its exact original later files the PDF without adding a billing event.
  assert.equal(await archive(job.claim_id),true);
  assert.equal(await archive(job.claim_id),true);
  await exec('reset role');
  assert.equal(await value('is_current from public.rr_lease_documents where id=$1',[savedId]),true);
  assert.equal(await value('count(*)::int from rr_lease_private.company_billing_events where load_id=$1',[load]),1);
  assert.equal(await value("count(*)::int from public.rr_lease_documents where load_id=$1 and kind='invoice'",[load]),1);
  await service();
  const resendContext=(actor=owner,rev=1,doc=savedId,sha=originalHash)=>
    value('public.rr_company_invoice_resend_context($1,$2,$3,$4,$5)',[actor,load,doc,rev,sha]);
  const resendClaim=(previous=null)=>value('public.rr_company_invoice_resend_claim($1,$2,$3,$4,$5,$6)',
    [owner,load,savedId,1,originalHash,previous]);
  const recordResend=(id,graph)=>value('public.rr_company_invoice_resend_record($1,$2,$3,$4)',[owner,load,id,graph]);
  const finishResend=(id,state,count=1)=>value('public.rr_company_invoice_resend_finish($1,$2,$3,$4,$5,$6)',
    [owner,load,id,state,'https://outlook.live.com/owa/?ItemID=fixture',count]);
  assert.equal((await resendContext(other)).status,'denied');
  assert.equal((await resendContext(owner,0)).status,'stale');
  assert.equal((await resendContext(owner,1,rate)).status,'stale');
  assert.equal((await resendContext(owner,1,savedId,'c'.repeat(64))).status,'stale');
  const archived=await resendContext();
  assert.equal(archived.status,'valid');assert.equal(archived.number,'NEX-00123');assert.equal(archived.amountCents,439715);
  assert.deepEqual(Buffer.from(archived.pdf,'base64'),original);
  const resend=await resendClaim();assert.equal(resend.status,'claimed');
  assert.equal((await resendClaim()).status,'preparing');
  assert.equal(await recordResend(resend.claim_id,'immutable-draft-1'),true);
  assert.equal(await finishResend(resend.claim_id,'ready',2),'review');
  assert.equal(await finishResend(resend.claim_id,'ready'),'ready');
  assert.equal((await resendClaim()).graph_id,'immutable-draft-1');
  assert.equal(await finishResend(resend.claim_id,'review'),'review');
  assert.equal((await resendClaim()).status,'checking');
  assert.equal(await finishResend(resend.claim_id,'sent'),'sent');
  assert.equal((await resendClaim()).status,'previous_sent');
  assert.equal((await resendClaim(randomUUID())).status,'review');
  const next=await resendClaim(resend.claim_id);assert.equal(next.status,'claimed');
  assert.equal((await resendClaim(resend.claim_id)).claim_id,next.claim_id,'Repeated explicit-copy request reuses its reservation.');
  await user(owner);
  await assert.rejects(()=>resendContext(),/permission denied/);
  await assert.rejects(()=>resendClaim(),/permission denied/);
  await exec('reset role; set role anon');
  await assert.rejects(()=>resendContext(),/permission denied/);
  await assert.rejects(()=>reopen(),/permission denied/);
  await service();
  await assert.rejects(()=>reopen(),/permission denied/);
  assert.equal(await finish(job.claim_id,'retry'),false);
  assert.equal((await claim({...packet,revision:1})).status,'accepted');
  await user(owner);
  assert.equal((await status()).total_cents,439715);
  assert.equal((await billing()).status,'invoiced');
  assert.equal((await billing()).invoice_total_cents,439715);
  assert.equal((await billing()).firstlineDelivery,'pending');
  assert.equal((await billing()).canConfirmDelivery,true);
  await user(admin);
  assert.equal((await billing()).canConfirmDelivery,false);
  assert.equal(await report('received'),false);
  await user(other);
  assert.equal(await report('failed'),false);
  await service();
  await assert.rejects(()=>report('received'),/permission denied/);
  await exec('reset role; set role anon');
  await assert.rejects(()=>report('received'),/permission denied/);
  await user(owner);
  assert.equal(await report('received',0),false);
  assert.equal(await report('received',1,'no'),false);
  assert.equal(await report('received',1,'x'.repeat(251)),false);
  assert.equal(await report('paid'),false);
  assert.equal(await report('failed'),true);
  assert.equal(await report('failed'),false);
  assert.equal((await billing()).firstlineDelivery,'failed');
  assert.equal((await billing()).canConfirmDelivery,true);
  await service();
  assert.equal((await claim({...packet,revision:1})).status,'accepted');
  // A replacement message has a distinct revision. Its receipt takes priority
  // and the original bounce must never transfer to the new submission.
  await exec(`begin; reset role;
    insert into rr_lease_private.company_billing_events(load_id,revision,carrier_user_id,status,invoice_number,
      amount_cents,invoiced_at,source,sent_reference)
    values ('${load}',2,'${owner}','invoiced','NEX-00123',439715,clock_timestamp(),'outlook','message-2')`);
  await user(owner);
  assert.equal((await billing()).firstlineDelivery,'pending');
  assert.equal(await report('failed',1),false);
  await exec("reset role; update rr_lease_private.company_billing_events set received_at=clock_timestamp(),receipt_reference='confirmed 10:17' where revision=2");
  await user(owner);
  assert.equal((await billing()).firstlineDelivery,'received');
  assert.equal((await billing()).canConfirmDelivery,false);
  assert.equal(await report('failed',2),false);
  assert.doesNotMatch(JSON.stringify(await billing()),/confirmed 10:17|message-2/);
  await exec('rollback');
  await user(owner);
  assert.equal(await report('received'),true);
  assert.equal(await report('received'),false);
  assert.equal(await report('failed'),false);
  assert.equal((await billing()).firstlineDelivery,'received');
  assert.equal((await billing()).paid_at,null);
  assert.equal(await reopen(0),false);
  assert.equal(await reopen(1,'no'),false);
  await user(admin);assert.equal(await reopen(),false);
  await user(owner);assert.equal(await reopen(),true);
  assert.equal((await billing()).firstlineDelivery,'pending');
  assert.equal((await billing()).canConfirmDelivery,true);
  assert.equal((await billing()).revision,1);
  assert.equal(await reopen(),true,'Replaying the same owner dispute is idempotent.');
  await exec('reset role');
  assert.equal(await value("count(*)::int from public.rr_lease_audit_events where event_type='COMPANY_PACKET_DELIVERY_DISPUTED'"),1);
  assert.equal(await value("count(*)::int from public.rr_lease_audit_events where event_type='COMPANY_PACKET_RECEIVED'"),1);
  assert.equal(await value('count(*)::int from rr_lease_private.company_billing_events where load_id=$1',[load]),1);
  await user(owner);assert.equal(await report('received',1,'New matching FirstLine receipt after owner dispute'),true);
  assert.equal((await billing()).firstlineDelivery,'received');
  assert.equal((await mark('paid',1)).status,'paid');
  assert.equal(await reopen(2),false,'Paid invoices cannot be reopened as an unpaid delivery dispute.');
  await service();assert.equal((await resendContext(owner,2)).status,'stale');
  await user(owner);
  assert.equal((await billing()).firstlineDelivery,null);
  assert.equal(await report('failed',2),false);
  assert.equal((await mark('invoiced',2)).source,'outlook');
  assert.equal((await billing()).firstlineDelivery,'received');
  await assert.rejects(()=>mark('none',3),/Unsupported/);
  await exec('reset role');
  assert.equal(+await value(`gross_cents from public.rr_lease_loads where id='${load}'`),420000);
  assert.equal(+await value('amount_cents from rr_lease_private.current_company_billing'),439715);
  assert.equal(+await value("extra_cents from rr_lease_private.company_packet_attempts where status='accepted'"),14715);
  assert.equal(await value('count(*)::int from public.rr_lease_factoring'),0);
  // The original dispatch amount is insufficient for this invoice.
  const funding=amount=>exec(`reset role; insert into public.rr_lease_factoring_events
    (load_id,operator_id,carrier_user_id,invoice_reference,amount_cents,event_type,review_status)
    values ('${load}','${operator}','${owner}','NEX-00123',${amount},'FUNDING','VERIFIED')`);
  await funding(420000);
  await user(owner);
  assert.equal((await billing()).status,'invoiced');
  await funding(439715);
  await user(owner);
  assert.equal((await billing()).status,'paid');
  assert.equal((await billing()).source,'funding');
  assert.equal((await billing()).can_edit,false);
  console.log('Invoice packet SQL checks passed');
}finally{await db.close();}
