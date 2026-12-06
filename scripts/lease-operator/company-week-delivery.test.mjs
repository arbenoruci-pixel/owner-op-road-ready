// Disposable Postgres only. The wallet functions and constraints are the real
// migrations. The separate freight-week suite covers source reconciliation.
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {settlementFileDetails} from '../../app/operator/relayPayPeriod.js';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const owner='adfe5868-3256-4fc4-80a3-27acb7c77404',email='driver@example.test',week='2026-11-30';
const [operator,driver,other]=[randomUUID(),randomUUID(),randomUUID()];
const run=sql=>db.exec(sql);
const get=async(sql,params=[])=>Object.values((await db.query(sql,params)).rows[0])[0];
const identity=id=>run("reset role;set role authenticated;set request.jwt.claim.sub='"+id+"'");
const service=()=>run("reset role;set role service_role;set request.jwt.claim.sub=''");
const admin=sql=>run('reset role;'+sql).then(service);
const preview=()=>get('select public.rr_company_week_delivery($1,$2)',[operator,week]);
const pdf=label=>Buffer.from('%PDF-1.7\n'+label+'\n'+'a'.repeat(100000)+'\n%%EOF\n').toString('base64');
const payload=[owner,operator,week,1,'a'.repeat(64),driver,email,pdf('version1'),670328];
const seal=args=>get('select public.rr_company_week_seal($1,$2,$3,$4,$5,$6,$7,$8,$9)',args);
const publish=(ticket,args)=>get('select public.rr_company_week_claim($1,$2,$3,$4,$5,$6,$7,$8,$9)',[ticket,...args.slice(1)]);
const claim=async(patch={})=>{
  const args=Object.assign([...payload],patch);
  const ticket=await seal(args);
  await identity(owner);
  try{return await publish(ticket,args);}finally{await service();}
};
const finish=(id,status)=>get('select public.rr_company_week_finish($1,$2)',[id,status]);
try{
  const wallet=await read('20261126120000_lease_operator_wallet');
  const lock=await read('20261126195000_rr_phase1_step2c_report_archive');
  await run(`
    create role authenticated; create role anon; create role service_role;
    create schema auth;create schema rr_lease_private;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean,banned_until timestamptz);
    create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,driver_user_id uuid,workspace_kind text,company_archived_at timestamptz);
    create table rr_lease_private.operator_invites(operator_id uuid primary key,email text);
    create table public.rr_lease_settlements(operator_id uuid,week_start date);
    create table public.rr_lease_settlement_snapshots(operator_id uuid,settlement_id uuid);
    create table rr_lease_private.freight_week_drafts(operator_id uuid,week_start date, revision int,source_hash text,saved_hash text,
      primary key(operator_id,week_start,revision));
    create function public.rr_company_freight_week(p_operator_id uuid,p_week date) returns jsonb language sql stable as $$
      select to_jsonb(d)||'{"driver_name":"Driver","eligible":true,"status":"draft"}'::jsonb from rr_lease_private.freight_week_drafts d
        where d.operator_id=p_operator_id and d.week_start=p_week and auth.uid()='${owner}' order by revision desc limit 1
    $$;
    ${lock.slice(lock.indexOf('create function rr_lease_private.step2c_lock_carrier('),lock.indexOf('create function rr_lease_private.step2c_archive('))}
    ${wallet.slice(0,wallet.indexOf('alter table public.rr_lease_adjustments'))}
    insert into auth.users values ('${driver}','${email}',now(),null,false,null);
    insert into public.rr_lease_operators values ('${operator}','${owner}','${driver}','leased',null),(gen_random_uuid(),'${owner}',null,'carrier',null);
    insert into rr_lease_private.operator_invites values ('${operator}','${email}');
    insert into rr_lease_private.freight_week_drafts values ('${operator}','${week}',1,repeat('a',64),repeat('a',64));
  `);
  await run(await read('20261206235500_company_week_delivery'));
  for(const id of [other,driver]){
    await identity(id);
    await assert.rejects(preview(),/Owner required/);
  }
  await identity(owner);
  const ready=await preview();
  assert.equal(ready.status,'ready');assert.equal(ready.email,email);assert.equal(ready.driver_id,driver);
  await assert.rejects(seal(payload),/permission denied/);
  assert.equal((await publish(randomUUID(),payload)).status,'denied');
  await service();
  const sealed=await seal(payload);
  await identity(owner);
  assert.equal((await publish(sealed,Object.assign([...payload],{8:999}))).status,'denied');
  assert.equal((await publish(sealed,Object.assign([...payload],{7:pdf('tampered')}))).status,'denied');
  await assert.rejects(finish(randomUUID(),'accepted'),/permission denied/);
  await service();
  for(const patch of [{0:other},{1:other},{5:other},{6:'fake@example.test'},{7:'garbage!'}, {7:'YQ=='},{7:null},{8:null}])
    assert.equal((await claim(patch)).status,'denied');
  for(const patch of [{3:2},{4:'b'.repeat(64)}])assert.equal((await claim(patch)).status,'stale');
  await admin('update auth.users set banned_until=now()+interval \'1 hour\'');
  assert.equal((await claim()).status,'denied');
  await admin("update auth.users set banned_until=null;update rr_lease_private.operator_invites set email='changed@example.test'");
  assert.equal((await claim()).status,'denied');
  await admin("update rr_lease_private.operator_invites set email='"+email+"';update rr_lease_private.freight_week_drafts set source_hash=repeat('b',64)");
  assert.equal((await claim({4:'b'.repeat(64)})).status,'stale');
  await admin("update rr_lease_private.freight_week_drafts set source_hash=saved_hash");
  const ticket=await seal(payload);
  await identity(owner);
  const first=await publish(ticket,payload);
  assert.equal((await publish(ticket,payload)).status,'denied');
  await service();
  assert.equal(first.status,'claimed');assert.equal(first.pdf,payload[7]);
  await run('reset role');
  assert.equal(await get('select auth.uid()'),null,'No identity leaks');
  const doc=await get('select to_jsonb(w) from public.rr_lease_wallet_documents w');
  assert.equal(doc.slot_key,'settlement.2026-11-30.freight-office');
  assert.equal(doc.title,'Draft | Nov 30, 2026 – Dec 6, 2026 | $6,703.28 net');
  assert.deepEqual(settlementFileDetails(doc.title),{period:'2026-11-30/2026-12-06',netCents:670328,grossCents:undefined});
  assert.ok(doc.is_ready&&doc.is_current&&doc.category==='other'&&doc.chunk_count===3);
  await identity(driver);
  const parts=[];
  for(let i=0;i<doc.chunk_count;i++)parts.push(await get('select public.rr_lease_wallet_download_chunk($1,$2)',[doc.id,i]));
  assert.equal(parts.join(''),first.pdf);
  await identity(other);
  await assert.rejects(get('select public.rr_lease_wallet_download_chunk($1,0)',[doc.id]),/unavailable/);
  await service();
  assert.equal((await claim()).status,'sending');
  assert.equal(await finish(first.claim_id,'retry'),true);
  const retry=await claim({7:pdf('different')});
  assert.equal(retry.pdf,first.pdf);assert.equal(retry.document_id,doc.id);assert.notEqual(retry.claim_id,first.claim_id);
  assert.equal(await finish(first.claim_id,'accepted'),false);
  assert.equal(await finish(retry.claim_id,'accepted'),true);
  assert.equal((await claim()).status,'accepted');
  await admin(`insert into rr_lease_private.freight_week_drafts values ('${operator}','${week}',2,repeat('c',64),repeat('c',64))`);
  await identity(owner);
  const changed=await preview();
  assert.equal(changed.sent_revision,1);assert.equal(changed.last_status,'accepted');assert.equal(changed.status,'ready');
  await service();assert.equal((await claim()).status,'stale');
  const revision={3:2,4:'c'.repeat(64),7:pdf('version2'),8:-123};
  const second=await claim(revision);
  assert.equal(second.status,'claimed');
  await admin("update rr_lease_private.freight_week_deliveries set updated_at=now()-interval '6 minutes' where status='sending'");
  assert.equal((await claim(revision)).status,'review');
  assert.equal(await finish(second.claim_id,'review'),true);assert.equal((await claim(revision)).status,'review');
  await run('reset role');
  assert.equal(await get('select count(*)::int from public.rr_lease_wallet_documents'),2);
  assert.equal(await get('select count(*)::int from public.rr_lease_wallet_documents where is_current'),1);
  assert.equal(await get('select replaces from public.rr_lease_wallet_documents where is_current'),doc.id);
  assert.equal(await get('select title from public.rr_lease_wallet_documents where is_current'),'Draft | Nov 30, 2026 – Dec 6, 2026 | -$1.23 net');
  console.log('Passed identity, saved revision, delivery, wallet bytes, retry, duplicate, review and supersession tests.');
}finally{await db.close();}
