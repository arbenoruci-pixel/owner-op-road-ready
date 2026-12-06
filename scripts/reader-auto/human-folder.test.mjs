import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,textObservation} from '../../packages/smart-reader-core/src/index.js';
import {confirmDeliveryChoice} from '../../lib/reader-ai/deliveryReview.js';
import {folderReviewReason} from '../folder-scan/folderScan.js';

const date='2026-10-14',documentId='review-test',pageId='page-1',sourceImageId=documentId+':'+pageId+':original';
function scenario(){
  const observation=textObservation([
    'STRAIGHT BILL OF LADING - SHORT FORM - Original - Not Negotiable Deliver to: Sample Retail',
    'BOL : SYN-4721','Company: Example Factory','Shipment: 780105',
  ].join('\n'));
  observation.sourceImageId=documentId+':'+pageId+':ocr';
  const result=readDocument({documentId,pages:[{id:pageId,number:1,observations:[
    observation,{id:'original',source:'source-image',sourceImageId,lines:[]},
  ]}]});
  result.automaticReading={ready:false,issues:['delivery_acknowledgement_uncertain']};
  const readerResult=confirmDeliveryChoice(result,{
    documentId,groupId:result.documents[0].id,pageId,sourceImageId,expectedRevision:result.reviewRevision,
    kind:'pod',deliveryDate:date,userConfirmed:true,
  });
  const folderCandidate={id:'f',loadNo:'LOAD-4501',deliveryDate:date,aliases:[{kind:'bol_number',value:'SYN-4721',source:'business'}]};
  return {readerResult,folderCandidate,folderCandidates:[folderCandidate],readingReady:false,documentDate:date,
    request:{loadNo:folderCandidate.loadNo,kind:'pod'},actualFolder:folderCandidate.loadNo,selectedType:'pod',
    analysis:{fields:{bolNo:'SYN-4721',loadNo:'780105',references:[{kind:'load_number',value:'780105'}]}}};
}

test('signed POD with original, human delivery date and one matching BOL can be reviewed in its folder',()=>{
  const input=scenario(),before=structuredClone(input);
  assert.equal(folderReviewReason(input),'');
  assert.deepEqual(input,before);
  assert.equal(input.readerResult.automaticReading.ready,false);
  input.folderCandidate.aliases=[];input.folderCandidate.stops=[{bolNumber:'SYN-4721'}];
  assert.equal(folderReviewReason(input),'');
});

test('a type choice, foreign source, missing or stale delivery date, or conflicting reference keeps the original for review',()=>{
  const original=scenario();
  for (const change of [
    (input,group)=>{delete group.typeCorrection.delivery;},
    (input,group)=>{group.typeCorrection.origin='machine';},
    (input,group)=>{group.typeCorrection.sourcePage.sourceImageId='other:page-1:original';},
    (input,group)=>{group.fields.deliveryDate.correction.origin='machine';},
    (input,group)=>{group.fields.deliveryDate.correction.documentId='unrelated';},
    (input,group)=>{group.fields.deliveryDate.correction.sourcePage.pageId='other';},
    (input,group)=>{group.fields.bolNumber.candidates[0].evidence[0].quote='DIFFERENT';},
    (input,group)=>{group.fields.bolNumber.status='needs_review';},
    (input,group)=>{group.fields.shipmentNumber.status='needs_review';},
    (input,group)=>{group.fields.loadNumber={status:'supported',value:'780105'};},
    (input,group)=>{group.boundaryReview=true;},
    input=>{input.readerResult.pages[0].observations.pop();},
    input=>{input.readerResult.automaticReading.issues.push('mixed_documents');},
    input=>{input.readerResult.automaticReading.unresolved=['bolNumber'];},
    input=>{input.readerResult.automaticReading.sourceImageId='unrelated:page-1:original';},
    input=>{input.analysis.typeEvidenceV110334={attachmentReview:{required:true}};},
    input=>{input.analysis.fields.bolNo='DIFFERENT';},
    input=>{input.analysis.fields.loadNo='OTHER-6201';},
    input=>{input.analysis.fields.references.push({kind:'load_number',value:'OTHER-6201'});},
    input=>{input.documentDate='2026-10-13';},
    input=>{input.folderCandidate.deliveryDate='2026-10-13';},
    input=>{input.folderCandidate.aliases[0].source='load_info';},
    input=>{input.folderCandidate.brokerIdentityConflict=true;},
    input=>{input.folderCandidate.shipmentAmbiguous=true;},
    input=>{input.folderCandidate.aliases[0].kind='load_number';},
    input=>{input.folderCandidates.push({...input.folderCandidate,loadNo:'OTHER-6201'});},
    input=>{input.folderCandidates=[];},
    input=>{input.actualFolder='OTHER-6201';},
  ]){
    const input=structuredClone(original);
    change(input,input.readerResult.documents[0]);
    assert.ok(folderReviewReason(input),String(change));
  }
});
