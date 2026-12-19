// The queue can infer a predecessor even when the wizard supplied none.
// Only this stop's exact Finish can stand in for a still-missing server time.
export function stopFinishCommand(queue,loadId,stop) {
  return queue?.forStop(loadId,stop.key).findLast(row=>
    row.kind==='workflow' && row.action==='complete' &&
    row.payload?.routeVersion===(stop.workflowRouteVersion||'initial') &&
    row.payload?.driverVersion===(stop.workflowDriverVersion||'initial'));
}

export function pendingStopFinish(queue,loadId,stop,receipt) {
  const row=stopFinishCommand(queue,loadId,stop);
  if(!row || !['pending','sending'].includes(row.state) || row.reviewRequired)return null;
  if(receipt!==undefined && !(receipt?.key===stop.key && receipt.pendingSync===true &&
    receipt.localRequestId===row.requestId && Array.isArray(receipt.localRequestIds) &&
    receipt.localRequestIds.includes(row.requestId)))return null;
  return row;
}

// A saved Finish can be waiting on a held document or email several steps back.
export function finishHold(entries,command) {
  const pending=[command],seen=new Set();
  const byId=new Map(entries.map(row=>[row.requestId,row]));
  while(pending.length){
    const row=pending.pop();
    if(!row || seen.has(row.requestId) || row.state==='confirmed')continue;
    seen.add(row.requestId);
    if(['review','blocked','conflict'].includes(row.state)||row.reviewRequired)return row;
    for(const id of row.dependencies||[])pending.push(byId.get(id));
  }
  return null;
}

// A reviewed message is not evidence of either an upload or a release.
// Report only independently acknowledged work for the same saved stop.
export function heldMailProgress(entries,scope,command,stop,hold=finishHold(entries,command)){
  // A retry after an ambiguous response is different from a review. Never
  // infer that the message was sent or that dispatch has opened an alert.
  const mail=hold||entries.find(row=>row.kind==='send'&&row.state==='pending'&&row.attempts>0&&
    command?.dependencies?.includes(row.requestId));
  if(mail?.kind!=='send'||(hold&&mail.state!=='review')||mail.recoveryConflict||command?.state!=='pending'||
    command.action!=='complete'||command.kind!=='workflow'||command.stopKey!==stop.key||
    !command.dependencies?.includes(mail.requestId)||!command.epoch||
    command.payload?.routeVersion!==(stop.workflowRouteVersion||'initial')||
    command.payload?.driverVersion!==(stop.workflowDriverVersion||'initial')||
    stop.doneAt||stop.arrivalNeedsReview||stop.pickupReopened)return null;
  const sameStop=row=>row.userId===scope.userId&&row.operatorId===scope.operatorId&&
    row.epoch===command.epoch&&row.loadId===command.loadId&&row.stopKey===stop.key;
  const files=mail.payload?.files;
  if(!sameStop(command)||!sameStop(mail)||mail.payload?.purpose!==stop.kind||
    !Array.isArray(files)||!files.length)return null;
  const rows=entries.filter(sameStop);
  const handled=rows.findLast(row=>row.kind==='workflow'&&row.action==='handled'&&
    row.payload?.routeVersion===command.payload.routeVersion&&row.payload?.driverVersion===command.payload.driverVersion);
  // A projected tap in terminalProgress may still be offline. Prefer the
  // verified workflow result. A clean server stop can also supply the time.
  const stamp=handled?.state==='confirmed'&&handled.result?.key===stop.key
    ?handled.result.terminalProgress?.handledAt
    :!handled&&!stop.pendingSync&&!stop.localOnly?stop.terminalProgress?.handledAt:null;
  const handledAt=Number.isFinite(Date.parse(stamp))?stamp:null;
  const attached=(stop.kind==='delivery'?stop.pods:stop.bolFiles)||[];
  const uploads=new Map(rows.filter(row=>row.kind==='document'&&!row.payload?.mode&&row.state==='confirmed')
    .map(row=>[row.requestId,row.result]));
  const received=new Set();
  for(const file of files){
    if(!file?.id||file.load_id!==command.loadId)continue;
    const result=uploads.get(file.documentRequestId);
    if(result&&((file.serverId&&file.serverId!==result.id)||(file.sha256&&result.sha256!==file.sha256)))continue;
    const id=file.serverId||result?.id||file.id;
    const routeFile=attached.find(item=>item.id===id||item.serverId===id);
    if(routeFile?.rejected||routeFile?.original===false||routeFile?.is_current===false)continue;
    const acknowledged=result?.id===id&&result.load_id===command.loadId&&result.is_ready===true&&
      result.operator_visible!==false;
    const onServer=routeFile?.original===true&&!routeFile.localOnly&&!routeFile.pendingSync;
    if(acknowledged||onServer)received.add(id);
  }
  return {handledAt,received:received.size,total:files.length,review:mail.state==='review'};
}
