import test from 'node:test';
import assert from 'node:assert/strict';
import {buildSmartFolders,folderChecklist,folderSummary,documentLabel,savedTime,requestedScanFolder,explicitFolderScanCandidates,isRetiredTestScanFolder} from './core.js';
const doc=(id,type,load='',extra={})=>({id,type,loadNo:load,createdAt:1793813639097,...extra});
test('a replacement load with the same reference cannot inherit an original bound to the prior row',()=>{
 const binding={folderId:'load:REUSED-1',folderLoadId:'original-row'};
 const pending=doc('pending','other','REUSED-1',{extracted:{folderScanFiling:binding}});
 const typed=doc('typed','pod','REUSED-1',{folderScanFiling:binding});
 const historical=doc('existing','bol','REUSED-1');
 const present=id=>buildSmartFolders({folders:[{id,loadNo:'REUSED-1'}],documents:[pending,typed,historical]});
 assert.equal(present('original-row').folders[0].documents.length,3);
 const changed=present('replacement-row');
 assert.deepEqual(changed.folders[0].documents.map(d=>d.id),['existing']);
 assert.deepEqual(new Set(changed.unfiled.map(d=>d.id)),new Set(['pending','typed']));
});
test('pending folder originals remain discoverable without satisfying the checklist',()=>{
 const marker={folderId:'load:DONE-1',requestedType:'pod',selectedType:'pod'};
 const pending=doc('pending','other','DONE-1',{extracted:{folderScanReview:marker,evidenceFactsV1:{components:[{kind:'pod'}]}}});
 const ordinary=doc('ordinary','other','DONE-1',{title:'Scale ticket'});
 const [folder]=buildSmartFolders({folders:[{loadNo:'DONE-1',status:'delivered'}],documents:[pending,ordinary]}).folders;
 assert.deepEqual(new Set(folder.documents.map(d=>d.id)),new Set(['pending','ordinary']));
 assert.equal(documentLabel(pending),'POD · Needs review · DONE-1');
 assert.equal(documentLabel({...pending,folderScanReview:{...marker,requestedType:'auto'}}),'Document · Needs review · DONE-1');
 assert.equal(documentLabel(ordinary),'Scale ticket · DONE-1');
 const rows=folderChecklist(folder,[{kind:'pod',status:'ready',sources:[{doc:pending,pages:[1]}]}]);
 for(const row of rows){assert.equal(row.files.length,0);assert.equal(row.status,'missing');}
 const relabelled={...pending,document_type:'pod',repairOverlayApplied:true};
 assert.equal(documentLabel(relabelled),'POD · Needs review · DONE-1');
 assert.equal(folderChecklist({...folder,documents:[relabelled]})[2].status,'missing');
 const verified=doc('verified','pod','DONE-1',{extracted:{podSigned:true},source:'driver_manual_folder'});
 const verifiedRows=folderChecklist({...folder,documents:[verified]},[{kind:'pod',status:'ready',sources:[{doc:verified,pages:[1]}]}]);
 assert.equal(verifiedRows.find(row=>row.kind==='pod').files[0],verified);
 assert.equal(documentLabel(verified),'POD · DONE-1');
});
test('reviewed BOL aliases combine the saved Ratecon and shipment evidence without changing originals or logs',()=>{
 const input={folders:[{loadNo:'31450-11788',status:'completed'}],
  candidates:[{loadNo:'SH045061',shipmentReference:'SH045061',shipmentFiling:true,status:'completed'}],
  reviewedAliases:{SH045061:'31450-11788'},
  documents:[doc('rate','rate_confirmation','31450-11788'),doc('bol','bol','',{shipmentReference:'SH045061'}),doc('pod','pod','',{shipmentReference:'SH045061'})],
  state:{eventsByDay:{'2026-11-04':[{shippingDocs:'SH045061',status:'ON'}],'2026-11-06':[{loadNo:'31450-11788',status:'ON'}]},signatureByDay:{'2026-11-04':{value:'saved-signature'}}}};
 const before=structuredClone(input),result=buildSmartFolders(input),folder=result.folders[0];
 assert.equal(result.folders.length,1);assert.equal(folder.reference,'31450-11788');assert.equal(folder.shipment,false);
 assert.equal(folder.documents.length,3);assert.equal(result.unfiled.length,0);
 assert.deepEqual(folderChecklist(folder).map(row=>row.files.length),[1,2,1]);
 assert.deepEqual(folder.logs.map(l=>l.day),['2026-11-04','2026-11-05','2026-11-06']);
 assert.equal(folder.logs[0].signed,true);assert.deepEqual(input,before);
});
test('conflicting folder ownership or an absent canonical target cannot merge a shipment',()=>{
 const input={folders:[{loadNo:'A'},{loadNo:'B',aliases:[{value:'SHIP',source:'rate_confirmation'}]}],candidates:[{shipmentReference:'SHIP',shipmentFiling:true}],reviewedAliases:{SHIP:'A'},documents:[doc('pod','pod','',{shipmentReference:'SHIP'})]};
 assert.equal(buildSmartFolders(input).folders.find(f=>f.shipment).documents.length,1);
 assert.equal(buildSmartFolders({...input,folders:[],reviewedAliases:{SHIP:'MISSING'}}).folders[0].shipment,true);
});
test('a recorded shipment keeps its POD and folder after completion, without a fabricated broker ID',()=>{
 const documents=[doc('pod','pod','',{documentScope:'shipment',shipmentReference:'39047434'})];
 const candidates=[{shipmentFiling:true,shipmentReference:'39047434',status:'completed',shipmentEventId:'pickup',origin:'Stow, OH',destination:'Marcy, NY'}];
 const original=structuredClone({documents,candidates});
 const result=buildSmartFolders({documents,candidates});
 assert.equal(result.folders.length,1);assert.equal(result.folders[0].completed,true);assert.equal(result.folders[0].loadNo,'');assert.equal(result.folders[0].documents[0].id,'pod');
 assert.deepEqual({documents,candidates},original);
 assert.match(folderSummary(folderChecklist(result.folders[0])),/Ratecon/);
});
test('a new load gets a folder before any documents; fuel remains optional',()=>{
 const f=buildSmartFolders({folders:[{loadNo:'NEW',status:'booked'}]}).folders[0];
 const checks=folderChecklist(f);assert.equal(checks.length,3);assert.equal(checks[0].status,'missing');assert.equal(checks[2].status,'later');assert.ok(!checks.some(r=>r.kind==='fuel_receipt'));
});
test('confirmed aliases combine shipment documents into one canonical folder and conflicting aliases do not',()=>{
 const documents=[doc('pod','pod','',{shipmentReference:'BOL-1'})];
 const candidate={loadNo:'LOAD-1',aliases:[{value:'BOL-1',source:'rate_confirmation'}]};
 let result=buildSmartFolders({candidates:[candidate,{shipmentFiling:true,shipmentReference:'BOL-1',status:'completed'}],documents});
 assert.equal(result.folders.length,1);assert.equal(result.folders[0].documents.length,1);assert.equal(result.folders[0].completed,true);
 result=buildSmartFolders({candidates:[candidate,{...candidate,loadNo:'LOAD-2'}],documents});
 assert.equal(result.folders.find(f=>f.shipment).documents.length,1);
 assert.equal(result.folders.filter(f=>!f.shipment).flatMap(f=>f.documents).length,0);
});
test('unfiled fuel is not attached by date, explicit fuel stays with its load, duplicate bytes show once',()=>{
 const result=buildSmartFolders({folders:[{loadNo:'A'}],documents:[doc('fuel','fuel_receipt'),doc('linked','fuel_receipt','A',{sha256:'hash'}),doc('copy','fuel_receipt','A',{sha256:'hash'})]});
 assert.equal(result.unfiled.length,1);assert.equal(result.folders[0].documents.length,1);
});
test('trip logbooks include intermediate days, keep missing days visible, and never change signed records',()=>{
 const state={activeDriverId:'d1',eventsByDay:{'2026-11-01':[{loadNo:'A',status:'ON'}],'2026-11-03':[{loadNo:'A',status:'ON'}]},signatureByDay:{'2026-11-01':{value:'signed'}},teamLogbooksByDriverId:{d2:{eventsByDay:{'2026-11-02':[{loadNo:'B'}]}}}};
 const before=structuredClone(state),f=buildSmartFolders({folders:[{loadNo:'A'}],state}).folders[0];
 assert.deepEqual(f.logs.map(l=>l.day),['2026-11-01','2026-11-02','2026-11-03']);assert.equal(f.logs[0].signed,true);assert.equal(f.logs[1].available,false);assert.deepEqual(state,before);
});
test('recent undated scans keep their saved order and readable POD reference',()=>{
 const fresh=doc('p','pod','',{shipmentReference:'39047434'}),older=doc('o','pod','',{createdAt:1,documentDate:'2030-01-01'});
 assert.ok(savedTime(fresh)>savedTime(older));assert.equal(documentLabel(fresh),'POD · 39047434');
});
test('reviewed missing multi-stop evidence remains partial even when a POD exists',()=>{
 const d=doc('p','pod','A'),folder=buildSmartFolders({folders:[{loadNo:'A',status:'delivered'}],documents:[d]}).folders[0];
 const rows=folderChecklist(folder,[{kind:'pod',status:'missing',sources:[{doc:d,pages:[1]}]}]);
 assert.equal(rows.find(r=>r.kind==='pod').status,'partial');assert.match(folderSummary(rows),/POD/);
});
test('adding POD or fuel inside a chosen folder carries that explicit choice; ratecon identity stays source-backed',()=>{
 const candidates=[{loadNo:'BOL1',shipmentFiling:true}];
 assert.equal(requestedScanFolder({loadNo:'BOL1',shipmentReference:'BOL1'},'pod',candidates),'BOL1');
 assert.equal(requestedScanFolder({loadNo:'BOL1',shipmentReference:'BOL1'},'fuel_receipt',candidates),'BOL1');
 assert.equal(requestedScanFolder({loadNo:'BOL1',shipmentReference:'BOL1'},'rate_confirmation',candidates),'');
 assert.equal(requestedScanFolder({loadNo:'BOL1',shipmentReference:'BOL1'},'pod',[{...candidates[0],shipmentAmbiguous:true}]),'');
 assert.equal(requestedScanFolder(null,'fuel_receipt',candidates),'');
});
test('duplicate bytes cannot hide explicit filing and stay deduplicated within each destination',()=>{
 const documents=[doc('unfiled','pod','',{sha256:'same'}),doc('filed-a','pod','A',{sha256:'same'}),doc('copy-a','pod','A',{sha256:'same'}),doc('filed-b','pod','B',{sha256:'same'})];
 const before=structuredClone(documents);
 for(const ordered of [documents,[...documents].reverse()]){
  const result=buildSmartFolders({folders:[{loadNo:'A'},{loadNo:'B'}],documents:ordered});
  assert.equal(result.unfiled.length,1);
  assert.equal(result.unfiled[0].id,'unfiled');
  for(const f of result.folders){assert.equal(f.documents.length,1);assert.equal(f.documents[0].loadNo,f.reference);}
 }
 assert.deepEqual(documents,before);
});
test('form-only logbooks remain available without changing driver selection or saved signatures',()=>{
 const state={activeDriverId:'d1',formByDay:{'2026-11-01':{loadNo:'A'}},signatureByDay:{'2026-10-31':{value:'signed'}},teamLogbooksByDriverId:{d2:{formByDay:{'2026-11-02':{loadNo:'A'}},signatureByDay:{'2026-11-02':{value:'other-signed'}}}}};
 const before=structuredClone(state),folder=buildSmartFolders({folders:[{loadNo:'A'}],state}).folders[0];
 const own=folder.logs.find(l=>l.driverId==='d1'),other=folder.logs.find(l=>l.driverId==='d2');
 assert.equal(own.day,'2026-11-01');assert.equal(own.available,true);assert.equal(own.canOpen,true);assert.equal(own.signed,false);
 assert.equal(other.available,true);assert.equal(other.canOpen,false);assert.equal(other.signed,true);
 assert.deepEqual(state,before);
});
test('shipment originals without evaluated evidence remain reviewable, never falsely complete',()=>{
 const input={candidates:[{shipmentFiling:true,shipmentReference:'SHIP-44',status:'completed'}],documents:[doc('unsigned','pod','',{shipmentReference:'SHIP-44',podSigned:false,needs_review:true})]};
 const before=structuredClone(input),folder=buildSmartFolders(input).folders[0],pod=folderChecklist(folder).find(r=>r.kind==='pod');
 assert.equal(pod.status,'review');assert.equal(pod.detail,'Saved · check details');assert.equal(pod.files[0].id,'unsigned');assert.deepEqual(input,before);
});

test('explicit saved folder is available for evidence only without granting dispatch authority',()=>{
 const store={loads:[{id:'manual-a',loadNo:'MANUAL-1',status:'booked',broker:'Saved broker',origin:'A, IL',destination:'B, OH',stops:[{type:'delivery',city:'B'}],instructionGuide:{secret:'must not copy'}}]};
 const before=structuredClone(store),base=[{loadNo:'SOURCE-1',sourceKinds:['guide']}];
 for(const type of ['bol','pod','fuel_receipt','invoice']){
  const candidates=explicitFolderScanCandidates({loadNo:'MANUAL-1'},type,base,store);
  assert.equal(candidates.length,2);assert.equal(requestedScanFolder({loadNo:'MANUAL-1'},type,candidates),'MANUAL-1');
  const saved=candidates[1];assert.equal(saved.id,'manual-a');assert.equal(saved.broker,'Saved broker');assert.equal(saved.active,false);
  assert.deepEqual(saved.sourceKinds,['explicit_saved_folder']);assert.equal(saved.instructionGuide,undefined);assert.equal(saved.source,undefined);
  assert.notEqual(saved.stops,store.loads[0].stops);assert.deepEqual(base,[{loadNo:'SOURCE-1',sourceKinds:['guide']}]);
 }
 for(const type of ['rate_confirmation','load_tender','other','driver_license'])assert.equal(explicitFolderScanCandidates({loadNo:'MANUAL-1'},type,base,store),base);
 assert.equal(explicitFolderScanCandidates(null,'pod',base,store),base);
 assert.equal(explicitFolderScanCandidates({loadNo:'DOES-NOT-EXIST'},'pod',base,store),base);
 assert.equal(explicitFolderScanCandidates({loadNo:'MANUAL-1',shipmentReference:'MANUAL-1'},'pod',base,store),base);
 assert.deepEqual(store,before);
});
test('explicit filing refuses duplicate saved identities, deleted rows, and ambiguous shipment candidates',()=>{
 const context={loadNo:'ABC-123'},base=[];
 for(const loads of [[{loadNo:'ABC-123'},{loadNo:'ABC123'}],[{loadNo:'ABC-123',deletedAt:123}],[{loadNo:'ABC-123',shipmentAmbiguous:true}],[{loadNo:'ABC-123',status:'removed'}]])assert.equal(explicitFolderScanCandidates(context,'pod',base,{loads}),base);
 const ambiguous=[{loadNo:'ABC-123',shipmentFiling:true,shipmentAmbiguous:true}];
 assert.equal(explicitFolderScanCandidates(context,'pod',ambiguous,{loads:[{loadNo:'ABC-123'}]}),ambiguous);
 assert.equal(requestedScanFolder(context,'pod',ambiguous),'');
 assert.equal(requestedScanFolder(context,'pod',[{loadNo:'ABC-123'},{loadNo:'ABC123'}]),'');
 const established=[{loadNo:'ABC-123',id:'real-source',sourceKinds:['guide']}];
 assert.equal(explicitFolderScanCandidates(context,'pod',established,{loads:[{loadNo:'ABC-123'}]}),established);
});
test('completed saved folders remain completed in the explicit evidence picker',()=>{
 const [candidate]=explicitFolderScanCandidates({loadNo:'DONE'},'fuel_receipt',[],{loads:[{loadNo:'DONE',status:'paid'}]});
 assert.equal(candidate.status,'completed');assert.equal(candidate.active,false);assert.equal(requestedScanFolder({loadNo:'DONE'},'fuel_receipt',[candidate]),'DONE');
});

test('save-time revalidation rejects a removed, renamed, duplicated, or replaced explicit folder',()=>{
 const context={loadNo:'MANUAL-1'},load={id:'original-folder',loadNo:'MANUAL-1'};
 const [selected]=explicitFolderScanCandidates(context,'pod',[],{loads:[load]});
 const stillSame=loads=>explicitFolderScanCandidates(context,'pod',[],{loads}).some(c=>c.loadNo===selected.loadNo&&c.id===selected.id);
 assert.equal(stillSame([{...load,status:'delivered'}]),true);
 assert.equal(stillSame([]),false);assert.equal(stillSame([{...load,loadNo:'MANUAL-2'}]),false);
 assert.equal(stillSame([load,{...load,id:'duplicate'}]),false);
 assert.equal(stillSame([{...load,id:'replacement-folder'}]),false);
});

test('explicit evidence choices reject competing source aliases and canonical/shipment mismatches',()=>{
 const context={loadNo:'MANUAL-1'},store={loads:[{loadNo:'MANUAL-1'}]},base=[{loadNo:'SOURCE-1',aliases:[{value:'MANUAL-1',source:'rate_confirmation'}]}];
 assert.equal(explicitFolderScanCandidates(context,'pod',base,store),base);
 assert.equal(requestedScanFolder(context,'pod',[...base,{loadNo:'MANUAL-1'}]),'');
 assert.equal(requestedScanFolder({loadNo:'REF1',shipmentReference:'REF1'},'pod',[{loadNo:'REF1'}]),'');
 assert.equal(requestedScanFolder({loadNo:'REF1'},'pod',[{loadNo:'REF1',shipmentFiling:true,shipmentReference:'REF1'}]),'');
 assert.equal(requestedScanFolder({loadNo:'REF1',shipmentReference:'OTHER'},'pod',[{loadNo:'REF1',shipmentFiling:true,shipmentReference:'REF1'}]),'');
 assert.equal(requestedScanFolder({loadNo:'REF1',shipmentReference:'REF1'},'pod',[{loadNo:'REF1',shipmentFiling:true,shipmentReference:'REF1'}]),'REF1');
});

test('save revalidation rejects new source ambiguity while allowing newly established same-load authority',()=>{
 const context={loadNo:'MANUAL-1'},store={loads:[{id:'saved',loadNo:'MANUAL-1'}]};
 const [currentFolder]=explicitFolderScanCandidates(context,'pod',[],store);
 const revalidate=fresh=>requestedScanFolder(context,'pod',fresh.some(c=>c.loadNo===currentFolder.loadNo)?fresh:[currentFolder,...fresh]);
 assert.equal(revalidate([]),'MANUAL-1');
 assert.equal(revalidate([{loadNo:'OTHER',aliases:[{value:'MANUAL-1',source:'rate_confirmation'}]}]),'');
 assert.equal(revalidate([{loadNo:'MANUAL-1',sourceKinds:['guide']}]),'MANUAL-1');
 assert.equal(revalidate([{loadNo:'MANUAL-1'},{loadNo:'MANUAL1'}]),'');
 assert.equal(revalidate([{loadNo:'MANUAL-1',shipmentFiling:true}]),'');
});

test('same stable original with partial checksum metadata appears once in either projection order',()=>{
 const local={local_id:'existing-local',client_document_id:'existing-client',type:'other',load_no:'A',original_file_name:'existing.pdf'};
 const business={id:'existing-local',clientDocumentId:'existing-client',type:'rate_confirmation',loadNo:'A',sha256:'a'.repeat(64),title:'Verified Ratecon'};
 const before=structuredClone({local,business});
 for(const documents of [[local,business],[business,local]]){
  const folders=buildSmartFolders({folders:[{loadNo:'A'}],documents}).folders;
  assert.equal(folders[0].documents.length,1);assert.equal(folders[0].documents[0].sha256,business.sha256);
  assert.equal(folders[0].documents[0].title,'Verified Ratecon');assert.equal(folders[0].documents[0].original_file_name,'existing.pdf');
 }
 assert.deepEqual({local,business},before);
});
test('conflicting checksums for one stable original remain distinct and never hide another folder association',()=>{
 const one=doc('same','pod','A',{clientDocumentId:'stable',sha256:'a'.repeat(64)}),two={...one,sha256:'b'.repeat(64)};
 for(const documents of [[one,two],[two,one]]){
  const model=buildSmartFolders({folders:[{loadNo:'A'},{loadNo:'B'}],documents:[...documents,{...one,loadNo:'B'}]});
  assert.equal(model.folders.find(f=>f.reference==='A').documents.length,2);assert.equal(model.folders.find(f=>f.reference==='B').documents.length,1);
 }
 const unknown={...one};delete unknown.sha256;
 assert.equal(buildSmartFolders({folders:[{loadNo:'A'}],documents:[one,two,unknown]}).folders[0].documents.length,3,'an ambiguous checksum-free projection is not silently assigned to either conflicting original');
});

test('owner-requested archived 2021 scan disappears from load list without touching the PDF',()=>{
 const orphan={reference:'1741530',shipment:false,origin:'',destination:'',logs:[],documents:[{id:'old-packet',fileName:'scanned-document.pdf',date:'2021-10-23'}]};
 const built=buildSmartFolders({folders:[{loadNo:'1741530',status:'unknown'}],documents:[{id:'old-packet',fileName:'scanned-document.pdf',date:'2021-10-23',load_no:'1741530'}]});
 assert.equal(built.folders.length,1);
 assert.equal(isRetiredTestScanFolder(built.folders[0]),true,'Archived 2021 BOL is retired');
 const before=structuredClone(orphan);
 assert.equal(isRetiredTestScanFolder(orphan),true);
 assert.deepEqual(orphan,before,'source document remains intact');
 assert.equal(isRetiredTestScanFolder({...orphan,reference:'1741531'}),false);
 assert.equal(isRetiredTestScanFolder({...orphan,logs:[{day:'2021-10-23'}]}),false);
 assert.equal(isRetiredTestScanFolder({...orphan,documents:[...orphan.documents,{id:'another'}]}),false);
 assert.equal(isRetiredTestScanFolder({...orphan,documents:[{...orphan.documents[0],date:'2026-11-08'}]}),false);
 assert.equal(isRetiredTestScanFolder({...orphan,origin:'Dayton, MN'}),false);
});
