import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,textObservation} from '../src/index.js';
import {confirmPacketBoundaries} from '../src/packetReview.js';
import {assertConfirmedReadingPreserved,restoreConfirmedReading} from '../src/continuity.js';
import {savedReadingReview} from '../src/recovery.js';
import {createAnalysisProjection} from '../src/analysisProjection.js';

const estimate='SERVICE ESTIMATE\nIssued by: Valley Truck Service\nEstimate No: EST-1055\nLabor and parts anticipated';
const invoice='INVOICE\nInvoice No: INV-891\nVendor: Valley Truck Service\nSubtotal: 100.00\nTotal: 100.00';
const read=(...texts)=>readDocument({documentId:'original',pages:texts.map((body,i)=>({
  id:'sheet-'+(i+1),number:i+1,observations:[textObservation(body,{source:'pdf-text-layer'})],
}))});
const confirm=(result,starts)=>confirmPacketBoundaries(result,{documentId:result.documentId,expectedRevision:result.reviewRevision,startPageIds:starts,userConfirmed:true});

test('estimate and invoice stay in their original page ranges; receipts with a different or reused ID stay separate',()=>{
  const receipt=id=>'SALES RECEIPT\nReceipt No: '+id+'\nTotal: 12.25\nDate: 2026-11-03';
  const r=read(estimate+'\nPage 1 of 2',estimate+'\nPage 2 of 2',invoice,receipt('R01'),receipt('R02'),receipt('R02'));
  assert.deepEqual(r.documents.map(g=>[g.kind,g.sourcePageNumbers]),[
    ['unknown',[1,2]],['invoice',[3]],['other_expense',[4]],['other_expense',[5]],['other_expense',[6]]]);
  assert.deepEqual(r.documents[0].sourcePageRange,{start:1,end:2});
  assert.equal(r.documents[0].description.title,'SERVICE ESTIMATE');
  assert.deepEqual(r.documents.flatMap(g=>g.pageIds),r.pages.map(p=>p.id));
  assert.equal(r.documents[1].fields.invoiceNumber.value,'INV-891');
  assert.ok(r.documents.every(g=>!g.canAutoFile));
});

test('consecutive counters can propose an uncertain join; disagreement, blank pages and resets require separate groups',()=>{
  const first=estimate+'\nPage 1 of 2', notes='Detailed labor and hours from inspection\nPage 2 of 2';
  const r=read(first,notes,invoice);
  assert.deepEqual(r.documents.map(g=>g.sourcePageNumbers),[[1,2],[3]]);
  assert.equal(r.documents[0].boundaryReview,true);
  for(const second of [estimate.replace('EST-1055','EST-9999')+'\nPage 2 of 2',
    estimate.replace('Valley Truck Service','Distinct Workshop')+'\nPage 2 of 2',
    estimate+'\nPage 1 of 2','', 'WARRANTY NOTICE\nIssued by: Valley Truck Service\nPage 2 of 2']){
    const separate=read(first,second);
    assert.equal(separate.documents.length,2,second);
    assert.ok(separate.documents[1].boundaryReview);
  }
  assert.equal(read(estimate,estimate).documents.length,2);
  assert.equal(read(invoice+'\nPage 1 of 1',invoice+'\nPage 1 of 1').documents.length,2);
  assert.equal(read(estimate, 'Page 2 of 2\nLabor notes follow').documents.length,2);
});

test('human boundaries preserve each page, its transcript and confirmed scopes across save and reread',()=>{
  const original=read(estimate+'\nPage 1 of 2',estimate+'\nPage 2 of 2',invoice);
  const before=JSON.stringify(original);
  const split=confirm(original,['sheet-1','sheet-2','sheet-3']);
  assert.equal(JSON.stringify(original),before);
  assert.deepEqual(split.pages,original.pages);
  assert.deepEqual(split.documents.map(g=>g.sourcePageNumbers),[[1],[2],[3]]);
  assert.ok(split.documents.every(g=>g.boundaryConfirmed&&!g.boundaryReview&&!g.canAutoFile));
  assert.equal(split.documents[2].id,original.documents[1].id);
  const summary=savedReadingReview(split),analysis={};
  const snapshot=createAnalysisProjection({analysis,review:{analysis,result:split}});
  assert.deepEqual(snapshot.groups.map(g=>g.sourcePageNumbers),[[1],[2],[3]]);
  assert.deepEqual(snapshot.packetBoundaries.startPageNumbers,[1,2,3]);
  assert.deepEqual(summary.packetBoundaries,snapshot.packetBoundaries);
  assert.ok(summary.documents.every(g=>g.boundaryConfirmed&&g.role==='primary'));
  assert.deepEqual(summary.documents[2].sourcePageRange,{start:3,end:3});
  const restored=restoreConfirmedReading(original,structuredClone(summary));
  assert.deepEqual(restored.documents.map(g=>g.pageIds),split.documents.map(g=>g.pageIds));
  assert.deepEqual(restored.packetBoundaries,split.packetBoundaries);
  assert.throws(()=>assertConfirmedReadingPreserved(summary,savedReadingReview(original)),/page groups/);
  const joined=confirm(split,['sheet-1','sheet-3']);
  assert.deepEqual(joined.documents.map(g=>g.sourcePageNumbers),[[1,2],[3]]);
  assert.deepEqual(joined.documents[1].fields,original.documents[1].fields);
});

test('grouping review rejects stale revisions, lost pages, invalid boundaries and changing confirmed field scopes',()=>{
  const r=read(estimate,invoice);
  for(const starts of [[],['sheet-2'],['sheet-1','sheet-1'],['sheet-1','other']])assert.throws(()=>confirm(r,starts));
  for(const change of [{userConfirmed:false},{documentId:'other'},{expectedRevision:8}]){
    assert.throws(()=>confirmPacketBoundaries(r,{documentId:'original',expectedRevision:0,userConfirmed:true,startPageIds:['sheet-1'],...change}));
  }
  const manual=structuredClone(r);
  manual.documents[1].fields.total.status='confirmed';
  assert.throws(()=>confirm(manual,['sheet-1']),/confirmed fields/);
  assert.equal(confirm(manual,['sheet-1','sheet-2']).documents[1].fields.total.status,'confirmed');
  const mixed=confirm(r,['sheet-1']);
  assert.equal(mixed.documents[0].identityStatus,'needs_review');
  const disjoint=confirm(read(invoice,'SALES RECEIPT\nReceipt No: R01\nTotal: 12.25\nDate: 2026-11-03'),['sheet-1']);
  assert.equal(disjoint.documents[0].identityStatus,'conflicting');
  assert.deepEqual(disjoint.documents[0].fields,{});
});

test('changing scope discards machine proposals and preserves source page numbers without inventing skipped pages',()=>{
  const r=read(estimate,invoice), [a,b]=r.documents;
  b.fields.total.status='confirmed';b.fields.total.correction={origin:'machine',confirmed:true};
  r.corrections=[{groupId:b.id,origin:'machine'}];
  r.aiExtraction={status:'completed',candidates:[{groupId:b.id,key:'total'}]};
  r.automaticReading={ready:true,revision:0};
  const next=confirm(r,['sheet-1']);
  assert.deepEqual(next.aiExtraction.candidates,[]);
  assert.deepEqual(next.corrections,[]);
  assert.equal(next.automaticReading,undefined);
  assert.equal(next.documents[0].fields.total.correction,undefined);
  assert.equal(a.pageIds.length,1);
  const input={documentId:'subset',pages:r.pages.map((page,i)=>({...page,number:[4,7][i]}))};
  const subset=confirm(readDocument(input),['sheet-1']);
  assert.deepEqual(subset.documents[0].sourcePageNumbers,[4,7]);
  assert.equal(subset.documents[0].sourcePageRange,null);
});
