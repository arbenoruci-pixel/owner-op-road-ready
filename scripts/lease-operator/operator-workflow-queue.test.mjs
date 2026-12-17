import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {workflowArrivalQueue} from '../../app/operator/operatorWorkflowArrivals.js';
import {createOperatorWorkflowQueue,overlayOperatorWorkflowRoute,bindOperatorWorkflowQueue,getOperatorWorkflowQueue,unbindOperatorWorkflowQueue} from '../../app/operator/operatorWorkflowQueue.js';
import {createOperatorWorkflowStore,workflowJson} from '../../app/operator/operatorWorkflowStore.js';
import {driverLoadProgress} from '../../app/operator/driverLoadProgress.js';
import {stepAlerts} from '../../app/operator/operatorWorkflowIssues.js';
import {noLumperCommand,queueNoLumper,replayNoLumper,lumperConnectionLost,lumperAnswerCommand,queueBrokerPaid,replayBrokerPaid} from '../../app/operator/operatorNoLumper.js';
import {queueStopMail} from '../../app/operator/operatorWorkflowDocuments.js';
import {stopDocumentStore} from '../../app/operator/pendingStopDocuments.js';
import {finishHold,pendingStopFinish} from '../../app/operator/stopFinish.js';

const copy=value=>structuredClone(value);
function durableMemory(){
  const rows=new Map(),leases=new Map();let sequence=0;
  return {rows,failAppend:false,failAcknowledgement:false,
    async list(scope,epoch){return [...rows.values()].filter(row=>row.userId===scope.userId&&row.operatorId===scope.operatorId&&row.epoch===epoch&&row.state!=='archived').map(copy).sort((a,b)=>a.sequence-b.sequence);},
    async append(scope,epoch,input){
      if(this.failAppend)throw Error('Storage full');
      const current=await this.list(scope,epoch),existing=rows.get(input.requestId)||current.find(row=>row.dedupeKey===input.dedupeKey);
      if(existing){
        if(existing.userId!==scope.userId||existing.operatorId!==scope.operatorId||existing.epoch!==epoch||existing.signature!==input.signature)throw Error('Different saved step');
        return copy(existing);
      }
      const predecessor=current.filter(row=>row.loadId===input.loadId&&row.state!=='confirmed').at(-1);
      const row={...copy(input),...scope,epoch,sequence:++sequence,id:input.requestId,
        dependencies:[...new Set([...input.dependencies,...(predecessor?[predecessor.requestId]:[])])]};
      rows.set(row.requestId,row);return copy(row);
    },
    async update(scope,epoch,id,changes){
      if(changes.state==='confirmed'&&this.failAcknowledgement){this.failAcknowledgement=false;throw Error('Acknowledgement storage interrupted');}
      const row=rows.get(id);assert.equal(row.userId,scope.userId);assert.equal(row.operatorId,scope.operatorId);assert.equal(row.epoch,epoch);
      rows.set(id,{...row,...copy(changes)});return copy(rows.get(id));
    },
    async acquireLease(scope,epoch,owner){const key=JSON.stringify([scope,epoch]);if(leases.has(key)&&leases.get(key)!==owner)return false;leases.set(key,owner);return true;},
    async releaseLease(scope,epoch,owner){const key=JSON.stringify([scope,epoch]);if(leases.get(key)===owner)leases.delete(key);},
    async hasRecoverable(scope,epoch){return [...rows.values()].some(row=>row.userId===scope.userId&&row.operatorId===scope.operatorId&&(row.epoch!==epoch||row.state==='blocked'));},
    async recoverVerified(scope,epoch){let count=0;for(const [id,row] of rows)if(row.userId===scope.userId&&row.operatorId===scope.operatorId){rows.set(id,{...row,epoch,...(row.state==='blocked'?{state:'pending'}:{})});count++;}return count;},
  };
}
function fixture(t,options={}){
  const scope={userId:'driver-a',operatorId:'operator-a'},store=options.store||durableMemory();
  const state={epoch:'grant-a',allowed:true,online:false,userId:scope.userId,liveMember:true,membershipReads:0,now:Date.parse('2026-12-11T18:00:00Z'),calls:[],receipts:new Map(),stops:new Map()};
  const authority={
    async readWorkflowGrant(input){return state.allowed&&input.userId===scope.userId&&input.operatorId===scope.operatorId?{...scope,epoch:state.epoch}:null;},
    async validateWorkflowGrant(input,epoch){return state.allowed&&epoch===state.epoch&&input.userId===scope.userId&&input.operatorId===scope.operatorId;},
    async readSnapshot(){return {value:[{key:'pickup',workflowRouteVersion:'route-a',workflowDriverVersion:'driver-a'}]};},
  };
  const client={auth:{getSession:async()=>({data:{session:{user:{id:state.userId}}}})},rpc:async(name,args)=>{
    if(name==='rr_lease_open_driver_workspace'){state.membershipReads++;return {data:state.liveMember?[{id:scope.operatorId,workspace_kind:'leased',driver_user_id:scope.userId}]:[]};}
    assert.equal(name,'rr_driver_workflow_apply');state.calls.push(copy(args));
    if(options.rpc)return options.rpc(args,state);
    if(state.receipts.has(args.p_request_id))return {data:copy(state.receipts.get(args.p_request_id)),error:null};
    const key=args.p_load_id+':'+args.p_stop_key,stop=state.stops.get(key)||{key:args.p_stop_key,terminalProgress:{}};
    if(args.p_action==='arrive')stop.arrivedAt=stop.arrivedAt||args.p_occurred_at;
    const field={check_in:'checkedInAt',handled:'handledAt',broker_ok:'brokerOkAt'}[args.p_action];
    if(field)stop.terminalProgress[field]=stop.terminalProgress[field]||args.p_occurred_at;
    if(args.p_action==='complete')stop.doneAt=stop.doneAt||args.p_occurred_at;
    if(args.p_action.startsWith('sent:')){stop.terminalProgress.manuallySentAt=args.p_occurred_at;stop.terminalProgress.manuallySentDocumentId=args.p_action.slice(5);}
    state.stops.set(key,stop);
    const data={requestId:args.p_request_id,action:args.p_action,stop:copy(stop)};state.receipts.set(args.p_request_id,data);
    return {data,error:null};
  }};
  const create=()=>createOperatorWorkflowQueue({scope,store,authority,client,online:()=>state.online,now:()=>state.now,makeRequestId:randomUUID,events:null,document:null,operationTimeoutMs:1000});
  const queue=create();t.after(()=>queue.stop());
  return {queue,create,store,authority,client,state,scope};
}
async function replay(queue){queue.start();await queue.refresh();await queue.retry({force:true});await queue.retry({force:true});}

test('the normal stop advances only after a durable save and preserves first tap time across reload',async t=>{
  const {queue,create,store,state}=fixture(t);
  const arrived=await queue.arrive('load-a','pickup',{notifyBroker:true});
  assert.equal(arrived.arrivedAt,'2026-12-11T18:00:00.000Z');assert.equal(arrived.localOnly,true);
  assert.equal(arrived.brokerArrivalNotice,undefined);assert.equal(state.calls.length,0);
  const first=queue.entries()[0];state.now+=30*60000;
  await queue.arrive('load-a','pickup',{notifyBroker:true});assert.equal(queue.entries().length,1);
  const reopened=create();t.after(()=>reopened.stop());await reopened.refresh();
  assert.equal(reopened.entries()[0].requestId,first.requestId);assert.equal(reopened.entries()[0].occurredAt,first.occurredAt);
  state.online=true;await replay(reopened);
  assert.equal(state.calls.length,1);assert.equal(state.calls[0].p_occurred_at,first.occurredAt);
  assert.equal(store.rows.get(first.requestId).state,'confirmed');
  const route=reopened.overlayRoute('load-a',[{key:'pickup'}]);assert.equal(route[0].localOnly,undefined);
});

test('storage failure never projects an unsaved driver step or sends it to the server',async t=>{
  const {queue,store,state}=fixture(t);store.failAppend=true;
  await assert.rejects(queue.record('load-a','pickup','handled'),/Storage full/);
  assert.deepEqual(queue.entries(),[]);assert.equal(state.calls.length,0);
  const unavailable=createOperatorWorkflowStore({indexedDB:()=>null});
  await assert.rejects(unavailable.list({userId:'a',operatorId:'b'},'epoch'),/could not save/);
});

test('tap timestamps precede asynchronous cache and durability checks',async t=>{
  const {queue,state}=fixture(t);
  const instant=new Date(state.now).toISOString();
  const pending=queue.record('load-a','pickup','check_in');state.now+=60000;
  const result=await pending;assert.equal(result.terminalProgress.checkedInAt,instant);
  const captured=new Date(state.now).toISOString();
  const document=queue.enqueue({kind:'document',loadId:'load-a',stopKey:'pickup',payload:{id:'photo'}});state.now+=60000;
  assert.equal((await document).occurredAt,captured);
});

test('a lost server response retries the same request and original time after reopen',async t=>{
  let lost=true;
  const f=fixture(t,{rpc:(args,state)=>{
    if(!state.receipts.has(args.p_request_id))state.receipts.set(args.p_request_id,{requestId:args.p_request_id,stop:{key:args.p_stop_key,terminalProgress:{handledAt:args.p_occurred_at}}});
    if(lost){lost=false;throw Error('Connection lost after commit');}
    return {data:state.receipts.get(args.p_request_id)};
  }});
  await f.queue.record('load-a','pickup','handled');f.state.online=true;
  f.queue.start();await f.queue.refresh();await f.queue.retry({force:true});
  const request=f.queue.entries()[0];assert.equal(f.state.receipts.size,1);
  f.queue.stop();f.state.now+=86400000;const reopened=f.create();t.after(()=>reopened.stop());await replay(reopened);
  assert.equal(reopened.entries()[0].state,'confirmed');assert.equal(f.state.receipts.size,1);
  assert.ok(f.state.calls.every(call=>call.p_request_id===request.requestId&&call.p_occurred_at===request.occurredAt));
});

test('file, reviewed send, completion and the next stop replay in order while another load can continue',async t=>{
  const {queue,state}=fixture(t);let sendReady=false;const order=[];
  const document=await queue.enqueue({kind:'document',loadId:'load-a',stopKey:'pickup',payload:{id:'page-a'}});
  const send=await queue.enqueue({kind:'send',loadId:'load-a',stopKey:'pickup',payload:{documentIds:[document.requestId]}});
  await queue.record('load-a','pickup','complete');await queue.arrive('load-a','delivery');await queue.arrive('load-b','pickup');
  queue.register('document',async()=>{order.push('document');return {id:'server-document'};});
  queue.register('send',async()=>{order.push('send');if(!sendReady)throw Error('Network unavailable');return {status:'accepted'};});
  state.online=true;await replay(queue);
  assert.equal(queue.list({kind:'document'})[0].state,'confirmed');assert.equal(queue.list({kind:'send'})[0].state,'pending');
  assert.deepEqual(state.calls.map(call=>[call.p_load_id,call.p_stop_key,call.p_action]),[['load-b','pickup','arrive']]);
  assert.ok(queue.list({loadId:'load-a'}).find(row=>row.action==='complete').dependencies.includes(send.requestId));
  sendReady=true;await queue.retry({force:true});
  assert.deepEqual(state.calls.map(call=>[call.p_load_id,call.p_stop_key,call.p_action]),[['load-b','pickup','arrive'],['load-a','pickup','complete'],['load-a','delivery','arrive']]);
  assert.equal(order[0],'document');assert.equal(queue.entries().every(row=>row.state==='confirmed'),true);
});

for(const [purpose,category,count] of [['pickup','bol',7],['delivery','pod',1]]){
  test(`${purpose} Finish with ${count} pending ${category.toUpperCase()} file${count===1?'':'s'} survives reload and submits once`,async t=>{
    const {queue,create,client,state}=fixture(t);
    const load={id:'load-a',load_number:'sample'},stop={key:purpose,kind:purpose,workflowRouteVersion:'route-a',workflowDriverVersion:'driver-a'};
    bindOperatorWorkflowQueue(client,queue);t.after(()=>unbindOperatorWorkflowQueue(client));
    t.mock.method(stopDocumentStore,'touch',async()=>{});
    const files=[];
    for(let i=0;i<count;i++){
      const id=randomUUID();
      await queue.enqueue({kind:'document',loadId:load.id,stopKey:stop.key,requestId:id,payload:{id,category,purpose}});
      files.push({id,workflowRequestId:id,load_id:load.id,attachment_kind:category,pendingSync:true});
    }
    const packet={load,stop,purpose,files,recipient:'broker@example.invalid',cc:purpose==='pickup'?'office@example.invalid':''};
    const mail=await queueStopMail(client,packet);
    assert.equal(mail.status,'queued');
    // Simulate the original pickup's implicit dependency and delivery's explicit one.
    const options={basis:stop,...(purpose==='delivery'&&{dependencies:[mail.requestId]})};
    const firstTap=new Date(state.now).toISOString();
    const receipt=await queue.record(load.id,stop.key,'complete',options);
    assert.equal(receipt.doneAt,undefined);
    assert.equal(receipt.pendingSync,true);
    assert.ok(receipt.localRequestIds.includes(receipt.localRequestId));
    const saved=pendingStopFinish(queue,load.id,stop,receipt);
    assert.equal(saved?.requestId,receipt.localRequestId);
    assert.deepEqual(saved.dependencies,[mail.requestId]);
    assert.ok(!pendingStopFinish(queue,load.id,stop,{...receipt,localRequestId:mail.requestId}));
    assert.ok(!pendingStopFinish(queue,load.id,stop,{...receipt,localRequestIds:[]}));
    assert.ok(!pendingStopFinish(queue,load.id,stop,{...receipt,key:'another-stop'}));
    assert.ok(!pendingStopFinish(queue,'another-load',stop,receipt));
    assert.equal(finishHold(queue.entries(),saved),null);

    state.now+=60000;
    const reopened=create();t.after(()=>reopened.stop());await reopened.refresh();
    bindOperatorWorkflowQueue(client,reopened);
    const current=reopened.overlayRoute(load.id,[stop])[0];
    assert.equal(pendingStopFinish(reopened,load.id,current)?.requestId,saved.requestId);
    assert.ok(!pendingStopFinish(reopened,load.id,{...current,workflowDriverVersion:'another-driver'}));
    assert.ok(!pendingStopFinish(reopened,load.id,{...current,workflowRouteVersion:'replacement'}));
    assert.equal((await queueStopMail(client,packet)).requestId,mail.requestId);
    await assert.rejects(queueStopMail(client,{...packet,recipient:'changed@example.invalid'}),/already saved/);
    assert.equal((await reopened.record(load.id,stop.key,'complete',options)).localRequestId,saved.requestId);
    assert.equal(reopened.list({kind:'send'}).length,1);
    assert.equal(reopened.list({action:'complete'}).length,1);
    const uploads=[],submissions=[];
    reopened.register('document',async row=>{uploads.push(row.requestId);return {id:randomUUID()};});
    state.online=true;await replay(reopened);
    assert.deepEqual(uploads,files.map(file=>file.id));
    assert.equal(state.calls.length,0);
    assert.equal(reopened.overlayRoute(load.id,[stop])[0].doneAt,undefined);
    reopened.register('send',async row=>{submissions.push(row.requestId);return {status:'accepted'};});
    await reopened.retry({force:true});await reopened.retry({force:true});
    assert.deepEqual(submissions,[mail.requestId]);
    assert.deepEqual(state.calls.map(call=>[call.p_request_id,call.p_action,call.p_occurred_at]),[[saved.requestId,'complete',firstTap]]);
    const confirmed=reopened.overlayRoute(load.id,[stop])[0];
    assert.equal(confirmed.doneAt,firstTap);
    assert.ok(!pendingStopFinish(reopened,load.id,confirmed));
  });
}

for(const previous of ['broker_ok','document']){
  test(`delivery Finish recognizes an implicit ${previous} dependency without a queued email`,async t=>{
    const {queue,state}=fixture(t);
    const stop={key:'delivery',kind:'delivery'};
    if(previous==='broker_ok')await queue.record('load-a',stop.key,'broker_ok',{basis:stop,payload:{confirmed:true}});
    else await queue.enqueue({kind:'document',loadId:'load-a',stopKey:stop.key,payload:{id:'pod'}});
    assert.ok(!pendingStopFinish(queue,'load-a',queue.overlayRoute('load-a',[stop])[0]));
    const receipt=await queue.record('load-a',stop.key,'complete',{basis:stop});
    assert.equal(receipt.doneAt,undefined);
    assert.equal(pendingStopFinish(queue,'load-a',stop,receipt)?.requestId,receipt.localRequestId);
    queue.register('document',async()=>({id:'filed-pod'}));
    state.online=true;await replay(queue);
    assert.equal(queue.list({kind:'send'}).length,0);
    assert.deepEqual(state.calls.map(call=>call.p_action),previous==='broker_ok'?['broker_ok','complete']:['complete']);
    assert.ok(queue.overlayRoute('load-a',[stop])[0].doneAt);
  });
}

test('a held BOL is the reason for a pending Finish even through an intervening broker email',async t=>{
  const {queue,state}=fixture(t);
  const stop={key:'pickup',kind:'pickup'};
  const bol=await queue.enqueue({kind:'document',loadId:'load-a',stopKey:stop.key,payload:{id:'bol'}});
  await queue.enqueue({kind:'send',loadId:'load-a',stopKey:stop.key,dependencies:[bol.requestId]});
  const receipt=await queue.record('load-a',stop.key,'complete',{basis:stop});
  queue.register('document',async()=>{throw Object.assign(Error('Check the saved BOL'),{reviewRequired:true});});
  queue.register('send',async()=>({status:'accepted'}));
  state.online=true;await replay(queue);
  const held=finishHold(queue.entries(),pendingStopFinish(queue,'load-a',stop,receipt));
  assert.equal(held?.requestId,bol.requestId);
  assert.equal(held.lastError,'Check the saved BOL');
  assert.equal(queue.list({kind:'send'})[0].attempts,0);
  assert.equal(state.calls.length,0);
});

test('a rejected Finish stays in review even when the original phone receipt is still visible',async t=>{
  const {queue,state}=fixture(t,{rpc:()=>({error:{code:'22023',message:'Stop assignment changed'}})});
  const stop={key:'pickup',kind:'pickup'};
  await queue.enqueue({kind:'document',loadId:'load-a',stopKey:stop.key,payload:{id:'bol'}});
  const receipt=await queue.record('load-a',stop.key,'complete',{basis:stop});
  queue.register('document',async()=>({id:'filed-bol'}));
  state.online=true;await replay(queue);
  assert.equal(queue.list({requestId:receipt.localRequestId})[0].state,'review');
  const current=queue.overlayRoute('load-a',[stop])[0];
  assert.equal(current.doneAt,undefined);
  assert.ok(!pendingStopFinish(queue,'load-a',current));
  assert.ok(!pendingStopFinish(queue,'load-a',stop,receipt));
  assert.equal(state.calls.length,1);
});

test('document cleanup follows durable server acknowledgement and survives acknowledgement-storage failure',async t=>{
  const {queue,store,state}=fixture(t);let bytesRemain=true,cleanups=0,uploads=0;
  await queue.enqueue({kind:'document',loadId:'load-a',stopKey:'pickup',payload:{id:'original-a'}});
  queue.register('document',async()=>{uploads++;assert.equal(bytesRemain,true);return {id:'server-document',sha256:'a'.repeat(64)};},
    {confirmed:async command=>{assert.equal(store.rows.get(command.requestId).state,'confirmed');cleanups++;bytesRemain=false;}});
  store.failAcknowledgement=true;state.online=true;queue.start();await queue.refresh();await queue.retry({force:true});
  if(queue.entries()[0].state!=='confirmed'){
    assert.equal(bytesRemain,true);assert.equal(cleanups,0);await queue.retry({force:true});
  }
  assert.equal(queue.entries()[0].state,'confirmed');assert.equal(cleanups,1);assert.ok(uploads>=1);
});

test('an unmounted queue retains original bytes and resumes only its acknowledged cleanup on the next mount',async t=>{
  const {queue,create,state}=fixture(t);let cleanups=0,uploads=0;
  await queue.enqueue({kind:'document',loadId:'load-a',stopKey:'pickup',payload:{id:'original-a'}});
  queue.register('document',async()=>{uploads++;queue.stop();return {id:'server-original'};},{confirmed:async()=>{cleanups++;}});
  state.online=true;queue.start();await queue.refresh();await queue.retry({force:true});
  assert.equal(queue.entries()[0].state,'confirmed');assert.equal(cleanups,0);
  const reopened=create();t.after(()=>reopened.stop());
  reopened.register('document',async()=>{throw Error('Already acknowledged documents must not upload again');},
    {confirmed:async(_command,_result,context)=>{assert.equal(await context.isCurrent(),true);cleanups++;}});
  await replay(reopened);assert.equal(cleanups,1);assert.equal(uploads,1);assert.equal(reopened.entries()[0].cleanupDone,true);
});

test('a new account grant cannot revive old pending work and an unauthenticated replay makes no mutation',async t=>{
  const {queue,create,state}=fixture(t);await queue.record('load-a','pickup','check_in');
  state.online=true;state.userId='different-driver';await replay(queue);assert.equal(state.calls.length,0);
  state.allowed=false;await queue.refresh();assert.equal(queue.entries().length,0);
  state.allowed=true;state.epoch='new-login';state.userId='driver-a';const reopened=create();t.after(()=>reopened.stop());await replay(reopened);
  assert.equal(reopened.entries().length,0);assert.equal(state.calls.length,0);
});

test('same-account pending work can be recovered only after fresh server membership verification',async t=>{
  const {queue,create,state}=fixture(t);await queue.record('load-a','pickup','handled');const original=queue.entries()[0];
  state.epoch='new-login';const reopened=create();t.after(()=>reopened.stop());await reopened.refresh();
  assert.equal(reopened.entries().length,0);assert.equal(await reopened.recoverVerified(),false);assert.equal(state.membershipReads,0);
  state.online=true;state.liveMember=false;assert.equal(await reopened.recoverVerified(),false);assert.equal(reopened.entries().length,0);
  state.liveMember=true;assert.equal(await reopened.recoverVerified(),true);
  assert.equal(reopened.entries()[0].requestId,original.requestId);assert.equal(reopened.entries()[0].occurredAt,original.occurredAt);
  assert.equal(reopened.entries()[0].epoch,'new-login');await replay(reopened);assert.equal(state.calls[0].p_request_id,original.requestId);
  const reads=state.membershipReads;assert.equal(await reopened.recoverVerified(),false);assert.equal(state.membershipReads,reads);
});

test('a route conflict holds dependent commands and cannot create a broker-send success',async t=>{
  const {queue,state}=fixture(t,{rpc:()=>({error:{code:'22023',message:'Stop assignment changed'}})});
  await queue.arrive('load-a','pickup');await queue.record('load-a','pickup','check_in');
  state.online=true;await replay(queue);assert.equal(state.calls.length,1);
  assert.equal(queue.entries()[0].state,'review');assert.equal(queue.entries()[1].state,'pending');
  assert.equal(queue.entries()[0].result,undefined);
});

test('switching accounts during one replay prevents the next saved operation from sending',async t=>{
  const {queue,state}=fixture(t,{rpc:(args,current)=>{
    current.userId='different-driver';return {data:{requestId:args.p_request_id,stop:{key:args.p_stop_key,arrivedAt:args.p_occurred_at}}};
  }});
  await queue.arrive('load-a','pickup');await queue.record('load-a','pickup','check_in');state.online=true;await replay(queue);
  assert.equal(state.calls.length,1);assert.equal(queue.entries()[1].state,'pending');
});

test('manual-send evidence resolves its exact confirmed document without changing saved intent',async t=>{
  const {queue,state}=fixture(t);const serverId=randomUUID(),localId=randomUUID();
  const document=await queue.enqueue({kind:'document',requestId:localId,loadId:'load-a',stopKey:'pickup',payload:{id:localId}});
  await queue.record('load-a','pickup','sent:'+localId,{payload:{confirmed:true,documentRequestId:document.requestId}});
  queue.register('document',async()=>({id:serverId}));state.online=true;await replay(queue);
  assert.equal(state.calls[0].p_action,'sent:'+serverId);assert.equal(state.calls[0].p_payload.documentRequestId,undefined);
  assert.equal(queue.list({kind:'workflow'})[0].action,'sent:'+localId);
});

test('a second active tab cannot send concurrently with the first lease owner',async t=>{
  let unblock;const paused=new Promise(resolve=>{unblock=resolve;});
  const {queue,create,state}=fixture(t,{rpc:async args=>{await paused;return {data:{requestId:args.p_request_id,stop:{key:args.p_stop_key,arrivedAt:args.p_occurred_at}}};}});
  await queue.arrive('load-a','pickup');state.online=true;queue.start();
  for(let i=0;i<30&&state.calls.length===0;i++)await new Promise(resolve=>setTimeout(resolve,2));
  assert.equal(state.calls.length,1);
  const second=create();t.after(()=>second.stop());await replay(second);assert.equal(state.calls.length,1);
  unblock();await queue.retry();assert.equal(queue.entries()[0].state,'confirmed');
});

test('an unchanged refresh keeps its snapshot identity and stale acknowledged routes cannot replace newer server progress',async t=>{
  const {queue}=fixture(t);await queue.refresh();const initial=queue.snapshot();await queue.refresh();assert.equal(queue.snapshot(),initial);
  const command={kind:'workflow',loadId:'load-a',stopKey:'pickup',sequence:1,action:'handled',state:'confirmed',occurredAt:'2026-12-11T19:00:00Z',payload:{routeVersion:'route-a'},result:{key:'pickup',arrivedAt:'2026-12-11T18:00:00Z',terminalProgress:{handledAt:'2026-12-11T19:00:00Z'}}};
  const projected=overlayOperatorWorkflowRoute([{key:'pickup',workflowRouteVersion:'route-a',terminalProgress:{handledAt:'2026-12-11T19:05:00Z'}}],[command],'load-a');
  assert.equal(projected[0].terminalProgress.handledAt,'2026-12-11T19:05:00Z');
  const changed=overlayOperatorWorkflowRoute([{key:'pickup',workflowRouteVersion:'route-b',terminalProgress:{}}],[command],'load-a');
  assert.equal(changed[0].terminalProgress.handledAt,undefined);
});

test('foreign account document references, unowned dependencies and secrets fail before saving',async t=>{
  const {queue}=fixture(t);
  await assert.rejects(queue.enqueue({kind:'document',loadId:'load-a',stopKey:'pickup',payload:{scope:{userId:'other',operatorId:'operator-a'}}}),/different workspace/);
  await assert.rejects(queue.enqueue({kind:'send',loadId:'load-a',stopKey:'pickup',payload:{},dependencies:['missing']}),/unavailable/);
  assert.throws(()=>workflowJson({access_token:'secret'}),/credentials/);
  assert.throws(()=>workflowJson({file:new Blob(['original'])}),/document bytes/);
  assert.equal(queue.entries().length,0);
  const wrapper={};bindOperatorWorkflowQueue(wrapper,queue);const replacement={};bindOperatorWorkflowQueue(wrapper,replacement);
  unbindOperatorWorkflowQueue(wrapper,queue);assert.equal(getOperatorWorkflowQueue(wrapper),replacement);
});

test('Check updates verifies a held document without re-uploading it or releasing a different original',async t=>{
  const {queue,store,state}=fixture(t);
  const original=await queue.enqueue({kind:'document',loadId:'load-a',stopKey:'delivery',payload:{id:'pod-a'}});
  const unverified=await queue.enqueue({kind:'document',loadId:'load-b',stopKey:'delivery',payload:{id:'pod-b'}});
  let uploads=0,reads=0,cleanup=0;
  queue.register('document',async()=>{uploads++;throw Object.assign(Error('POD not acknowledged'),{reviewRequired:true});},{
    reconcile:async row=>{reads++;return row.requestId===original.requestId?{id:'verified-pod'}:null;},
    confirmed:async()=>{cleanup++;}
  });
  state.online=true;await replay(queue);
  assert.equal(store.rows.get(original.requestId).state,'review');assert.equal(uploads,2);
  await queue.checkUpdates();
  assert.equal(store.rows.get(original.requestId).state,'confirmed');
  assert.equal(store.rows.get(unverified.requestId).state,'review');
  assert.equal(uploads,2);assert.equal(reads,2);assert.equal(cleanup,1);
});

test('banner check verifies held evidence without replaying mail, pending steps or blocked work',async t=>{
  const {queue,state,store}=fixture(t);
  const held=await queue.enqueue({kind:'document',loadId:'load-a',stopKey:'delivery',payload:{id:'pod-a'}});
  const send=await queue.enqueue({kind:'send',loadId:'load-b',stopKey:'pickup'});
  const blocked=await queue.enqueue({kind:'workflow',loadId:'load-c',stopKey:'delivery',action:'complete'});
  await queue.enqueue({kind:'workflow',loadId:'load-d',stopKey:'pickup',action:'arrive'});
  store.rows.get(held.requestId).state='review';
  store.rows.get(blocked.requestId).state='blocked';
  let uploads=0,sends=0,checks=0;
  queue.register('document',async()=>{uploads++;},{reconcile:async()=>{checks++;return null;}});
  queue.register('send',async()=>{sends++;});
  await replay(queue);
  state.online=true;
  await queue.checkUpdates({verifyOnly:true});
  assert.equal(state.membershipReads,0);assert.equal(state.calls.length,0);
  assert.equal(checks,1);assert.equal(uploads,0);assert.equal(sends,0);
  assert.equal(store.rows.get(send.requestId).state,'pending');
  assert.equal(store.rows.get(held.requestId).state,'review');
  assert.equal(store.rows.get(blocked.requestId).state,'blocked');
});

test('retirement accepts only retired practice IDs verified for this driver and grant and never starts replay',async t=>{
  const {queue,state,scope,store}=fixture(t);
  const loads=[
    {id:'practice-a',load_number:'TEST-70299718-1212',status:'cancelled'},
    {id:'practice-b',load_number:'TEST-70299718-1212-R2',status:'closed'},
    {id:'practice-c',load_number:'1234',broker_rules:{testOnly:true},status:'delivered'},
    {id:'active',load_number:'TEST-live',status:'assigned'},
    {id:'real',load_number:'70299718',status:'cancelled'},
    {id:'mixed',load_number:'TEST-100',status:'cancelled'},
    {id:'other',load_number:'TEST-OTHER',status:'cancelled',operator_id:'another-operator'},
  ].map(load=>({operator_id:scope.operatorId,...load}));
  for(const load of loads){
    const row=await queue.enqueue({kind:'workflow',loadId:load.id,stopKey:'delivery-1',action:'complete'});
    store.rows.get(row.requestId).state='review';
  }
  loads.push({...loads[5],status:'assigned'});
  let archives=0;
  store.retireTestLoads=async(input,epoch,ids)=>{
    assert.deepEqual(input,scope);assert.equal(epoch,state.epoch);
    assert.deepEqual([...ids],['practice-a','practice-b','practice-c']);
    archives++;
    for(const row of store.rows.values())if(ids.has(row.loadId))row.state='archived';
    return ids.size;
  };
  await replay(queue);state.online=true;
  assert.equal(await queue.retireTestLoads(loads),3);
  assert.equal(await queue.retireTestLoads(loads),0);
  assert.equal(archives,1);assert.equal(state.calls.length,0);
  assert.deepEqual(queue.entries().map(row=>row.loadId),['active','real','mixed','other']);
  assert.equal(await queue.retireTestLoads([{...loads[0],id:'missing'}]),0);
  state.epoch='next-login';
  assert.equal(await queue.retireTestLoads([{...loads[0],id:'active'}]),0);
  assert.equal(archives,1);
});

test('dismiss and restore change only a held reminder, persist on reopen, and never release dependent work',async t=>{
  const {queue,state,store,create}=fixture(t);
  const held=await queue.enqueue({kind:'document',loadId:'actual',stopKey:'delivery',payload:{id:'doc1'}});
  const later=await queue.enqueue({kind:'send',loadId:'actual',stopKey:'delivery'});
  const blocked=await queue.enqueue({kind:'workflow',loadId:'other',stopKey:'pickup',action:'arrive'});
  Object.assign(store.rows.get(held.requestId),{state:'review',lastError:'No receipt'});
  store.rows.get(blocked.requestId).state='blocked';
  const before=copy(store.rows.get(held.requestId));
  let sends=0;
  queue.register('send',async()=>{sends++;});
  await replay(queue);state.online=true;
  assert.equal(await queue.dismissAlert('unknown'),false);
  assert.equal(await queue.dismissAlert(later.requestId),false);
  assert.equal(await queue.dismissAlert(held.requestId),true);
  assert.equal(await queue.dismissAlert(held.requestId),false);
  assert.equal(await queue.dismissAlert(blocked.requestId),true);
  assert.equal(store.rows.get(blocked.requestId).state,'blocked');
  assert.deepEqual(store.rows.get(held.requestId),{...before,alertDismissed:true});
  assert.deepEqual(store.rows.get(later.requestId),later);
  assert.equal(sends,0);assert.equal(state.calls.length,0);assert.equal(state.membershipReads,0);
  queue.stop();
  assert.equal(await queue.restoreAlert(held.requestId),false);
  state.online=false;
  const reopened=create();t.after(()=>reopened.stop());await replay(reopened);
  assert.equal(reopened.list({requestId:held.requestId})[0].alertDismissed,true);
  assert.equal(await reopened.restoreAlert(held.requestId),true);
  assert.deepEqual(store.rows.get(held.requestId),{...before,alertDismissed:false});
  state.allowed=false;
  assert.equal(await reopened.dismissAlert(held.requestId),false);
  assert.equal(store.rows.get(held.requestId).alertDismissed,false);
  assert.equal(await reopened.restoreAlert(blocked.requestId),false);
});

test('Finish without dependencies stays active through a phone restart or a held receipt',async t=>{
  const {queue,state}=fixture(t);
  const stop={key:'delivery',kind:'delivery',pods:[{id:'pod'}]};
  const receipt=await queue.record('load-a',stop.key,'complete',{basis:stop});
  const [command]=queue.entries();
  assert.deepEqual(command.dependencies,[]);
  assert.equal(receipt.doneAt,undefined);
  assert.equal(receipt.finishPending,true);
  const legacy={...receipt,doneAt:command.occurredAt,terminalProgress:{completedAt:command.occurredAt}};
  for(const status of ['pending','sending','review','blocked']){
    const [current]=overlayOperatorWorkflowRoute([legacy],[{...command,state:status}],'load-a');
    assert.equal(current.doneAt,undefined);
    assert.equal(current.terminalProgress.completedAt,undefined);
    assert.equal(current.finishPending,true);
    assert.equal(driverLoadProgress({load_type:'FREIGHT',status:'picked_up'},[current]).finished,false);
  }
  const serverTime='2026-12-11T18:04:12.100Z';
  assert.equal(queue.overlayRoute('load-a',[{...legacy,doneAt:serverTime}])[0].doneAt,serverTime);
  state.online=true;await replay(queue);
  const [confirmed]=queue.overlayRoute('load-a',[legacy]);
  assert.equal(confirmed.doneAt,command.occurredAt);
  assert.ok(!confirmed.finishPending);
});

const delivery={key:'delivery',kind:'delivery',workflowRouteVersion:'route-a',workflowDriverVersion:'driver-a'};
const none={hasLumper:'no',payer:'none',amount:'',file:null};
test('offline No lumper saves once, survives restart and replays before mail and Finish',async t=>{
  const {queue,scope,state,client,create,store}=fixture(t);
  const load={id:'load-a',operator_id:scope.operatorId};
  for(const answer of [{...none,hasLumper:'yes'},{...none,payer:'carrier'},{...none,amount:'30'},{...none,file:{size:1}}]){
    await assert.rejects(queueNoLumper(queue,load,delivery,answer),/Confirm/);
  }
  await assert.rejects(queueNoLumper(queue,{...load,operator_id:'other'},delivery,none),/Confirm/);
  store.failAppend=true;
  await assert.rejects(queueNoLumper(queue,load,delivery,none),/Storage full/);
  assert.equal(noLumperCommand(queue,load,delivery),null);
  store.failAppend=false;
  const saved=await queueNoLumper(queue,load,delivery,none);
  assert.equal((await queueNoLumper(queue,load,delivery,none)).requestId,saved.requestId);
  const mail=await queue.enqueue({kind:'send',loadId:load.id,stopKey:delivery.key});
  const finish=await queue.record(load.id,delivery.key,'complete',{basis:delivery});
  assert.deepEqual(mail.dependencies,[saved.requestId]);
  assert.equal(finish.doneAt,undefined);
  const events=[],original=client.rpc;
  client.rpc=async(name,args)=>{
    if(name==='rr_lease_driver_route')return {data:[delivery]};
    if(name==='rr_driver_delivery_lumper_save'){
      events.push('none');
      assert.equal(args.p_amount_cents,0);assert.equal(args.p_payer,'none');assert.equal(args.p_base64,null);
      return {data:{load_id:load.id,stop_key:delivery.key,payer:'none',amount_cents:0,document_id:null}};
    }
    if(name==='rr_driver_workflow_apply')events.push(args.p_action);
    return original(name,args);
  };
  const reopened=create();t.after(()=>reopened.stop());
  reopened.register('lumper_none',replayNoLumper);
  reopened.register('send',async()=>{events.push('mail');return {status:'accepted'};});
  state.online=true;await replay(reopened);
  assert.deepEqual(events,['none','mail','complete']);
  assert.equal(noLumperCommand(reopened,load,delivery).state,'confirmed');
  assert.equal(noLumperCommand(reopened,load,{...delivery,workflowDriverVersion:'replacement'}),null);
  assert.ok(reopened.overlayRoute(load.id,[delivery])[0].doneAt);
});

for(const conflict of ['paid report','driver reassignment']){
  test('a dismissed '+conflict+' conflict remains visible and blocks Finish',async t=>{
    const {queue,scope,state,client}=fixture(t),load={id:'load-a',operator_id:scope.operatorId};
    const saved=await queueNoLumper(queue,load,delivery,none);
    await queue.record(load.id,delivery.key,'complete',{basis:delivery});
    const original=client.rpc;let writes=0;
    client.rpc=async(name,args)=>{
      if(name==='rr_lease_driver_route')return {data:[conflict==='paid report'?delivery:{...delivery,workflowDriverVersion:'other'}]};
      if(name==='rr_driver_delivery_lumper_save'){writes++;return {error:{code:'23505',message:'Existing receipt'}};}
      return original(name,args);
    };
    queue.register('lumper_none',replayNoLumper);
    state.online=true;await replay(queue);
    assert.equal(writes,conflict==='paid report'?1:0);
    assert.equal(noLumperCommand(queue,load,delivery).state,'review');
    assert.equal(await queue.dismissAlert(saved.requestId),true);
    const {blocking,issues}=stepAlerts(queue.entries(),scope,[load]);
    assert.equal(issues.length,0);
    assert.deepEqual(blocking.map(row=>row.requestId),[saved.requestId]);
    assert.equal(state.calls.length,0);
    assert.equal(queue.overlayRoute(load.id,[delivery])[0].doneAt,undefined);
  });
}

test('only transport failures enable offline lumper fallback',()=>{
  assert.equal(lumperConnectionLost({code:'42501',status:403}),false);
  assert.equal(lumperConnectionLost({code:'23505',status:409}),false);
  assert.equal(lumperConnectionLost({status:0}),true);
  assert.equal(lumperConnectionLost({code:'OPERATOR_REQUEST_UNCONFIRMED'}),true);
});

test('offline Broker paid survives restart behind one pending POD and before mail and Finish',async t=>{
  const {queue,scope,state,client,create}=fixture(t);
  const load={id:'load-a',operator_id:scope.operatorId};
  const form={hasLumper:'yes',payer:'broker',amount:'693.45',file:{size:200}};
  await assert.rejects(queueBrokerPaid(queue,load,delivery,{...form,payer:'carrier'}),/Confirm/);
  await assert.rejects(queueBrokerPaid(queue,load,{...delivery,doneAt:'closed'},form),/Confirm/);
  const pod=await queue.enqueue({kind:'document',loadId:load.id,stopKey:delivery.key,payload:{purpose:'delivery'}});
  const answer=await queueBrokerPaid(queue,load,delivery,form);
  assert.equal(answer.kind,'lumper_broker');
  assert.deepEqual(answer.dependencies,[pod.requestId]);
  assert.equal(noLumperCommand(queue,load,delivery),null);
  assert.equal((await queueBrokerPaid(queue,load,delivery,form)).requestId,answer.requestId);
  assert.deepEqual(answer.payload,{routeVersion:'route-a',driverVersion:'driver-a'});
  await assert.rejects(queueNoLumper(queue,load,delivery,none),/different/);
  const mail=await queue.enqueue({kind:'send',loadId:load.id,stopKey:delivery.key});
  assert.deepEqual(mail.dependencies,[answer.requestId]);
  await queue.record(load.id,delivery.key,'complete',{basis:delivery});
  const events=[],original=client.rpc;
  client.rpc=async(name,args)=>{
    if(name==='rr_lease_driver_route')return {data:[delivery]};
    if(name==='rr_driver_delivery_lumper_save'){
      events.push('broker');
      assert.equal(args.p_amount_cents,0);assert.equal(args.p_payer,'broker');assert.equal(args.p_base64,null);
      return {data:{load_id:load.id,stop_key:delivery.key,payer:'broker',amount_cents:0,document_id:null}};
    }
    if(name==='rr_driver_workflow_apply')events.push(args.p_action);
    return original(name,args);
  };
  const reopened=create();t.after(()=>reopened.stop());
  reopened.register('document',async()=>{events.push('pod');return {id:'pod'};});
  reopened.register('lumper_broker',replayBrokerPaid);
  reopened.register('send',async()=>{events.push('mail');return {status:'accepted'};});
  state.online=true;await replay(reopened);
  assert.deepEqual(events,['pod','broker','mail','complete']);
  assert.equal(lumperAnswerCommand(reopened,load,delivery).result.payer,'broker');
  assert.equal(lumperAnswerCommand(reopened,load,{...delivery,workflowDriverVersion:'reassigned'}),null);
  assert.ok(reopened.overlayRoute(load.id,[delivery])[0].doneAt);
});

function arrivalControls(t,queue){
  const arrivals=workflowArrivalQueue(queue,{storage:()=>({length:0})});
  arrivals.start();t.after(()=>arrivals.stop());
  return arrivals;
}
const gate={key:'pickup',kind:'pickup',arrivedAt:null,arrivalTimeEnabled:true,arrivalEnabled:true,
  workflowRouteVersion:'route-a',workflowDriverVersion:'driver-a',terminalRules:{},terminalProgress:{}};

test('one combined tap saves arrival then check-in offline, replaying the same time once in order',async t=>{
  const {queue,create,state}=fixture(t);
  const arrivals=arrivalControls(t,queue);
  const checked=await arrivals.captureWithCheckIn('load-a','pickup',false,gate);
  const [arrival,checkIn]=queue.entries();
  assert.equal(checked.arrivedAt,checked.terminalProgress.checkedInAt);
  assert.equal(checkIn.occurredAt,arrival.occurredAt);
  assert.deepEqual(checkIn.dependencies,[arrival.requestId]);
  assert.equal(arrival.payload.notifyBroker,false);
  assert.equal(state.calls.length,0);
  const reopened=create();t.after(()=>reopened.stop());
  state.now+=120000;state.online=true;
  await replay(reopened);
  assert.deepEqual(state.calls.map(row=>row.p_action),['arrive','check_in']);
  assert.deepEqual(state.calls.map(row=>row.p_occurred_at),[arrival.occurredAt,arrival.occurredAt]);
});

test('waiting at a gate never creates an automatic check-in',async t=>{
  const {queue,state}=fixture(t);
  const arrivals=arrivalControls(t,queue);
  const atGate=await arrivals.capture('load-a','pickup',false,gate);
  assert.deepEqual(queue.entries().map(row=>row.action),['arrive']);
  state.now+=60000;
  await queue.record('load-a','pickup','check_in',{basis:atGate});
  assert.notEqual(queue.entries()[0].occurredAt,queue.entries()[1].occurredAt);
  assert.equal(state.calls.length,0);
});

test('combined arrival rejects an ineligible stop and can recover after failure saving check-in',async t=>{
  const {queue,store}=fixture(t);
  const arrivals=arrivalControls(t,queue);
  for(const patch of [{key:'other'},{workflowRouteVersion:null},{arrivalNeedsReview:true},{arrivalEnabled:false},{doneAt:'already'}])
    await assert.rejects(arrivals.captureWithCheckIn('load-a','pickup',false,{...gate,...patch}),/Refresh/);
  assert.equal(queue.entries().length,0);
  const append=store.append.bind(store);
  store.append=async(...args)=>{const result=await append(...args);store.failAppend=true;return result;};
  await assert.rejects(arrivals.captureWithCheckIn('load-a','pickup',false,gate),/Storage full/);
  assert.deepEqual(queue.entries().map(row=>row.action),['arrive']);
  store.failAppend=false;
  await queue.record('load-a','pickup','check_in',{basis:queue.overlayRoute('load-a',[gate])[0]});
  assert.deepEqual(queue.entries().map(row=>row.action),['arrive','check_in']);
});
