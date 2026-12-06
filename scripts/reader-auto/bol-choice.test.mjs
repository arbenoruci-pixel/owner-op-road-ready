import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,resolveEvidence} from '../../packages/smart-reader-core/src/index.js';
import {confirmPageField,savedReadingReview} from '../../packages/smart-reader-core/src/recovery.js';
import {applyAutomaticReading} from '../../lib/reader-ai/automatic.js';
import {bolChoices,confirmBolChoice} from '../../lib/reader-ai/bolChoices.js';
import {deliveryChoice,confirmDeliveryChoice} from '../../lib/reader-ai/deliveryReview.js';
import {reconcileSmartReadings} from '../../lib/reader-ai/smartReading.js';

const documentId='order',pageId='front',sourceImageId='order:front:original';
const request={documentId,pageId,groupId:'document-1',sourceImageId,expectedRevision:0,userConfirmed:true};
const majority='ZX0427',minority='ZXO427';
const cell=(text,x,y,width=.12,confidence=.96)=>({text,confidence,box:{x,y,width,height:.012}});
function fixture(numbers=[majority,minority,majority]){
  const observations=numbers.map((value,i)=>({id:'pass'+i,sourceImageId:'order:front:pass'+i,lines:[
    cell('BILL OF LADING',.37,.04,.24),cell('SHIP FROM',.04,.09),
    ...(i===1?[cell('Bill pf Lading No.',.48,.085,.16),cell(value,.68,.085,.1,.74)]:
      [cell('Bill f Lading No.: '+value,.48,.085,.28,i===0?.76:.9)]),
    cell('Sample Plant',.04,.12),cell('100 Example St',.04,.14),
    cell('SHIP TO',.04,.25),cell('Example Outlet',.04,.28),cell('200 Example Rd',.04,.3),
    cell('Trailer No.',.48,.22),cell('007',.68,.22),cell('Seal No.',.48,.25),cell('S-192',.68,.25),
    cell('CUSTOMER ORDER INFORMATION',.25,.41,.38),
    cell('Time AM',.65,.57),cell('Received by',.65,.6),cell('xy',.72,.62,.04,.4),
  ]}));
  observations.push({id:'original',sourceImageId,lines:[]});
  return readDocument({documentId,pages:[{id:pageId,observations}]});
}
function vision(result,first,second=first,kind='pod'){
  const pass=bolNumber=>({kind,quality:'readable',mixed:false,delivery:kind==='pod'?'receiver_signed':'pickup_only',
    fields:Object.entries({bolNumber,shipper:'Sample Plant',consignee:'Example Outlet',documentDate:'07/14/2026',
      ...(kind==='pod'?{deliveryDate:'07/16/2026'}:{})}).map(([field,value])=>({field,value,quote:field+' '+value,location:'top',clear:true}))});
  const ctx={...request,expectedRevision:result.reviewRevision,imageHash:'a'.repeat(64),originalHash:'b'.repeat(64),year:2026};
  return applyAutomaticReading(result,{...reconcileSmartReadings(pass(first),pass(second)),imageHash:ctx.imageHash},ctx);
}

test('different literal BOL numbers remain page-bound options even when two of three reads agree',()=>{
  const result=fixture(),group=result.documents[0],before=structuredClone(result);
  assert.equal(group.kind,'bol');
  assert.equal(group.fields.bolNumber.value,null);
  const options=bolChoices(result,group);
  assert.deepEqual(options.map(o=>[o.value,o.images.size]),[[majority,2],[minority,1]]);
  for(const {value,evidence} of options){
    const {observation}=resolveEvidence(result,evidence);
    assert.equal(evidence.quote,value);
    assert.equal(evidence.sourceImageId,observation.sourceImageId);
  }
  assert.equal(options[0].evidence.observationId,'pass2');
  assert.deepEqual(result,before);
});

test('visual disagreement, agreement on one OCR alternative and a third number all require review',()=>{
  const result=fixture();
  for(const [first,second] of [[majority,minority],[majority,majority],[minority,minority],['ZX1427','ZX1427']]){
    for(const kind of ['bol','pod']){
      const next=vision(result,first,second,kind);
      assert.equal(next.automaticReading.ready,false);
      if(first!==second)assert.ok(next.automaticReading.unresolved.includes('bolNumber'));
      assert.deepEqual(next.documents,result.documents);
      assert.equal(next.reviewRevision,0);
      assert.equal(deliveryChoice(next,next.documents[0]),true);
    }
  }
});

test('with a single OCR number, only matching visual passes can complete the POD',()=>{
  const result=fixture([majority,majority]);
  assert.deepEqual(bolChoices(result,result.documents[0]),[]);
  assert.throws(()=>confirmBolChoice(result,{...request,value:majority}));
  const disputed=vision(result,majority,minority);
  assert.equal(disputed.automaticReading.ready,false);
  assert.ok(disputed.automaticReading.unresolved.includes('bolNumber'));
  assert.equal(disputed.documents[0].fields.bolNumber.value,null);
  const matched=vision(result,majority);
  assert.equal(matched.automaticReading.ready,true);
  assert.equal(matched.documents[0].kind,'pod');
  assert.equal(matched.documents[0].fields.bolNumber.value,majority);
});

test('a BOL choice requires explicit confirmation on the latest original, with a current literal and group',()=>{
  const result=fixture(),before=structuredClone(result);
  for(const change of [{expectedRevision:1},{documentId:'other'},{groupId:'document-2'},{userConfirmed:false},
    {pageId:'other'},{sourceImageId:'order:front:pass0'},{sourceImageId:'other:front:original'},{value:'ZX1427'},{value:''}]){
    assert.throws(()=>confirmBolChoice(result,{...request,value:minority,...change}),JSON.stringify(change));
  }
  assert.deepEqual(result,before);
});

test('stale or foreign evidence, mixed documents and unresolved page boundaries cannot authorize a choice',()=>{
  for(const alter of [
    (r,ref)=>{ref.sourceImageId='other:front:pass1';},
    (r,ref)=>{ref.pageId='other';},
    (r,ref)=>{ref.quote=majority;},
    (r,ref)=>{ref.lineId='missing';},
    r=>{r.automaticReading={issues:['mixed_documents']};},
    r=>{r.documents[0].boundaryReview=true;},
    r=>{r.pageCount=2;},
  ]){
    const result=fixture(),group=result.documents[0];
    alter(result,group.fields.bolNumber.candidates.find(c=>c.value===minority).evidence[0]);
    assert.deepEqual(bolChoices(result,group),[]);
    assert.throws(()=>confirmBolChoice(result,{...request,value:minority}));
  }
  const missing=fixture();
  missing.pages[0].observations.pop();
  assert.throws(()=>confirmBolChoice(missing,{...request,value:majority}));
});

test('conflicts remain ineligible for automatic filing when compact choices cannot be displayed',()=>{
  const crowded=fixture([majority,minority,'ZX1427','ZX2427','ZX3427']);
  const stale=fixture();
  stale.documents[0].fields.bolNumber.candidates.find(c=>c.value===minority).evidence[0].lineId='missing';
  for(const result of [crowded,stale]){
    assert.deepEqual(bolChoices(result,result.documents[0]),[]);
    const next=vision(result,majority);
    assert.equal(next.automaticReading.ready,false);
    assert.deepEqual(next.documents,result.documents);
  }
});

test('human BOL and delivery decisions preserve checked fields, equipment and provenance in either order',()=>{
  for(const kind of ['bol','pod'])for(const numberFirst of [true,false]){
    const result=vision(fixture(),majority),before=structuredClone(result);
    const checked=confirmPageField(result,{...request,field:'shipper',rawValue:'Checked Sample Plant'});
    const number=r=>confirmBolChoice(r,{...request,expectedRevision:r.reviewRevision,value:minority});
    const delivery=r=>confirmDeliveryChoice(r,{...request,expectedRevision:r.reviewRevision,kind,deliveryDate:'2026-07-16'});
    const next=numberFirst?delivery(number(checked)):number(delivery(checked));
    const group=next.documents[0],fields=group.fields;
    assert.deepEqual(result,before);
    assert.equal(group.kind,kind);
    assert.equal(group.reference,minority);
    assert.equal(group.typeCorrection.origin,'human');
    assert.equal(fields.bolNumber.value,minority);
    assert.equal(fields.bolNumber.correction.origin,'human');
    assert.equal(fields.bolNumber.correction.sourcePage.sourceImageId,sourceImageId);
    assert.equal(fields.bolNumber.correction.sourceQuote,minority);
    assert.ok(resolveEvidence(next,fields.bolNumber.correction.evidence));
    assert.deepEqual(fields.shipper,checked.documents[0].fields.shipper);
    assert.equal(fields.consignee.value,'Example Outlet');
    assert.equal(fields.trailerNumber.value,'007');
    assert.equal(fields.sealNumber.value,'S-192');
    if(kind==='pod')assert.equal(fields.deliveryDate.value,'2026-07-16');
    assert.equal(savedReadingReview(next).documents[0].fields.bolNumber.value,minority);
    assert.deepEqual(bolChoices(next,group),[]);
    assert.equal(deliveryChoice(next,group),false);
    assert.throws(()=>number(next));
    assert.equal(next.automaticReading.ready,false);
    assert.deepEqual(vision(next,majority).documents,next.documents);
  }
});
