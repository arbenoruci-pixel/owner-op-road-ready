import test from 'node:test';
import assert from 'node:assert/strict';
import {draftCostAttempt,extraAmount,extraRows,extraTotals,mergeDraftExtras,requestDraftCosts,reviewedExtras,verifyDraftCosts} from '../../app/operator/relayDraftCosts.js';
import {relayDraftBreakdown} from '../../app/operator/relayDraftBreakdown.js';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {buildRelayPdf} from '../../lib/rr-lease/relay-pdf.js';
import {fixture} from './relay-cost-fixture.mjs';

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const item=(n,kind='eld',amountCents=12500)=>({id:id(n),kind,description:'Fixture item '+n,amountCents,reference:''});
const base={grossCents:300000,feeCents:24000,insuranceCents:30000,eldCents:5000,recoveryCents:0,netCents:241000};
const model=(extras=[])=>({editable:true,operatorId:id(1),reportId:id(2),draftId:id(3),revision:0,stamp:'a'.repeat(64),base,extras,
  netCents:extraTotals(base,extras).net});

test('additional costs use exact positive cents and explicit credit sign',()=>{
  assert.equal(extraAmount('0.01'),1);assert.equal(extraAmount('125.5'),12550);assert.equal(extraAmount('1.01'),101);
  for(const invalid of ['0','-5','1e2','NaN','5.001','1,500','1000000.01'])assert.equal(extraAmount(invalid),null);
  const extras=reviewedExtras(extraRows([item(4),item(5,'credit',5000)]));
  assert.deepEqual(extraTotals(base,extras),{deductions:12500,credits:5000,net:233500});
  assert.equal(extraTotals({...base,netCents:100},[item(4)]).net,-12400);
  assert.equal(reviewedExtras(extraRows([{...item(4),reference:'  Receipt  123 '}]))[0].reference,'Receipt 123');
  assert.throws(()=>reviewedExtras(extraRows([{...item(4),reference:' same ref '},{...item(5),reference:'Same  REF'}])),/already/);
});

test('editable state must match actor scope, verified base totals and revised net',()=>{
  const value=model([item(4)]);
  assert.equal(verifyDraftCosts(value,id(1),id(2)).netCents,228500);
  for(const patch of [{operatorId:id(8)},{reportId:id(9)},{netCents:value.netCents-1},{base:{...base,netCents:0}}])
    assert.throws(()=>verifyDraftCosts({...value,...patch},id(1),id(2)));
  assert.equal(verifyDraftCosts({editable:false,reason:'Issued statement'},id(1),id(2)).editable,false);
});

test('network retry retains the complete prior request identity; reviewed changes get a new identity',()=>{
  let generated=0;
  const makeId=()=>id(50+(++generated));
  const source=model(),extras=[item(4)];
  const initial=draftCostAttempt(source,extras,null,makeId);
  assert.equal(draftCostAttempt(source,structuredClone(extras),initial,makeId),initial);
  assert.equal(generated,1);
  const changed=draftCostAttempt(source,[item(4,'eld',12600)],initial,makeId);
  assert.notEqual(changed.body.requestId,initial.body.requestId);
  assert.equal(changed.body.draftId,source.draftId);
  assert.equal(changed.body.stamp,source.stamp);
});

test('stale review keeps concurrent additions and independent edits, without replaying unchanged old rows',()=>{
  const prior=[item(4),item(5,'other')];
  const entered=[{...item(4),amountCents:10000},item(5,'other'),item(6,'drug_test',6000)];
  const current=[item(4),{...item(5,'other'),description:'Saved change'},item(7,'credit',7000)];
  const merged=mergeDraftExtras(prior,entered,current);
  assert.deepEqual(merged.map(row=>row.id),[id(4),id(5),id(7),id(6)]);
  assert.equal(merged.find(row=>row.id===id(4)).amountCents,10000);
  assert.equal(merged.find(row=>row.id===id(5)).description,'Saved change');
  assert.equal(merged.find(row=>row.id===id(7)).amountCents,7000);
  assert.deepEqual(mergeDraftExtras(prior,[item(5,'other')],prior),[item(5,'other')]);
  assert.throws(()=>mergeDraftExtras(prior,entered,[{...item(4),amountCents:9000},item(5,'other')]),/Another editor/);
  assert.throws(()=>mergeDraftExtras(prior,[item(5,'other')],[{...item(4),amountCents:9000},item(5,'other')]),/Another editor/);
});

test('a stale merge blocks reused references instead of silently losing either charge',()=>{
  const mine={...item(4),reference:'ELD-receipt'},saved={...item(5),reference:'eld-RECEIPT'};
  assert.throws(()=>mergeDraftExtras([], [mine], [saved]),/already/);
});

test('read and save transport use scoped authenticated API requests and preserve a stale response code',async()=>{
  const original=globalThis.fetch,calls=[];
  const client={auth:{getSession:async()=>({data:{session:{access_token:'synthetic'}}})}};
  globalThis.fetch=async(url,options)=>{calls.push({url,options});return {ok:true,json:async()=>model()};};
  try{
    await requestDraftCosts(client,id(1),id(2));
    assert.equal(calls[0].options.method,'GET');assert.equal(calls[0].options.cache,'no-store');
    assert.equal(calls[0].options.headers.Authorization,'Bearer synthetic');
    assert.ok(calls[0].url.includes('operatorId='+id(1)) && calls[0].url.includes('reportId='+id(2)));
    globalThis.fetch=async()=>({ok:false,status:409,json:async()=>({code:'stale',error:'Draft changed'})});
    await assert.rejects(requestDraftCosts(client,id(1),id(2),draftCostAttempt(model(),[],null,()=>id(6)).body),error=>error.code==='stale'&&error.status===409);
  }finally{globalThis.fetch=original;}
});

test('read-only saved PDF breakdown verifies explicit one-time rows and signed net',()=>{
  const text=['Amazon Relay settlement','Amazon Relay invoice fixture-1','Gross invoice','$3,000.00','Narta fee (8%)','-$240.00',
    'Weekly insurance','-$300.00','ELD','-$50.00','Additional items',
    'ELD setup: Fixture device','-$125.00','Drug test: Fixture screening','-$60.00','Credit: Fixture repayment','$25.00',
    'Total additional items','-$160.00','Net payable to Fixture driver','$2,250.00'];
  const read=values=>relayDraftBreakdown(values.map(str=>({str})),{invoiceId:'fixture-1',grossCents:300000,netCents:225000});
  const actual=read(text);
  assert.equal(actual.net,225000);assert.equal(actual.extraTotal,-16000);assert.equal(actual.extras.length,3);
  assert.equal(actual.extras[2].cents,2500);
  const wrongTotal=[...text];wrongTotal[wrongTotal.indexOf('Total additional items')+1]='-$161.00';assert.equal(read(wrongTotal),null);
  const wrongSign=[...text];wrongSign[wrongSign.indexOf('Credit: Fixture repayment')+1]='-$25.00';assert.equal(read(wrongSign),null);
  assert.equal(read(text.filter(value=>value!=='Total additional items')),null);
  assert.equal(read([...text,'Additional items']),null);
  assert.equal(read([...text,'Total additional items']),null);
});

test('generated settlement PDF reads one-time rows across the invoice and recovery sections',async()=>{
  const f=await fixture();
  for(const recoveryCents of [0,20000]){
    const extras=[{...item(4,'eld',12550),description:'Device setup',reference:'REF-ELD'},item(5,'credit',2500)];
    const baseline=f.quote.netCents+f.quote.recoveryCents-recoveryCents;
    const netCents=baseline-12550+2500;
    const task=getDocument({data:await buildRelayPdf({...f.source,...f.quote,recoveryCents,extras,netCents}),isEvalSupported:false,useSystemFonts:true});
    try{
      const pdf=await task.promise,items=[];
      for(let page=1;page<=pdf.numPages;page++)items.push(...(await(await pdf.getPage(page)).getTextContent()).items);
      const result=relayDraftBreakdown(items,{invoiceId:f.quote.invoiceId,grossCents:f.quote.grossCents,netCents});
      assert.ok(result,'Generated PDF with recovery '+recoveryCents+' must be readable');
      assert.equal(result.net,netCents);assert.equal(result.extraTotal,-10050);
      assert.deepEqual(result.extras,[{label:'ELD setup: Device setup [REF-ELD]',cents:-12550},{label:'Credit: Fixture item 5',cents:2500}]);
    }finally{await task.destroy();}
  }
});
