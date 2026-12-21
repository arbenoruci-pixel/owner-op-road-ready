// Only an explicit office confirmation identifies a manual BOL. Closing an
// alert, uploading a file or confirming loading is never a mail receipt.
export async function confirmOfficeBol(client,{loadId,loadNumber,jobId=null,stopKey=null,recipient},ask){
  const rpc=async p_confirm=>{
    const {data,error}=await (client.networkClient||client).rpc('rr_office_manual_pickup',{
      p_load_id:loadId,p_stop_key:stopKey,p_job_id:jobId,p_confirm,
    });
    if(error||!data)throw Error('Refresh the pickup and check the current BOL and broker. Do not resend.');
    return data;
  };
  const preview=await rpc(null);
  if(preview.loadId!==loadId||preview.loadNumber!==loadNumber||!preview.stopKey||!preview.recipient||
     (jobId&&preview.jobId!==jobId)||(stopKey&&preview.stopKey!==stopKey)||
     (recipient&&preview.recipient!==recipient)||!preview.bolIds?.length||
     !Array.isArray(preview.files))throw Error('Pickup details changed. Refresh and review the BOL.');
  const bols=preview.files.filter(f=>f.kind==='bol');
  if(bols.length!==preview.bolIds.length||bols.some((f,i)=>!f.name||f.id!==preview.bolIds[i]))
    throw Error('Review the current BOL files before confirming.');
  const suffix=preview.awaitBrokerOk?'Broker clearance is still required.':'A saved Finish can now continue.';
  if(!ask(['Confirm you already sent the following BOL files for #'+loadNumber+' to '+preview.recipient+'?',
    ...bols.map(f=>f.name),'','No email will be sent. Photos stay on the load.',suffix].join('\n')))return false;
  const result=await rpc(preview);
  if(result.status!=='recorded'||!Number.isFinite(Date.parse(result.sentAt))||
    JSON.stringify(result.bolIds)!==JSON.stringify(preview.bolIds))throw Error('Refresh to verify the manual BOL confirmation.');
  return true;
}

const address=value=>String(value||'').trim().toLowerCase();
const same=(a,b)=>Array.isArray(a)&&a.length===b.length&&a.every((x,i)=>x===b[i]);

// Resolve only the mail dependency of an existing pickup Finish. No call here
// can send a message, upload a file, create a Finish or grant broker clearance.
export async function readManualPickup(client,operation,context,resolveFile){
  const {payload:body,loadId,stopKey,epoch}=operation;
  const {queue,scope}=context;
  if(operation.kind!=='send'||operation.state!=='review'||operation.recoveryConflict||!epoch||
    body?.purpose!=='pickup'||body.stop?.kind!=='pickup'||body.stop.key!==stopKey||
    body.stop.terminalRules?.awaitBrokerOk||body.review?.awaitBrokerOk||body.review?.sentParts>0||
    !body.files?.length||!body.recipient||!body.cc||operation.userId!==scope.userId||
    operation.operatorId!==scope.operatorId)return null;
  const pairs=queue.forStop(loadId,stopKey).filter(r=>r.kind==='workflow'&&r.action==='complete'&&
    r.dependencies?.includes(operation.requestId));
  const finish=pairs[0];
  if(pairs.length!==1||finish.state!=='pending'||finish.reviewRequired||finish.recoveryConflict||
    finish.epoch!==epoch||finish.userId!==operation.userId||finish.operatorId!==operation.operatorId||
    finish.dependencies.length!==1||!finish.payload?.routeVersion||!finish.payload.driverVersion)return null;
  const files=body.files.map(resolveFile),ids=files.map(f=>f.id);
  if(new Set(ids).size!==ids.length||files.some((f,i)=>!f.id||f.load_id!==loadId||
     f.is_ready!==true||f.operator_visible===false||!f.sha256||f.rejected||
     (body.files[i].serverId&&body.files[i].serverId!==f.id)))return null;
  if(!await context.isCurrent())return null;
  const {data:m,error}=await client.rpc('rr_driver_manual_pickup',{p_load_id:loadId,p_stop_key:stopKey});
  if(error||m?.source!=='manual'||m.status!=='accepted'||m.awaitBrokerOk!==false||
    m.loadId!==loadId||m.stopKey!==stopKey||m.operatorId!==scope.operatorId||m.loadNumber!==body.loadNumber||
    m.routeVersion!==finish.payload.routeVersion||m.driverVersion!==finish.payload.driverVersion||
    address(m.recipient)!==address(body.recipient)||address(m.cc)!==address(body.cc)||
    !(Date.parse(m.handledAt)<=Date.parse(finish.occurredAt))||!(Date.parse(m.sentAt)>=Date.parse(m.handledAt))||
    !Array.isArray(m.files)||!m.bolIds?.length||!await context.isCurrent())return null;
  const bols=files.filter(f=>f.kind==='bol');
  if(!same(m.bolIds,bols.map(f=>f.id).sort()))return null;
  // A pre-existing manual send can precede queue submission. In that case
  // no packet exists, and only its exact BOL set is eligible.
  if(m.jobId ? (!same(m.packetIds,ids)||m.files.length!==files.length) : m.packetIds!=null)return null;
  if(files.some(f=>!m.files.some(d=>d.id===f.id&&d.sha256===f.sha256&&
    d.kind===(f.attachment_kind||f.kind)&&(f.kind==='bol'?d.kind==='bol':
      f.kind==='supporting'&&['cargo','seal'].includes(d.kind)))))return null;
  // Keep logical IDs for phone previews. Only BOLs appear on this receipt,
  // even if the original failed packet included cargo and seal photos.
  return {status:'accepted',source:bols.length>1?'office_manual':'manual',recipient:m.recipient,cc:m.cc,
    loadNumber:m.loadNumber,sentAt:m.sentAt,count:bols.length,parts:1,sentParts:1,awaitBrokerOk:false,
    documentIds:bols.map(f=>body.files[ids.indexOf(f.id)].id),serverDocumentIds:bols.map(f=>f.id)};
}
