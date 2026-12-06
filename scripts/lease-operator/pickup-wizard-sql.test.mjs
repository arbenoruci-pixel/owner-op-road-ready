// Local PGlite only. Exercise the actual pickup, receipt and terminal functions
// with synthetic addresses and files. Nothing reaches a mail provider.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID,createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const migration=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
async function section(name,start,end){
  const sql=await migration(name),a=sql.indexOf(start),b=sql.indexOf(end,a);
  assert.ok(a>=0 && b>a);
  return sql.slice(a,b);
}
test('BOL packet is scoped, checked twice, single-use and compatible with broker clearance',async t=>{
  const db=new PGlite();
  t.after(()=>db.close());
  const [owner,driver,admin,op,load]=Array.from({length:5},()=>randomUUID());
  const to='broker@example.com',cc='driver@example.com';
  const query=async(sql,args=[])=>Object.values((await db.query(sql,args)).rows[0])[0];
  const as=user=>db.exec(`reset role;set role authenticated;set request.actor='${user}';`);
  const service=()=>db.exec('reset role;set role service_role');
  const setup=sql=>db.exec('reset role;'+sql);
  const denied={code:'42501'},invalid={code:'22023'};
  const terminal='20261205010000_driver_terminal_steps';
  await db.exec(`
    create role anon;create role authenticated;create role service_role;
    create schema auth;create schema rr_lease_private;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz default now(),
      deleted_at timestamptz,is_anonymous boolean,banned_until timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.actor',true),'')::uuid$$;
    create table public.rr_lease_operators(id uuid primary key,workspace_kind text,carrier_user_id uuid,driver_user_id uuid,
      company_archived_at timestamptz,arrival_driver_changed_at timestamptz);
    create table rr_lease_private.operator_invites(operator_id uuid,email text);
    create table public.rr_lease_loads(id uuid primary key,operator_id uuid,load_type text,status text,steps jsonb,
      pickup_address text,delivery_address text,pickup_number text,delivery_number text,pickup_at timestamptz,
      delivery_at timestamptz,pickup_timezone text,delivery_timezone text,broker_rules jsonb,final_pod_id uuid,
      load_number text,billing_channel text);
    create table public.rr_lease_mail_events(document_id uuid,rejected_at timestamptz);
    create table rr_lease_private.pod_addenda(load_id uuid,document_id uuid,file_name text);
    create table rr_lease_private.ratecon_test_loads(load_id uuid);
    create table rr_lease_private.driver_stop_arrivals(load_id uuid,stop_key text,kind text,arrived_at timestamptz,
      actor uuid,carrier_user_id uuid);
    create table rr_lease_private.arrival_pod_mail(load_id uuid,recipient text,document_ids uuid[],status text,changed_at timestamptz);
    create function rr_lease_private.pod_office_mail_carrier() returns uuid language sql as $$select '${owner}'::uuid$$;
    create function rr_lease_private.add_arrival_state(uuid,jsonb) returns jsonb language sql as $$
      select jsonb_agg(s||jsonb_build_object('arrivedAt',a.arrived_at)) from jsonb_array_elements($2) s
        left join rr_lease_private.driver_stop_arrivals a on a.load_id=$1 and a.stop_key=s->>'key'
    $$;
    ${await section('20261126073000_leased_operator_workspace','create table public.rr_lease_documents','-- Carrier credentials')}
    ${await section('20261126184000_rr_phase1_step2b_atomic_intake','create function rr_lease_private.step2b_magic','create function public.rr_lease_step2b_commit_upload')}
    ${await section('20261128192000_driver_route_stops','create table rr_lease_private.driver_stop_completions','create function public.rr_lease_driver_route')}
    insert into auth.users(id,email) values ('${owner}','owner@example.com'),('${driver}','${cc}'),('${admin}','other@example.com');
    insert into public.rr_lease_operators values ('${op}','leased','${owner}','${driver}',null,null);
    insert into rr_lease_private.operator_invites values ('${op}','${cc}');
    insert into public.rr_lease_loads(id,operator_id,load_type,status,steps,broker_rules,load_number) values
      ('${load}','${op}','FREIGHT','assigned','[{"kind":"pickup","id":"one","detail":"Send BOL. Wait for broker clearance."},{"kind":"pickup","id":"two"}]','{"brokerEmail":"${to}"}','SYN');
  `);
  for(const name of ['20261202192711_driver_pickup_bol','20261202192732_broker_pickup_bol_mail','20261206235800_pickup_attachments'])await db.exec(await migration(name));
  await db.exec(`
    ${await section(terminal,'create table rr_lease_private.terminal_stop_progress','create function rr_lease_private.start_terminal_stop')}
    ${await section(terminal,'create function rr_lease_private.terminal_stop_rules','-- Keep a driver')}
    ${await section(terminal,'create function public.rr_driver_terminal_step','create or replace function public.rr_lease_driver_stop_done')}
    ${await section('20261205002000_stop_document_review_mail','create function public.rr_driver_stop_mail_receipts','revoke all on function')}
  `);
  await db.exec(await migration('20261206235930_pickup_wizard'));
  await as(driver);
  const [first,second,drop]=(await query('select public.rr_lease_driver_route($1)',[load])).map(s=>s.key);
  await setup(`
    insert into rr_lease_private.driver_stop_arrivals values ('${load}','${first}','pickup',now()-interval '1 hour','${driver}','${owner}');
    insert into rr_lease_private.terminal_stop_progress(load_id,stop_key,checked_in_at) values ('${load}','${first}',now()-interval '30 minutes');
  `);
  const file=(kind,stop=first,body=kind)=>{
    const bytes=Buffer.from('%PDF-1.7 '+body);
    return query('select public.rr_pickup_attachment_file($1,$2,$3,$4,$5,$6,$7,$8)',
      [load,stop,randomUUID(),kind+'.pdf','application/pdf',bytes.toString('base64'),createHash('sha256').update(bytes).digest('hex'),kind]);
  };
  const state=(key=first)=>query('select public.rr_pickup_mail_status($1,$2)',[load,key]);
  const step=act=>query('select public.rr_driver_terminal_step($1,$2,$3)',[load,first,act]);
  const receipts=()=>query('select public.rr_driver_stop_mail_receipts($1)',[load]);
  const claim=(ids,actor=driver,broker=to,copy=cc)=>query('select public.rr_claim_pickup_mail($1,$2,$3,$4,$5,$6)',[actor,load,first,ids,broker,copy]);
  const mark=(packet,status)=>query('select public.rr_advance_pickup_mail($1,$2,$3)',[packet.jobId,packet.claim,status]);
  await as(driver);
  const bol=await file('bol'),seal=await file('seal'),cargo=await file('cargo'),later=await file('bol',second,'delivery 2');
  const ids=[bol.id,cargo.id,seal.id];
  assert.equal((await state()).status,'unavailable');
  await assert.rejects(state(drop),invalid);
  await assert.rejects(claim(ids),denied);
  await assert.rejects(db.query('select * from rr_lease_private.pickup_mail_packets'),denied);
  await step('handled');
  assert.equal((await state()).status,'ready');
  await as(admin);
  await assert.rejects(state(),denied);
  await as(owner);
  assert.equal((await state()).cc,cc);
  await service();
  await assert.rejects(claim(ids,admin),denied);
  await assert.rejects(claim(ids,driver,'another@example.com'),invalid);
  await assert.rejects(claim(ids,driver,to,'another@example.com'),invalid);
  await assert.rejects(claim([bol.id,bol.id]),invalid);
  await assert.rejects(claim([cargo.id,seal.id]),denied);
  await assert.rejects(claim([bol.id,later.id]),denied);
  await setup(`update rr_lease_private.operator_invites set email='someone@example.com'`);
  await service();
  assert.equal((await claim(ids)).status,'unavailable');
  await setup(`update rr_lease_private.operator_invites set email='${cc}';
    update public.rr_lease_documents set operator_visible=false where id='${seal.id}';`);
  await service();
  await assert.rejects(claim(ids,owner),denied);
  await setup(`update public.rr_lease_documents set operator_visible=true where id='${seal.id}';
    insert into rr_lease_private.driver_stop_arrivals values ('${load}','${drop}','delivery',now(),'${driver}','${owner}');`);
  await service();
  assert.equal((await claim(ids)).status,'unavailable');
  await setup(`delete from rr_lease_private.driver_stop_arrivals where stop_key='${drop}'`);
  await as(driver);
  const large=await file('bol',first,'b'.repeat(2899991));
  await service();
  const tooLarge=await claim([large.id,cargo.id]);
  assert.equal(tooLarge.status,'unavailable');
  assert.equal(tooLarge.files,undefined);
  const stale=await claim(ids);
  await setup("update rr_lease_private.pickup_mail_packets set changed_at=now()-interval '3 minutes'");
  await service();
  assert.equal(await mark(stale,'sending'),false);
  const job=await claim(ids,owner);
  assert.notEqual(stale.claim,job.claim);
  assert.equal(await mark(stale,'retry'),false);
  assert.equal(job.status,'preparing');
  assert.equal(job.awaitBrokerOk,true);
  assert.deepEqual(job.files.map(f=>f.kind),['bol','cargo','seal']);
  assert.equal(Buffer.from(job.files[0].bytes,'base64').toString(),'%PDF-1.7 bol');
  assert.equal((await claim([bol.id])).status,'sending');
  assert.equal(await mark(job,'accepted'),false);
  await setup(`update public.rr_lease_loads set broker_rules='{"brokerEmail":"changed@example.com"}'`);
  await service();
  await assert.rejects(mark(job,'sending'),invalid);
  assert.equal(await mark(job,'retry'),true);
  await setup(`update public.rr_lease_loads set broker_rules='{"brokerEmail":"${to}"}'`);
  await service();
  const next=await claim(ids);
  assert.equal(await mark(job,'sending'),false);
  assert.equal(await mark(next,'sending'),true);
  assert.equal(await mark(next,'sending'),false);
  await as(driver);
  assert.deepEqual(await receipts(),[]);
  await assert.rejects(step('broker_ok'),invalid);
  await setup("update rr_lease_private.pickup_mail_packets set changed_at=now()-interval '3 minutes'");
  await service();
  assert.equal((await claim(ids)).status,'review');
  assert.equal(await mark(next,'accepted'),true);
  assert.equal(await mark(next,'retry'),false);
  assert.equal((await claim([bol.id],owner)).status,'accepted');
  await as(driver);
  assert.deepEqual((await state()).documentIds,ids);
  assert.deepEqual((await receipts()).map(x=>x.documentId),[bol.id]);
  await assert.rejects(step('complete'),invalid);
  await step('broker_ok');
  assert.ok((await step('complete')).doneAt);
  await setup('');
  await assert.rejects(db.query('select public.rr_claim_broker_bol_mail($1,$2,$3,$4,$5)',[driver,load,first,bol.id,to]),invalid);
  await setup(`
    delete from rr_lease_private.pickup_mail_packets;
    insert into rr_lease_private.pickup_mail_packets(load_id,stop_key,actor,recipient,cc,status,source,external_reference,external_files)
      values ('${load}','${first}','${owner}','${to}','${cc}','accepted','outlook','synthetic',array['one.pdf','two.jpg']);
  `);
  await service();
  assert.equal((await claim(ids)).source,'outlook');
  await as(driver);
  assert.deepEqual(await receipts(),[]);
  assert.equal((await state()).count,2);
  await setup(`delete from rr_lease_private.pickup_mail_packets;
    update rr_lease_private.terminal_stop_progress set manually_sent_at=now(),manually_sent_recipient='${to}',manually_sent_document_id='${bol.id}';`);
  await service();
  assert.equal((await claim(ids)).source,'manual');
  await setup(`update rr_lease_private.terminal_stop_progress set manually_sent_at=null,manually_sent_recipient=null,manually_sent_document_id=null;
    insert into rr_lease_private.pickup_bol_mail(document_id,stop_key,recipient,actor,status)
      values ('${bol.id}','${first}','${to}','${driver}','accepted');`);
  await service();
  const old=await claim(ids);
  assert.equal(old.status,'accepted');
  assert.equal(old.source,'legacy');
  await setup(`insert into rr_lease_private.ratecon_test_loads values ('${load}');`);
  await service();
  await assert.rejects(claim(ids),denied);
});
