import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import test from 'node:test';

const runtime=file=>import(pathToFileURL(path.resolve('source/src/modules/'+file)));
const {folderScanRequest,folderScanLabel,folderReviewReason,sameStoredFolder}=await runtime('scan/folderScan.js');
const {buildVaultDocumentV105,migrateBusinessStoreV105}=await runtime('documents/documentFoundationV105.js');
const {planInvoiceSubmission}=await runtime('owneros/invoiceSubmissionV110320.js');
const {buildSmartFolders,folderChecklist}=await runtime('owneros/smartFolders.js');
const ctx={loadNo:'SYN-1001',folderId:'load:SYN-1001',kind:'pod',folderLoadId:'row-1'};
const request=folderScanRequest(ctx);
const load={id:'row-1',loadNo:ctx.loadNo,status:'completed',broker:'Synthetic Broker',gross:300,billingEmail:'test@example.invalid'};
const pending={request,selectedType:'pod',analysis:{type:{id:'other'},confidence:.01},documentDate:'2026-11-17',actualFolder:load.loadNo,readingReady:false};

test('only a folder entry supplies a folder label and requested slot',()=>{
  assert.equal(folderScanRequest({kind:'pod',loadNo:ctx.loadNo}),null);
  assert.equal(folderScanRequest({...ctx,folderId:'shipment:SYN-1001'}),null);
  assert.equal(folderScanLabel(request,'',()=>''),'Load #SYN-1001 · POD');
  assert.equal(folderScanLabel({...request,kind:'auto'},'',()=>''),'Load #SYN-1001 · Add document');
  assert.equal(folderScanLabel(request,'bol',()=>''),'Load #SYN-1001 · Pickup BOL');
  assert.equal(folderScanLabel(folderScanRequest({kind:'auto',shipmentReference:'SYN-A',folderId:'shipment:SYN-A',loadNo:'SYN-A'}),'',()=>''),'Shipment / BOL #SYN-A · Add document');
});

test('a stored folder survives corrections but rejects deletion, replacement or competing rows',()=>{
  assert.equal(sameStoredFolder(request,{loads:[{...load,deliveryDate:'2026-11-19'}]}),true);
  for(const loads of [[],[{...load,deleted:true}],[{...load,id:'replacement'}],[load,{...load,id:'replacement'}]])
    assert.equal(sameStoredFolder(request,{loads}),false);
});

test('an explicit slot, manual selector, OCR guess or unmatched machine reading never establishes POD',()=>{
  for(const analysis of [{},{type:{id:'pod'},confidence:1,userSelectedTypeV11036:'pod'},
    {typeEvidenceV110334:{typeId:'pod',confidence:1},fields:{podSigned:true}}])
    assert.ok(folderReviewReason({...pending,analysis}));
  assert.ok(folderReviewReason({...pending,readingReady:true,machineFolder:null}));
  assert.ok(folderReviewReason({...pending,readingReady:true,machineFolder:{loadNo:'SYN-2002'}}));
  assert.ok(folderReviewReason({...pending,readingReady:true,machineFolder:{loadNo:load.loadNo},analysis:{typeEvidenceV110334:{mixedDocuments:true}}}));
  assert.equal(folderReviewReason({...pending,readingReady:true,machineFolder:{loadNo:load.loadNo}}),'');
  assert.equal(folderReviewReason({...pending,request:null}),'');
});

test('a matching BOL alias cannot override a different broker load confirmed on the page',()=>{
  const folderCandidate={loadNo:load.loadNo,aliases:[{kind:'bol_number',value:'BOL-321'}]};
  const readerResult={automaticReading:{groupId:'g'},documents:[{id:'g',fields:{loadNumber:{status:'confirmed',value:'OTHER-201'}}}]};
  const agreedBol={...pending,readingReady:true,machineFolder:{loadNo:load.loadNo},folderCandidate,readerResult};
  assert.ok(folderReviewReason(agreedBol));
  assert.equal(folderReviewReason({...agreedBol,folderCandidate:{...folderCandidate,aliases:[...folderCandidate.aliases,{kind:'load_number',value:'OTHER-201',source:'contract'}]}}),'');
  assert.ok(folderReviewReason({...pending,readingReady:true,machineFolder:{loadNo:load.loadNo},analysis:{scanMeta:{folderOriginalOnly:true}}}));
});

test('a receipt can be filed when the paper supports its type; conflicting freight stays for review',()=>{
  const receipt={...pending,selectedType:'fuel_receipt',analysis:{typeEvidenceV110334:{typeId:'fuel_receipt',confidence:.90}}};
  assert.equal(folderReviewReason(receipt),'');
  for(const selectedType of ['bol','rate_confirmation','pod'])assert.ok(folderReviewReason({...pending,selectedType,
    readingReady:true,analysis:{fields:{loadNo:'SYN-9999'}},machineFolder:null}));
  assert.ok(folderReviewReason({...receipt,documentDate:''}));
  assert.ok(folderReviewReason({...receipt,analysis:{...receipt.analysis,pageReadingV110328:{unreadablePages:[1]}}}));
});

test('a pending original remains attached through migration and cannot satisfy the invoice planner',()=>{
  const marker={requestedType:'pod',selectedType:'pod',folderId:ctx.folderId,reason:folderReviewReason(pending)};
  const record=buildVaultDocumentV105({
    stored:{localDocument:{local_id:'original-1',client_document_id:'client-1',original_file_name:'synthetic.pdf'}},
    type:{id:'other',label:'Other Document'},fields:{type:'other',folderScanReview:marker,folderScanFiling:{folderId:ctx.folderId,folderLoadId:ctx.folderLoadId}},
    analysis:{needsReview:true},selectedLoadNo:load.loadNo,documentDate:pending.documentDate,userConfirmed:false,
  });
  const store=migrateBusinessStoreV105({loads:[load],documents:[record]},{});
  const doc=store.documents.find(d=>d.id==='original-1');
  assert.equal(doc.canonicalLoadNo,load.loadNo);
  assert.equal(doc.status,'needs_review');assert.equal(doc.type,'other');assert.equal(doc.extracted.folderScanReview.requestedType,'pod');
  const folder=buildSmartFolders({businessStore:store,documents:[doc]}).folders.find(f=>f.reference===load.loadNo);
  assert.ok(folder.documents.some(d=>d.id===doc.id));
  assert.notEqual(folderChecklist(folder).find(r=>r.kind==='pod').status,'saved');
  const rate={type:'rate_confirmation',loadNo:load.loadNo,local_id:'rate-1'};
  assert.throws(()=>planInvoiceSubmission({load,documents:[rate,doc],profile:{carrierName:'Synthetic Carrier'}}),/delivery pages|POD|delivery proof/i);
});

test('scanner entry, back, capture/save and late folder revalidation are wired in the materialized UI',()=>{
  const source=name=>fs.readFileSync('source/src/modules/scan/'+name,'utf8');
  const sheet=source('SmartScanSheetV105.jsx'),intake=source('ScanIntakeV110328.jsx');
  assert.match(sheet,/if\(folderRequest\|\|stage!=='confirm'/);
  assert.match(sheet,/folderRequest && file && !intakeDraftV110328\)setDiscarding\(true\)/);
  assert.match(sheet,/onReady=\{chooseFile\}/);
  assert.match(intake,/contextLabel && pages.length===1 \? pages\[0\]\.file/);
  for(const name of ['ScanIntakeV110328.jsx','v3/CameraAdapterV3.jsx','v3/ReviewScreenV3.jsx','EmailInbox.jsx'])assert.match(source(name),/contextLabel/);
  assert.ok(sheet.indexOf('checkCurrentFolder(currentStore)')<sheet.indexOf('await saveScannedDocument'));
  assert.ok(sheet.indexOf('await persistCaptureAssetsV106')<sheet.indexOf('checkCurrentFolder(filingStore)'));
  assert.ok(sheet.indexOf('checkCurrentFolder(filingStore)')<sheet.indexOf('writeBusinessStore(nextStore)'));
});
