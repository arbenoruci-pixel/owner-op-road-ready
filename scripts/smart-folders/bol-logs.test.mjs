import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSmartFolders,verifiedBolLogDays} from './core.js';

const bol='SYN-0104',loadNo='DEMO-124',driverId='a';
const pickup='2026-10-13',delivery='2026-10-15';
function fixture(){
 const sourcePage={pageId:'p1',sourceImageId:'reader-id:p1:original'};
 const fields={bolNo:{status:'confirmed',value:bol,sourcePage}};
 const doc={id:'saved',type:'pod',canonicalLoadNo:loadNo,status:'verified',reviewStatus:'verified',linkToLogbook:false,
   extracted:{bolNo:bol,readerSourceFieldsV110393:{documentId:'reader-id',fields}}};
 const state={activeDriverId:driverId,eventsByDay:{[pickup]:[{id:'event',status:'ON',shippingDocs:bol}]},
  formByDay:{[delivery]:{bol}},signatureByDay:{[pickup]:{bytes:'signed'}},
  teamLogbooksByDriverId:{b:{eventsByDay:{[delivery]:[{shippingDocs:bol}]}}}};
 return {state,folders:[{id:'load',loadNo,aliases:[]}],documents:[doc]};
}
const logs=input=>buildSmartFolders(input).folders.find(f=>f.reference===loadNo).logs;

test('verified POD and pickup BOL project exact signed days without changing stored records or filling gaps',()=>{
 for(const type of ['pod','bol']){
  const input=fixture();
  input.documents[0].type=type;
  const before=structuredClone(input);
  assert.deepEqual(verifiedBolLogDays(input.state,bol,driverId,loadNo),[pickup,delivery]);
  assert.deepEqual(logs(input).map(r=>[r.day,r.driverId,r.signed,r.canOpen]),[[pickup,'a',true,true],[delivery,'a',false,true]]);
  assert.deepEqual(input,before);
  const field=input.documents[0].extracted.readerSourceFieldsV110393.fields.bolNo;
  Object.assign(field,{sourcePage:null,status:'supported',evidence:[{pageId:'p1',sourceImageId:'reader-id:p1:ocr',quote:bol}]});
  assert.equal(logs(input).length,2);
  field.evidence[0].quote='SYN-0105';
  assert.equal(logs(input).length,0);
 }
});

test('no match from substrings, letter substitutions, punctuation changes, deleted fields or another driver',()=>{
 for(const replacement of ['SYN-01040','SYN-O104','SYN0104','0104','PO '+bol]){
  const {state}=fixture();
  assert.deepEqual(verifiedBolLogDays(state,replacement,driverId,loadNo),[]);
 }
 const {state}=fixture();
 assert.deepEqual(verifiedBolLogDays(state,bol,'b',loadNo),[]);
 assert.deepEqual(verifiedBolLogDays(state,bol,driverId,''),[]);
 state.eventsByDay[pickup]=[{bol,deleted:true},{bol,deletedAt:1},{bol,noLoadDeclared:true},{bol,status:'removed'},{bol,loadNo:'UNRELATED'}];
 state.formByDay[delivery]={shippingDocs:bol,loadNo:'UNRELATED'};
 assert.deepEqual(verifiedBolLogDays(state,bol,driverId,loadNo),[]);
});

test('a pending, unverifiable, stale or foreign bill cannot supply trip days via a derived alias',()=>{
 for(const change of [
  (doc,f)=>{doc.status='needs_review';},doc=>{doc.reviewStatus='duplicate';},doc=>{doc.deletedAt=1;},
  doc=>{doc.folderScanReview={folderId:'load:'+loadNo};},doc=>{doc.sourceCopyConflictV110419=true;},
  doc=>{doc.type='fuel_receipt';},doc=>{doc.driverId='b';},doc=>{doc.extracted.bolNo='OTHER';},
  doc=>{doc.extracted.readerSourceFieldsV110393.fields.bolNo.status='needs_review';},
  doc=>{doc.extracted.readerSourceFieldsV110393.fields.bolNo.sourcePage.sourceImageId='foreign:p1:original';},
  (doc,f)=>{f.shipmentAmbiguous=true;},(doc,f)=>{f.brokerIdentityConflict=true;},(doc,f)=>{f.driverId='b';},
 ]){
  const input=fixture();
  change(input.documents[0],input.folders[0]);
  if(input.documents[0].type==='pod')input.folders[0].aliases=[{source:'document:saved',kind:'bol_number',value:bol}];
  assert.deepEqual(logs(input),[],String(change));
 }
});

test('an identifier shared across loads stays separate and established canonical log days remain visible',()=>{
 for(const other of [{loadNo:bol},{loadNo:'OTHER',aliases:[{kind:'bol_number',value:bol}]},{loadNo:'OTHER',stops:[{bolNumber:bol}]},{loadNo:'OTHER',bolNo:bol}]){
  const input=fixture();input.folders.push(other);
  assert.deepEqual(logs(input),[]);
 }
 const input=fixture();
 assert.deepEqual(logs({...input,businessStore:{loads:[{loadNo,id:'one'},{loadNo,id:'two'}]}}),[]);
 input.folders.push({loadNo:'OTHER'});
 input.documents.push({...structuredClone(input.documents[0]),id:'another',canonicalLoadNo:'OTHER'});
 assert.ok(buildSmartFolders(input).folders.every(f=>f.logs.length===0));
 input.state.formByDay['2026-09-11']={loadNo};
 assert.deepEqual(logs(input).map(r=>r.day),['2026-09-11']);
});

test('a verified BOL also listed as a business alias does not infer the intervening day or another driver',()=>{
 for(const kind of ['bol_number','bol']){
  const input=fixture();
  input.folders[0].aliases=[{kind,value:bol,source:'business'}];
  input.state.eventsByDay['2026-10-14']=[{loadNo:'OTHER',status:'ON'}];
  assert.deepEqual(logs(input).map(r=>[r.day,r.driverId]),[[pickup,'a'],[delivery,'a']]);
  input.state.eventsByDay[pickup].push({loadNo});
  input.state.eventsByDay[delivery]=[{loadNo}];
  assert.deepEqual(logs(input).map(r=>r.day),[pickup,'2026-10-14',delivery]);
 }
});

test('a local vault mirror inherits verified BOL days only when its two IDs match the business copy',()=>{
 const input=fixture();
 const original=Object.assign(input.documents[0],{driver_id:'local-owner-op',local_id:'saved',localDocumentId:'saved',
   client_document_id:'client-1',clientDocumentId:'client-1'});
 assert.deepEqual(logs(input).map(l=>l.day),[pickup,delivery]);
 for(const change of [{status:'active'},{client_document_id:'client-2'},{local_id:'other'},
   {driver_id:'b'},{driverId:'b'},{reviewStatus:'needs_review'}]){
  assert.deepEqual(logs({...input,documents:[{...original,...change}]}),[]);
 }
});
