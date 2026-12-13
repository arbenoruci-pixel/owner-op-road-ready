import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {PDFDocument} from 'pdf-lib';
import {driverSettlementSnapshot} from '../../app/operator/driverSettlementSnapshot.js';
import {buildWeeklyStatement,WEEKLY_SETTLEMENT_TEMPLATE} from '../../app/operator/weeklyStatement.js';
const operator={id:'fixture-operator',driver_name:'Example Driver',company_name:'Example Trucking'};
const statement={settlement_id:'fixture-week',week_start:'2026-12-07',status:'issued',carrier_share_cents:78400,carrier_deduction_cents:304137};
const totals={isConfirmed:true,feeEligibleGrossCents:980000,totalCreditsCents:0,verifiedNetCents:597463,estimatedNetCents:597463};
const row=(id,type,amount,effect,extra={})=>({id,operator_id:operator.id,settlement_id:statement.settlement_id,status:'POSTED',entry_type:type,amount_cents:amount,driver_effect_cents:effect,...extra});
const loads=[280000,130000,570000].map((gross,i)=>row('load-entry-'+i,'FREIGHT',gross,gross*92/100,{load_id:'load-'+i,fee_bps:800}));
const fuel=[68786,20468,80956,94700,5927].map((cost,i)=>row('fuel-entry-'+i,'FUEL',-cost,-cost,{source_wallet_document_id:'receipt-'+i}));
const input={operator,statement,totals,status:'Issued',entries:[...loads,...fuel,row('insurance','INSURANCE',-33300,-33300),
  row('late-fuel','FUEL',-9999,-9999,{status:'DRAFT',source_wallet_document_id:'late'})],
  routes:[0,1,2].map(i=>({id:'load-'+i,load_number:'FIXTURE-'+i,actual_delivery_date:'2026-12-1'+i,broker_name:'Example broker'})),
  receipts:[0,1,2,3,4].map(i=>({id:'receipt-'+i,title:'Fuel stop '+i,issued_on:i===0?'2026-12-06':'2026-12-1'+i}))};
test('issued statement renders only the exact locked ledger and original fuel dates, with the standard layout',async()=>{
  const snap=driverSettlementSnapshot(input);
  assert.equal(snap.status,'Issued · Not paid');
  assert.equal(snap.netCents,597463);
  assert.equal(snap.lines.filter(r=>r.kind==='fuel').length,5);
  assert.equal(snap.lines.find(r=>r.kind==='fuel').date,'2026-12-06');
  assert.equal(snap.lines.filter(r=>r.kind==='fee').reduce((sum,r)=>sum+r.amountCents,0),-78400);
  assert.equal(snap.lines.reduce((sum,r)=>sum+r.amountCents,0),597463);
  const file=await buildWeeklyStatement(snap);
  const pdf=await PDFDocument.load(await file.arrayBuffer());
  assert.ok(pdf.getPageCount()>=1&&pdf.getPageCount()<=3);
  assert.equal(pdf.getSubject(),WEEKLY_SETTLEMENT_TEMPLATE);
  assert.deepEqual(pdf.getPage(0).getSize(),{width:612,height:792});
  assert.match(pdf.getTitle(),/Weekly settlement · Example Trucking/);
});
test('wrong amounts, missing proof, wrong operator and duplicate entries cannot produce a new statement',()=>{
  assert.throws(()=>driverSettlementSnapshot({...input,totals:{...totals,verifiedNetCents:597464}}));
  assert.throws(()=>driverSettlementSnapshot({...input,receipts:input.receipts.slice(1)}));
  assert.throws(()=>driverSettlementSnapshot({...input,entries:[...input.entries,loads[0]]}));
  assert.throws(()=>driverSettlementSnapshot({...input,entries:[{...loads[0],operator_id:'other'},...input.entries.slice(1)]}));
});
test('driver and office use the shared renderer, and long routes cannot break currency',()=>{
  const read=path=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
  assert.match(read('app/operator/DriverPay.jsx'),/statementSnapshot=\{statementSnapshot\} requireStatement/);
  assert.match(read('app/operator/WeekSummaryPdf.jsx'),/if\(requireStatement&&!statementSnapshot\)/);
  assert.match(read('app/operator/WeekSummaryPdf.jsx'),/buildWeeklyStatement\(statementSnapshot\)/);
  assert.match(read('app/operator/CompanyFreightWeek.jsx'),/buildWeeklyStatement/);
  assert.match(read('app/operator/payWallet.module.css'),/\.pendingLoadAmount strong,\.pendingLoadAmount small \{ white-space:nowrap/);
  assert.match(read('app/operator/WeeklyActivity.jsx'),/className=\{css.pendingLoadRoute\}/);
});

test('Paid and draft settlements use the locked weekly template; status is not a renderer selector',async()=>{
  const paid=driverSettlementSnapshot({...input,statement:{...statement,status:'paid'},status:'Paid',paidDate:'Dec 13, 2026'});
  assert.equal(paid.status,'Paid');assert.equal(paid.netCents,597463);
  const draft={...paid,status:'Draft',statementDate:'2026-12-14',warnings:['Review this draft.']};
  for(const snapshot of [paid,draft]){
    const file=await buildWeeklyStatement(snapshot);
    const doc=await PDFDocument.load(await file.arrayBuffer());
    assert.equal(doc.getSubject(),'narta-weekly-settlement-v1');
    assert.equal(file.type,'application/pdf');
    assert.deepEqual(doc.getPage(0).getSize(),{width:612,height:792});
  }
});
test('locked weekly settlement v1 template cannot change without updating the versioned regression contract',()=>{
  const source=readFileSync(new URL('../../app/operator/weeklyStatement.js',import.meta.url),'utf8').replace(/\r\n/g,'\n');
  let fingerprint=2166136261;
  for(let i=0;i<source.length;i++)fingerprint=Math.imul(fingerprint^source.charCodeAt(i),16777619)>>>0;
  assert.equal(fingerprint,3738554850,'Weekly settlement template changed. Obtain owner approval and review a new template version.');
});
