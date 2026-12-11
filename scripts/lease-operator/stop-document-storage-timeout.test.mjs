import test from 'node:test';
import assert from 'node:assert/strict';
import {createStopDocumentStore,stopDocumentScopeKey} from '../../app/operator/pendingStopDocuments.js';

const scope=label=>({userId:'driver',operatorId:'operator',loadId:label,stopKey:'pickup-1',purpose:'pickup'});

function databaseFixture({hangFirstTransaction=false}={}){
  const committed=new Map(),requests=[];
  let transactions=0,aborts=0,closes=0;
  const factory={open(){
    const request={};requests.push(request);
    const db={close(){closes++;},transaction(){
      const hung=hangFirstTransaction&&transactions++===0,changes=[];
      let aborted=false;
      const tx={abort(){aborted=true;aborts++;queueMicrotask(()=>tx.onabort?.());},objectStore(){return {
        put(record){changes.push(()=>committed.set(record.scope,record));},
        delete(key){changes.push(()=>committed.delete(key));},
        get(key){const result={result:committed.get(key)};queueMicrotask(()=>result.onsuccess?.());return result;},
      };}};
      if(!hung)setTimeout(()=>{if(!aborted){changes.forEach(change=>change());tx.oncomplete?.();}},0);
      return tx;
    }};
    request.result=db;
    queueMicrotask(()=>request.onsuccess?.());
    return request;
  }};
  return {factory,committed,requests,get aborts(){return aborts;},get closes(){return closes;}};
}

test('a stalled IndexedDB open rejects, releases its queue and closes a late connection',async()=>{
  const first={},fixture=databaseFixture();let opens=0;
  const store=createStopDocumentStore({timeoutMs:15,indexedDB:()=>({open:()=>++opens===1?first:fixture.factory.open()})});
  const owner=scope('hung-open');
  await assert.rejects(store.readDraft(owner),/could not save a recovery copy/);
  assert.equal(await store.readDraft(owner),null,'the next recovery attempt is no longer stuck behind the first');
  let closed=false;first.result={close(){closed=true;}};first.onsuccess();
  assert.equal(closed,true,'a late success cannot retain a leaked open connection');
});

test('a stalled save aborts atomically and recovery keeps the previous committed pages',async()=>{
  const owner=scope('hung-save'),key=stopDocumentScopeKey(owner),fixture=databaseFixture({hangFirstTransaction:true});
  fixture.committed.set(key,{scope:key,value:{pages:['previous-original']}});
  const store=createStopDocumentStore({timeoutMs:15,indexedDB:()=>fixture.factory});
  const write=store.saveDraft(owner,{pages:['new-page']});
  const restored=store.readDraft(owner);
  await assert.rejects(write,/could not save a recovery copy/);
  assert.deepEqual(await restored,{pages:['previous-original']});
  assert.equal(fixture.aborts,1);
  assert.equal(fixture.closes,1);
  assert.equal(fixture.requests.length,2,'retry obtains a fresh storage connection');
  await store.saveDraft(owner,{pages:['successful-retry']});
  assert.deepEqual(await store.readDraft(owner),{pages:['successful-retry']});
});

test('a stalled explicit discard cannot silently remove a previously saved scan',async()=>{
  const owner=scope('hung-discard'),key=stopDocumentScopeKey(owner),fixture=databaseFixture({hangFirstTransaction:true});
  fixture.committed.set(key,{scope:key,value:{pages:['saved-page']}});
  const store=createStopDocumentStore({timeoutMs:15,indexedDB:()=>fixture.factory});
  await assert.rejects(store.discardDraft(owner),/could not save a recovery copy/);
  assert.deepEqual(await store.readDraft(owner),{pages:['saved-page']});
  assert.equal(fixture.aborts,1);
});
