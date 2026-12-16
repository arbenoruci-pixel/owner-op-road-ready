import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {stopDocumentStore,stopDocumentScopeKey,stopDocumentRecovery} from '../../app/operator/pendingStopDocuments.js';
import {bindOperatorWorkflowQueue,unbindOperatorWorkflowQueue} from '../../app/operator/operatorWorkflowQueue.js';
import {activeDeliveryFiles,queueStopDocument,localStopDocuments,mergeStopDocuments,queueStopMail,queuedStopMail,installOperatorDocumentExecutors,changeLocalDocumentCategory,projectOperatorWorkflowDocuments,localPickupMailContext} from '../../app/operator/operatorWorkflowDocuments.js';
import {driverLoadProgress} from '../../app/operator/driverLoadProgress.js';
import {podImportBatch,restoredScannerDraft} from '../../app/operator/scannerReview.js';
import {oneTapDeliverySelection} from '../../app/operator/deliveryWizard.js';

function fixture(t,{purpose='pickup'}={}) {
  const userId=randomUUID(),operatorId=randomUUID(),load={id:randomUUID(),operator_id:operatorId,load_number:'OFFLINE-TEST'},
    stop={key:purpose==='pickup'?'pickup-1':'delivery-1',kind:purpose,terminalRules:{sendDocument:true}};
  const scope={userId,operatorId,loadId:load.id,stopKey:stop.key,purpose};
  const rows=new Map(),entries=[],handlers=new Map(),original={put:stopDocumentStore.put,list:stopDocumentStore.list,touch:stopDocumentStore.touch};
  const state={failStorage:false,mailStatus:'ready',mailRecipient:'broker@example.test',mailCc:'driver@example.test',
    uploads:[],sends:[],documents:new Map(),accepted:null,dropUpload:false,dropMail:false};
  stopDocumentStore.put=async(input,row)=>{
    if(state.failStorage)throw Error('Storage full');
    const saved={...row,durable:true};rows.set(stopDocumentScopeKey(input)+':'+row.id,saved);return {...saved};
  };
  stopDocumentStore.list=async input=>[...rows].filter(([key])=>key.startsWith(stopDocumentScopeKey(input)+':')).map(([,row])=>({...row}));
  stopDocumentStore.touch=async(input,ids)=>{
    for(const id of ids){const row=rows.get(stopDocumentScopeKey(input)+':'+id);if(row?.synced)row.lastUsedAt=Date.now();}
  };
  const queue={scope,entries:()=>entries,snapshot:()=>({entries,ready:true}),forStop:(loadId,stopKey)=>entries.filter(op=>op.loadId===loadId&&op.stopKey===stopKey),
    async enqueue(input){
      const requestId=input.requestId||randomUUID(),prior=entries.find(op=>op.requestId===requestId);
      if(prior)return prior;
      const operation={...input,requestId,id:requestId,state:'pending',occurredAt:new Date().toISOString()};entries.push(operation);return operation;
    },
    register(kind,execute,options){handlers.set(kind,{execute,...options});return()=>handlers.delete(kind);},
  };
  const client={auth:{getSession:async()=>({data:{session:{user:{id:userId}}}})},rpc:async(name,args)=>{
    if(name==='rr_lease_driver_route'){
      assert.equal(args.p_load_id,load.id);
      return {data:[{...stop,pods:entries.filter(op=>op.kind==='document'&&op.result).map(op=>({id:op.result.id,original:true,rejected:false}))}]};
    }
    if(name==='rr_pickup_attachment_file') {
      state.uploads.push({...args});
      if(!state.documents.has(args.p_request_id))state.documents.set(args.p_request_id,{
        id:randomUUID(),load_id:load.id,kind:args.p_kind==='bol'?'bol':'supporting',attachment_kind:args.p_kind,
        file_name:args.p_file_name,mime_type:args.p_mime,byte_size:Buffer.from(args.p_base64,'base64').length,
        sha256:args.p_sha256,is_ready:true,operator_visible:true,
      });
      if(state.dropUpload){state.dropUpload=false;throw Error('Connection disappeared after upload commit');}
      return {data:state.documents.get(args.p_request_id)};
    }
    if(name==='rr_pickup_mail_status')return {data:state.accepted||{status:state.mailStatus,recipient:state.mailRecipient,cc:state.mailCc,loadNumber:load.load_number,sentParts:0}};
    if(name==='rr_pickup_attachment_reclassify') {
      const document=[...state.documents.values()].find(doc=>doc.id===args.p_document_id);
      assert.ok(document);Object.assign(document,{attachment_kind:args.p_kind,kind:args.p_kind==='bol'?'bol':'supporting'});return {data:{...document}};
    }
    throw Error('Unexpected test RPC: '+name);
  },from(name){
    assert.equal(name,'rr_lease_documents');
    return {select(){return this;},eq(){return this;},in(field,ids){
      assert.equal(field,'id');
      return {data:entries.filter(op=>op.kind==='document'&&ids.includes(op.result?.id)).map(op=>({...op.result,is_current:true}))};
    }};
  },functions:{invoke:async(name,{body})=>{
    if(name==='rr-pickup-packet') {
      state.sends.push({name,body});state.accepted={status:'accepted',recipient:body.recipient,cc:body.cc,documentIds:body.documentIds,sentParts:1,parts:1};
      if(state.dropMail){state.dropMail=false;throw Error('Email receipt was lost');}
      return {data:state.accepted};
    }
    if(name==='rr-arrival-pod-mail') {
      if(body.statusOnly)return {data:{recipient:body.recipient,status:state.accepted?'accepted':'ready'}};
      state.sends.push({name,body});state.accepted={status:'accepted'};return {data:{recipient:body.recipient,status:'accepted'}};
    }
    throw Error('Unexpected test function: '+name);
  }}};
  const requestApi=async(_client,path,file,headers)=>{
    assert.equal(path,'pod/save-assigned');state.uploads.push({id:headers['X-Request-Id'],file});
    return {documentId:randomUUID(),loadId:load.id,stopKey:stop.key,review_status:'PENDING'};
  };
  bindOperatorWorkflowQueue(client,queue);
  const uninstall=installOperatorDocumentExecutors(queue,{client,requestApi});
  t.after(()=>{uninstall();unbindOperatorWorkflowQueue(client,queue);Object.assign(stopDocumentStore,original);});
  async function acknowledge(operation){
    const handler=handlers.get(operation.kind),result=await handler.execute(operation,{client,scope,queue});
    operation.result=result;operation.state='confirmed';await handler.confirmed?.(operation,result,{client,scope,queue});return result;
  }
  return {client,scope,load,stop,queue,entries,handlers,state,rows,acknowledge};
}
const original=()=>new File(['%PDF-1.4\nreviewed original bytes\n%%EOF'],'signed-original.pdf',{type:'application/pdf',lastModified:123});

test('offline photo save commits exact bytes before a command and remains reviewable across a new read',async t=>{
  const f=fixture(t),file=original(),id=randomUUID();
  const doc=await queueStopDocument(f.client,f.scope,{id,file,category:'bol',ready:true});
  assert.equal(doc.id,id);assert.equal(doc.pendingSync,true);assert.equal(doc.is_ready,true);assert.equal(doc.serverId,null);
  assert.equal(f.state.uploads.length,0);assert.equal(f.entries.length,1);
  const [reopened]=await localStopDocuments(f.client,f.load,f.stop,'pickup');
  assert.equal(reopened.id,id);assert.equal(await reopened.file.text(),await file.text());assert.equal(reopened.file.name,file.name);
  assert.equal(stopDocumentRecovery(await stopDocumentStore.list(f.scope)).hasPending,false,'a committed file is ready for the ordinary review step');
  assert.equal((await localStopDocuments(f.client,{...f.load,id:randomUUID()},f.stop,'pickup')).length,0);
});

test('storage failure cannot create a queued save or a completed file',async t=>{
  const f=fixture(t);f.state.failStorage=true;
  await assert.rejects(queueStopDocument(f.client,f.scope,{id:randomUUID(),file:original(),category:'bol',ready:true}),/Storage full/);
  assert.equal(f.entries.length,0);assert.equal(f.state.uploads.length,0);
});

test('cached pickup routing becomes reviewable after local loading while all other unavailable reasons stay intact',t=>{
  const f=fixture(t),mail={status:'unavailable',reason:'Confirm loading first.',recipient:f.state.mailRecipient,cc:f.state.mailCc,loadNumber:f.load.load_number};
  assert.equal(localPickupMailContext(f.client,mail).status,'unavailable');
  const local=localPickupMailContext(f.client,mail,{handled:true});
  assert.equal(local.status,'ready');assert.equal(local.localEligibility,true);assert.equal(local.recipient,mail.recipient);
  assert.equal(localPickupMailContext(f.client,{...mail,reason:'Broker email disabled.'},{handled:true}).status,'unavailable');
  assert.equal(localPickupMailContext(f.client,{...mail,status:'review'},{handled:true}).status,'review');
  assert.equal(localPickupMailContext(f.client,{...mail,cc:''},{handled:true}).status,'unavailable');
  assert.equal(localPickupMailContext({},mail,{handled:true}).status,'unavailable');
  assert.equal(mail.status,'unavailable','the cached server observation itself remains unchanged');
});

test('lost upload acknowledgement retries the original request and keeps offline originals after confirmation',async t=>{
  const f=fixture(t),file=original(),id=randomUUID();
  await queueStopDocument(f.client,f.scope,{id,file,category:'bol',ready:true});
  f.state.dropUpload=true;
  await assert.rejects(f.acknowledge(f.entries[0]),/Connection disappeared/);
  assert.equal(f.entries[0].state,'pending');assert.equal((await stopDocumentStore.list(f.scope))[0].synced,undefined);
  const receipt=await f.acknowledge(f.entries[0]);
  assert.equal(f.state.documents.size,1);assert.deepEqual(f.state.uploads.map(call=>call.p_request_id),[id,id]);
  assert.equal(f.state.uploads[0].p_base64,f.state.uploads[1].p_base64);
  const [doc]=await localStopDocuments(f.client,f.load,f.stop,'pickup');
  assert.equal(doc.id,id);assert.equal(doc.serverId,receipt.id);assert.equal(doc.pendingSync,false);
  assert.equal(await doc.file.text(),await file.text());
  assert.deepEqual(mergeStopDocuments([receipt],[doc]).map(item=>item.id),[id],'server IDs do not duplicate a reviewed local original');
});

test('a partial server document receipt cannot release the queued email or discard the saved original',async t=>{
  const f=fixture(t),file=original(),doc=await queueStopDocument(f.client,f.scope,{id:randomUUID(),file,category:'bol',ready:true});
  const rpc=f.client.rpc;f.client.rpc=async(name,args)=>{
    const response=await rpc(name,args);
    return name==='rr_pickup_attachment_file'?{...response,data:{...response.data,is_ready:false}}:response;
  };
  await assert.rejects(f.acknowledge(f.entries[0]),/complete server copy/);
  assert.equal(f.entries[0].state,'pending');assert.equal(f.state.sends.length,0);
  const [saved]=await localStopDocuments(f.client,f.load,f.stop,'pickup');
  assert.equal(saved.id,doc.id);assert.equal(await saved.file.text(),await file.text());assert.equal(saved.pendingSync,true);
});

test('a workspace switch stops late document replay and retains unconfirmed originals',async t=>{
  const f=fixture(t),doc=await queueStopDocument(f.client,f.scope,{id:randomUUID(),file:original(),category:'bol',ready:true});
  const handler=f.handlers.get('document'),inactive={isCurrent:async()=>false};
  await assert.rejects(handler.execute(f.entries[0],inactive),/no longer active/);assert.equal(f.state.uploads.length,0);
  await assert.rejects(handler.confirmed(f.entries[0],{id:randomUUID(),load_id:f.load.id},inactive),/no longer active/);
  const [saved]=await localStopDocuments(f.client,f.load,f.stop,'pickup');
  assert.equal(saved.id,doc.id);assert.equal(saved.pendingSync,true);
});

test('reviewed pickup send uses acknowledged server IDs, reconciles lost email receipt and never claims acceptance while queued',async t=>{
  const f=fixture(t),doc=await queueStopDocument(f.client,f.scope,{id:randomUUID(),file:original(),category:'bol',ready:true});
  const review={status:'ready',recipient:f.state.mailRecipient,cc:f.state.mailCc,loadNumber:f.load.load_number};
  const queued=await queueStopMail(f.client,{load:f.load,stop:f.stop,purpose:'pickup',files:[doc],review});
  assert.equal(queued.status,'queued');assert.equal(queued.sentParts,0);assert.equal(f.state.sends.length,0);
  assert.deepEqual(f.entries[1].dependencies,[doc.id]);
  const acknowledged=await f.acknowledge(f.entries[0]);f.state.dropMail=true;
  const receipt=await f.acknowledge(f.entries[1]);
  assert.equal(receipt.status,'accepted');assert.deepEqual(receipt.documentIds,[doc.id]);assert.deepEqual(receipt.serverDocumentIds,[acknowledged.id]);
  assert.deepEqual(f.state.sends[0].body.documentIds,[acknowledged.id]);assert.equal(f.state.sends.length,1);
  assert.equal(queuedStopMail(f.client,f.load.id,f.stop.key,'pickup').status,'accepted');
  await f.handlers.get('send').execute(f.entries[1]);assert.equal(f.state.sends.length,1,'an acknowledged packet is not sent twice');
});

test('changed broker routing holds a queued packet and uncertain server status remains retryable',async t=>{
  const f=fixture(t),doc=await queueStopDocument(f.client,f.scope,{id:randomUUID(),file:original(),category:'bol',ready:true});
  await queueStopMail(f.client,{load:f.load,stop:f.stop,purpose:'pickup',files:[doc],review:{status:'ready',recipient:f.state.mailRecipient,cc:f.state.mailCc}});
  await f.acknowledge(f.entries[0]);f.state.mailRecipient='changed@example.test';
  await assert.rejects(f.acknowledge(f.entries[1]),error=>error.reviewRequired===true&&/email changed/.test(error.message));
  assert.equal(f.state.sends.length,0);
  f.state.mailStatus='unknown';
  await assert.rejects(f.acknowledge(f.entries[1]),error=>!error.reviewRequired&&/confirm/.test(error.message));
  assert.equal(f.state.sends.length,0);
});

test('a queued pickup stays unconfirmed until every part of an existing receipt has been acknowledged',async t=>{
  const f=fixture(t),doc=await queueStopDocument(f.client,f.scope,{id:randomUUID(),file:original(),category:'bol',ready:true});
  const review={status:'ready',recipient:f.state.mailRecipient,cc:f.state.mailCc,awaitBrokerOk:false};
  await queueStopMail(f.client,{load:f.load,stop:f.stop,purpose:'pickup',files:[doc],review});
  const server=await f.acknowledge(f.entries[0]);
  const receipt={...review,status:'accepted',documentIds:[server.id],sentParts:1,parts:2};
  for(const progress of [{},{sentParts:undefined},{parts:undefined},{parts:0,sentParts:0}]){
    f.state.accepted={...receipt,...progress};
    await assert.rejects(f.acknowledge(f.entries[1]),error=>error.reviewRequired===true);
    assert.equal(f.entries[1].state,'pending');
  }
  f.state.accepted={...receipt,sentParts:2};
  const accepted=await f.acknowledge(f.entries[1]);
  assert.deepEqual(accepted.serverDocumentIds,[server.id]);
  assert.deepEqual(accepted.documentIds,[doc.id]);
  assert.equal(f.state.sends.length,0);
});

test('a changed broker clearance requirement holds a queued pickup before sending or accepting a prior receipt',async t=>{
  const f=fixture(t),doc=await queueStopDocument(f.client,f.scope,{id:randomUUID(),file:original(),category:'bol',ready:true});
  const review={status:'ready',recipient:f.state.mailRecipient,cc:f.state.mailCc,awaitBrokerOk:false};
  await queueStopMail(f.client,{load:f.load,stop:f.stop,purpose:'pickup',files:[doc],review});
  const server=await f.acknowledge(f.entries[0]);
  for(const status of ['ready','retry','accepted']){
    f.state.accepted={...review,status,awaitBrokerOk:true,documentIds:[server.id],parts:1,sentParts:status==='accepted'?1:0};
    await assert.rejects(f.acknowledge(f.entries[1]),error=>error.reviewRequired===true&&/clearance/.test(error.message));
    assert.equal(f.entries[1].state,'pending');
    assert.equal(f.state.sends.length,0);
  }
  f.state.accepted=review;
  assert.equal((await f.acknowledge(f.entries[1])).status,'accepted');
  assert.equal(f.state.sends.length,1);
});

test('delivery originals enter the same durable queue and only real provider acceptance becomes an accepted receipt',async t=>{
  const f=fixture(t,{purpose:'delivery'}),doc=await queueStopDocument(f.client,f.scope,{id:randomUUID(),file:original(),category:'pod',ready:true});
  const saved=await queueStopMail(f.client,{load:f.load,stop:f.stop,purpose:'delivery',files:[doc],recipient:f.state.mailRecipient});
  assert.equal(saved.status,'queued');
  const upload=await f.acknowledge(f.entries[0]);assert.notEqual(upload.id,doc.id);
  const receipt=await f.acknowledge(f.entries[1]);assert.equal(receipt.status,'accepted');
  assert.deepEqual(f.state.sends[0].body.documentIds,[upload.id]);assert.equal(f.state.sends.length,1);
  assert.equal((await localStopDocuments(f.client,f.load,f.stop,'delivery'))[0].file.name,'signed-original.pdf');
});

test('one tap on mixed online/offline PODs queues both originals and waits for both acknowledgements',async t=>{
  const f=fixture(t,{purpose:'delivery'});
  const files=[original(),new File(['second page'],'second.pdf',{type:'application/pdf'})];
  for(const file of files)await queueStopDocument(f.client,f.scope,{id:randomUUID(),file,category:'pod',ready:true});
  const first=await f.acknowledge(f.entries[0]);
  const docs=await localStopDocuments(f.client,f.load,f.stop,'delivery');
  assert.deepEqual(docs.map(doc=>doc.serverId),[first.id,null]);
  const {pending}=oneTapDeliverySelection(docs);
  const queued=await queueStopMail(f.client,{load:f.load,stop:f.stop,purpose:'delivery',files:pending,recipient:f.state.mailRecipient});
  assert.equal(queued.status,'queued');
  const mail=f.entries[2];
  assert.deepEqual(mail.dependencies,docs.map(doc=>doc.id));
  await assert.rejects(f.acknowledge(mail),/matching server acknowledgement/);
  assert.equal(f.state.sends.length,0);
  const second=await f.acknowledge(f.entries[1]);
  const receipt=await f.acknowledge(mail);
  assert.equal(receipt.status,'accepted');
  assert.deepEqual(f.state.sends[0].body.documentIds,[first.id,second.id]);
  await f.handlers.get('send').execute(mail);
  assert.equal(f.state.sends.length,1);
});

test('locally completed delivery keeps its POD in the ordinary itinerary without inventing office or email receipts',async t=>{
  const f=fixture(t,{purpose:'delivery'}),doc=await queueStopDocument(f.client,f.scope,{id:randomUUID(),file:original(),category:'pod',ready:true});
  const route=await projectOperatorWorkflowDocuments(f.client,f.load.id,[{...f.stop,terminalWorkflow:true,doneAt:'2026-12-11T18:00:00Z',pods:[]}]);
  assert.equal(route[0].pods[0].id,doc.id);assert.equal(route[0].pods[0].pendingSync,true);
  assert.equal(route[0].pods[0].original,true);assert.equal(route[0].pods[0].officeNotice,undefined);
  assert.equal(route[0].pods[0].emailAccepted,undefined);assert.equal(await route[0].pods[0].localDocument.file.text(),await doc.file.text());
  const progress=driverLoadProgress({...f.load,load_type:'FREIGHT',status:'assigned',billing_channel:'FIRSTLINE_FACTORED'},route);
  assert.equal(progress.finished,true);assert.deepEqual(progress.issues,[]);
  const result=await f.acknowledge(f.entries[0]);
  const reconciled=await projectOperatorWorkflowDocuments(f.client,f.load.id,[{...f.stop,pods:[{id:result.id,original:true,rejected:true}]}]);
  assert.equal(reconciled[0].pods.length,1);assert.equal(reconciled[0].pods[0].rejected,true,'a real office rejection survives local projection');
});

test('an offline file type change follows its original upload and preserves the reviewed local ID',async t=>{
  const f=fixture(t),doc=await queueStopDocument(f.client,f.scope,{id:randomUUID(),file:original(),category:'cargo',ready:true});
  const changed=await changeLocalDocumentCategory(f.client,f.load,f.stop,doc,'bol');
  assert.equal(changed.id,doc.id);assert.equal(changed.kind,'bol');
  assert.equal(f.entries[0].payload.category,'cargo');assert.equal(f.entries[1].payload.mode,'reclassify');
  await f.acknowledge(f.entries[0]);await f.acknowledge(f.entries[1]);
  await queueStopMail(f.client,{load:f.load,stop:f.stop,purpose:'pickup',files:[changed],review:{status:'ready',recipient:f.state.mailRecipient,cc:f.state.mailCc}});
  const receipt=await f.acknowledge(f.entries[2]);assert.equal(receipt.status,'accepted');
  assert.equal(f.state.sends.length,1);
});

test('held delivery POD is recovered only from an exact current non-rejected original on its server stop',async t=>{
  const f=fixture(t,{purpose:'delivery'}),file=original(),id=randomUUID();
  const doc=await queueStopDocument(f.client,f.scope,{id,file,category:'pod',ready:true});
  const op=f.entries[0];op.state='review';
  const server={id:randomUUID(),load_id:f.load.id,kind:'pod',file_name:file.name,mime_type:file.type,
    byte_size:file.size,sha256:doc.sha256,is_ready:true,is_current:true,operator_visible:true};
  let route=[{...f.stop,pods:[{id:server.id,original:true,rejected:false}]}],docs=[server];
  f.client.rpc=async(name,args)=>{assert.equal(name,'rr_lease_driver_route');assert.equal(args.p_load_id,f.load.id);return {data:route};};
  f.client.from=name=>{assert.equal(name,'rr_lease_documents');return {select(){return this;},eq(){return this;},in(){return Promise.resolve({data:docs});}};};
  const handler=f.handlers.get('document'),context={client:f.client,scope:f.scope,queue:f.queue};
  assert.equal((await handler.reconcile(op,context)).id,server.id);
  docs=[{...server,sha256:'0'.repeat(64)}];assert.equal(await handler.reconcile(op,context),null);
  docs=[{...server,is_current:false}];assert.equal(await handler.reconcile(op,context),null);
  docs=[server];route=[{...f.stop,pods:[{id:server.id,original:true,rejected:true}]}];assert.equal(await handler.reconcile(op,context),null);
  route=[{...f.stop,key:'different-delivery',pods:[{id:server.id,original:true,rejected:false}]}];assert.equal(await handler.reconcile(op,context),null);
  assert.equal(f.state.uploads.length,0);assert.equal(f.state.sends.length,0);
});

test('new delivery membership removes rejected and replaced originals under both aliases',()=>{
  const doc={kind:'pod',is_ready:true,operator_visible:true};
  const pending={...doc,id:'phone',pendingSync:true};
  const synced={...doc,id:'phone',serverId:'server'};
  const unsynced={...pending,id:'other'};
  const rejected={id:'server',original:true,rejected:true};
  assert.deepEqual(activeDeliveryFiles([rejected],[pending,synced,unsynced]),[unsynced]);
  assert.deepEqual(activeDeliveryFiles([], [pending,synced]),[]);
  const current={...rejected,rejected:false};
  assert.deepEqual(activeDeliveryFiles([current],[synced,{...doc,id:'server',is_current:false}]),[]);
  assert.deepEqual(activeDeliveryFiles([current],[pending,synced]),[synced]);
  assert.deepEqual(oneTapDeliverySelection([{...synced,rejected:true},{...doc,id:'old',is_current:false}]).chosen,[]);
});

for(const change of ['rejected','removed','superseded','altered digest']){
  test('delivery replay holds a '+change+' POD and preserves its local original',async t=>{
    const f=fixture(t,{purpose:'delivery'}),file=original();
    const doc=await queueStopDocument(f.client,f.scope,{id:randomUUID(),file,category:'pod',ready:true});
    await queueStopMail(f.client,{load:f.load,stop:f.stop,purpose:'delivery',files:[doc],recipient:f.state.mailRecipient});
    const uploaded=await f.acknowledge(f.entries[0]);
    const pods=change==='removed'?[]:[{id:uploaded.id,original:true,rejected:change==='rejected'}];
    const route=[{...f.stop,pods}];
    f.client.rpc=async name=>{assert.equal(name,'rr_lease_driver_route');return {data:route};};
    f.client.from=()=>({select(){return this;},eq(){return this;},in(){return {data:[{...uploaded,
      is_current:change!=='superseded',sha256:change==='altered digest'?'0'.repeat(64):uploaded.sha256}]};}});
    const [projected]=await projectOperatorWorkflowDocuments(f.client,f.load.id,route);
    if(change==='rejected')assert.equal(projected.pods[0].rejected,true);
    if(change==='removed')assert.deepEqual(projected.pods,[]);
    await assert.rejects(f.acknowledge(f.entries[1]),e=>e.reviewRequired&&/selection changed/.test(e.message));
    assert.deepEqual(f.state.sends,[]);
    const [saved]=await localStopDocuments(f.client,f.load,f.stop,'delivery');
    assert.equal(await saved.file.text(),await file.text());
  });
}

test('POD review splits 61 originals into ordered PDFs and restores waiting pages after restart',()=>{
  const files=Array.from({length:61},(_,n)=>new Blob([String(n)]));
  const first=podImportBatch(files,[],30,150);
  const second=podImportBatch(files.slice(first.length),[],30,150);
  const last=podImportBatch(files.slice(first.length+second.length),[],30,150);
  assert.deepEqual([first.length,second.length,last.length],[30,30,1]);
  assert.ok([...first,...second,...last].every((file,n)=>file===files[n]));
  const pages=first.map(original=>({original,preview:original}));
  assert.equal(restoredScannerDraft({pages,waiting:second,failedIndex:null}).failedIndex,null);
  assert.equal(restoredScannerDraft({pages:[],waiting:second,failedIndex:null}).failedIndex,0);
  assert.equal(restoredScannerDraft({pages,waiting:second,failedIndex:3}).failedIndex,3);
  assert.equal(podImportBatch(files,pages.slice(1),30,150).length,1);
  assert.equal(podImportBatch(files,[],30,5).length,5);
  assert.deepEqual(podImportBatch(files,[{original:new Blob(['12345'])}],30,5),[]);
  const oversized=new Blob(['123456']);
  assert.deepEqual(podImportBatch([oversized,...files],[],30,5),[oversized]);
});

test('arrival reefer photo queues before check-in and syncs to just that pickup without mail',async t=>{
  const {tagArrivalPhoto,isArrivalPhoto}=await import('../../app/operator/arrivalTemperature.js');
  const {selectedPacket}=await import('../../app/operator/pickupWizard.js');
  const f=fixture(t),id=randomUUID(),file=tagArrivalPhoto(new File(['display'],'IMG.jpg',{type:'image/jpeg'}),id);
  f.stop.arrivedAt=new Date().toISOString();
  const local=await queueStopDocument(f.client,f.scope,{id,file,category:'cargo',ready:true});
  assert.ok(local.pendingSync&&isArrivalPhoto(local));
  assert.equal(f.state.uploads.length,0);
  assert.equal(selectedPacket([local],new Set()).files.length,0);
  assert.equal((await localStopDocuments(f.client,f.load,{...f.stop,key:'pickup-2'},'pickup')).length,0);
  const remote=await f.acknowledge(f.entries[0]);
  const [synced]=await localStopDocuments(f.client,f.load,f.stop,'pickup');
  assert.equal(synced.serverId,remote.id);
  assert.equal(synced.pendingSync,false);
  assert.ok(isArrivalPhoto(remote)&&isArrivalPhoto(synced));
  assert.equal(f.state.uploads[0].p_stop_key,f.stop.key);
  assert.equal(f.state.uploads[0].p_load_id,f.load.id);
  assert.equal(f.state.uploads[0].p_request_id,id);
  assert.equal(f.entries.length,1);
  assert.equal(f.state.sends.length,0);
});
