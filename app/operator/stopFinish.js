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
