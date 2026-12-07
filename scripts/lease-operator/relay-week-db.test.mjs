// Disposable PostgreSQL only. The wallet, locks and Relay RPCs use migration SQL.
// This fixture never connects to Supabase or reads an actual statement.
import assert from 'node:assert/strict';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {PDFDocument} from 'pdf-lib';
import {relayPayPeriods,isSettlementDraft} from '../../app/operator/relayPayPeriod.js';

const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const db=new PGlite();
const exec=sql=>db.exec(sql);
const value=async(expr,params=[])=>Object.values((await db.query('select '+expr,params)).rows[0])[0];
const read=name=>readFile(new URL('../../supabase/migrations/'+name+'.sql',import.meta.url),'utf8');
const identity=(uid,role='authenticated')=>exec(`reset role; set role ${role}; set request.jwt.claim.sub='${uid}'`);
const [owner,operator,driver,other]=Array.from({length:4},()=>randomUUID());
const invoice=n=>'AZNG'+String(n).repeat(32);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const week=(n,start,gross=100000)=>[operator,invoice(n),start,gross,sha('workbook '+n)];
const first=week(1,'2026-01-11'), second=week(2,'2026-01-18'), third=week(3,'2026-01-25',100007);
const prior=invoice(9),recoverySlot='reconciliation.duplicate.'+prior.toLowerCase();
const quote=args=>value('public.rr_company_relay_quote($1,$2,$3,$4,$5)',args);
const save=(args,stamp,{confirmed=true,recoveryConfirmed=true,report,draft,recovery=null})=>
  value('public.rr_company_relay_save($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [...args,stamp,confirmed,recoveryConfirmed,report,draft,recovery]);

async function pdf(label){
  const file=await PDFDocument.create();
  file.addPage().drawText('Synthetic test document '+label);
  // Exercise the production 49,152-byte wallet chunk boundary.
  if(label.startsWith('report '))await file.attach(randomBytes(51000),'test.bin');
  return Buffer.from(await file.save({useObjectStreams:false})).toString('base64');
}
async function documents(n){
  return {report:await pdf('report '+n),draft:await pdf('draft '+n),recovery:await pdf('recovery '+n)};
}
async function seed(slot,title){
  const data=await pdf(slot), bytes=Buffer.from(data,'base64');
  const id=await value(`public.rr_lease_wallet_begin($1,$2,'other',$3,'example.pdf','application/pdf',
    $4,$5,$2,'Synthetic test fixture','2026-01-10')`,[operator,slot,title,bytes.length,sha(bytes)]);
  await value('public.rr_lease_wallet_put_chunk($1,0,$2)',[id,data]);
  return value('public.rr_lease_wallet_finish($1)',[id]);
}
async function wallet(){
  await exec('reset role');
  const rows=(await db.query('select * from public.rr_lease_wallet_documents where operator_id=$1 order by id',[operator])).rows;
  await identity(owner);
  return rows;
}
function checkAmounts(quote,fee,recovered,remaining,net){
  assert.equal(quote.status,'preview');
  assert.ok(quote.stamp);
  assert.equal(quote.feeCents,fee);
  assert.equal(quote.insuranceCents,30000);
  assert.equal(quote.eldCents,0);
  assert.equal(quote.recoveryCents,recovered);
  assert.equal(quote.recoveryRemainingCents,remaining);
  assert.equal(quote.netCents,net);
}
async function checkPair(saved,args,files,end,net){
  assert.equal(saved.status,'saved');
  const rows=await wallet();
  const period=relayPayPeriods(rows).find(p=>p.invoiceId===args[1].toLowerCase());
  assert.equal(period?.periodStart,args[2]);
  assert.equal(period.periodEnd,end);
  assert.equal(period.grossCents,args[3]);
  assert.equal(period.netCents,net);
  assert.ok(isSettlementDraft(period.draft));
  assert.equal(period.draft.id,saved.draftId);
  assert.equal(period.report.id,saved.reportId);
  assert.ok(period.report.chunk_count>1);
  await identity(driver);
  for(const kind of ['report','draft']){
    const doc=period[kind],parts=[];
    assert.ok(doc.is_ready&&doc.is_current&&doc.category==='other'&&doc.mime_type==='application/pdf');
    for(let i=0;i<doc.chunk_count;i++)
      parts.push(await value('public.rr_lease_wallet_download_chunk($1,$2)',[doc.id,i]));
    assert.equal(parts.join(''),files[kind]);
  }
  await identity(owner);
  return rows;
}

try{
  const walletSql=await read('20261126120000_lease_operator_wallet');
  const lock=await read('20261126195500_rr_phase1_step2c_mail_and_assignment');
  const workspace=await read('20261126073000_leased_operator_workspace');
  await exec(`
    create role authenticated; create role anon; create role service_role;
    create schema auth; create schema rr_lease_private;
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid
    $$;
    create table public.rr_lease_operators(id uuid primary key,carrier_user_id uuid,driver_user_id uuid,
      driver_name text,company_name text,workspace_kind text,company_archived_at timestamptz,share_bps integer,pay_weekday smallint);
    create table public.rr_lease_settlements(operator_id uuid,week_start date);
    ${workspace.slice(workspace.indexOf('create table rr_lease_private.weekly_cost_schedules('),workspace.indexOf('-- Overlapping contracts'))}
    ${lock.slice(lock.indexOf('create or replace function rr_lease_private.step2c_lock_carrier('),lock.indexOf('-- Source identity'))}
    ${walletSql.slice(0,walletSql.indexOf('alter table public.rr_lease_adjustments'))}
    insert into public.rr_lease_operators values
      ('${operator}','${owner}','${driver}','Example Driver','Example Trucking','leased',null,9200,4),
      (gen_random_uuid(),'${owner}',null,'Owner','Example Carrier','carrier',null,10000,4);
    insert into rr_lease_private.weekly_cost_schedules(operator_id,kind,first_week,weekly_cents,paid_by,description,authorization_reference)
      values ('${operator}','insurance','2025-12-29',30000,'carrier','Weekly insurance','Example contract');
  `);
  await exec(await read('20261207050000_relay_week'));
  await seed('relay.statement.'+prior.toLowerCase(),'Amazon Relay | Jan 4, 2026 – Jan 10, 2026 | $1,100.00 gross');
  await seed('settlement.2026-01-10.'+prior.toLowerCase(),'Draft | Jan 4, 2026 – Jan 10, 2026 | $1,100.00 gross · $712.00 net');
  const source=await seed(recoverySlot,'Pending deduction · Duplicate settlement payment · $712.00');
  await db.query(`insert into rr_lease_private.relay_recovery_authorizations
    (operator_id,source_id,invoice_id,period_end,opening_cents,authorized_on,authorized_by)
    values ($1,$2,$3,'2026-01-10',71200,'2026-01-12','Example Manager')`,[operator,source,prior]);
  const one=await documents(1),two=await documents(2),three=await documents(3);
  const initial=await wallet();
  const preview=await quote(first);
  checkAmounts(preview,8000,62000,9200,0);
  assert.equal(preview.payDate,'2026-01-22');
  assert.equal(preview.recoveryProof,source);
  assert.equal(preview.recoveryOpeningCents,71200);
  assert.deepEqual(preview.recoveryHistory,[]);
  checkAmounts(await quote(week(5,first[2],10000)),800,0,71200,-20800);
  await assert.rejects(quote(week(5,'2026-01-12')),{code:'22023'});
  await assert.rejects(exec('select * from rr_lease_private.relay_recovery_authorizations'),{code:'42501'});
  for(const id of [other,driver]){
    await identity(id);
    await assert.rejects(quote(first),{code:'42501'});
    await assert.rejects(save(first,preview.stamp,one),{code:'42501'});
  }
  await identity('','anon');
  await assert.rejects(quote(first),{code:'42501'});
  await assert.rejects(save(first,preview.stamp,one),{code:'42501'});
  await identity(owner);
  for(const patch of [{confirmed:false},{recoveryConfirmed:false}])
    assert.equal((await save(first,preview.stamp,{...one,...patch})).status,'review');
  // A failure in the final PDF must roll back the preceding statement and draft.
  await assert.rejects(save(first,preview.stamp,{...one,recovery:Buffer.from('invalid').toString('base64')}),/Invalid Relay PDF/);
  assert.deepEqual(await wallet(),initial);
  await exec(`reset role; insert into public.rr_lease_settlements values ('${operator}','2026-01-12')`);
  await identity(owner);
  assert.equal((await quote(first)).status,'review');
  assert.equal((await save(first,preview.stamp,one)).status,'review');
  await exec('reset role; delete from public.rr_lease_settlements');
  await exec('reset role; update rr_lease_private.weekly_cost_schedules set weekly_cents=30100');
  await identity(owner);
  assert.equal((await save(first,preview.stamp,one)).status,'review');
  await exec('reset role; update rr_lease_private.weekly_cost_schedules set weekly_cents=30000');
  assert.deepEqual(await wallet(),initial);
  const fresh=await quote(first);
  const saved=await save(first,fresh.stamp,one);
  const afterFirst=await checkPair(saved,first,one,'2026-01-17',0);
  const currentRecovery=rows=>rows.find(d=>d.slot_key===recoverySlot&&d.is_current);
  assert.equal(currentRecovery(afterFirst).replaces,source);
  assert.equal(currentRecovery(afterFirst).sha256,sha(Buffer.from(one.recovery,'base64')));
  assert.equal((await quote(first)).status,'existing');
  assert.equal((await save(first,fresh.stamp,one)).status,'existing');
  assert.equal((await quote([...first.slice(0,4),sha('changed workbook')])).status,'review');
  assert.equal((await quote(week(4,first[2]))).status,'review');
  assert.deepEqual(await wallet(),afterFirst);

  // $712 outstanding less $620 in the first week leaves $92 for the second.
  const next=await quote(second);
  checkAmounts(next,8000,9200,0,52800);
  assert.equal(next.recoveryOpeningCents,9200);
  assert.deepEqual(next.recoveryHistory,[{invoiceId:first[1],periodStart:first[2],periodEnd:'2026-01-17',recoveryCents:62000}]);
  const afterSecond=await checkPair(await save(second,next.stamp,two),second,two,'2026-01-24',52800);
  assert.equal(currentRecovery(afterSecond).replaces,currentRecovery(afterFirst).id);
  assert.equal(currentRecovery(afterSecond).sha256,sha(Buffer.from(two.recovery,'base64')));
  assert.equal((await save(first,fresh.stamp,one)).status,'existing');
  assert.deepEqual(await wallet(),afterSecond);

  // The cleared recovery stays closed and the 8% fee rounds once on $1,000.07.
  const last=await quote(third);
  checkAmounts(last,8001,0,0,62006);
  assert.equal(last.recoveryHistory.reduce((sum,h)=>sum+h.recoveryCents,0),71200);
  const ordinary={...three,recovery:null,recoveryConfirmed:false};
  const afterThird=await checkPair(await save(third,last.stamp,ordinary),third,ordinary,'2026-01-31',62006);
  assert.equal(currentRecovery(afterThird).id,currentRecovery(afterSecond).id);
  assert.equal(afterThird.length,initial.length+8);
  await exec('reset role');
  assert.equal(await value('count(*)::int from public.rr_lease_settlements'),0);
  console.log('Relay owner access, stale previews, weekly drafts, wallet bytes, replay and recovery rollover passed.');
}finally{await db.close();}
