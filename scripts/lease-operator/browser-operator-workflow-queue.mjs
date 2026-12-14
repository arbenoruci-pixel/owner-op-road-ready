// Isolated real IndexedDB and synthetic server receipts; never visits production.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE?pathToFileURL(process.env.PLAYWRIGHT_MODULE).href:'playwright');
const modules=new Set(['loadIdentity.js','operatorWorkflowQueue.js','operatorWorkflowStore.js','operatorOfflineData.js','pendingStopDocuments.js']);
const server=createServer(async(req,res)=>{
  const name=req.url.split('/').at(-1);
  if(modules.has(name)){res.setHeader('Content-Type','application/javascript');res.end(await readFile(new URL('../../app/operator/'+name,import.meta.url)));return;}
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Driver workflow persistence test</title>');
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true,executablePath:process.env.TEST_CHROMIUM_PATH||undefined});
try{
  const page=await browser.newPage();await page.goto('http://127.0.0.1:'+server.address().port);
  const results=await page.evaluate(async()=>{
    const {createOperatorOfflineStore}=await import('/operatorOfflineData.js');
    const {createOperatorWorkflowStore}=await import('/operatorWorkflowStore.js');
    const {createOperatorWorkflowQueue}=await import('/operatorWorkflowQueue.js');
    const {createStopDocumentStore}=await import('/pendingStopDocuments.js');
    const check=(truth,message)=>{if(!truth)throw Error(message);},results=[];
    let now=Date.parse('2026-12-11T18:00:00Z'),online=false,membershipReads=0,liveMembership=true;
    const scope={userId:'driver-a',operatorId:'operator-a'},other={userId:'driver-b',operatorId:'operator-b'};
    const member=s=>({id:s.operatorId,workspace_kind:'leased',driver_user_id:s.userId});
    const authority=createOperatorOfflineStore({now:()=>now});
    await authority.saveMembership(scope.userId,[member(scope)]);await authority.saveMembership(other.userId,[member(other)]);
    const store=createOperatorWorkflowStore({now:()=>now}),documents=createStopDocumentStore({now:()=>now}),calls=[],receipts=new Map();
    const client={auth:{getSession:async()=>({data:{session:{user:{id:scope.userId}}}})},rpc:async(name,args)=>{
      if(name==='rr_lease_open_driver_workspace'){membershipReads++;return {data:liveMembership?[member(scope)]:[]};}
      check(name==='rr_driver_workflow_apply','Only verified workflow endpoint replays driver actions');calls.push(args);
      if(receipts.has(args.p_request_id))return {data:receipts.get(args.p_request_id)};
      const stop={key:args.p_stop_key,terminalProgress:{}};
      if(args.p_action==='arrive')stop.arrivedAt=args.p_occurred_at;
      const field={check_in:'checkedInAt',handled:'handledAt',broker_ok:'brokerOkAt'}[args.p_action];
      if(field)stop.terminalProgress[field]=args.p_occurred_at;
      if(args.p_action==='complete')stop.doneAt=args.p_occurred_at;
      const data={requestId:args.p_request_id,stop};receipts.set(args.p_request_id,data);return {data};
    }};
    const queues=[];
    const make=(s=scope)=>{const queue=createOperatorWorkflowQueue({scope:s,client,authority,store:createOperatorWorkflowStore({now:()=>now}),online:()=>online,now:()=>now,events:null,document:null});queues.push(queue);return queue;};
    try{
      const q=make(),firstTime=new Date(now).toISOString();
      const local=await q.arrive('load-a','pickup',{notifyBroker:true});
      check(local.localOnly&&local.arrivedAt===firstTime&&!local.officeNotice,'Local arrival advances without claiming provider notification');
      now+=60000;await q.record('load-a','pickup','check_in');now+=60000;await q.record('load-a','pickup','handled');
      const reopened=make();await reopened.refresh();
      check(reopened.entries().length===3&&reopened.entries()[0].occurredAt===firstTime,'Commands reopen from real IndexedDB with original first time');
      const foreign=make(other);await foreign.refresh();check(foreign.entries().length===0,'Different user/operator cannot read the commands');
      results.push('durable first tap, reopened progress and account/workspace isolation');

      const raceA=make(),raceB=make();
      await Promise.all([raceA.record('race-load','pickup','handled'),raceB.record('race-load','pickup','handled')]);
      await raceA.refresh();check(raceA.list({loadId:'race-load'}).length===1,'Concurrent tabs deduplicate the same first driver action atomically');
      check(await store.acquireLease(scope,(await authority.readWorkflowGrant(scope)).epoch,'tab-a'),'First tab obtains replay lease');
      check(!await store.acquireLease(scope,(await authority.readWorkflowGrant(scope)).epoch,'tab-b'),'Second tab cannot obtain live replay lease');
      await store.releaseLease(scope,(await authority.readWorkflowGrant(scope)).epoch,'tab-a');
      results.push('atomic cross-tab deduplication, monotonic sequence and exclusive replay lease');

      const fileScope={...scope,loadId:'load-a',stopKey:'pickup',purpose:'pickup'},id=crypto.randomUUID(),file=new File(['exact saved BOL bytes'],'BOL.jpg',{type:'image/jpeg'});
      await documents.put(fileScope,{id,file,category:'bol',ready:true});
      const doc=await reopened.enqueue({kind:'document',loadId:'load-a',stopKey:'pickup',requestId:id,payload:{scope:fileScope,id,purpose:'pickup'}});
      const send=await reopened.enqueue({kind:'send',loadId:'load-a',stopKey:'pickup',payload:{documentIds:[id],recipient:'broker@example.test'}});
      await reopened.record('load-a','pickup','complete');await reopened.arrive('load-a','delivery');
      const pending=await store.list(scope,(await authority.readWorkflowGrant(scope)).epoch);
      check(pending.find(row=>row.action==='complete').dependencies.includes(send.requestId),'Complete persists a dependency on the exact reviewed send');
      check(pending.find(row=>row.stopKey==='delivery').dependencies.some(dep=>pending.find(row=>row.requestId===dep)?.action==='complete'),'Delivery arrival waits for prior pickup completion');
      const restoredDocs=await createStopDocumentStore().list(fileScope);
      check(await restoredDocs[0].file.text()==='exact saved BOL bytes','Original document bytes survive closing and reopening its store');
      results.push('same-load stop ordering, reviewed file dependencies and exact durable originals');

      let sent=false,cleanupCount=0;
      reopened.register('document',async command=>{
        const row=(await documents.list(command.payload.scope)).find(row=>row.id===command.payload.id);
        check(await row.file.text()==='exact saved BOL bytes','Replay uploads the same original reference');
        return {id:'server-document-a',load_id:'load-a',is_ready:true};
      },{confirmed:async command=>{
        const rows=await store.list(scope,(await authority.readWorkflowGrant(scope)).epoch);
        check(rows.find(row=>row.requestId===command.requestId)?.state==='confirmed','Cleanup waits for durable server acknowledgement');cleanupCount++;
      }});
      reopened.register('send',async command=>{
        const upload=reopened.list({requestId:command.payload.documentIds[0]})[0];
        check(upload.state==='confirmed'&&upload.result.id==='server-document-a','Exact upload receipt resolves before email');sent=true;return {status:'accepted'};
      });
      online=true;reopened.start();await reopened.refresh();await reopened.retry({force:true});await reopened.retry({force:true});
      check(sent&&cleanupCount===1,'The registered global document/send executors replay while file components are absent');
      check(reopened.entries().every(row=>row.state==='confirmed'),'Every dependent command has its actual server receipt');
      const acknowledged=reopened.entries()[0];
      const lateFailure=await store.update(scope,acknowledged.epoch,acknowledged.requestId,{state:'pending',lastError:'Late transport failure'});
      check(lateFailure.state==='confirmed'&&!lateFailure.lastError,'An older tab cannot downgrade an already confirmed receipt');
      check(calls.find(call=>call.p_action==='arrive'&&call.p_stop_key==='pickup').p_occurred_at===firstTime,'Server receives original offline time');
      reopened.stop();results.push('automatic ordered replay and durable receipt-before-cleanup contract');

      online=false;const unsent=make();await unsent.record('later-load','pickup','check_in');const saved=unsent.list({loadId:'later-load'})[0];
      const oldGrant=await authority.readWorkflowGrant(scope);authority.revokeUser(scope.userId);
      await unsent.refresh();check(unsent.entries().length===0,'Revocation immediately hides pending command content');
      await authority.saveMembership(scope.userId,[member(scope)]);
      const newGrant=await authority.readWorkflowGrant(scope);check(newGrant.epoch!==oldGrant.epoch,'Reverified login has a distinct grant');
      const resumed=make();await resumed.refresh();check(resumed.entries().length===0,'New cached grant cannot automatically adopt previous work');
      check(!await resumed.recoverVerified()&&membershipReads===0,'Offline recovery never treats cached membership as server verification');
      online=true;liveMembership=false;check(!await resumed.recoverVerified(),'Server membership denial retains quarantined bytes/actions');
      liveMembership=true;check(await resumed.recoverVerified(),'Same user/operator can recover after fresh live verification');
      const adopted=resumed.list({requestId:saved.requestId})[0];
      check(adopted?.occurredAt===saved.occurredAt&&adopted.epoch===newGrant.epoch,'Recovery preserves request identity, event time and previous payload');
      check((await documents.list(fileScope))[0].file.size===file.size,'Sign-out and re-login never delete the pending original bytes');
      const count=membershipReads;check(!await resumed.recoverVerified()&&membershipReads===count,'Normal fresh grants do not add another workspace request');
      results.push('revocation quarantine and explicit same-account recovery after live authorization');

      const queryKind='query:'+'a'.repeat(64);
      check(await authority.saveSnapshot(scope,queryKind,{data:[{id:'query-result'}],error:null},{epoch:newGrant.epoch}),'Scoped allowlisted query result persists');
      check(await authority.saveSnapshot(scope,queryKind,{data:['stale-response']},{epoch:oldGrant.epoch})===false,'Old network response cannot bind itself to a fresh login');
      check((await authority.readSnapshot(scope,queryKind)).value.data[0].id==='query-result','New login query record remains intact');
      results.push('query cache epoch capture prevents a late prior-login response from overwriting current data');

      online=false;
      const alerts=make(),epoch=newGrant.epoch,callCount=calls.length;
      const practice={operator_id:scope.operatorId,id:'test-a',load_number:'TEST-70299718-1212',status:'cancelled'};
      const testScope={...fileScope,loadId:practice.id},testId=crypto.randomUUID();
      await documents.put(testScope,{id:testId,file,category:'bol',ready:true});
      const first=await alerts.enqueue({kind:'document',loadId:practice.id,stopKey:'pickup',requestId:testId,payload:{scope:testScope,id:testId}});
      const finish=await alerts.enqueue({kind:'workflow',loadId:practice.id,stopKey:'delivery',action:'complete'});
      const live=await alerts.enqueue({kind:'workflow',loadId:'real',stopKey:'delivery',action:'complete'});
      const flight=await alerts.enqueue({kind:'send',loadId:'test-b',stopKey:'pickup'});
      const waiting=await alerts.enqueue({kind:'workflow',loadId:'test-b',stopKey:'pickup',action:'complete'});
      await store.update(scope,epoch,first.requestId,{state:'review',lastError:'No receipt'});
      await store.update(scope,epoch,live.requestId,{state:'review',lastError:'No receipt'});
      await store.update(scope,epoch,flight.requestId,{state:'sending'});
      await store.update(scope,epoch,waiting.requestId,{state:'review'});
      alerts.start();await alerts.refresh();await alerts.retry();
      const countArchived=await alerts.retireTestLoads([practice,{...practice,id:'test-b'},{...practice,id:'real',load_number:'70299718'}]);
      check(countArchived===2&&!alerts.list({loadId:practice.id}).length,'Only retired practice work and its dependent chain leave the queue');
      check(alerts.list({loadId:'test-b'}).length===2,'An in-flight load and its dependencies stay together');
      check(!await alerts.retireTestLoads([practice]),'Retiring the same chain twice is a no-op');
      const late=await store.update(scope,epoch,finish.requestId,{state:'sending',attempts:3});
      check(late.state==='archived'&&late.archivedState==='pending'&&late.dependencies.includes(testId),'Stale replay cannot start an archived command or alter dependencies');
      check((await store.pendingLoads(scope)).includes(practice.id)&&(await documents.list(testScope))[0].file.size===file.size,
        'Archived original bytes remain protected');
      const again=make();again.start();await again.refresh();await again.retry();
      check(!again.list({loadId:practice.id}).length,'Archived commands stay hidden after a fresh IndexedDB open');
      let rejected=false;
      try{await again.record(practice.id,'pickup','check_in');}catch{rejected=true;}
      check(rejected,'A stale screen cannot enqueue more work on the archived practice load');
      results.push('retired practice chains survive reload without replay, original loss or in-flight changes');

      check(await alerts.dismissAlert(live.requestId),'The user can hide a real review reminder');
      await again.refresh();const hidden=again.list({requestId:live.requestId})[0];
      check(hidden.alertDismissed&&hidden.state==='review'&&hidden.lastError==='No receipt','Hiding keeps the exact problem and hold after reopen');
      check(await again.restoreAlert(live.requestId),'A hidden reminder can be restored');
      await store.update(scope,epoch,live.requestId,{state:'confirmed',result:{id:'verified'}});
      check(!await again.dismissAlert(live.requestId),'A stale reminder cannot hide a newer receipt');
      const verified=again.list({requestId:live.requestId})[0];
      check(verified.state==='confirmed'&&!verified.alertDismissed&&verified.result.id==='verified','Receipt remains intact');
      alerts.stop();again.stop();
      await store.recoverVerified(scope,'next-session');
      check(!(await store.list(scope,'next-session')).some(row=>row.loadId===practice.id),'Reverified recovery cannot revive archived commands');
      check(calls.length===callCount,'Archiving, hiding and restoring make no driver workflow calls');
      results.push('dismissal persists without changing state, racing a receipt or resuming archived work');
      return results;
    }finally{for(const queue of queues)queue.stop();}
  });
  assert.equal(results.length,8);for(const result of results)console.log('PASS — '+result);
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
