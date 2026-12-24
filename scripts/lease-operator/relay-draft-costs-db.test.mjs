// Disposable PostgreSQL only. No credentials, network, real driver or payroll writes.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID,randomBytes} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {fixture,digest} from './relay-cost-fixture.mjs';
import {buildRelayPdf} from '../../lib/rr-lease/relay-pdf.js';
import {signRelayDraft} from '../../lib/rr-lease/relay-draft-attestation.js';

const {PGlite}=await import(process.env.PGLITE_MODULE || '@electric-sql/pglite');
const {pgcrypto}=await import(process.env.PGLITE_MODULE ? new URL('contrib/pgcrypto.js',pathToFileURL(process.env.PGLITE_MODULE)).href : '@electric-sql/pglite/contrib/pgcrypto');
const db=new PGlite({extensions:{pgcrypto}});
const signingKey={keyId:'fixture-key',secretHex:randomBytes(32).toString('hex')};
const keyValue=JSON.stringify(signingKey);
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const value=async(expression,args=[])=>Object.values((await db.query('select '+expression,args)).rows[0])[0];
const as=(id,role='authenticated')=>db.exec(`reset role;set role ${role};set app.uid='${id}'`);
function between(sql,start,end) {
  const a=sql.indexOf(start),b=sql.indexOf(end,a);assert.ok(a>=0&&b>a);return sql.slice(a,b);
}
const f=await fixture(),op=f.context.operatorId;
const [owner,admin,driver,other]=Array.from({length:4},()=>randomUUID());
let reportId,draftId;
const readContext=()=>value('public.rr_company_relay_draft_costs($1,$2)',[op,reportId]);
const args=(context,extras,request=randomUUID())=>[op,reportId,context.draftId,context.revision,context.stamp,request,JSON.stringify(extras)];
const preview=a=>value('public.rr_company_relay_save_draft_costs($1,$2,$3,$4,$5,$6,$7)',a);
async function proofFor(a,actor,bytes,now) {
  await db.exec('reset role');
  const items=await value('rr_lease_private.relay_cost_items($1)',[a[6]]);
  const requestHash=await value('rr_lease_private.relay_cost_request_hash($1,$2,$3,$4,$5,$6,$7)',[...a.slice(0,6),JSON.stringify(items)]);
  return signRelayDraft({actorId:actor,requestHash,pdf:Buffer.from(bytes,'base64'),keyValue,now});
}
const signedCommit=async(a,actor,bytes,proof)=>{
  await as(actor || '');
  return value('public.rr_company_relay_commit_draft_costs($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [...a,bytes,proof.keyId,proof.expiresAt,proof.signature]);
};
const commit=async(a,actor=admin,bytes=Buffer.from(f.draftBytes).toString('base64'))=>{
  const proof=await proofFor(a,actor || owner,bytes);
  return signedCommit(a,actor,bytes,proof);
};
async function generated(context,extras) {
  return Buffer.from(await buildRelayPdf({...f.source,...f.quote,extras,
    netCents:f.quote.netCents+extras.reduce((s,x)=>s+(x.kind==='credit'?1:-1)*x.amountCents,0),
    draftCostRevision:context.revision+1})).toString('base64');
}
async function seed(slot,title,bytes,fileName='Example.pdf') {
  const id=await value(`public.rr_lease_wallet_begin($1,$2,'other',$3,$4,'application/pdf',$5,$6,$2,'Synthetic fixture','2026-01-11')`,
    [op,slot,title,fileName,bytes.length,digest(bytes)]);
  for(let i=0;i<Math.ceil(bytes.length/49152);i++)
    await value('public.rr_lease_wallet_put_chunk($1,$2,$3)',[id,i,Buffer.from(bytes.slice(i*49152,(i+1)*49152)).toString('base64')]);
  return value('public.rr_lease_wallet_finish($1)',[id]);
}
async function state() {
  await db.exec('reset role');
  return {
    documents:(await db.query('select id,slot_key,sha256,is_current,is_ready,replaces,revision from public.rr_lease_wallet_documents order by id')).rows,
    week:await value('to_jsonb(w) from rr_lease_private.relay_weeks w'),
    revisions:(await db.query('select * from rr_lease_private.relay_draft_cost_revisions order by revision')).rows,
  };
}
try {
  const wallet=await read('20261126120000_lease_operator_wallet'),membership=await read('20261206021000_company_admin_membership');
  const activation=await read('20261209184309_company_manual_activation');
  await db.exec(`
    create role authenticated;create role anon;create role service_role;
    create schema auth;create schema rr_lease_private;create schema extensions;
    create extension pgcrypto with schema extensions;
    create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('app.uid',true),'')::uuid$$;
    create table auth.users(id uuid primary key,email_confirmed_at timestamptz default now(),is_anonymous boolean default false,
      deleted_at timestamptz,banned_until timestamptz);
    create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,driver_user_id uuid,driver_name text,
      company_name text,workspace_kind text,company_archived_at timestamptz,share_bps integer,pay_weekday smallint);
    create table public.rr_lease_settlements(operator_id uuid,week_start date,status text,payment_reference text);
    create table rr_lease_private.weekly_cost_schedules(operator_id uuid,kind text,weekly_cents bigint,paid_by text,first_week date,last_week date);
    ${between(membership,'create table rr_lease_private.company_admin_memberships','create function public.rr_company_my_offices')}
    ${between(membership,'create function rr_lease_private.lock_company_team','create function public.rr_company_invite_admin')}
    create table rr_lease_private.company_admin_activations(owner_id uuid,user_id uuid,state text);
    ${between(activation,'create function rr_lease_private.activation_scope_allows','-- Preserve the deployed driver-claim policy')}
    ${wallet.slice(0,wallet.indexOf('alter table public.rr_lease_adjustments'))}
    insert into auth.users(id) values ('${owner}'),('${admin}'),('${driver}'),('${other}');
    insert into public.rr_lease_operators values
      ('${op}','${owner}','${driver}','Example Driver','Example Trucking','leased',null,9200,4),
      (gen_random_uuid(),'${owner}',null,'Owner','Fixture Carrier','carrier',null,10000,4),
      (gen_random_uuid(),'${other}',null,'Other','Other Carrier','carrier',null,10000,4);
    insert into rr_lease_private.company_admin_memberships(owner_id,member_id,email,status,created_by,accepted_at)
      values ('${owner}','${admin}','office@example.test','active','${owner}',now());
  `);
  await db.exec(await read('20261207050000_relay_week'));
  await db.exec(await read('20261209220000_relay_draft_costs'));
  await db.query("insert into rr_lease_private.relay_draft_signing_keys(key_id,secret) values($1,decode($2,'hex'))",[signingKey.keyId,signingKey.secretHex]);
  reportId=await seed('relay.statement.'+f.quote.invoiceId.toLowerCase(),'Jan 4, 2026 – Jan 10, 2026 · $1,000.00 gross',f.reportBytes);
  draftId=await seed('settlement.2026-01-10.'+f.quote.invoiceId.toLowerCase(),'Draft | Jan 4, 2026 – Jan 10, 2026 · $410.00 net',
    f.draftBytes,'Amazon-Settlement-Draft-2026-01-10.pdf');
  await db.query(`insert into rr_lease_private.relay_weeks(operator_id,invoice_id,period_start,workbook_sha,report_id,draft_id,quote,confirmed_by)
    values($1,$2,$3,$4,$5,$6,$7,$8)`,[op,f.quote.invoiceId,f.quote.periodStart,f.quote.workbookSha,reportId,draftId,JSON.stringify(f.quote),owner]);
  await db.exec(await read('20261224075000_relay_monthly_motive'));
  const before=await state();
  await as(admin);
  const initial=await readContext();assert.equal(initial.editable,true);assert.equal(initial.netCents,41000);assert.equal(initial.revision,0);
  const extras=[{id:randomUUID(),kind:'eld',amountCents:5000,description:'Setup',reference:'ELD-ONE'},
    {id:randomUUID(),kind:'credit',amountCents:1200,description:'Reimbursement',reference:''}];
  const request=args(initial,extras);
  const proposed=await preview(request);assert.equal(proposed.status,'preview');assert.equal(proposed.netCents,37200);
  assert.deepEqual(await state(),before,'preflight is read-only');

  // A browser cannot replace a PDF without a scoped server attestation.
  for(const role of ['authenticated','anon']) {
    await as(admin,role);
    await assert.rejects(value('public.rr_company_relay_commit_draft_costs($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
      [...request,Buffer.from(f.draftBytes).toString('base64'),null,null,null]),{code:'42501'});
  }
  for(const user of [driver,other,'']) {
    await as(user);await assert.rejects(readContext(),{code:'42501'});await assert.rejects(preview(request),{code:'42501'});
    await assert.rejects(commit(request,user || null),{code:'42501'});
  }
  for(const scope of [{owner,state:'claimed'},{owner:other,state:'complete'}]) {
    await db.exec('reset role');await db.query('insert into rr_lease_private.company_admin_activations values($1,$2,$3)',[scope.owner,admin,scope.state]);
    await as(admin);await assert.rejects(readContext(),{code:'42501'});await assert.rejects(preview(request),{code:'42501'});
    await assert.rejects(commit(request),{code:'42501'});
    await db.exec('reset role;delete from rr_lease_private.company_admin_activations');
  }
  await db.exec(`reset role;update rr_lease_private.company_admin_memberships set status='revoked',revoked_at=now(),revoked_by='${owner}'`);
  await assert.rejects(commit(request),{code:'42501'});
  await db.exec(`reset role;update rr_lease_private.company_admin_memberships set status='active',revoked_at=null,revoked_by=null`);
  await assert.rejects(commit(request,admin,Buffer.from('invalid').toString('base64')),{code:'22023'});
  assert.deepEqual(await state(),before,'invalid or unauthorized saves cannot change wallet or draft');

  const pdf=await generated(initial,extras);
  const validProof=await proofFor(request,admin,pdf);
  for(const badProof of [{...validProof,signature:null},{...validProof,signature:'0'.repeat(64)},
    {...validProof,keyId:'missing-key'},await proofFor(request,owner,pdf),
    await proofFor(request,admin,pdf,Date.now()-300000),await proofFor(request,admin,pdf,Date.now()+300000)])
    await assert.rejects(signedCommit(request,admin,pdf,badProof),{code:'42501'});
  for(const [index,change] of [[0,randomUUID()],[1,randomUUID()],[2,randomUUID()],[3,1],[4,digest('other stamp')],
    [5,randomUUID()],[6,JSON.stringify([{...extras[0],amountCents:5001}])]]) {
    const tampered=[...request];tampered[index]=change;
    await assert.rejects(signedCommit(tampered,admin,pdf,validProof),{code:'42501'});
  }
  await assert.rejects(signedCommit(request,admin,Buffer.from(f.draftBytes).toString('base64'),validProof),{code:'42501'});
  assert.deepEqual(await state(),before,'invalid attestations perform no writes');
  const saved=await commit(request,admin,pdf);assert.equal(saved.status,'saved');assert.equal(saved.revision,1);assert.equal(saved.netCents,37200);
  const after=await state();
  assert.deepEqual(after.week.quote,before.week.quote,'gross, base costs, recovery and original quote are unchanged');
  assert.equal(after.week.report_id,before.week.report_id);assert.equal(after.week.recovery_id,before.week.recovery_id);
  assert.equal(after.revisions[0].actor,admin);assert.equal(after.documents.length,before.documents.length+1);
  assert.equal(after.documents.find(d=>d.id===reportId).sha256,before.documents.find(d=>d.id===reportId).sha256);
  const previous=after.documents.find(d=>d.id===draftId),current=after.documents.find(d=>d.id===saved.draftId);
  assert.equal(previous.is_ready,true);assert.equal(previous.is_current,false);assert.equal(previous.sha256,digest(f.draftBytes));
  assert.equal(current.replaces,draftId);assert.equal(current.sha256,digest(Buffer.from(pdf,'base64')));
  assert.equal((await commit(request,admin,pdf)).status,'existing');assert.deepEqual(await state(),after,'retry has one immutable replacement');
  const changed=[...request];changed[6]=JSON.stringify([{...extras[0],amountCents:5001}]);
  await assert.rejects(commit(changed,admin,pdf),{code:'23505'});
  await assert.rejects(commit(args(initial,extras),admin,pdf),{code:'40001'});
  await as(owner);assert.equal((await readContext()).draftId,saved.draftId);

  // Removal restores the original net through a fresh revision, preserving both original PDFs.
  const remove=args(saved,[]),restored=await commit(remove,owner,await generated(saved,[]));
  assert.equal(restored.netCents,41000);assert.equal(restored.revision,2);assert.notEqual(restored.draftId,draftId);
  assert.equal((await state()).revisions.length,2);
  for(const status of ['draft','issued','paid']) {
    await db.exec('reset role');await db.query('insert into public.rr_lease_settlements values($1,$2,$3,$4)',[op,'2026-01-05',status,'PAYMENT-EXAMPLE']);
    await as(admin);assert.equal((await readContext()).editable,false);
    await assert.rejects(commit(args(restored,extras),admin,pdf),{code:'55000'});
    await db.exec('reset role;delete from public.rr_lease_settlements');
  }
  // Exercise an enrolled operator without placing company configuration in Git.
  await db.query("insert into rr_lease_private.relay_monthly_motive values($1,'2026-01-01',6000,'Synthetic instruction')",[op]);
  assert.equal(await value("rr_lease_private.relay_motive_due($1,date '2025-12-31')",[op]),null);
  assert.equal(await value("rr_lease_private.relay_motive_due($1,date '2026-02-05')",[other]),null);
  await as(owner);
  const monthlyQuote=(start,invoice)=>value("public.rr_company_relay_quote($1,$2,$3,100000,$4)",
    [op,invoice,start,digest(Buffer.from(invoice))]);
  const jan=await monthlyQuote('2026-01-11','TEST-JAN');
  assert.equal(jan.eldCents,0,'Existing January base ELD must not stack');
  const firstCheck=await monthlyQuote('2026-01-25','TEST-FEB');
  assert.equal(firstCheck.payDate,'2026-02-05');
  assert.equal(firstCheck.motiveMonth,'2026-02');
  assert.equal(firstCheck.eldCents,6000);
  assert.equal(firstCheck.netCents,86000);
  assert.deepEqual(await monthlyQuote('2026-01-25','TEST-FEB'),firstCheck);
  assert.equal((await monthlyQuote('2026-02-08','TEST-LATE')).eldCents,6000,'Previews cannot consume the month');
  for(const [kind,description] of [['eld','Device'],['other','ELD'],['other','Motive subscription']]){
    await assert.rejects(preview(args(restored,[{id:randomUUID(),amountCents:6000,kind,description}])),{code:'23505'});
  }
  assert.equal((await preview(args(restored,[{id:randomUUID(),kind:'other',description:'Toll',amountCents:6000}]))).netCents,35000);
  await db.exec('reset role');
  const insertQuote=(name,start,q)=>db.query(`insert into rr_lease_private.relay_weeks
    (operator_id,invoice_id,period_start,workbook_sha,report_id,draft_id,quote,confirmed_by)
    values($1,$2,$3,$4,$5,$6,$7,$8)`,[op,name,start,digest(Buffer.from(name)),reportId,restored.draftId,JSON.stringify(q),owner]);
  // Reuse synthetic FK targets only in this rolled-back index and quote test.
  await db.exec('begin');
  await insertQuote('TEST-FEB','2026-01-25',firstCheck);
  await as(owner);
  assert.equal((await monthlyQuote('2026-02-01','TEST-FEB2')).eldCents,0);
  assert.equal((await monthlyQuote('2026-03-08','TEST-MAR')).eldCents,6000);
  await db.exec('reset role');
  await assert.rejects(insertQuote('TEST-CONFLICT','2026-02-08',firstCheck),{code:'23505'});
  await db.exec('rollback');
  await db.exec('reset role');
  // Older source reports with no verified quote are deliberately not reconstructed from a filename.
  const legacy=await seed('relay.statement.legacy','Jan 1, 2025 – Jan 7, 2025',f.reportBytes);
  await as(admin);assert.equal((await value('public.rr_company_relay_draft_costs($1,$2)',[op,legacy])).editable,false);
  await db.exec('reset role');
  for(const role of ['authenticated','anon','service_role']) {
    assert.equal(await value("has_table_privilege($1,'rr_lease_private.relay_draft_cost_revisions','select,insert,update,delete')",[role]),false);
    assert.equal(await value("has_table_privilege($1,'rr_lease_private.relay_draft_signing_keys','select,insert,update,delete')",[role]),false);
    assert.equal(await value("has_function_privilege($1,'public.rr_company_relay_commit_draft_costs(uuid,uuid,uuid,integer,text,uuid,jsonb,text,text,bigint,text)','execute')",[role]),role==='authenticated');
    assert.equal(await value("has_function_privilege($1,'rr_lease_private.save_relay_draft_costs(uuid,uuid,uuid,uuid,integer,text,uuid,jsonb,text)','execute')",[role]),false);
  }
  assert.equal(await value('count(*)::int from public.rr_lease_settlements'),0);
  console.log('Relay draft-cost membership, activation scope, real pgcrypto attestation/tampering/expiry, stale/replay, immutable PDF revisions, removal and locked history passed.');
} catch(error) {
  console.error({message:error.message,code:error.code,where:error.where,detail:error.detail,stack:error.stack});process.exitCode=1;
} finally { await db.close(); }
