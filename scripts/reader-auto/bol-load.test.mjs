import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,textObservation} from '../../packages/smart-reader-core/src/index.js';
import {confirmPageField} from '../../packages/smart-reader-core/src/recovery.js';
import {applyAutomaticReading} from '../../lib/reader-ai/automatic.js';
import {reconcileSmartReadings} from '../../lib/reader-ai/smartReading.js';
import {bolLoadMatch} from '../../lib/reader-ai/bolLoad.js';

const documentId='fixture',pageId='front',sourceImageId='fixture:front:original',id='REF-009';
function document(){
  const scan=textObservation('BILL OF LADING\nBOL: '+id+'\nSHIPPER: Sample Plant\nCONSIGNEE: Sample Store\nPO NUMBER: 20001');
  return readDocument({documentId,pages:[{id:pageId,observations:[
    {...scan,sourceImageId:'fixture:front:clean'},{id:'original',sourceImageId,lines:[]},
  ]}]});
}
const fixture=(extra={})=>({id:'first',loadNo:'LOAD-100',aliases:[{kind:'bol_number',value:id,source:'business'}],...extra});
const label={documentId,pageId,sourceImageId,groupId:'document-1',expectedRevision:0,userConfirmed:true};
const visual=()=>{
  const pass=i=>({kind:'pod',quality:'readable',mixed:false,delivery:'receiver_signed',fields:Object.entries({
    bolNumber:id,shipper:'Sample Plant',consignee:'Sample Store',documentDate:'06/02/2026',
  }).map(([field,value])=>({field,value,location:'top',clear:true,quote:field==='bolNumber'?'Lading No.'+(i?'   ':'\n')+value:field+' '+value}))});
  const ctx={...label,imageHash:'a'.repeat(64),originalHash:'b'.repeat(64),year:2026};
  return applyAutomaticReading(document(),{...reconcileSmartReadings(pass(0),pass(1)),imageHash:ctx.imageHash},ctx);
};

test('an exact BOL matches a typed alias, a stored reference or one existing numbered folder only',()=>{
  const result=document(),before=structuredClone(result);
  const bare=fixture({aliases:[]});
  for(const candidate of [fixture(),{...bare,bolNo:id},{...bare,stops:[{bolNumber:id}]},
    {...bare,aliases:[{kind:'bol',value:'ref-009'}]}, {...bare,loadNo:id}]){
    const found=bolLoadMatch(result,[candidate]);
    assert.ok(found.matched&&found.automatic);assert.equal(found.loadNo,candidate.loadNo);
    assert.equal(found.stopSequence,0);
  }
  for(const stored of [{bolNumber:id},{references:[{kind:'bol_number',value:id}]},{stops:[{bolNo:id}]}]){
    const businessStore={loads:[{...bare,...stored}]};
    assert.equal(bolLoadMatch(result,[bare],{businessStore}).loadNo,bare.loadNo);
    assert.equal(bolLoadMatch(result,[],{businessStore}).loadNo,'');
  }
  assert.deepEqual(result,before);
});
test('similar identifiers, PO, trailer, route, active load and current form cannot identify a BOL folder',()=>{
  for(const alias of [{kind:'po_number',value:id},{kind:'trailerNo',value:id},{kind:'reference',value:id},
    {kind:'load_number',value:id},{kind:'bol_number',value:id,source:'load_info'},
    ...['REF-09','REF-0O9','XREF-009','REF-0090','REF009'].map(value=>({kind:'bol_number',value}))]){
    const candidate=fixture({aliases:[alias],active:true,stops:[{poNumber:id,trailerNo:id,deliveryNumber:id}]});
    const match=bolLoadMatch(document(),[candidate]);
    assert.equal(match.automatic,false);assert.equal(match.loadNo,'');
  }
  assert.equal(bolLoadMatch(document(),[fixture({loadNo:id,aliases:[{kind:'bol_number',value:'OTHER-111'}]})]).loadNo,'');
});
test('manual selections including Choose later are durable and never trigger an automatic match',()=>{
  const options=[fixture(),fixture({id:'other',loadNo:'LOAD-200',aliases:[]})];
  for(const [assignment,loadNo] of [['driver_selected','LOAD-200'],['driver_unassigned','']]){
    const match=bolLoadMatch(document(),options,{assignment,loadNo});
    assert.equal(match.automatic,false);assert.equal(match.loadNo,loadNo);assert.equal(match.source,assignment);
  }
});
test('conflicting or shared references require a decision and only a unique POD stop can be suggested',()=>{
  for(const options of [[fixture(),fixture({id:'second',loadNo:'LOAD-200'})],[fixture(),fixture({id:'clone'})],
      ...['shipmentAmbiguous','brokerIdentityConflict','identityReviewV110326','deleted'].map(key=>[fixture({[key]:true})])]){
    assert.equal(bolLoadMatch(document(),options).loadNo,'');
  }
  const r=visual(),delivery={type:'delivery',bolNumber:id,deliverySequence:2};
  const match=stops=>bolLoadMatch(r,[fixture({stops})]);
  assert.equal(match([delivery]).stopSequence,2);
  assert.equal(match([delivery,{...delivery,deliverySequence:3}]).stopSequence,0);
  assert.equal(match([{type:'pickup',bolNumber:id,sequence:9}]).stopSequence,0);
  r.documents[0].fields.loadNumber={status:'supported',value:'OTHER-11'};
  assert.equal(match([delivery]).loadNo,'');
});
test('machine confirmation requires two readings of the same original and both literal quotes',()=>{
  const r=visual();
  assert.equal(bolLoadMatch(r,[fixture()]).loadNo,'LOAD-100');
  for(const edit of [
    (r,c)=>{c.visualQuotes[0]='BOL: REF-0099';},(r,c)=>{c.visualQuotes.pop();},
    (r,c)=>{c.sourcePage.originalHash='e'.repeat(64);},(r,c)=>{c.documentId='other';},
    r=>{r.automaticReading.passes=1;},r=>{r.pages[0].observations.pop();},
    r=>{r.automaticReading.issues.push('mixed_documents');},
  ]){
    const copy=structuredClone(r);edit(copy,copy.documents[0].fields.bolNumber.correction);
    assert.equal(bolLoadMatch(copy,[fixture()]).loadNo,'');
  }
});
test('a page-bound driver correction replaces the suggestion and ambiguous or stale OCR cannot choose a folder',()=>{
  const r=document(),other=fixture({id:'second',loadNo:'LOAD-200',bolNo:'REF-010',aliases:[]});
  const changed=confirmPageField(r,{...label,field:'bolNumber',rawValue:'REF-010'});
  assert.equal(bolLoadMatch(changed,[fixture(),other]).loadNo,'LOAD-200');
  for(const edit of [
    r=>{r.documents[0].fields.bolNumber.status='needs_review';},
    r=>{r.documents[0].fields.bolNumber.candidates[0].evidence[0].lineId='unknown';},
    r=>{r.documents[0].boundaryReview=true;},r=>{r.pageCount=2;},
  ]){
    const copy=structuredClone(r);edit(copy);
    assert.equal(bolLoadMatch(copy,[fixture()]).loadNo,'');
  }
  assert.equal(bolLoadMatch(r,[fixture()],{analysis:{typeEvidenceV110334:{mixedDocuments:true}}}).loadNo,'');
});
