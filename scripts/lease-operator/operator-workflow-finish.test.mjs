import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createOperatorWorkflowStore} from '../../app/operator/operatorWorkflowStore.js';
import {createOperatorWorkflowQueue,overlayOperatorWorkflowRoute} from '../../app/operator/operatorWorkflowQueue.js';
import {installOperatorDocumentExecutors} from '../../app/operator/operatorWorkflowDocuments.js';
import {confirmOfficeBol} from '../../app/operator/manualPickup.js';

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
  return {db,store,state,reopen,queue:reopen(),client,authority};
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

test('simultaneous Finish taps reuse IDs, and a new sign-in must recover the original pair first',async t=>{
  const {queue,reopen,authority,client,store,state}=fixture(t);
  const [first,again]=await Promise.all([queue.enqueueMailAndFinish(send,{basis}),queue.enqueueMailAndFinish(send,{basis})]);
  assert.equal(first.finish.requestId,again.finish.requestId);
  assert.equal(first.mail.requestId,again.mail.requestId);
  const after=reopen();
  authority.readWorkflowGrant=async()=>({epoch:'new'});
  await assert.rejects(after.enqueueMailAndFinish(send,{basis}),/verify the saved steps/);
  assert.deepEqual(await store.list(scope,'new'),[]);
  await after.arrive('unrelated','other');
  assert.equal((await store.list(scope,'new')).length,1);
  state.online=true;
  client.rpc=async()=>({data:[]});
  assert.equal(await after.recoverVerified(),false);
  await assert.rejects(after.enqueueMailAndFinish(send,{basis}),/verify the saved steps/);
  client.rpc=async name=>{
    assert.equal(name,'rr_lease_open_driver_workspace');
    return {data:[{id:scope.operatorId,driver_user_id:scope.userId,workspace_kind:'leased'}]};
  };
  assert.equal(await after.recoverVerified(),true);
  const recovered=await after.enqueueMailAndFinish(send,{basis});
  assert.equal(recovered.mail.requestId,first.mail.requestId);
  assert.equal(recovered.finish.requestId,first.finish.requestId);
  assert.deepEqual(recovered.finish.dependencies,[first.mail.requestId]);
});

test('legacy duplicate pairs are kept for review across recovery, never replayed',async t=>{
  const {queue,store}=fixture(t);
  const {mail,finish}=await queue.enqueueMailAndFinish(send,{basis});
  const second=await queue.enqueueMailAndFinish({...send,loadId:'different',dedupeKey:'different'}, {basis});
  // Model a database from the older client that stored overlapping requests.
  const db=memoryDb(),conflicting=createOperatorWorkflowStore({indexedDB:db});
  const tx=db.transaction(),commands=tx.objectStore('commands');
  for(const row of [mail,finish]) {
    commands.put(row);
    commands.put({...row,epoch:'other',requestId:row===mail?second.mail.requestId:second.finish.requestId,
      dedupe:'other-'+row.requestId,dependencies:row===mail?[]:[second.mail.requestId]});
  }
  await new Promise(resolve=>{tx.oncomplete=resolve;commands.get(mail.requestId).onsuccess=()=>{};});
  await conflicting.recoverVerified(scope,'current');
  const recovered=await conflicting.list(scope,'current');
  assert.equal(recovered.length,4);
  assert.ok(recovered.every(row=>row.state==='review'&&row.recoveryConflict));
  const late=await conflicting.update(scope,'current',mail.requestId,{state:'sending'});
  assert.equal(late.state,'review');
  assert.equal((await store.list(scope,epoch)).length,4);
});

test('a fresh arrival time and notification status win over the original receipt',()=>{
  const first='2026-12-17T15:00:00Z',corrected='2026-12-17T15:05:00Z';
  const command={kind:'workflow',requestId:'arrival',loadId:'load',stopKey:basis.key,action:'arrive',state:'confirmed',
    occurredAt:first,result:{arrivedAt:first,brokerArrivalNotice:'queued',facilityArrivalNotice:'queued',officeNotice:'queued'}};
  const overlay=stop=>overlayOperatorWorkflowRoute([stop],[command],'load')[0];
  const current={...basis,arrivedAt:corrected,brokerArrivalNotice:'submitted',facilityArrivalNotice:'review',officeNotice:'submitted'};
  assert.deepEqual(overlay(current),current);
  assert.equal(overlay(basis).brokerArrivalNotice,'queued');
  assert.equal(overlay(basis).arrivedAt,first);
  command.result.arrivedAt=corrected;
  assert.equal(overlay({...basis,arrivedAt:first,pendingSync:true,localRequestIds:['arrival']}).arrivedAt,corrected);
});

test('a changed route releases only an implicit arrival order after signed-in confirmation of the earlier stop',async t=>{
  const {queue,store,reopen,client,state}=fixture(t);
  const pair=await queue.enqueueMailAndFinish(send,{basis});
  await store.update(scope,epoch,pair.mail.requestId,{state:'review'});
  const next={...basis,key:'next',workflowRouteVersion:'new-route',arrivalEnabled:true};
  await queue.arrive('load',next.key,{basis:next});
  const after=reopen();
  const apply=client.rpc;
  let route;
  client.rpc=async(name,args)=>name==='rr_lease_driver_route'?{data:route}:apply(name,args);
  after.start();await after.refresh();await after.retry();
  state.online=true;
  const prior={...basis,workflowRouteVersion:'new-route',doneAt:'2026-12-17T14:30:00Z'};
  for(route of [[next],[{...prior,doneAt:null},next],[prior,{...next,workflowDriverVersion:'someone-else'}],
    [prior,{...next,arrivalNeedsReview:true}],[prior,next,next],[{...prior,pickupReopened:true},next],
    [prior,{...next,key:'intermediate'},next],[{...prior,workflowRouteVersion:'route'},next]]){
    await after.retry({force:true});
    assert.deepEqual(state.calls,[]);
    const held=after.overlayRoute('load',[next])[0];
    assert.equal(held.arrivalNeedsReview,true);assert.ok(!held.arrivedAt);
  }
  route=[prior,next];
  await after.checkUpdates({verifyOnly:true});
  assert.deepEqual(state.calls,[]);
  await after.retry({force:true});
  assert.deepEqual(state.calls,['arrive']);
  assert.deepEqual(after.entries().map(e=>e.state),['review','pending','confirmed']);
  state.online=false;
  await after.record('load',next.key,'check_in',{basis:next});
  assert.deepEqual(after.entries().at(-1).dependencies,[]);
  assert.equal(after.entries()[1].dependencies[0],pair.mail.requestId);
});

test('a changed route cannot release an explicit prerequisite',async t=>{
  const {queue,store,client,state}=fixture(t);
  const pair=await queue.enqueueMailAndFinish(send,{basis});
  await store.update(scope,epoch,pair.mail.requestId,{state:'review'});
  const next={...basis,key:'next',workflowRouteVersion:'new-route'};
  await queue.arrive('load',next.key,{basis:next,dependencies:[pair.finish.requestId]});
  const calls=[];
  client.rpc=async name=>{calls.push(name);return {data:[]};};
  queue.start();await queue.refresh();await queue.retry();
  state.online=true;await queue.retry({force:true});
  assert.deepEqual(calls,[]);
  assert.equal(queue.entries().at(-1).state,'pending');
});

test('same route arrival is an independent record, never a release or payment approval',async t=>{
  const {queue,store,client,state}=fixture(t);
  const same={...basis,workflowDriverVersion:'initial',workflowRouteVersion:'initial'};
  const pair=await queue.enqueueMailAndFinish(send,{basis:same});
  await store.update(scope,epoch,pair.mail.requestId,{state:'review'});
  const next={...same,key:'next',arrivalEnabled:true};
  await queue.arrive('load',next.key,{basis:next});
  const apply=client.rpc;
  const prev={...same,terminalWorkflow:true,terminalRules:{awaitBrokerOk:false},
    terminalProgress:{handledAt:'2026-12-17T14:00:00Z'},pods:[{id:'original',original:true}]};
  let route;
  client.rpc=async(name,args)=>name==='rr_lease_driver_route'?{data:route}:apply(name,args);
  queue.start();await queue.refresh();await queue.retry();
  state.online=true;
  for (const patch of [{terminalRules:{}},{terminalRules:{awaitBrokerOk:true}},{terminalProgress:{}},
    {pods:[]},{pods:[{id:'original',rejected:true}]},{pods:[{id:'other'}]},{workflowDriverVersion:'stale'}]){
    route=[{...prev,...patch},next];
    await queue.retry({force:true});
    assert.deepEqual(state.calls,[]);
  }
  route=[prev,next];
  await queue.retry({force:true});
  assert.deepEqual(state.calls,['arrive']);
  assert.deepEqual(queue.entries().map(r=>r.state),['review','pending','confirmed']);
  assert.equal(queue.entries()[1].dependencies[0],pair.mail.requestId);
});

test('only a held delivery with the paired server Finish time releases the phone queue',async t=>{
  for(const change of [null,{requestId:'other'},{stopKey:'other'},{sentParts:1},{doneAt:null},{status:'review'}]){
    const {state,queue}=fixture(t);
    const {finish}=await queue.enqueueMailAndFinish({...send,payload:{...send.payload,finishPacket:true}},{basis});
    queue.register('send',async()=>({status:'office_hold',requestId:finish.requestId,
      stopKey:basis.key,doneAt:finish.occurredAt,sentParts:0,parts:1,...change}));
    queue.start();await queue.refresh();await queue.retry();state.online=true;await queue.retry();
    assert.deepEqual(state.calls,change?[]:['complete']);
    const stop=queue.overlayRoute('load',[basis])[0];
    assert.equal(stop.doneAt,change?undefined:finish.occurredAt);
    assert.notEqual(queue.entries()[0].result?.status,'accepted');
    queue.stop();
  }
});

async function manualPickup(t,kinds=['bol','cargo','seal']){
  const f=fixture(t), {state,client,store}=f;
  const pickup={...basis,key:'pickup-1',kind:'pickup',terminalRules:{awaitBrokerOk:false,sendDocument:true}};
  const files=kinds.map((kind,i)=>({id:'phone'+i,serverId:'file'+i,load_id:'load',is_ready:true,
    is_current:false,operator_visible:true,sha256:String(i+1).repeat(64),attachment_kind:kind,
    kind:kind==='bol'?'bol':'supporting'}));
  const body={purpose:'pickup',stop:pickup,files,recipient:'team@broker.test',cc:'driver@transport.test',
    loadNumber:'A1',finishPacket:true,review:{sentParts:0}};
  const pair=await f.queue.enqueueMailAndFinish({kind:'send',loadId:'load',stopKey:pickup.key,payload:body},{basis:pickup});
  await store.update(scope,epoch,pair.mail.requestId,{state:'review',lastError:'Office review required.'});
  const receipt={status:'accepted',source:'manual',recipient:body.recipient,cc:body.cc,loadId:'load',
    stopKey:pickup.key,operatorId:scope.operatorId,loadNumber:body.loadNumber,jobId:'job',
    routeVersion:'route',driverVersion:'driver',awaitBrokerOk:false,packetIds:files.map(file=>file.serverId),
    bolIds:files.filter(d=>d.kind==='bol').map(d=>d.serverId),handledAt:new Date(state.now-60000).toISOString(),
    sentAt:new Date(state.now+60000).toISOString(),
    files:files.map(d=>({id:d.serverId,sha256:d.sha256,name:d.id,kind:d.attachment_kind}))};
  const calls=[],attempts=[];
  const original=client.rpc;
  client.rpc=async (name,args)=>{
    calls.push([name,args]);
    if(name==='rr_driver_manual_pickup')return {data:state.receipt};
    return original(name,args);
  };
  client.functions={invoke:async (...args)=>{attempts.push(args);throw Error('No mail');}};
  const queue=f.reopen();
  installOperatorDocumentExecutors(queue,{client,requestApi:async(...args)=>{attempts.push(args);throw Error('No upload');}});
  queue.start();await queue.refresh();await queue.retry();state.online=true;
  t.after(()=>assert.deepEqual(attempts,[]));
  return {state,queue,pair,receipt,calls};
}

test('office BOL and two photos release only the saved Finish on reconnect, without resending',async t=>{
  const {state,queue,pair,receipt,calls}=await manualPickup(t);
  await queue.retry();
  assert.deepEqual(queue.entries().map(r=>r.state),['review','pending']);
  state.receipt=receipt;state.now+=60000;
  await queue.retry();
  const [mail,finish]=queue.entries();
  assert.equal(mail.state,'confirmed');assert.equal(mail.result.source,'manual');
  assert.deepEqual(mail.result.documentIds,['phone0']);
  assert.deepEqual(mail.result.serverDocumentIds,['file0']);
  assert.equal(mail.payload.files.length,3);
  assert.equal(finish.state,'confirmed');assert.equal(finish.requestId,pair.finish.requestId);
  assert.equal(finish.occurredAt,pair.finish.occurredAt);
  await queue.retry();await queue.checkUpdates({verifyOnly:true});
  assert.deepEqual(state.calls,['complete']);
  assert.equal(calls.at(-1)[1].p_request_id,pair.finish.requestId);
});

test('office confirmation before a mail packet still checks photo originals without claiming they were emailed',async t=>{
  const {queue,state,receipt}=await manualPickup(t);
  const proof={...receipt,jobId:null,packetIds:null};
  state.receipt={...proof,files:proof.files.slice(0,1)};
  await queue.checkUpdates({verifyOnly:true});
  assert.equal(queue.entries()[0].state,'review');
  state.receipt=proof;state.now+=60000;
  await queue.retry();
  assert.deepEqual(queue.entries()[0].result.documentIds,['phone0']);
  assert.deepEqual(state.calls,['complete']);
});

test('Check status only reads proof, then normal sync can continue a multi-BOL pickup',async t=>{
  const {queue,state,receipt}=await manualPickup(t,['bol','bol','cargo']);
  state.receipt={...receipt,bolIds:['file0']};
  await queue.checkUpdates({verifyOnly:true});
  assert.equal(queue.entries()[0].state,'review');
  state.receipt=receipt;await queue.checkUpdates({verifyOnly:true});
  assert.deepEqual(queue.entries().map(r=>r.state),['confirmed','pending']);
  assert.deepEqual(queue.entries()[0].result.documentIds,['phone0','phone1']);
  assert.deepEqual(state.calls,[]);
  await queue.retry();assert.deepEqual(state.calls,['complete']);
});

test('manual proof is bound to the current driver, broker, stop, originals and clearance policy',async t=>{
  const {queue,state,receipt}=await manualPickup(t);
  for(const change of [{source:'app'},{status:'review'},{routeVersion:'old'},{driverVersion:'old'},
    {operatorId:'other'},{loadId:'other'},{loadNumber:'other'},{stopKey:'other'},{recipient:'other'},
    {cc:'other'},{handledAt:null},{sentAt:null},{awaitBrokerOk:true},{bolIds:['file1']},
    {packetIds:['file0']},{files:receipt.files.map(d=>({...d,sha256:'changed'}))}]){
    state.receipt={...receipt,...change};await queue.checkUpdates({verifyOnly:true});
    assert.equal(queue.entries()[0].state,'review',JSON.stringify(change));
  }
  assert.deepEqual(state.calls,[]);
});

test('office sees broker and BOL names and only confirms the exact preview after explicit consent',async t=>{
  const {receipt}=await manualPickup(t);
  const calls=[],row={loadId:'load',loadNumber:'A1',jobId:'job'};
  const rpc=async(name,args)=>{
    assert.equal(name,'rr_office_manual_pickup');calls.push(args);
    return {data:args.p_confirm?{...receipt,status:'recorded'}:receipt};
  };
  assert.equal(await confirmOfficeBol({rpc},row,()=>false),false);
  assert.equal(calls.length,1);assert.equal(calls[0].p_confirm,null);
  assert.equal(await confirmOfficeBol({rpc},row,prompt=>{
    assert.match(prompt,/team@broker.test/);assert.match(prompt,/phone0/);
    assert.doesNotMatch(prompt,/phone1/);return true;
  }),true);
  assert.deepEqual(calls[2].p_confirm,receipt);
  await assert.rejects(confirmOfficeBol({rpc},{...row,jobId:'wrong'},()=>true),/changed/);
  assert.equal(calls.filter(c=>c.p_confirm).length,1);
});
