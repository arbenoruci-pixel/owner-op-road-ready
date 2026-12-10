// Disposable PostgreSQL runtime. No live data, provider calls, or mail delivery.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
const owner='adfe5868-3256-4fc4-80a3-27acb7c77404',other=randomUUID(),operator=randomUUID();
const load=randomUUID(),document=randomUUID(),accepted=randomUUID(),draft=randomUUID();
const bytes=Buffer.from('%PDF-1.7\nOriginal immutable invoice fixture\n%%EOF\n');
const sha=createHash('sha256').update(bytes).digest('hex');
const exec=sql=>db.exec(sql);
const query=(sql,args=[])=>db.query(sql,args);
const value=async(sql,args=[])=>Object.values((await query('select '+sql,args)).rows[0])[0];
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const asService=()=>exec("reset role;set role service_role;set app.uid='';");
const asOwner=()=>exec(`reset role;set role authenticated;set app.uid='${owner}';`);
const claim=()=>value('public.rr_company_invoice_bounce_claim()');
const finish=(j,outcome,delay=null)=>value('public.rr_company_invoice_bounce_finish($1,$2,$3,$4)',[j.claim_id,j.lease_id,outcome,delay]);
let base;
const proof=(j,extra={})=>{
  const p={ndr:'<fixture-bounce@outlook.invalid>',original:'<fixture-original@outlook.invalid>',sent:'sent-fixture',
    sentAt:new Date(base-600000).toISOString(),receivedAt:new Date(base-580000).toISOString(),previous:null,...extra};
  return value('public.rr_company_invoice_bounce_record($1,$2,$3,$4,$5,$6,$7,$8,$9)',
    [j.claim_id,j.lease_id,'ndr-provider',p.ndr,p.original,p.sent,p.sentAt,p.receivedAt,p.previous]);
};
try{
  await exec(`
    create role anon;create role authenticated;create role service_role;
    create schema auth;create schema rr_lease_private;create schema extensions;create schema net;create schema cron;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('app.uid',true),'')::uuid$$;
    create function rr_lease_private.step2c_lock_carrier(uuid) returns void language sql as $$select pg_advisory_xact_lock(hashtext($1::text))$$;
    create table rr_lease_private.operator_mail_sender(singleton boolean primary key,invoice_drafts_consent boolean);
    insert into rr_lease_private.operator_mail_sender values(true,true);
    create function rr_lease_private.pod_office_mail_carrier() returns uuid language sql stable as $$select '${owner}'::uuid$$;
    create function extensions.gen_random_bytes(integer) returns bytea language sql as $$select decode(repeat('ab',$1),'hex')$$;
    create function extensions.digest(text,text) returns bytea language sql as $$select sha256(convert_to($1,'UTF8'))$$;
    create table rr_lease_private.test_wakes(url text,body jsonb,timeout_ms integer);
    create function net.http_post(url text,body jsonb,timeout_milliseconds integer) returns bigint language plpgsql as $$
      begin insert into rr_lease_private.test_wakes values(url,body,timeout_milliseconds);return 1;end$$;
    create table rr_lease_private.test_cron(name text,schedule text,command text);
    create function cron.schedule(text,text,text) returns bigint language plpgsql as $$
      begin insert into rr_lease_private.test_cron values($1,$2,$3);return 1;end$$;
    create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,company_archived_at timestamptz);
    create table public.rr_lease_loads(id uuid primary key,operator_id uuid,billing_channel text default 'FIRSTLINE_FACTORED',
      load_type text default 'FREIGHT',cancelled_at timestamptz,status text default 'delivered');
    create table rr_lease_private.company_billing_events(load_id uuid,carrier_user_id uuid,revision integer,status text,
      source text,invoice_number text,amount_cents bigint,invoiced_at timestamptz,sent_reference text,received_at timestamptz);
    create view rr_lease_private.current_company_billing as select distinct on(load_id) *
      from rr_lease_private.company_billing_events order by load_id,revision desc;
    create table public.rr_lease_documents(id uuid primary key,load_id uuid,kind text default 'invoice',is_current boolean default true,
      is_ready boolean default true,mime_type text default 'application/pdf',storage_backend text default 'database',sha256 text,byte_size integer,chunk_count integer);
    create table rr_lease_private.document_chunks(document_id uuid,chunk_index integer,bytes bytea);
    create table rr_lease_private.company_packet_attempts(claim_id uuid primary key,owner_id uuid,load_id uuid,status text,
      packet_document_id uuid,packet_sha256 text,invoice_number text,total_cents bigint,finished_at timestamptz);
    create table public.rr_lease_factoring(load_id uuid);
    create table public.rr_lease_factoring_events(id uuid primary key default gen_random_uuid(),load_id uuid,operator_id uuid,
      carrier_user_id uuid,invoice_reference text,event_type text,review_status text,amount_cents bigint,event_at timestamptz,reverses_id uuid);
    create table public.rr_lease_audit_events(id bigserial primary key,operator_id uuid,entity_type text,entity_id uuid,event_type text,
      actor_id uuid,db_role text,after_data jsonb,created_at timestamptz not null default clock_timestamp());
    insert into public.rr_lease_operators values('${operator}','${owner}',null);
    insert into public.rr_lease_loads(id,operator_id) values('${load}','${operator}');
  `);
  base=+new Date(await value('clock_timestamp()'));
  const acceptedAt=new Date(base-600000).toISOString();
  await query('insert into rr_lease_private.company_billing_events values($1,$2,1,\'invoiced\',\'outlook\',\'NEX-FIXTURE\',360000,$3,\'Outlook accepted fixture\',null)',[load,owner,acceptedAt]);
  await query('insert into public.rr_lease_documents(id,load_id,sha256,byte_size,chunk_count) values($1,$2,$3,$4,1)',[document,load,sha,bytes.length]);
  await query('insert into rr_lease_private.document_chunks values($1,0,$2)',[document,bytes]);
  await query('insert into rr_lease_private.company_packet_attempts values($1,$2,$3,\'accepted\',$4,$5,\'NEX-FIXTURE\',360000,$6)',
    [accepted,owner,load,document,sha,acceptedAt]);
  const resend=await read('20261210215923_company_invoice_resend');
  await exec(resend.slice(resend.indexOf('create table rr_lease_private.company_invoice_resend_drafts'),resend.indexOf('-- A later owner dispute')));
  await exec(await read('20261210220536_company_invoice_bounces'));
  assert.equal(await value("schedule from rr_lease_private.test_cron where name='rr-company-invoice-bounces'"),'*/2 * * * *');
  assert.equal(await value('count(*)::int from rr_lease_private.company_invoice_bounce_candidates'),1);
  const financialBefore=await value('jsonb_build_object(\'billing\',(select jsonb_agg(to_jsonb(b)) from rr_lease_private.company_billing_events b),\'packet\',(select jsonb_agg(to_jsonb(a)) from rr_lease_private.company_packet_attempts a),\'chunks\',(select encode(sha256(string_agg(bytes,\'\'::bytea order by chunk_index)),\'hex\') from rr_lease_private.document_chunks))');

  await exec('select rr_lease_private.wake_company_invoice_bounces();select rr_lease_private.wake_company_invoice_bounces();');
  assert.equal(await value('count(*)::int from rr_lease_private.test_wakes'),1,'live unconsumed ticket cannot be overwritten');
  const ticket=await value("body->>'ticket' from rr_lease_private.test_wakes");
  await asService();
  assert.equal(await value('public.rr_company_invoice_bounces_consume_wake($1)',[ticket]),true);
  assert.equal(await value('public.rr_company_invoice_bounces_consume_wake($1)',[ticket]),false);
  const first=await claim();assert.equal(first.load_id,load);assert.equal(await claim(),null,'another worker cannot take the live lease');
  assert.equal((await proof(first)).status,'matched');assert.equal((await proof(first)).status,'matched');
  await exec('reset role');
  assert.equal(await value("count(*)::int from public.rr_lease_audit_events where event_type='COMPANY_PACKET_BOUNCED'"),1);
  assert.equal(await value('count(*)::int from rr_lease_private.company_invoice_bounce_evidence'),1);
  assert.deepEqual(await value('jsonb_build_object(\'billing\',(select jsonb_agg(to_jsonb(b)) from rr_lease_private.company_billing_events b),\'packet\',(select jsonb_agg(to_jsonb(a)) from rr_lease_private.company_packet_attempts a),\'chunks\',(select encode(sha256(string_agg(bytes,\'\'::bytea order by chunk_index)),\'hex\') from rr_lease_private.document_chunks))'),financialBefore);

  // The draft exists before a lost/partial provider readback. Its retry must
  // retain the same proof and the full provider backoff, not rearm itself.
  await query("insert into rr_lease_private.company_invoice_resend_drafts(claim_id,owner_id,load_id,document_id,billing_revision,sha256,status,graph_id) values($1,$2,$3,$4,1,$5,'review','partial-draft')",[draft,owner,load,document,sha]);
  await asService();assert.equal(await finish(first,'retry',900),true);assert.equal(await claim(),null);
  await exec('reset role');
  assert.equal(await value('monitored_draft_claim_id from rr_lease_private.company_invoice_bounce_jobs where claim_id=$1',[accepted]),draft);
  assert.equal(await value('recovery_message_id from rr_lease_private.company_invoice_bounce_jobs where claim_id=$1',[accepted]),'<fixture-bounce@outlook.invalid>');
  assert.equal(await value('errors from rr_lease_private.company_invoice_bounce_jobs where claim_id=$1',[accepted]),1);
  assert.ok(await value('available_at>clock_timestamp()+interval \'890 seconds\' from rr_lease_private.company_invoice_bounce_jobs where claim_id=$1',[accepted]));
  await query('update rr_lease_private.company_invoice_bounce_jobs set available_at=now() where claim_id=$1',[accepted]);
  await asService();const recovery=await claim();assert.deepEqual(recovery.recovery,{previousClaimId:null});
  await exec('reset role');
  await query("update rr_lease_private.company_invoice_resend_drafts set status='ready',checked_at=clock_timestamp(),web_link='https://outlook.live.com/mail/0/drafts/id/fixture' where claim_id=$1",[draft]);
  await asService();assert.equal(await finish(recovery,'ready'),true);
  await asOwner();const ready=await value('public.rr_company_invoice_resend_ready(array[$1::uuid])->0',[load]);
  assert.equal(ready.status,'ready');assert.equal(ready.documentId,document);assert.equal(ready.sha256,sha);assert.equal(ready.attachmentCount,1);
  await exec(`set app.uid='${other}';`);assert.deepEqual(await value('public.rr_company_invoice_resend_ready(array[$1::uuid])',[load]),[]);
  await assert.rejects(()=>claim(),/permission denied/);
  await assert.rejects(()=>value('count(*) from rr_lease_private.company_invoice_bounce_evidence'),/permission denied/);

  // Paid/verified funded and newly noncurrent originals invalidate both reads
  // and late workers, even if the provider matched before that state changed.
  await exec('reset role');await query("update rr_lease_private.company_billing_events set status='paid' where load_id=$1",[load]);
  assert.equal(await value('count(*)::int from rr_lease_private.company_invoice_bounce_candidates'),0);
  await asOwner();assert.deepEqual(await value('public.rr_company_invoice_resend_ready(array[$1::uuid])',[load]),[]);
  await exec('reset role');await query("update rr_lease_private.company_billing_events set status='invoiced' where load_id=$1",[load]);
  await query("insert into public.rr_lease_factoring_events(load_id,operator_id,carrier_user_id,invoice_reference,event_type,review_status,amount_cents,event_at) values($1,$2,$3,'NEX-FIXTURE','FUNDING','VERIFIED',360000,now())",[load,operator,owner]);
  assert.equal(await value('count(*)::int from rr_lease_private.company_invoice_bounce_candidates'),0);
  await exec('delete from public.rr_lease_factoring_events');
  await query('update public.rr_lease_documents set is_current=false where id=$1',[document]);
  assert.equal(await value('count(*)::int from rr_lease_private.company_invoice_bounce_candidates'),0);
  await query('update public.rr_lease_documents set is_current=true where id=$1',[document]);

  await query("insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,db_role,after_data,created_at) values($1,'load',$2,'COMPANY_PACKET_RECEIVED','fixture',$3,$4)",
    [operator,load,JSON.stringify({invoice:'NEX-FIXTURE',billingRevision:1}),new Date(base-480000).toISOString()]);
  assert.equal(await value('count(*)::int from rr_lease_private.company_invoice_bounce_candidates'),0,'later receipt suppresses old NDR');
  await query("insert into public.rr_lease_audit_events(operator_id,entity_type,entity_id,event_type,db_role,after_data,created_at) values($1,'load',$2,'COMPANY_PACKET_DELIVERY_DISPUTED','fixture',$3,$4)",
    [operator,load,JSON.stringify({invoice:'NEX-FIXTURE',billingRevision:1}),new Date(base-360000).toISOString()]);
  await query('update rr_lease_private.company_invoice_bounce_jobs set available_at=now(),halted=false where claim_id=$1',[accepted]);
  await asService();const disputed=await claim();assert.equal((await proof(disputed)).status,'stale','dispute does not make an old bounce current');
  await finish(disputed,'review');
  await exec('reset role');
  assert.equal(await value('halted from rr_lease_private.company_invoice_bounce_jobs where claim_id=$1',[accepted]),true);

  // A later explicit generation restarts monitoring once; ordinary polls do not.
  const later=randomUUID();
  await query("update rr_lease_private.company_invoice_resend_drafts set status='sent' where claim_id=$1",[draft]);
  await query("insert into rr_lease_private.company_invoice_resend_drafts(claim_id,owner_id,load_id,document_id,billing_revision,sha256,previous_claim_id,status,graph_id) values($1,$2,$3,$4,1,$5,$6,'sent','later-sent')",[later,owner,load,document,sha,draft]);
  await query("update rr_lease_private.company_packet_attempts set finished_at=now()-interval '30 days' where claim_id=$1",[accepted]);
  assert.equal(await value('count(*)::int from rr_lease_private.company_invoice_bounce_candidates'),1,'new draft watches an older invoice');
  await asService();const rearmed=await claim();assert.equal(rearmed.draft_claim_id,later);
  assert.equal((await proof(rearmed,{ndr:'<new-bounce@outlook.invalid>',original:'<new-original@outlook.invalid>',sent:'later-sent',
    previous:later,sentAt:new Date().toISOString(),receivedAt:new Date(Date.now()+1000).toISOString()})).status,'matched');
  await finish(rearmed,'retry',120);await exec('reset role');
  assert.equal(await value('halted from rr_lease_private.company_invoice_bounce_jobs where claim_id=$1',[accepted]),false);
  assert.equal(await value('errors from rr_lease_private.company_invoice_bounce_jobs where claim_id=$1',[accepted]),1);

  // A fresh invoice beyond an existing 20-row backlog still acquires a job.
  for(let i=0;i<22;i++){
    const l=randomUUID(),d=randomUUID(),a=randomUUID();
    await query('insert into public.rr_lease_loads(id,operator_id) values($1,$2)',[l,operator]);
    await query('insert into public.rr_lease_documents(id,load_id,sha256,byte_size,chunk_count) values($1,$2,$3,$4,1)',[d,l,sha,bytes.length]);
    await query("insert into rr_lease_private.company_billing_events values($1,$2,1,'invoiced','outlook',$3,360000,now(),'accepted',null)",[l,owner,'NEX-BACKLOG-'+i]);
    await query("insert into rr_lease_private.company_packet_attempts values($1,$2,$3,'accepted',$4,$5,$6,360000,now())",[a,owner,l,d,sha,'NEX-BACKLOG-'+i]);
  }
  await asService();const batch1=await claim();await finish(batch1,'checked');const batch2=await claim();await finish(batch2,'checked');
  await exec('reset role');assert.equal(await value('count(*)::int from rr_lease_private.company_invoice_bounce_jobs'),23);
  console.log('PASS — one-use wake tickets, two-minute cron, matched immutable-original evidence, provider backoff/recovery, fresh-generation rearm, paid/receipt/dispute guards, private grants, owner draft readiness and backlog fairness');
}catch(error){
  console.error(error.message,error.where||'',error.actual!==undefined?{actual:error.actual,expected:error.expected}:'');
  process.exitCode=1;
}finally{await db.close();}
