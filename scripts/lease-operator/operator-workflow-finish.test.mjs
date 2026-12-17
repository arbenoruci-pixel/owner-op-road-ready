import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createOperatorWorkflowStore} from '../../app/operator/operatorWorkflowStore.js';
import {createOperatorWorkflowQueue,overlayOperatorWorkflowRoute} from '../../app/operator/operatorWorkflowQueue.js';

// Exercise the production IndexedDB callbacks in Node without browser packages.
// Writes remain private until commit. Injecting a second-insert failure checks
// both command rollback and sequence rollback.
function memoryDb(){
  let data={commands:new Map(),metadata:new Map()};
  const db={close(){},transaction(){
    const staged=structuredClone(data);
    const tx={abort(){tx.aborted=true;},objectStore(name){
      const rows=staged[name];
      const write=row=>rows.set(row.requestId||row.key,row);
      return {
        get:id=>read(()=>rows.get(id)),
        index:field=>({
          get:value=>read(()=>[...rows.values()].find(row=>row[field]===value)),
          getAll:value=>read(()=>[...rows.values()].filter(row=>row[field]===value)),
        }),
        add(row){if(db.failFinish&&row.action==='complete')tx.abort();else write(row);},
        put:write,delete:key=>rows.delete(key),
      };
    }};
    let count=0;
    function read(run){
      count++;
      const request={};
      queueMicrotask(()=>{
        if(!tx.aborted){request.result=structuredClone(run());request.onsuccess();}
        if(--count)return;
        if(tx.aborted)tx.onabort();
        else{data=staged;tx.oncomplete();}
      });
      return request;
    }
    return tx;
  }};
  db.open=()=>{const request={result:db};queueMicrotask(()=>request.onsuccess());return request;};
  return db;
}

const scope={userId:'driver',operatorId:'operator'},epoch='session';
const basis={key:'receiver',kind:'delivery',workflowRouteVersion:'route',workflowDriverVersion:'driver'};
const send={kind:'send',loadId:'load',stopKey:basis.key,dedupeKey:'delivery-mail',
  payload:{purpose:'delivery',recipient:'broker@example.invalid',files:[{id:'original'}]}};
function fixture(t){
  const db=memoryDb(),store=createOperatorWorkflowStore({indexedDB:db});
  const state={online:false,now:Date.parse('2026-12-17T15:00Z'),calls:[]};
  const client={auth:{getSession:async()=>({data:{session:{user:{id:scope.userId}}}})},
    rpc:async(name,args)=>{
      assert.equal(name,'rr_driver_workflow_apply');
      state.calls.push(args.p_action);
      return {data:{requestId:args.p_request_id,stop:{key:args.p_stop_key,
        [args.p_action==='complete'?'doneAt':'arrivedAt']:args.p_occurred_at}}};
    }};
  const authority={readWorkflowGrant:async()=>({epoch}),validateWorkflowGrant:async()=>true};
  function reopen(){
    const queue=createOperatorWorkflowQueue({scope,authority,client,store,makeRequestId:randomUUID,
      events:null,document:null,online:()=>state.online,now:()=>state.now});
    t.after(()=>queue.stop());return queue;
  }
  return {db,store,state,reopen,queue:reopen()};
}

test('mail and Finish commit together, reuse both original IDs, and reject a changed manifest',async t=>{
  const {queue,db,store,state,reopen}=fixture(t);
  const lengths=[];queue.subscribe(()=>lengths.push(queue.entries().length));
  db.failFinish=true;
  await assert.rejects(queue.enqueueMailAndFinish(send,{basis}),/could not save/);
  assert.deepEqual(await store.list(scope,epoch),[]);
  assert.equal(queue.overlayRoute('load',[basis])[0].finishPending,undefined);
  db.failFinish=false;
  const tap=new Date(state.now).toISOString();
  const first=await queue.enqueueMailAndFinish(send,{basis});
  assert.equal(first.mail.sequence,1);
  assert.equal(first.finish.sequence,2);
  assert.deepEqual(first.finish.dependencies,[first.mail.requestId]);
  assert.ok(!lengths.includes(1));
  state.now+=15000;
  const second=await reopen().enqueueMailAndFinish(send,{basis});
  assert.deepEqual(second,first);
  assert.equal(second.finish.occurredAt,tap);
  assert.equal((await queue.record('load',basis.key,'complete',{basis})).localRequestId,first.finish.requestId);
  await assert.rejects(queue.enqueueMailAndFinish({...send,payload:{...send.payload,files:[{id:'different'}]}},{basis}),/changed/);
  assert.equal((await store.list(scope,epoch)).length,2);
});

test('a conflicting prior Finish rolls back a newly staged email',async t=>{
  const {queue,store}=fixture(t);
  const previous=await queue.record('load',basis.key,'complete',{basis});
  await assert.rejects(queue.enqueueMailAndFinish(send,{basis}),/different Finish/);
  const saved=await store.list(scope,epoch);
  assert.deepEqual(saved.map(row=>row.requestId),[previous.localRequestId]);
  assert.equal(queue.list({kind:'send'}).length,0);
});

test('an existing reviewed email can gain Finish once, only on the correct stop and with an accepted receipt',async t=>{
  const {queue,store,state,reopen}=fixture(t);
  const existing=await queue.enqueue(send);
  const ref={loadId:'load',stopKey:basis.key,existingRequestId:existing.requestId};
  await assert.rejects(queue.enqueueMailAndFinish({...ref,loadId:'different'},{basis}),/Review/);
  await store.update(scope,epoch,existing.requestId,{state:'review'});
  await assert.rejects(queue.enqueueMailAndFinish(ref,{basis}),/Review/);
  assert.equal((await store.list(scope,epoch)).length,1);
  await store.update(scope,epoch,existing.requestId,{state:'pending'});
  const pair=await queue.enqueueMailAndFinish(ref,{basis});
  assert.equal(pair.mail.requestId,existing.requestId);
  assert.deepEqual(pair.finish.dependencies,[existing.requestId]);
  const resumed=reopen();
  await resumed.arrive('load','next');
  let accepted=false;
  resumed.register('send',async()=>({status:accepted?'accepted':'unknown'}));
  resumed.start();await resumed.refresh();await resumed.retry();
  state.online=true;await resumed.retry();
  assert.deepEqual(state.calls,[]);
  const pending=resumed.overlayRoute('load',[basis])[0];
  assert.equal(pending.finishPending,true);assert.equal(pending.finishHeld,false);assert.equal(pending.doneAt,undefined);
  accepted=true;
  await resumed.retry();
  assert.deepEqual(state.calls,[],'an ordinary wake preserves transport backoff');
  state.now+=5000;
  await resumed.retry();
  assert.deepEqual(state.calls,['complete','arrive']);
  assert.equal(resumed.overlayRoute('load',[basis])[0].doneAt,pair.finish.occurredAt);
  const duplicate=await resumed.enqueueMailAndFinish(ref,{basis});
  assert.equal(duplicate.finish.requestId,pair.finish.requestId);
  assert.equal(duplicate.finish.state,'confirmed');
});

test('a held or missing original prevents forwarding focus through a dependent mail and Finish',async t=>{
  const {queue}=fixture(t);
  const doc=await queue.enqueue({kind:'document',loadId:'load',stopKey:basis.key});
  const {mail,finish}=await queue.enqueueMailAndFinish(send,{basis});
  assert.deepEqual(mail.dependencies,[doc.requestId]);
  const overlay=rows=>overlayOperatorWorkflowRoute([basis],rows,'load')[0];
  for(const state of ['review','blocked']){
    assert.equal(overlay([{...doc,state},mail,finish]).finishHeld,true);
    assert.equal(overlay([doc,mail,{...finish,state}]).finishHeld,true);
  }
  assert.equal(overlay([mail,finish]).finishHeld,true);
  const pending=overlay([doc,mail,finish]);
  assert.equal(pending.finishHeld,false);
  assert.equal(overlayOperatorWorkflowRoute([pending],[],'load')[0].finishHeld,true);
});

test('an arrival saved as the previous replay releases its lease wakes immediately',{timeout:2000},async t=>{
  const {queue,store,state}=fixture(t);
  function signal(){
    let resolve;
    const promise=new Promise(done=>{resolve=done;});
    return {promise,resolve};
  }
  const releasing=signal(),resume=signal(),finished=signal();
  const release=store.releaseLease;
  let releases=0;
  store.releaseLease=async(...args)=>{
    if(++releases===1){releasing.resolve();await resume.promise;}
    await release(...args);
    if(releases===2)finished.resolve();
  };
  state.online=true;queue.start();await releasing.promise;
  await queue.arrive('load','next');resume.resolve();
  await finished.promise;
  assert.deepEqual(state.calls,['arrive']);
});

test('a stale tab cannot queue a second payer for the same stop and assignment',async t=>{
  const {queue,reopen,store}=fixture(t);
  const stale=reopen();
  await stale.refresh();
  const answer=(kind,routeVersion='route',driverVersion='driver')=>({
    kind,loadId:'load',stopKey:basis.key,dedupeKey:JSON.stringify([kind,'load',basis.key,routeVersion,driverVersion]),
    payload:{routeVersion,driverVersion,...(kind==='lumper_carrier'&&{cents:12345,digest:'d'.repeat(64),mime:'image/jpeg'})},
  });
  const broker=await queue.enqueue(answer('lumper_broker'));
  assert.deepEqual(stale.entries(),[]);
  await assert.rejects(stale.enqueue(answer('lumper_carrier')),/different lumper answer/);
  await store.update(scope,epoch,broker.requestId,{state:'confirmed',result:{payer:'broker'}});
  await assert.rejects(stale.enqueue(answer('lumper_none')),/different lumper answer/);
  const duplicate=await stale.enqueue({...answer('lumper_broker'),dedupeKey:'legacy-broker-key'});
  assert.equal(duplicate.requestId,broker.requestId);
  assert.equal(duplicate.state,'confirmed');
  const carrier=await stale.enqueue(answer('lumper_carrier','updated-route'));
  assert.equal(carrier.sequence,2);
  await assert.rejects(queue.enqueue(answer('lumper_broker','updated-route')),/different lumper answer/);
  const nextDriver=await queue.enqueue(answer('lumper_none','updated-route','replacement-driver'));
  assert.equal(nextDriver.sequence,3);
  assert.deepEqual((await store.list(scope,epoch)).map(row=>row.kind),['lumper_broker','lumper_carrier','lumper_none']);
});
