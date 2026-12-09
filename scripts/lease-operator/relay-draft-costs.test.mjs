import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {PDFDocument} from 'pdf-lib';
import {normalizeRelayExtras,relayExtrasNet,relayWorkbookFromReport,relayCostPdfModel} from '../../lib/rr-lease/relay-draft-costs.js';
import {buildRelayPdf} from '../../lib/rr-lease/relay-pdf.js';
import {fixture,digest} from './relay-cost-fixture.mjs';

test('draft edits verify the exact original workbook and preserve gross, base charges and recovery',async()=>{
  const f=await fixture();
  assert.deepEqual(Buffer.from(await relayWorkbookFromReport(f.reportBytes,digest(f.reportBytes))),f.workbook);
  const extras=[{id:randomUUID(),kind:'eld',description:'Setup',amountCents:5000,reference:'SETUP-ONE'},
    {id:randomUUID(),kind:'credit',description:'Reimbursement',amountCents:1200,reference:''}];
  const context={...f.context,extras,netCents:37200};
  const model=await relayCostPdfModel(context,f.reportBytes);
  assert.equal(model.netCents,37200);
  for(const key of Object.keys(f.context.base).filter(k=>k!=='netCents')) assert.equal(model[key],f.quote[key]);
  assert.deepEqual(model.items,f.source.items);
  await assert.rejects(relayCostPdfModel({...context,quote:{...context.quote,workbookSha:digest('different')}},f.reportBytes),/differ/);
  await assert.rejects(relayCostPdfModel({...context,base:{...context.base,grossCents:1}},f.reportBytes),/differ/);
  await assert.rejects(relayCostPdfModel({...context,netCents:1},f.reportBytes),/balance/);
  await assert.rejects(relayWorkbookFromReport(f.reportBytes,digest('changed')),/checksum/);
  const ambiguous=await PDFDocument.load(f.reportBytes);await ambiguous.attach(f.workbook,'another.xlsx');
  const bytes=await ambiguous.save();
  await assert.rejects(relayWorkbookFromReport(bytes,digest(bytes)),/One original/);
});

test('extras validate cents, bounds, types and duplicate identities without changing the base',()=>{
  const item={id:randomUUID(),kind:'eld',description:' Setup ',amountCents:1234};
  assert.equal(normalizeRelayExtras([item])[0].description,'Setup');
  assert.equal(relayExtrasNet(1000,[item]),-234);
  for(const amountCents of [0,-1,1.2,100000001,'100',NaN]) assert.throws(()=>normalizeRelayExtras([{...item,amountCents}]));
  assert.throws(()=>normalizeRelayExtras([{...item,kind:'insurance'}]));
  assert.throws(()=>normalizeRelayExtras([item,item]),/duplicate/);
  assert.throws(()=>normalizeRelayExtras([{...item,reference:' A '},{...item,id:randomUUID(),reference:'a'}]),/duplicate/);
  assert.throws(()=>normalizeRelayExtras(Array.from({length:21},()=>({...item,id:randomUUID()}))));
});

test('twenty saved extra lines and a negative net remain inside the PDF and preserve source loads',async()=>{
  const f=await fixture(),extras=Array.from({length:20},(_,i)=>({id:randomUUID(),kind:i===19?'credit':'other',
    description:'Example one-time item '+i,reference:'REF-'+i,amountCents:5000}));
  const model={...f.source,...f.quote,extras,netCents:relayExtrasNet(f.quote.netCents,extras)};
  const task=getDocument({data:await buildRelayPdf(model),isEvalSupported:false,useSystemFonts:true});
  try {
    const pdf=await task.promise,text=[];
    assert.ok(pdf.numPages>=2,'costs fit first page and load detail continues');
    for(let i=1;i<=pdf.numPages;i++) {
      const {items}=await (await pdf.getPage(i)).getTextContent();
      for(const row of items.filter(x=>x.str.trim())) {
        assert.ok(row.transform[4]>=37 && row.transform[4]+row.width<=575,row.str);
        assert.ok(row.transform[5]>=21 && row.transform[5]<=755,row.str);
      }
      text.push(...items.map(x=>x.str));
    }
    assert.equal(text.filter(x=>x==='Additional items').length,1);
    assert.equal(text.filter(x=>x==='Total additional items').length,1);
    assert.equal(text.filter(x=>x==='EX-LOAD-ONE').length,1);
    for(let i=0;i<20;i++) assert.ok(text.some(x=>x.includes('item '+i+' [REF-'+i+']')));
    assert.ok(text.includes('-$490.00'),'net is $410 less $900');
    assert.ok(text.includes('-$900.00'),'signed extra total');
  } finally { await task.destroy(); }
});
