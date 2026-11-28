import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash} from 'node:crypto';
import {completeFolderOriginalReview} from '../../source/src/modules/owneros/folderOriginalReview.js';
import {applyFactsToDocument,mirrorFacts} from '../../source/src/modules/owneros/evidenceStorageV110413.js';
import {acknowledgeReceiverSignature} from '../../lib/documents/podSupersessionV1.js';
import {folderChecklist,pendingFolderScan} from '../../source/src/modules/owneros/smartFolders.js';

const hash=createHash('sha256').update('Synthetic original with receiver acknowledgement').digest('hex');
const binding={folderId:'load:DEMO-900',folderLoadId:'row-900'};
const pending={folderId:binding.folderId,requestedType:'pod',selectedType:'pod'};
const original={type:'other',document_type:'other',load_no:'DEMO-900',local_id:'doc-local',client_document_id:'doc-client',
  local_blob_id:'unaltered-blob',sha256:hash,file_size_bytes:50,folderScanFiling:binding,folderScanReview:pending,
  status:'needs_review',extracted:{folderScanFiling:binding,folderScanReview:pending}};
const store={loads:[{id:'row-900',loadNo:'DEMO-900'}]};
const fields={loadNo:'DEMO-900',date:'2026-11-19',reference:'DEMO-BOL-9',podSigned:true};
const checked=(values=fields,confirmed=true)=>acknowledgeReceiverSignature(applyFactsToDocument(original,'pod',values),confirmed);

test('explicit review of the same original resolves pending once, preserves its file and updates both projections',()=>{
  const next=completeFolderOriginalReview(original,checked(),store);
  assert.ok(!pendingFolderScan(next));
  assert.equal(next.type,'pod');
  assert.equal(next.reviewStatus,'verified');
  for(const key of ['local_id','client_document_id','local_blob_id','sha256','file_size_bytes','folderScanFiling'])assert.deepEqual(next[key],original[key]);
  const business={...store,documents:[{...original,id:original.local_id,localDocumentId:original.local_id,clientDocumentId:original.client_document_id}]};
  mirrorFacts(business,next,true);
  const [mirror]=business.documents;
  assert.equal(business.documents.length,1);
  assert.equal(mirror.status,'verified');
  assert.ok(!pendingFolderScan(mirror));
  assert.equal(mirror.sha256,hash);
  assert.equal(mirror.folderScanFiling.folderLoadId,'row-900');
  const [,,pod]=folderChecklist({reference:'DEMO-900',source:{},completed:true,documents:[mirror],logs:[]});
  assert.equal(pod.files[0],mirror);
  assert.ok(pendingFolderScan(original));
});

test('relabel, stale or absent signature, missing reference, changed file or a recycled load cannot promote an original',()=>{
  assert.throws(()=>completeFolderOriginalReview(original,{...original,type:'pod',document_type:'pod'},store));
  assert.throws(()=>completeFolderOriginalReview(original,checked(fields,false),store),/receiver signature/);
  const unbound=checked();
  unbound.extracted.evidenceFactsV1.receiverAcknowledgement.reviewedAt='older review';
  assert.throws(()=>completeFolderOriginalReview(original,unbound,store),/receiver signature/);
  assert.throws(()=>completeFolderOriginalReview(original,checked({...fields,reference:''}),store),/source details/);
  assert.throws(()=>completeFolderOriginalReview(original,{...checked(),content_hash:'a'.repeat(64)},store),/source details/);
  assert.throws(()=>completeFolderOriginalReview(original,checked({...fields,loadNo:'DEMO-999'}),store),/broker load/);
  assert.throws(()=>completeFolderOriginalReview(original,checked(),{loads:[{id:'new-row',loadNo:'DEMO-900'}]}),/folder changed/);
  assert.throws(()=>completeFolderOriginalReview(original,checked(),{loads:[{id:'row-900',loadNo:'DEMO-900',deleted:true}]}),/folder changed/);
});

test('ordinary document reviews keep existing behavior',()=>{
  const prior={type:'other'},next={type:'other',reviewStatus:'verified'};
  assert.equal(completeFolderOriginalReview(prior,next,store),next);
});
