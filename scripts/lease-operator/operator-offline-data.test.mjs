import test from 'node:test';
import assert from 'node:assert/strict';
import {bindOperatorOfflineScope,currentOperatorOfflineScope,unbindOperatorOfflineScope,
  createOperatorOfflineStore,readStoredOperatorIdentity} from '../../app/operator/operatorOfflineData.js';

const memoryStorage=()=>{const values=new Map();return {getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,String(value)),removeItem:key=>values.delete(key)};};

test('offline identity comes only from the existing signed-in operator session, without copying credentials',()=>{
  const storage=memoryStorage();
  storage.setItem('rememberedEmail','driver@example.test');
  assert.equal(readStoredOperatorIdentity(storage),null);
  storage.setItem('road-ready-leased-operator-v1',JSON.stringify({user:{id:'driver-1',email:'Driver@Example.test'},access_token:'existing-sdk-session',refresh_token:'private-refresh'}));
  assert.deepEqual(readStoredOperatorIdentity(storage),{userId:'driver-1',email:'driver@example.test'});
  storage.removeItem('road-ready-leased-operator-v1');
  assert.equal(readStoredOperatorIdentity(storage),null);
  assert.equal(readStoredOperatorIdentity({getItem(){throw Error('Blocked storage');}}),null);
});

test('a stale viewer cleanup cannot unbind a newer account or workspace',()=>{
  const client={};
  const first=bindOperatorOfflineScope(client,{userId:'driver-1',operatorId:'operator-1'});
  const second=bindOperatorOfflineScope(client,{userId:'driver-1',operatorId:'operator-1'});
  unbindOperatorOfflineScope(client,first);
  assert.equal(currentOperatorOfflineScope(client),second);
  unbindOperatorOfflineScope(client,second);
  assert.equal(currentOperatorOfflineScope(client),null);
});

test('revocation is immediately durable even when the IndexedDB purge fails',async()=>{
  const storage=memoryStorage();
  const store=createOperatorOfflineStore({storage,indexedDB:()=>{throw Error('Offline database stalled');}});
  await assert.rejects(()=>store.forgetUser('driver-1'),/could not save/);
  assert.equal(await store.readMembership('driver-1'),null);
  const reopened=createOperatorOfflineStore({storage,indexedDB:()=>{throw Error('Must not read the blocked cache');}});
  assert.equal(await reopened.readMembership('driver-1'),null);
  assert.deepEqual(await reopened.readSnapshots({userId:'driver-1',operatorId:'operator-1'}),[]);
});

test('blocked IndexedDB open has a bounded failure instead of an endless opening state',async()=>{
  const storage=memoryStorage();
  storage.setItem('rr:operator-offline:account:driver-1',JSON.stringify({epoch:'fixture',blocked:false}));
  const store=createOperatorOfflineStore({storage,indexedDB:()=>({open:()=>({})}),timeoutMs:20});
  const began=Date.now();
  await assert.rejects(()=>store.readMembership('driver-1'),/could not save/);
  assert.ok(Date.now()-began<500);
});

test('a failed tombstone write removes the previous grant and stays blocked after reopening',async()=>{
  const values=memoryStorage();
  const key='rr:operator-offline:account:driver-1';
  values.setItem(key,JSON.stringify({epoch:'old',blocked:false}));
  const storage={...values,setItem(){throw Error('Quota exceeded');}};
  const store=createOperatorOfflineStore({storage,indexedDB:()=>{throw Error('Must not read revoked data');}});
  assert.throws(()=>store.revokeUser('driver-1'),/Quota exceeded/);
  assert.equal(values.getItem(key),null);
  assert.equal(await store.readMembership('driver-1'),null);
  const reopened=createOperatorOfflineStore({storage:values,indexedDB:()=>{throw Error('Must not read the old cache');}});
  assert.equal(await reopened.readMembership('driver-1'),null);
});
