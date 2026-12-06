import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,textObservation} from '../../packages/smart-reader-core/src/index.js';
import {applyAutomaticReading} from '../../lib/reader-ai/automatic.js';
import {reconcileSmartReadings} from '../../lib/reader-ai/smartReading.js';
import {confirmDeliveryChoice} from '../../lib/reader-ai/deliveryReview.js';
import {confirmBolChoice} from '../../lib/reader-ai/bolChoices.js';
import {confirmPageField} from '../../packages/smart-reader-core/src/recovery.js';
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

function disputedScenario(value='DX0123',{dateFirst=false,typed=false}={}){
  const box=(text,x,y,width=.13,confidence=.95)=>({text,confidence,box:{x,y,width,height:.013}});
  const observations=[
    [box('Bill f Lading No.: DXO123',.47,.08,.28,.73)],
    [box('Bill',.47,.08,.035),box('Lading No.: DX0123',.52,.08,.22,.77)],
    [box('Bill pf Lading No.',.47,.08,.14),box('DX0123',.67,.08,.1,.76)],
  ].map((cells,i)=>({id:'pass'+i,sourceImageId:documentId+':'+pageId+':pass'+i,lines:[
    box('BILL OF LADING',.37,.04),...cells,box('SHIP FROM',.04,.09),box('SHIP TO',.04,.26),
    box('CUSTOMER ORDER INFORMATION',.3,.42,.33),
  ]}));
  observations.push({id:'original',source:'source-image',sourceImageId,lines:[]});
  const result=readDocument({documentId,pages:[{id:pageId,number:1,observations}]});
  result.automaticReading={ready:false,issues:['delivery_acknowledgement_uncertain']};
  const request=r=>({documentId,groupId:r.documents[0].id,pageId,sourceImageId,userConfirmed:true,expectedRevision:r.reviewRevision});
  const delivery=r=>confirmDeliveryChoice(r,{...request(r),kind:'pod',deliveryDate:date});
  const number=r=>typed?confirmPageField(r,{...request(r),field:'bolNumber',rawValue:value}):confirmBolChoice(r,{...request(r),value});
  const input=scenario();
  input.readerResult=dateFirst?number(delivery(result)):delivery(number(result));
  input.folderCandidate.aliases[0].value=value;
  input.analysis.fields={bolNo:value};
  return input;
}

test('either literal BOL choice can match a unique folder after the driver confirms the original and date',()=>{
  for(const value of ['DX0123','DXO123'])for(const dateFirst of [true,false]){
    const input=disputedScenario(value,{dateFirst}),before=structuredClone(input);
    assert.equal(folderReviewReason(input),'');
    assert.deepEqual(input,before);
    assert.equal(input.readerResult.automaticReading.ready,false);
    input.folderCandidate.aliases=[];
    input.folderCandidate.stops=[{bolNumber:value}];
    assert.equal(folderReviewReason(input),'');
  }
  const typed=disputedScenario('DX0123',{typed:true,dateFirst:true});
  typed.readerResult.documents[0].reference='DX0123';
  assert.ok(folderReviewReason(typed));
});

test('a chosen BOL stays in review without the exact OCR, original and human correction or when identifiers conflict',()=>{
  const original=disputedScenario();
  for(const change of [
    (input,field)=>{field.correction.origin='machine';},
    (input,field)=>{field.correction.confirmed=false;},
    (input,field)=>{field.correction.documentId='other';},
    (input,field)=>{field.correction.groupId='other';},
    (input,field)=>{field.correction.field='loadNumber';},
    (input,field)=>{field.correction.sourcePage.sourceImageId='other:page-1:original';},
    (input,field)=>{field.correction.sourcePage.pageId='other';},
    (input,field)=>{field.correction.sourceQuote='DXO123';},
    (input,field)=>{field.correction.rawValue='DXO123';},
    (input,field)=>{field.correction.evidence.quote='DXO123';},
    (input,field)=>{delete field.correction.evidence;},
    (input,field)=>{field.candidates.pop();},
    (input,field)=>{field.candidates[0].evidence.shift();},
    (input,field)=>{field.candidates[0].labelEvidence=[];},
    (input,field,obs)=>{obs.lines.find(l=>l.text==='Bill').text='Order';},
    (input,field,obs)=>{obs.lines.find(l=>l.text==='Bill').box.y+=.05;},
    (input,field,obs)=>{obs.lines.find(l=>l.id===field.correction.evidence.lineId).text+='7';},
    (input,field,obs)=>{
      obs.sourceImageId=field.correction.evidence.sourceImageId='other:page-1:pass1';
      for(const ref of [...field.candidates[0].evidence,...field.candidates[0].labelEvidence]){
        if(ref.observationId===obs.id)ref.sourceImageId=obs.sourceImageId;
      }
    },
    input=>{input.readerResult.corrections.shift();},
    input=>{input.readerResult.pages[0].observations.pop();},
    input=>{input.readerResult.automaticReading.unresolved=['bolNumber'];},
    input=>{input.readerResult.automaticReading.issues.push('mixed_documents');},
    input=>{input.readerResult.documents[0].fields.loadNumber={status:'supported',value:'OTHER-123'};},
    input=>{input.analysis.fields.bolNo='DXO123';},
    input=>{input.analysis.fields.loadNo='OTHER-123';},
    input=>{input.analysis.fields.references=[{kind:'bol_number',value:'DXO123'}];},
    input=>{input.analysis.fields.references=[{kind:'load_number',value:'OTHER-123'}];},
    input=>{input.folderCandidate.deliveryDate='2026-10-13';},
    input=>{input.folderCandidate.aliases[0].value='DXO123';},
    input=>{input.folderCandidates.push({...input.folderCandidate,loadNo:'OTHER-123'});},
  ]){
    const input=structuredClone(original),field=input.readerResult.documents[0].fields.bolNumber;
    const obs=input.readerResult.pages[0].observations.find(o=>o.id===field.correction.evidence.observationId);
    change(input,field,obs);
    assert.ok(folderReviewReason(input),String(change));
  }
});

function visualPodScenario(){
  const original={id:'original',source:'source-image',sourceImageId,lines:[]};
  const result=readDocument({documentId,pages:[{id:pageId,number:1,observations:[original]}]});
  const ctx={groupId:result.documents[0].id,pageId,sourceImageId,expectedRevision:0,year:2026,
    imageHash:'a'.repeat(64),originalHash:'b'.repeat(64)};
  const values={bolNumber:'SYN-4721',shipper:'Test Warehouse',consignee:'Test Outlet',poNumber:'PO-8899',
    documentDate:'10/13/2026',carrier:'Test Freight',trailerNumber:'117',deliveryDate:'10/14/2026'};
  const pass=i=>({kind:'pod',quality:'readable',mixed:false,delivery:'receiver_signed',
    fields:Object.entries(values).map(([field,value])=>({field,value,location:'top',clear:true,
      quote:field==='bolNumber'?'Lading No.'+(i?'\n':'   ')+value:field==='deliveryDate'&&!i?'Received':field+' '+value}))});
  const reading={...reconcileSmartReadings(pass(0),pass(1)),imageHash:ctx.imageHash};
  const pending=applyAutomaticReading(result,reading,ctx);
  const input=scenario();
  input.analysis.fields={bolNo:values.bolNumber};
  input.readerResult=confirmDeliveryChoice(pending,{...ctx,documentId,expectedRevision:pending.reviewRevision,
    kind:'pod',deliveryDate:date,userConfirmed:true});
  return input;
}

test('two matching visual BOL labels can identify one folder after human POD and delivery date confirmation',()=>{
  const input=visualPodScenario(),before=structuredClone(input);
  assert.equal(folderReviewReason(input),'');
  assert.deepEqual(input,before);
  assert.equal(input.readerResult.automaticReading.ready,false);
  assert.equal(input.readerResult.documents[0].fields.bolNumber.correction.origin,'machine');
  assert.equal(input.readerResult.documents[0].fields.deliveryDate.correction.origin,'human');
  input.folderCandidate.aliases=[];input.folderCandidate.stops=[{bolNumber:'SYN-4721'}];
  assert.equal(folderReviewReason(input),'');
});

test('a visually read BOL cannot override a missing source, date, human decision or conflicting folder',()=>{
  const original=visualPodScenario();
  for (const change of [
    (p,c)=>{delete p.needsDeliveryReview;},
    p=>{p.kind='bol';},p=>{p.filingType='bol';},p=>{p.reportedKind='invoice';},
    p=>{p.method='ocr';},p=>{p.passes=1;},p=>{p.origin='human';},p=>{p.ready=true;},
    p=>{p.pageId='foreign';},p=>{delete p.groupId;},p=>{delete p.documentId;},
    p=>{p.imageHash='f'.repeat(64);},p=>{p.originalHash='f'.repeat(64);},
    p=>{p.revision++;},p=>{p.unresolved.push('bolNumber');},p=>{p.issues.push('mixed_documents');},
    (p,c)=>{c.value='SYN-4921';},(p,c)=>{c.rawValue='SYN-4921';},(p,c)=>{c.confirmed=false;},
    (p,c)=>{c.sourcePage.sourceImageId='foreign';},(p,c)=>{c.sourcePage.originalHash=p.originalHash='';},
    (p,c)=>{c.visualQuotes.pop();},(p,c)=>{c.visualQuotes[0]='Lading No. SYN-47219';},
    (p,c)=>{c.visualQuotes[1]='Order No. SYN-4721';},(p,c)=>{c.visualQuotes[1]='SYN-4721';},
    (p,c,g)=>{g.typeCorrection.origin='machine';},(p,c,g)=>{g.typeCorrection.delivery='pickup_only';},
    (p,c,g)=>{g.fields.deliveryDate.correction.origin='machine';},(p,c,g)=>{delete g.reference;},
    (p,c,g)=>{g.fields.bolNumber.candidates=[{value:'SYN-4722'}];},
    (p,c,g,i)=>{i.readerResult.pages[0].observations=[];},(p,c,g,i)=>{i.documentDate='2026-10-13';},
    (p,c,g,i)=>{i.analysis.fields.loadNo='OTHER-1902';},(p,c,g,i)=>{i.analysis.fields.bolNo='SYN-47210';},
    (p,c,g,i)=>{i.folderCandidates.push({...i.folderCandidate,loadNo:'LOAD-4502'});},
    (p,c,g,i)=>{i.folderCandidate.aliases[0].kind='po_number';},
  ]){
    const input=structuredClone(original),group=input.readerResult.documents[0];
    change(input.readerResult.automaticReading,group.fields.bolNumber.correction,group,input);
    assert.ok(folderReviewReason(input),String(change));
  }
});
