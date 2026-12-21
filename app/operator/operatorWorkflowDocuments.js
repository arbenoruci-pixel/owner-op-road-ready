import {replayNoLumper,replayBrokerPaid,replayCarrierPaid,releaseCarrierReceipt} from './operatorNoLumper.js';
import {getOperatorWorkflowQueue} from './operatorWorkflowQueue.js';
import {documentQueueScope,verifyDocumentQueueScope,stopDocumentStore,stopDocumentLocallyReady} from './pendingStopDocuments.js';
import {sha256} from './driverRecordUpload.js';
import {filePickupAttachment} from './pickupBol.js';
import {uploadAssignedPod,confirmedAssignedPod} from './podUpload.js';
import {pickupMailStatus,pickupReceiptCoverage,submitPickup,pickupBatchIssue} from './pickupWizard.js';
import {submitDeliveryPacket,deliveryPacket,deliveryPacketVersion,savedDeliveryVersion,deliveryMailForSelection} from './deliveryWizard.js';
import {reviewMailRequest} from './stopDocumentReview.js';
import {readManualPickup} from './manualPickup.js';

const hashPattern=/^[0-9a-f]{64}$/i;
const confirmed=operation=>operation?.state==='confirmed';
const sameIds=(a,b)=>Array.isArray(a)&&a.length===b.length&&a.every((id,index)=>id===b[index]);
const normalized=value=>String(value||'').trim().toLowerCase();
const descriptorFields=['id','load_id','kind','attachment_kind','file_name','mime_type','byte_size','sha256','chunk_count','storage_backend','storage_path','is_ready','operator_visible'];

export function workflowFor(client) {
  return getOperatorWorkflowQueue(client) || (client?.networkClient && getOperatorWorkflowQueue(client.networkClient));
}

function cleanDocument(document) {
  return Object.fromEntries(descriptorFields.filter(key=>document?.[key]!==undefined).map(key=>[key,document[key]]));
}

function reviewError(message) {
  const error=Error(message);error.reviewRequired=true;return error;
}

async function requireCurrent(context) {
  if(context?.isCurrent && !await context.isCurrent())throw Error('This saved workspace is no longer active.');
}

function docOperation(queue,id) {
  return queue?.snapshot().entries?.find(operation=>operation.kind==='document' && operation.requestId===id && !operation.payload?.mode);
}

export function localDocumentDescriptor(scope,row,operation) {
  if(!stopDocumentLocallyReady(row))return null;
  const server=confirmed(operation)?operation.result:row.serverDocument;
  const category=row.category || (scope.purpose==='delivery'?'pod':'bol');
  return {
    ...cleanDocument(server),id:row.id,localId:row.id,serverId:server?.id || null,
    load_id:scope.loadId,stopKey:scope.stopKey,
    kind:category==='pod'?'pod':category==='bol'?'bol':'supporting',attachment_kind:category,
    file_name:row.file.name,mime_type:row.file.type,byte_size:row.file.size,sha256:row.sha256,
    storage_backend:'local',is_ready:true,operator_visible:true,file:row.file,
    workflowRequestId:row.id,pendingSync:!server?.id,localOnly:!server?.id,
  };
}

// A logical file keeps its ID during synchronization, so review selections and
// previews survive a server-issued document ID arriving in the background.
export function mergeStopDocuments(previous=[],incoming=[]) {
  const values=new Map();
  for(const document of [...previous,...incoming])if(document?.id)values.set(document.id,document);
  const aliases=new Set([...values.values()].filter(document=>document.localId&&document.serverId&&document.id!==document.serverId).map(document=>document.serverId));
  return [...values.values()].filter(document=>document.localId || !aliases.has(document.id));
}

// A stop refresh replaces server membership. The only additional eligible
// originals are unsynced phone files. A rejection wins under either alias.
export function activeDeliveryFiles(pods,documents){
  const allowed=new Set(),removed=new Set();
  for(const pod of pods||[]){
    const ids=[pod.id,pod.serverId].filter(Boolean);
    const out=pod.rejected||pod.original!==true||pod.is_current===false?removed:allowed;
    for(const id of ids)out.add(id);
  }
  for(const doc of documents){
    if(doc.rejected||doc.is_current===false||doc.operator_visible===false||doc.is_ready===false)
      for(const id of [doc.id,doc.serverId].filter(Boolean))removed.add(id);
  }
  // The latest server mapping replaces an earlier pending copy with the
  // same logical ID, even if the mapped original is now rejected.
  const latest=new Map(documents.map(doc=>[doc.id,doc]));
  return [...latest.values()].filter(doc=>!removed.has(doc.id)&&!removed.has(doc.serverId)&&
    (allowed.has(doc.id)||allowed.has(doc.serverId)||
     (!doc.serverId&&(doc.pendingSync||doc.localOnly))));
}

export async function queueStopDocument(client,scope,input) {
  const queue=workflowFor(client);
  if(!queue)throw Error('Reopen the load before saving this document.');
  await verifyDocumentQueueScope(client,scope);
  if(!input.ready || !(input.file instanceof Blob) || !input.file.size)throw Error('Finish preparing this document before saving it.');
  const digest=await sha256(await input.file.arrayBuffer());
  if(input.sha256 && input.sha256!==digest)throw reviewError('The saved original changed. Review this document before continuing.');
  // Commit bytes before recording the command, and record the command before
  // showing a completed save. Either interrupted write remains recoverable.
  let row=await stopDocumentStore.put(scope,{...input,sha256:digest,ready:true});
  const operation=await queue.enqueue({kind:'document',requestId:row.id,loadId:scope.loadId,stopKey:scope.stopKey,
    payload:{scope,id:row.id,purpose:scope.purpose,category:row.category,sha256:digest}});
  row=await stopDocumentStore.put(scope,{...row,queued:true,
    ...(confirmed(operation)&&{synced:true,serverDocument:cleanDocument(operation.result)})});
  return localDocumentDescriptor(scope,row,operation);
}

export async function localStopDocuments(client,load,stop,purpose) {
  const queue=workflowFor(client);
  if(!queue)return [];
  const scope=await documentQueueScope(client,load,stop,purpose);
  const rows=await stopDocumentStore.list(scope);
  await verifyDocumentQueueScope(client,scope);
  // A currently reviewed historical original stays available even if it is
  // otherwise old enough for acknowledged-preview retention cleanup.
  await stopDocumentStore.touch(scope,rows.map(row=>row.id)).catch(()=>{});
  return rows.filter(row=>!row.deferred).map(row=>{
    const operation=docOperation(queue,row.id);
    const durableOperation=operation && operation.loadId===scope.loadId && operation.stopKey===scope.stopKey;
    return localDocumentDescriptor(scope,{...row,queued:row.queued||!!durableOperation},operation);
  }).filter(Boolean);
}

export async function projectOperatorWorkflowDocuments(client,loadId,route,routeReadAt) {
  const queue=workflowFor(client);
  if(!queue||!Array.isArray(route))return route;
  const load={id:loadId,operator_id:queue.scope.operatorId};
  return Promise.all(route.map(async stop=>{
    const purpose=stop.kind==='pickup'?'pickup':stop.kind==='delivery'?'delivery':null;
    if(!purpose)return stop;
    if(!queue.forStop(loadId,stop.key).some(operation=>operation.kind==='document'))return stop;
    const documents=await localStopDocuments(client,load,stop,purpose);
    const sources=documents.filter(document=>document.kind===(purpose==='pickup'?'bol':'pod'));
    if(!sources.length)return stop;
    const field=purpose==='pickup'?'bolFiles':'pods',existing=Array.isArray(stop[field])?stop[field]:[];
    const byServer=new Map(sources.filter(doc=>doc.serverId).map(doc=>[doc.serverId,doc]));
    const byLocal=new Map(sources.map(doc=>[doc.id,doc]));
    const preserved=existing.filter(item=>!byServer.has(item.id)&&!byLocal.has(item.id));
    const awaitingRoute=[];
    const projected=sources.flatMap(document=>{
      const acknowledged=existing.find(item=>item.id===document.serverId||item.id===document.id);
      const operation=docOperation(queue,document.workflowRequestId);
      // A stale route cannot prove removal. Keep the preview separate from
      // selectable originals, email, billing and Finish eligibility. Never
      // recover a file omitted or rejected on a newer server read.
      if(purpose==='delivery'&&document.serverId&&!acknowledged){
        if(confirmed(operation)&&operation.result?.id===document.serverId&&
          operation.result.load_id===loadId&&operation.result.kind==='pod'&&
          operation.result.is_ready===true&&operation.result.operator_visible===true&&
          operation.result.sha256===document.sha256&&
          operation.stopKey===stop.key&&Number.isFinite(routeReadAt)&&routeReadAt<operation.confirmedAt)
          awaitingRoute.push({id:document.id,serverId:document.serverId,name:document.file_name});
        return [];
      }
      return {...acknowledged,id:document.id,name:document.file_name,file_name:document.file_name,
        original:acknowledged?.original!==false,rejected:acknowledged?.rejected===true,
        attachedAt:acknowledged?.attachedAt||operation?.occurredAt,
        localOnly:document.localOnly,pendingSync:document.pendingSync,
        localDocument:document,...(document.serverId&&{serverId:document.serverId})};
    });
    const {awaitingPodRoute:_,...current}=stop;
    return {...current,[field]:[...preserved,...projected],...(awaitingRoute.length&&{awaitingPodRoute:awaitingRoute})};
  }));
}

export async function changeLocalDocumentCategory(client,load,stop,document,category) {
  if(!['bol','cargo','seal'].includes(category))throw Error('Choose BOL, Cargo or Seal.');
  const queue=workflowFor(client),scope=await documentQueueScope(client,load,stop,'pickup');
  await verifyDocumentQueueScope(client,scope);
  const row=(await stopDocumentStore.list(scope)).find(item=>item.id===document.localId);
  if(!queue || !stopDocumentLocallyReady(row))throw Error('Reopen the saved file before changing its type.');
  await queue.enqueue({kind:'document',loadId:load.id,stopKey:stop.key,
    payload:{mode:'reclassify',scope,id:row.id,documentRequestId:row.id,category,expectedKind:row.category},
    dependencies:[row.id]});
  const changed=await stopDocumentStore.put(scope,{...row,category});
  return localDocumentDescriptor(scope,changed,docOperation(queue,row.id));
}

export function queuedStopMail(client,loadId,stopKey,purpose) {
  const queue=workflowFor(client);
  const operation=queue?.forStop(loadId,stopKey).filter(item=>item.kind==='send' && item.payload?.purpose===purpose).at(-1);
  if(!operation)return null;
  const body=operation.payload;
  if(confirmed(operation) && operation.result?.status==='accepted')return {...operation.result,requestId:operation.requestId};
  if(confirmed(operation) && operation.result?.status==='office_hold')return {...operation.result,
    status:'review',requestId:operation.requestId,officeHeld:true,reason:'POD saved. Dispatch needs to review the broker email.'};
  const needsReview=['review','blocked','conflict'].includes(operation.state) || operation.reviewRequired;
  return {...body.review,status:needsReview?'review':'queued',requestId:operation.requestId,
    recipient:body.recipient,cc:body.cc,documentIds:body.files.map(file=>file.id),
    sentParts:0,parts:body.parts||0,reason:needsReview?operation.lastError:undefined};
}

export function localPickupMailContext(client,mail,{handled=false}={}) {
  if(workflowFor(client) && handled && mail?.status==='unavailable' &&
    mail.reason==='Confirm loading first.' && mail.recipient && mail.cc && mail.loadNumber) {
    return {...mail,status:'ready',localEligibility:true};
  }
  return mail;
}

export async function queueStopMail(client,{load,stop,purpose,files,review={},recipient=review.recipient,cc=review.cc,finishBasis=null}) {
  const queue=workflowFor(client);
  if(!queue || !files.length || !recipient || (purpose==='pickup'&&!cc))throw Error('Review the saved files and broker address before finishing.');
  await stopDocumentStore.touch({...queue.scope,loadId:load.id,stopKey:stop.key,purpose},files.map(file=>file.localId||file.workflowRequestId).filter(Boolean));
  const current=queuedStopMail(client,load.id,stop.key,purpose);
  const manifest=files.map(document=>({...cleanDocument(document),
    ...(document.workflowRequestId&&{documentRequestId:document.workflowRequestId}),
    ...(document.serverId&&{serverId:document.serverId})}));
  if(manifest.some(file=>!file.id||file.load_id!==load.id))throw Error('The reviewed files belong to a different load.');
  if(current && !(sameIds(current.documentIds,manifest.map(file=>file.id)) && normalized(current.recipient)===normalized(recipient) && normalized(current.cc)===normalized(cc)))
    throw reviewError('A reviewed email is already saved for this stop. Keep its original file selection while its status is checked.');
  if(current&&!finishBasis)return current;
  const issue=purpose==='delivery'?deliveryPacket(files).issue:
    purpose==='pickup'&&!review.sentParts?pickupBatchIssue(files):'';
  if(issue)throw reviewError(issue);
  const input={kind:'send',loadId:load.id,stopKey:stop.key,
    dedupeKey:JSON.stringify(['send',load.id,stop.key,purpose]),
    payload:{purpose,recipient,cc:cc||'',files:manifest,mailPacketVersion:purpose==='delivery'?deliveryPacketVersion:2,review:{...review,documentIds:undefined},
      stop:{key:stop.key,kind:stop.kind,terminalRules:stop.terminalRules||{}},loadNumber:load.load_number},
    dependencies:manifest.map(file=>file.documentRequestId).filter(Boolean)};
  if(!finishBasis){
    await queue.enqueue(input);
    return queuedStopMail(client,load.id,stop.key,purpose);
  }
  // A single local commit owns both actions, even if React unmounts the
  // wizard as soon as it sees the pending stop. Never queue past clearance.
  const proof=current||{status:'queued',requestId:'review',recipient,documentIds:manifest.map(file=>file.id)};
  const complete=purpose==='pickup'
    ? files.some(file=>file.attachment_kind==='bol'||file.kind==='bol') && pickupReceiptCoverage(files,proof).complete
    : purpose==='delivery' && deliveryMailForSelection(proof,recipient,{chosen:files,pending:files})?.status===proof.status;
  if(!complete || !['accepted','queued'].includes(proof.status) || (load.operator_id&&load.operator_id!==queue.scope.operatorId) ||
    stop.kind!==purpose||stop.key!==finishBasis.key||stop.doneAt||stop.pickupReopened||!finishBasis.terminalProgress?.handledAt||
    ((stop.terminalRules?.awaitBrokerOk||review.awaitBrokerOk)&&!finishBasis.terminalProgress.brokerOkAt))
    throw reviewError('Review the files and required approvals before finishing this stop.');
  if(!current&&!review.sentParts&&!stop.terminalRules?.awaitBrokerOk&&!review.awaitBrokerOk)input.payload.finishPacket=true;
  const {finish}=await queue.enqueueMailAndFinish(current
    ?{loadId:load.id,stopKey:stop.key,existingRequestId:current.requestId}:input,{basis:finishBasis});
  return {...queuedStopMail(client,load.id,stop.key,purpose),finishRequestId:finish.requestId};
}

async function savedRow(operation) {
  const {scope,id}=operation.payload;
  const row=(await stopDocumentStore.list(scope)).find(item=>item.id===id);
  if(!row?.ready || !(row.file instanceof Blob) || !row.file.size)throw reviewError('The original file is missing from this phone. Review this stop with the office.');
  const digest=await sha256(await row.file.arrayBuffer());
  if(!hashPattern.test(row.sha256||'') || digest!==row.sha256 || (operation.payload.sha256&&digest!==operation.payload.sha256))
    throw reviewError('The saved original no longer matches its reviewed fingerprint.');
  return row;
}

// Read the authenticated, live server route and current original metadata.
 // A same-name file or a completion timestamp alone cannot settle a saved POD.
async function reconcileDeliveryOriginal(client,operation,context,row) {
  const {scope,mode}=operation.payload||{};
  if(!scope||mode||scope.purpose!=='delivery'||scope.loadId!==operation.loadId||
     scope.stopKey!==operation.stopKey||scope.userId!==context.scope.userId||
     scope.operatorId!==context.scope.operatorId)return null;
  const original=row||await savedRow(operation);
  await requireCurrent(context);
  const {data:route,error:routeError}=await client.rpc('rr_lease_driver_route',{p_load_id:scope.loadId});
  if(routeError||!Array.isArray(route))return null;
  const stops=route.filter(stop=>stop.key===scope.stopKey&&stop.kind==='delivery');
  if(stops.length!==1)return null;
  const ids=[...new Set((stops[0].pods||[]).filter(p=>p.original===true&&p.rejected===false&&p.id).map(p=>p.id))];
  if(!ids.length)return null;
  await requireCurrent(context);
  const {data:docs,error}=await client.from('rr_lease_documents')
    .select('id,load_id,kind,file_name,mime_type,byte_size,sha256,is_ready,is_current,operator_visible')
    .eq('load_id',scope.loadId).eq('kind','pod').eq('sha256',original.sha256)
    .eq('is_ready',true).eq('is_current',true).eq('operator_visible',true).in('id',ids);
  if(error||!Array.isArray(docs))return null;
  const matches=docs.filter(doc=>ids.includes(doc.id)&&doc.load_id===scope.loadId&&doc.kind==='pod'&&
    doc.sha256===original.sha256&&doc.byte_size===original.file.size&&doc.mime_type===original.file.type&&
    doc.is_ready===true&&doc.is_current===true&&doc.operator_visible===true);
  if(matches.length!==1)return null;
  await requireCurrent(context);
  return {...cleanDocument(matches[0]),attachment_kind:'pod'};
}

function confirmedDocument(queue,operation,reference) {
  if(!reference.documentRequestId)return {...reference,id:reference.serverId||reference.id};
  const upload=docOperation(queue,reference.documentRequestId),document=upload?.result;
  if(!confirmed(upload) || upload.loadId!==operation.loadId || upload.stopKey!==operation.stopKey ||
    !document?.id || document.load_id!==operation.loadId || (reference.sha256 && document.sha256!==reference.sha256))
    throw reviewError('A reviewed original still needs its matching server acknowledgement.');
  const classification=queue.forStop(operation.loadId,operation.stopKey)
    .filter(item=>item.kind==='document'&&item.payload?.mode==='reclassify'&&item.payload.documentRequestId===reference.documentRequestId&&confirmed(item)).at(-1);
  return {...reference,...document,...(classification?.result||{})};
}

// A persisted packet is immutable. Recheck the entire set together before
// replay so a stale first or last page cannot cause a partial submission.
export async function verifyDeliveryOriginals(client,loadId,stopKey,files,context){
  await requireCurrent(context);
  const {data:route,error}=await client.rpc('rr_lease_driver_route',{p_load_id:loadId});
  if(error)throw Object.assign(Error('Could not verify the delivery originals.'),{code:error.code,status:error.status});
  const stops=Array.isArray(route)?route.filter(stop=>stop.kind==='delivery'&&stop.key===stopKey):[];
  const hold=()=>reviewError('The saved POD selection changed. Review the current originals with dispatch.');
  if(stops.length!==1||!files.length||new Set(files.map(f=>f.id)).size!==files.length)throw hold();
  const pods=stops[0].pods||[];
  if(files.some(file=>!pods.some(p=>p.id===file.id&&p.original===true&&p.rejected===false)))throw hold();
  await requireCurrent(context);
  const {data:docs,error:failure}=await client.from('rr_lease_documents')
    .select('id,load_id,kind,is_ready,is_current,operator_visible,sha256')
    .eq('load_id',loadId).eq('kind','pod').eq('is_ready',true).eq('is_current',true)
    .eq('operator_visible',true).in('id',files.map(f=>f.id));
  if(failure)throw Object.assign(Error('Could not verify the current PODs.'),{code:failure.code,status:failure.status});
  if(!Array.isArray(docs)||docs.length!==files.length||files.some(file=>!docs.some(d=>d.id===file.id&&
    d.load_id===loadId&&d.kind==='pod'&&d.is_ready===true&&d.is_current===true&&d.operator_visible===true&&
    (!file.sha256||file.sha256===d.sha256))))throw hold();
  await requireCurrent(context);
}

export function installOperatorDocumentExecutors(queue,{client,requestApi}) {
  const unregisterLumper=queue.register('lumper_none',replayNoLumper);
  const unregisterBroker=queue.register('lumper_broker',replayBrokerPaid);
  const unregisterCarrier=queue.register('lumper_carrier',replayCarrierPaid,{confirmed:releaseCarrierReceipt});
  const unregisterDocument=queue.register('document',async(operation,context)=>{
    const {scope,id,mode,category}=operation.payload;
    if(scope.loadId!==operation.loadId||scope.stopKey!==operation.stopKey)throw reviewError('The saved document scope changed.');
    if(mode==='reclassify') {
      const original=confirmedDocument(queue,operation,{documentRequestId:id});
      await requireCurrent(context);
      const {data,error}=await client.rpc('rr_pickup_attachment_reclassify',{p_load_id:scope.loadId,p_stop_key:scope.stopKey,
        p_document_id:original.id,p_kind:category,p_expected_kind:operation.payload.expectedKind});
      if(error || data?.id!==original.id || data.load_id!==scope.loadId || data.attachment_kind!==category)
        throw reviewError(error?.message || 'The file type changed while it was waiting to save. Review this file.');
      return data;
    }
    const row=await savedRow(operation);
    await requireCurrent(context);
    if(scope.purpose==='pickup') {
      const result=await filePickupAttachment(client,scope.loadId,scope.stopKey,row.file,id,category);
      if(result.is_ready!==true || result.byte_size!==row.file.size)throw Error('The original is saved on this phone while its complete server copy is verified.');
      return result;
    }
    if(scope.purpose!=='delivery'||typeof requestApi!=='function')throw reviewError('This document cannot be uploaded from this workspace.');
    // Keep the logical operation ID even if a server reservation expires.
    // The replacement reservation is saved alongside the original bytes.
    const reservation={...row,id:row.serverDocument?.reservationId||id,
      onRequestIdChanged:async(next)=>{await requireCurrent(context);await stopDocumentStore.put(scope,{...row,serverDocument:{reservationId:next}});}};
    const result=await uploadAssignedPod(async(...args)=>{await requireCurrent(context);return requestApi(...args);},client,reservation,scope.loadId,scope.stopKey);
    try{confirmedAssignedPod(result,scope.loadId,scope.stopKey);}
    catch{
      const existing=await reconcileDeliveryOriginal(client,operation,context,row).catch(()=>null);
      if(existing)return existing;
      throw reviewError('The POD was not acknowledged for this delivery. Review the saved original.');
    }
    return {id:result.documentId,load_id:scope.loadId,kind:'pod',attachment_kind:'pod',file_name:row.file.name,
      mime_type:row.file.type,byte_size:row.file.size,sha256:row.sha256,is_ready:true,operator_visible:true};
  },{reconcile:(operation,context)=>reconcileDeliveryOriginal(client,operation,context),confirmed:async(operation,result,context)=>{
    const {scope,id}=operation.payload;
    const row=(await stopDocumentStore.list(scope)).find(item=>item.id===id);
    // Keep the original as the offline preview cache; it is no longer a
    // pending upload. A failed cleanup leaves the durable server receipt.
    if(row){await requireCurrent(context);await stopDocumentStore.put(scope,{...row,queued:true,synced:true,serverDocument:cleanDocument(result)});}
  }});

  const unregisterSend=queue.register('send',async (operation,context)=>{
    await requireCurrent(context);
    const sendingClient={
      rpc:async(...args)=>{await requireCurrent(context);return client.rpc(...args);},
      functions:{invoke:async(...args)=>{await requireCurrent(context);return client.functions.invoke(...args);}},
    };
    const body=operation.payload;
    const files=body.files.map(reference=>confirmedDocument(queue,operation,reference));
    const serverIds=files.map(file=>file.id),logicalIds=body.files.map(file=>file.id);
    // Transfer only an explicitly approved new pair, after every file and
    // payment decision is confirmed. Unpaired/legacy/clearance sends retain
    // their original receipt handling. No binary data or auth in the job.
    const finish=body.finishPacket&&queue.forStop(operation.loadId,operation.stopKey).find(row=>
      row.kind==='workflow'&&row.action==='complete'&&row.state==='pending'&&!row.reviewRequired&&
      row.userId===operation.userId&&row.operatorId===operation.operatorId&&row.epoch===operation.epoch&&
      row.dependencies?.length===1&&row.dependencies[0]===operation.requestId);
    if(finish && typeof requestApi==='function'){
      await requireCurrent(context);
      const result=await requestApi(client,'finish-packet',{
        userId:operation.userId,operatorId:operation.operatorId,loadId:operation.loadId,stopKey:operation.stopKey,
        purpose:body.purpose,recipient:body.recipient,cc:body.cc,loadNumber:body.loadNumber,
        files:files.map(({id,sha256})=>({id,sha256})),requestId:finish.requestId,occurredAt:finish.occurredAt,
        routeVersion:finish.payload.routeVersion,driverVersion:finish.payload.driverVersion,
      });
      if(result?.status==='review')throw reviewError('The files, assignment or email need review. Check this stop with dispatch.');
      const held=result?.status==='office_hold' && body.purpose==='delivery' && result.stopKey===operation.stopKey &&
        Number.isFinite(Date.parse(result.doneAt)) && !body.stop?.terminalRules?.sendDocument && !body.stop?.terminalRules?.awaitBrokerOk;
      if(result?.status!=='accepted'&&!held)throw Error('Waiting for the saved packet to sync.');
      if(result.requestId!==finish.requestId||!sameIds(result.documentIds,serverIds)||
         normalized(result.recipient)!==normalized(body.recipient)||result.parts!==1||result.sentParts!==(held?0:1)||
         (body.purpose==='pickup'&&(normalized(result.cc)!==normalized(body.cc)||!pickupReceiptCoverage(files,result).complete)))
        throw reviewError('The broker email receipt changed. Ask dispatch to review this stop.');
      // The next command replays the same ID to obtain its own signed-in
      // receipt, including when the phone slept during the first response.
      return {...result,mailPacketVersion:body.mailPacketVersion,documentIds:logicalIds,serverDocumentIds:serverIds};
    }
    if(body.purpose==='pickup') {
      const current=await pickupMailStatus(sendingClient,operation.loadId,operation.stopKey);
      await requireCurrent(context);
      if(['unknown','checking','preparing','sending'].includes(current.status))throw Error('Waiting to confirm the existing pickup email attempt.');
      if(normalized(current.recipient)!==normalized(body.recipient)||normalized(current.cc)!==normalized(body.cc) ||
        (current.loadNumber&&current.loadNumber!==body.loadNumber))throw reviewError('The broker or driver email changed. Review the saved email before sending.');
      const reviewedClearance=body.review?.awaitBrokerOk ?? body.stop?.terminalRules?.awaitBrokerOk ?? false;
      if(current.awaitBrokerOk!=null && current.awaitBrokerOk!==reviewedClearance)
        throw reviewError('The broker clearance requirement changed. Review this pickup with dispatch.');
      if(['review','stale','unavailable','attachment_limit'].includes(current.status))throw reviewError(current.reason||'The pickup email needs review before it can be submitted.');
      if(!['ready','retry','accepted'].includes(current.status))throw Error('Waiting to confirm the existing pickup email attempt.');
      // Replay may find a receipt from a previous attempt. Apply the same
      // multipart proof before releasing any dependent completion command.
      const receipt=current.status==='accepted'?current:await submitPickup(sendingClient,operation.loadId,operation.stopKey,current,files);
      if(receipt.status!=='accepted') {
        if(['review','stale','unavailable','attachment_limit'].includes(receipt.status))throw reviewError(receipt.reason||'The pickup email needs review.');
        throw Error('Waiting for the pickup email acknowledgement.');
      }
      if(!sameIds(receipt.documentIds,serverIds))throw reviewError('The pickup email acknowledgement has a different file selection.');
      if(!pickupReceiptCoverage(files,receipt).complete)throw reviewError('The pickup email receipt is incomplete. Ask dispatch to check every part.');
      return {...receipt,documentIds:logicalIds,serverDocumentIds:serverIds};
    }
    if(body.purpose!=='delivery')throw reviewError('Unknown saved email purpose.');
    await verifyDeliveryOriginals(client,operation.loadId,operation.stopKey,files,context);
    const receipt=await submitDeliveryPacket(files,(group,statusOnly)=>reviewMailRequest({client:sendingClient,loadId:operation.loadId,
      stop:body.stop,recipient:body.recipient,files:group.map(file=>({id:file.id,stopKey:operation.stopKey})),statusOnly}),undefined,savedDeliveryVersion(body.mailPacketVersion));
    if(receipt.status!=='accepted') {
      if(['review','stale','unavailable','attachment_limit'].includes(receipt.status))throw reviewError('The delivery email needs review before it can be submitted.');
      throw Error('Waiting for the delivery email acknowledgement.');
    }
    return {...receipt,mailPacketVersion:savedDeliveryVersion(body.mailPacketVersion),
      recipient:body.recipient,documentIds:logicalIds,serverDocumentIds:serverIds};
  },{reconcile:(operation,context)=>readManualPickup(client,operation,context,
    file=>confirmedDocument(queue,operation,file))});
  return ()=>{unregisterDocument?.();unregisterSend?.();unregisterLumper?.();unregisterBroker?.();unregisterCarrier?.();};
}
