import test from 'node:test';
import assert from 'node:assert/strict';
import {documentQueueScope,verifyDocumentQueueScope,stopDocumentScopeKey,createStopDocumentStore,stopDocumentRecovery} from '../../app/operator/pendingStopDocuments.js';

const load={id:'load-1',operator_id:'operator-1'},stop={key:'pickup-1'};
const client=id=>({auth:{getSession:async()=>({data:{session:id?{user:{id}}:null}})}});

test('pending paperwork is isolated by signed-in account, operator, load, stop and purpose',async()=>{
  const scope=await documentQueueScope(client('driver-1'),load,stop,'pickup');
  const key=stopDocumentScopeKey(scope);
  for(const [field,value] of Object.entries({userId:'other',operatorId:'other',loadId:'other',stopKey:'other',purpose:'delivery'})) {
    assert.notEqual(stopDocumentScopeKey({...scope,[field]:value}),key);
  }
  await assert.rejects(()=>documentQueueScope(client(null),load,stop,'pickup'),/Sign in/);
  await assert.rejects(()=>verifyDocumentQueueScope(client('driver-2'),scope),/same account/);
  await verifyDocumentQueueScope(client('driver-1'),scope);
});

test('training drafts have their own account scope and cannot be replayed as a real driver',async()=>{
  const demo={demoPickup:true},scope=await documentQueueScope(demo,load,stop,'pickup');
  assert.equal(scope.userId,'training-demo');
  await verifyDocumentQueueScope(demo,scope);
  await assert.rejects(()=>verifyDocumentQueueScope(client('driver-1'),scope),/same account/);
});

test('unavailable durable storage rejects the save instead of claiming a recovery copy',async()=>{
  const store=createStopDocumentStore({indexedDB:()=>null});
  const scope=await documentQueueScope(client('driver-1'),load,stop,'pickup');
  const row={id:'request-1',file:new File(['page'],'BOL.jpg',{type:'image/jpeg'}),category:'bol'};
  await assert.rejects(()=>store.put(scope,row),/could not save a recovery copy/);
  await assert.rejects(()=>store.saveDraft(scope,{pages:[{original:row.file}]}),/could not save a recovery copy/);
  await assert.rejects(()=>store.replace(scope,row.id,[]),/could not be saved/);
});

test('Finish recovery checks include unsaved scanner pages and ignore deliberately deferred uploads',()=>{
  assert.deepEqual(stopDocumentRecovery([{id:'optional',deferred:true}],null),{pendingFiles:0,retainedFiles:1,scannerPages:0,hasPending:false});
  assert.deepEqual(stopDocumentRecovery([{id:'pending'}],{pages:[{},{}],waiting:[{}]}),{pendingFiles:1,retainedFiles:0,scannerPages:3,hasPending:true});
  assert.deepEqual(stopDocumentRecovery([],{uploadBatch:{parts:[{count:4}]}}),{pendingFiles:0,retainedFiles:0,scannerPages:4,hasPending:true});
});

test('durable finalized files can be reviewed offline while unfinished scanner pages stay protected',()=>{
  const ready={id:'local-original',file:new File(['original'],'BOL.pdf',{type:'application/pdf'}),ready:true,durable:true,queued:true,sha256:'a'.repeat(64)};
  assert.equal(stopDocumentRecovery([ready]).hasPending,false);
  assert.equal(stopDocumentRecovery([{...ready,queued:false}]).hasPending,true,'a local file without a durable send command remains recoverable');
  assert.equal(stopDocumentRecovery([{...ready,durable:false}]).hasPending,true);
  assert.equal(stopDocumentRecovery([{...ready,sha256:''}]).hasPending,true);
  assert.equal(stopDocumentRecovery([ready],{pages:[{}]}).hasPending,true,'finished files cannot hide unfinished scanner pages');
});
