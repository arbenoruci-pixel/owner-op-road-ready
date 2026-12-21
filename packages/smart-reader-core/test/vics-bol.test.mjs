import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,resolveEvidence} from '../src/index.js';
import {scanWithSourceFields} from '../src/scanFields.js';
import {createAnalysisProjection} from '../src/analysisProjection.js';

const bill='00054321098765432',other='00054321098765433';
const cell=(text,x,y,confidence=.94)=>({text,box:{x,y,width:.12,height:.011},confidence});
function image(id,number=bill,party='NORTH DEPOT'){
  return {id,source:'existing-phone-ocr',sourceImageId:'test:'+id,lines:[
    cell('STRAIGHT BILL OF LADING — Original--Not Negotiable',.3,.05),
    cell('CARRIER |PACKING',.72,.05),cell('SHIPPER',.85,.05),cell('PAC ING',.8,.062,.35),
    cell('PLEASE REFERENCE 999999999999 FOR BILL PAYMENT',.05,.1),
    cell('SHIP TO NO.',.05,.15),cell('DATE ORDERED',.32,.15),
    cell('CUSTOMER P.O.#',.49,.15,.72),cell('1234578900',.49,.164),
    cell('22001122',.21,.164),cell('331177',.49,.198),
    cell('SOLD TO:',.05,.222),cell('SOUTH OFFICE',.05,.234),
    cell('SHIP TO:',.5,.222),cell(party,.493,.234),
    cell('TRAILER #',.67,.77),cell('SEAL NO.',.81,.77),cell('175',.67,.785),cell('661122',.81,.785),
    cell('VICS BILL OF LADING',.32,.81),cell(number,.32,.83),
  ]};
}
const page=(n,number=bill,party)=>({id:'p'+n,observations:['table','source'].map(mode=>image(n+mode,number,party))});
const read=(...pages)=>readDocument({documentId:'test',pages});
test('straight VICS BOL keeps all pages, literal evidence and the original order for human review',()=>{
  const pages=[page(1),page(2),page(3)];
  for(const o of pages[2].observations)o.lines[0].text='STRAIGHT BILL OF LADING Orlginal--Not Negotiable';
  const original=structuredClone(pages);
  const result=read(...pages),[group]=result.documents;
  assert.deepEqual(pages,original);
  assert.equal(result.documents.length,1);
  assert.equal(group.kind,'bol');
  assert.equal(group.reference,bill);
  assert.deepEqual(group.pageIds,['p1','p2','p3']);
  assert.equal(group.canAutoFile,false);
  assert.equal(group.requiresReview,true);
  const expected={bolNumber:bill,poNumber:'1234578900',consignee:'NORTH DEPOT',sealNumber:'661122',trailerNumber:'175'};
  for(const [key,value] of Object.entries(expected)){
    const field=group.fields[key];
    assert.equal(field.status,'supported',key);
    assert.equal(field.value,value,key);
    const [candidate]=field.candidates;
    assert.equal(candidate.evidence.length,6);
    assert.equal(candidate.labelEvidence.length,6);
    for(const ref of [...candidate.evidence,...candidate.labelEvidence])resolveEvidence(result,ref);
  }
  for(const key of ['shipper','carrier','documentDate'])assert.equal(group.fields[key].value,null);
  const analysis={fields:{}},review={analysis,result};
  const snapshot=createAnalysisProjection({analysis,review,selectedType:'bol'});
  assert.equal(snapshot.autoFile,false);
  assert.equal(snapshot.mixed,false);
  assert.equal(snapshot.selection.assignment,'unassigned');
  const scan=scanWithSourceFields(analysis,review,'bol');
  assert.equal(scan.fields.bolNo,bill);
  assert.equal(scan.fields.poNumber,expected.poNumber);
});
test('same PO, receiver and billing number cannot merge distinct bills, parties or printed page resets',()=>{
  const reset=page(2);
  reset.observations[0].lines.push(cell('Page 1 of 2',.8,.09));
  for(const next of [page(2,other),page(2,bill,'WEST WAREHOUSE'),reset]){
    assert.equal(read(page(1),next).documents.length,2);
  }
});
test('one read, duplicated images, conflicting numbers or offset copies cannot supply the VICS key',()=>{
  for(const change of [
    ([a,b])=>{b.sourceImageId=a.sourceImageId;},
    ([a,b])=>{b.lines.at(-1).box.x=.61;},
    ([a,b])=>{b.lines.at(-1).confidence=.23;},
    ([a,b])=>{b.lines.at(-1).text=other;},
    ([a,b])=>{b.lines.at(-1).text=bill.slice(1);},
    ([a,b])=>{b.lines.at(-1).text='O'+bill.slice(1);},
    reads=>{reads.splice(1);},
    reads=>{reads.push(image('extra',other));},
    reads=>{for(const o of reads)o.lines.pop();},
  ]){
    const next=page(2);
    change(next.observations);
    const result=read(page(1),next);
    assert.equal(result.documents.length,2);
    assert.equal(result.documents[1].fields.bolNumber.value,null);
    assert.equal(result.documents[1].reference,null);
  }
});
test('neither a footer alone nor form fragments pooled across reads can classify a BOL',()=>{
  const p=page(1);
  p.observations[0].lines.shift();
  p.observations[1].lines.splice(-2);
  assert.equal(read(p).documents[0].kind,'unknown');
});
test('VICS copy legends and noisy signature codes do not split a packet or leak into an unrelated short form',()=>{
  const pages=[page(1),page(2),page(3)];
  for(const [i,legend] of ['CARRIER SAILING LIST |SHIPPER','CARRIER |PAC','CARRIER PAC'].entries()){
    const o=pages[i].observations[0];
    o.lines[1].text=legend;
    if(i)o.lines.push(cell('ACKING LIST [SHIPPER',.81,.048,.65));
  }
  pages[0].observations[0].lines.push(cell('To: 871X',.41,.925,.31));
  pages[2].observations[1].lines.at(-2).text='VICS BILL OF LADIN';
  pages.push({id:'p4',observations:[{...image('4'),lines:[
    cell('STRAIGHT BILL OF LADING - SHORT FORM',.3,.05),
    cell('SHIPPER',.1,.15),cell('CONSIGNEE',.6,.15),
  ]}]});
  const result=read(...pages),[group,short]=result.documents;
  assert.deepEqual(result.documents.map(d=>[d.kind,d.reference,d.pageIds]),
    [['bol',bill,['p1','p2','p3']],['bol',null,['p4']]]);
  assert.equal(group.fields.poNumber.value,'1234578900');
  assert.equal(group.fields.consignee.value,'NORTH DEPOT');
  assert.equal(group.fields.carrier.candidates.length,0);
  assert.equal(short.fields.poNumber.value,null);
  const [candidate]=group.fields.bolNumber.candidates;
  assert.equal(candidate.evidence.length,6);
  const clipped=candidate.labelEvidence.find(e=>e.quote==='VICS BILL OF LADIN');
  resolveEvidence(result,clipped);
});
test('clipped VICS captions require the same strong digits beneath a complete caption on another image',()=>{
  for(const change of [
    ([a,b])=>{b.sourceImageId=a.sourceImageId;},
    ([a,b])=>{b.lines.at(-1).text=other;},
    ([a])=>{a.lines.at(-1).confidence=.52;},
    reads=>{
      reads[0].lines.pop();
      const extra=image('third');
      extra.lines.at(-2).text='VICS BILL OF LADIN';
      reads.push(extra);
    },
  ]){
    const p=page(1);
    p.observations[1].lines.at(-2).text='VICS BILL OF LADIN';
    change(p.observations);
    const [group]=read(p).documents;
    assert.equal(group.reference,null);
    assert.equal(group.fields.bolNumber.value,null);
  }
});
test('PAC without copy boxes and explicit competing party labels remain visible',()=>{
  const p=page(1);
  p.observations[0].lines[1].text='CARRIER PAC';
  p.observations[1].lines.push(cell('To: 871X',.41,.925));
  const [group]=read(p).documents;
  assert.equal(group.fields.carrier.value,'PAC');
  assert.equal(group.fields.consignee.value,null);
  assert.ok(group.fields.consignee.issues.includes('conflicting_reads'));
});
test('keep explicit competing BOLs or POs visible and the disputed fields unfilled',()=>{
  const p=page(1);
  p.observations[0].lines.push(cell('BOL #: '+other,.32,.12));
  p.observations[1].lines.find(l=>l.text==='1234578900').text='0001234500';
  const [group]=read(p).documents;
  for(const key of ['bolNumber','poNumber']){
    assert.equal(group.fields[key].value,null);
    assert.ok(group.fields[key].issues.includes('conflicting_reads'));
  }
});

test('a repeated DATE SHIPPED is a traceable hint only, never an order date or a saved ship date',()=>{
  const pages=[page(1),page(2)];
  for(const p of pages)for(const o of p.observations)o.lines.push(
    cell('DATE SHIPPED',.46,.85),cell('SL+C [I 93/27/2026',.46,.865,.64),
    cell('SL+C [I 03/27/2026',.46,.86,.64),cell('03/28/2026',.70,.86));
  const result=read(...pages),field=result.documents[0].fields.documentDate;
  assert.equal(field.status,'needs_review');
  assert.equal(field.value,null);
  assert.equal(field.candidates.length,1);
  const [candidate]=field.candidates;
  assert.equal(candidate.rawValue,'03/27/2026');
  assert.equal(candidate.evidence.length,4);
  for(const e of candidate.evidence){
    assert.equal(e.supportMethod,'vics_shipped_date');
    assert.equal(e.quote,'03/27/2026');
    resolveEvidence(result,e);
  }
  const analysis={fields:{}};
  assert.equal(scanWithSourceFields(analysis,{analysis,result},'bol').fields.documentDate,undefined);
  pages[1].observations[0].lines.at(-2).text='SL+C [I 03/29/2026';
  assert.equal(read(...pages).documents[0].fields.documentDate.candidates.length,2);
});
