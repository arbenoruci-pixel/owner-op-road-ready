// Standalone test. Supply an installed fake-indexeddb module via
// FAKE_INDEXEDDB_MODULE or install it in an isolated test environment.
// Uses the production IndexedDB transaction, replay and cleanup paths.
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createOperatorOfflineStore} from '../../app/operator/operatorOfflineData.js';
import {createOperatorWorkflowStore} from '../../app/operator/operatorWorkflowStore.js';
import {createOperatorWorkflowQueue,bindOperatorWorkflowQueue,unbindOperatorWorkflowQueue} from '../../app/operator/operatorWorkflowQueue.js';
import {stopDocumentStore,readStopDocumentRecovery} from '../../app/operator/pendingStopDocuments.js';
import {queueStopDocument,localStopDocuments,installOperatorDocumentExecutors,queueStopMail,queuedStopMail} from '../../app/operator/operatorWorkflowDocuments.js';
import {oneTapDeliverySelection} from '../../app/operator/deliveryWizard.js';

const {IDBFactory}=await import(process.env.FAKE_INDEXEDDB_MODULE||'fake-indexeddb');

test('offline POD survives restarts and lost upload and mail receipts without duplicate submission',async t=>{
  const former=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:new IDBFactory()});
  t.after(()=>{if(former)Object.defineProperty(globalThis,'indexedDB',former);else delete globalThis.indexedDB;});
  const markers=new Map(),storage={getItem:key=>markers.get(key),setItem:(key,value)=>markers.set(key,value)};
  const userId=randomUUID(),operatorId=randomUUID(),load={id:randomUUID(),operator_id:operatorId,load_number:'OFFLINE-POD'};
  const stop={key:'delivery-1',kind:'delivery',terminalRules:{sendDocument:true}};
  const scope={userId,operatorId,loadId:load.id,stopKey:stop.key,purpose:'delivery'};
  const recipient='broker@example.invalid',ids=[randomUUID(),randomUUID()];
  const pages=ids.map((_,i)=>new File(['%PDF-1.4\npage '+(i+1)+'\n%%EOF'],'signed-'+(i+1)+'.pdf',{type:'application/pdf'}));
  const server=new Map(),uploads=[],sends=[],checks=[],finishes=[];
  let online=false,queue,uninstall;
  const client={
    auth:{getSession:async()=>({data:{session:{user:{id:userId}}}})},
    functions:{invoke:async(name,{body})=>{
      if(!online)throw Error('Connection lost');
      const {loadId,stopKey,documentIds,recipient,purpose}=body;
      if(body.statusOnly){
        checks.push(documentIds);
        return {data:{recipient,status:sends.length?'accepted':'ready'}};
      }
      sends.push({name,loadId,stopKey,documentIds,recipient,purpose});
      online=false;
      throw Error('Provider accepted, then the connection dropped');
    }},
    from(name){
      assert.equal(name,'rr_lease_documents');
      return {select(){return this;},eq(){return this;},in(field,requested){
        assert.equal(field,'id');
        return {data:queue.entries().filter(op=>op.kind==='document'&&requested.includes(op.result?.id))
          .map(op=>({...op.result,is_current:true}))};
      }};
    },
    rpc:async(name,args)=>{
      if(name==='rr_lease_driver_route'){
        assert.equal(args.p_load_id,load.id);
        return {data:[{...stop,pods:[...server.values()].map(id=>({id,original:true,rejected:false}))}]};
      }
      finishes.push([name,args.p_load_id,args.p_stop_key,args.p_action]);
      return {data:{requestId:args.p_request_id,stop:{key:stop.key,doneAt:args.p_occurred_at}}};
    },
  };
  async function requestApi(_client,path,file,headers){
    const id=headers['X-Request-Id'];
    uploads.push([path,id,headers['X-Load-Id'],headers['X-Stop-Key'],file.name,await file.text()]);
    if(!server.has(id))server.set(id,randomUUID());
    if(uploads.length===1){online=false;throw Error('Server filed the first page, then the connection dropped');}
    return {documentId:server.get(id),loadId:load.id,stopKey:stop.key,review_status:'APPROVED'};
  }
  function close(){
    if(!queue)return;
    queue.stop();uninstall();unbindOperatorWorkflowQueue(client,queue);
  }
  t.after(close);
  async function reopen(){
    close();online=false;
    const authority=createOperatorOfflineStore({storage});
    queue=createOperatorWorkflowQueue({scope,client,authority,store:createOperatorWorkflowStore(),online:()=>online});
    bindOperatorWorkflowQueue(client,queue);
    uninstall=installOperatorDocumentExecutors(queue,{client,requestApi});
    queue.start();
    assert.equal(await queue.refresh(),true);
    await queue.retry();
  }
  const documents=()=>localStopDocuments(client,load,stop,'delivery');
  const receipt=()=>queuedStopMail(client,load.id,stop.key,'delivery');
  const states=()=>queue.entries().map(row=>row.state);
  const done=()=>queue.overlayRoute(load.id,[stop])[0].doneAt;
  await createOperatorOfflineStore({storage}).saveMembership(userId,[{id:operatorId,driver_user_id:userId,workspace_kind:'leased'}]);
  await reopen();
  await queueStopDocument(client,scope,{id:ids[0],file:pages[0],category:'pod',ready:true,createdAt:1});
  await stopDocumentStore.saveDraft(scope,{pages:[pages[1]]});

  await reopen();
  assert.equal((await readStopDocumentRecovery(client,load,stop,'delivery')).scannerPages,1);
  assert.deepEqual(await stopDocumentStore.list({...scope,stopKey:'delivery-2'}),[]);
  assert.equal(await stopDocumentStore.readDraft({...scope,userId:randomUUID()}),null);
  const draft=await stopDocumentStore.readDraft(scope);
  await queueStopDocument(client,scope,{id:ids[1],file:draft.pages[0],category:'pod',ready:true,createdAt:2});
  await stopDocumentStore.removeDraft(scope);
  assert.equal((await readStopDocumentRecovery(client,load,stop,'delivery')).hasPending,false);
  const packet={load,stop,recipient,purpose:'delivery',files:oneTapDeliverySelection(await documents()).pending};
  const mail=await queueStopMail(client,packet);
  assert.equal((await queueStopMail(client,packet)).requestId,mail.requestId);
  await queue.record(load.id,stop.key,'complete',{basis:stop,dependencies:[mail.requestId]});
  assert.deepEqual(states(),['pending','pending','pending','pending']);
  assert.equal(uploads.length,0);
  assert.equal(done(),undefined);

  await reopen();
  online=true;await queue.retry({force:true});
  assert.deepEqual(states(),['pending','pending','pending','pending']);
  assert.equal(server.size,1);
  assert.equal(uploads.length,1);
  assert.equal(checks.length,0);
  assert.equal(sends.length,0);
  assert.equal(finishes.length,0);
  assert.equal(done(),undefined);

  await reopen();
  assert.deepEqual((await documents()).map(doc=>doc.pendingSync),[true,true]);
  online=true;await queue.checkUpdates({verifyOnly:true});
  assert.equal(uploads.length,1,'status checks cannot resume uploads');
  assert.equal(sends.length,0);
  await queue.retry({force:true});
  assert.deepEqual(states(),['confirmed','confirmed','pending','pending']);
  assert.equal(receipt().status,'queued');
  assert.deepEqual((await stopDocumentStore.list(scope)).map(row=>row.synced),[true,true]);
  assert.equal(sends.length,1);
  assert.equal(finishes.length,0);
  assert.equal(done(),undefined);

  await reopen();
  online=true;await queue.retry({force:true});
  assert.deepEqual(states(),['confirmed','confirmed','confirmed','confirmed']);
  await reopen();
  online=true;await queue.retry({force:true});
  assert.ok(done());
  const serverIds=ids.map(id=>server.get(id));
  assert.equal(server.size,2);
  const expected=await Promise.all(pages.map(async(file,i)=>['pod/save-assigned',ids[i],load.id,stop.key,file.name,await file.text()]));
  assert.deepEqual(uploads,[expected[0],...expected]);
  assert.deepEqual(sends,[{name:'rr-arrival-pod-mail',loadId:load.id,stopKey:stop.key,documentIds:serverIds,recipient,purpose:'delivery_review'}]);
  assert.deepEqual(checks,[serverIds,serverIds]);
  assert.deepEqual(finishes,[['rr_driver_workflow_apply',load.id,stop.key,'complete']]);
  assert.equal(receipt().status,'accepted');
  assert.deepEqual(receipt().documentIds,ids);
  assert.deepEqual(receipt().serverDocumentIds,serverIds);
  const saved=await documents();
  assert.deepEqual(saved.map(doc=>doc.serverId),serverIds);
  assert.deepEqual(await Promise.all(saved.map(doc=>doc.file.text())),await Promise.all(pages.map(file=>file.text())));
  assert.equal(oneTapDeliverySelection(saved,[],receipt().serverDocumentIds).pending.length,0);
});
