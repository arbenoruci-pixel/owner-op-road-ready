export const unfinished = r => r.kind==='workflow' && r.action==='complete' &&
  ['pending','sending','blocked','review','conflict'].includes(r.state);

const minutesElapsed=(time,now)=>Number.isFinite(Date.parse(time)) && now-Date.parse(time)>=5*60*1000;

// The route masks manuallySentDocumentId if the assigned recipient changed.
// A timestamp alone, a different delivery or a superseded file is not evidence.
function dispatchIssue(stop,receipts,now){
  const progress=stop.terminalProgress;
  if(!stop.key||!['pickup','delivery'].includes(stop.kind)||!Number.isFinite(Date.parse(progress?.handledAt)))return null;
  const pickup=stop.kind==='pickup',kind=pickup?'bol':'pod',label=kind.toUpperCase();
  const files=pickup?stop.bolFiles:stop.pods;
  const current=(files||[]).filter(doc=>doc.is_current!==false);
  const docs=current.filter(doc=>!doc.rejected && doc.id);
  const scoped=receipts.filter(r=>r.stopKey===stop.key && r.kind===kind);
  if(!docs.length){
    if(current.some(doc=>doc.rejected))return {level:'action',message:label+' needs correction.'};
    // Older route summaries omit the document list. Only trust the stop-level
    // receipt there, never when an actual list is available for matching.
    if(!files && scoped.some(r=>r.status==='accepted'))return null;
    // This is a paperwork reminder. No email attempt is implied by unloading.
    if(!minutesElapsed(progress.handledAt,now))return null;
    return {level:'waiting',message:'Waiting for '+label+' paperwork.'};
  }
  const outstanding=docs.filter(doc=>!(
    (progress.manuallySentAt && progress.manuallySentDocumentId===doc.id) ||
    scoped.some(r=>r.status==='accepted' && r.documentId===doc.id)
  ));
  if(!outstanding.length)return null;
  const attempts=scoped.filter(r=>outstanding.some(doc=>doc.id===r.documentId));
  if(attempts.some(r=>['failed','review','returned','blocked'].includes(r.status)))
    return {level:'action',message:label+' email needs review. Check the submission before resending.'};
  // The current receipt RPC returns accepted submissions only. Never estimate
  // a send time from handledAt, a file timestamp, or Finish.
  const attemptedAt=Math.max(...attempts.filter(r=>r.status==='sending').map(r=>Date.parse(r.at)).filter(Number.isFinite));
  if(Number.isFinite(attemptedAt)){
    if(now-attemptedAt<5*60*1000)return null;
    return {level:'review',message:label+' submission unconfirmed after 5 minutes. Check Sent before resending.'};
  }
  if(!stop.doneAt)return {level:'waiting',message:label+' saved. Waiting for Finish.'};
  return {level:'review',message:label+' saved. Verify the broker email in Sent before resending.'};
}

export function lateStops(route,receipts,now=Date.now()){
  return route.filter(stop=>dispatchIssue(stop,receipts,now));
}

export async function dispatchChecks(client,ids,signal){
  if(!ids.length)return [];
  const result=await client.from('rr_lease_loads').select('id,load_number,operator_id')
    .in('operator_id',ids).in('status',['assigned','picked_up']).eq('load_type','FREIGHT')
    .is('cancelled_at',null).order('updated_at',{ascending:false}).limit(100).abortSignal(signal);
  if(result.error)throw result.error;
  const alerts=[];
  for(const load of result.data){
    if(/^TEST/i.test(load.load_number))continue;
    const args={p_load_id:load.id};
    const route=await client.rpc('rr_lease_driver_route',args).abortSignal(signal);
    if(route.error)throw route.error;
    const pending=lateStops(route.data,[]);
    if(!pending.length)continue;
    const receipt=await client.rpc('rr_driver_stop_mail_receipts',args).abortSignal(signal);
    if(receipt.error)throw receipt.error;
    for(const stop of pending){
      const issue=dispatchIssue(stop,receipt.data,Date.now());
      if(!issue)continue;
      const kind=stop.kind==='pickup'?'Pickup':'Delivery';
      const position=stop.number||route.data.filter(s=>s.kind===stop.kind).indexOf(stop)+1;
      const label=kind+' '+position+(stop.place?' · '+stop.place:'');
      alerts.push({id:load.id+':'+stop.key,number:load.load_number,kind:stop.kind,label,operator:load.operator_id,...issue});
    }
  }
  return alerts;
}

// Count delivery stops with server-side PODs, never individual pages or local drafts.
export function completedPaperwork(deliveries,legacyReceived=false){
  const saved=stop=>(stop.pods||[]).filter(doc=>doc.id&&!doc.pending&&!doc.pendingSync&&!doc.localOnly&&!doc.rejected&&doc.is_current!==false);
  const last=deliveries.at(-1);
  const ids=last?saved(last).map(doc=>doc.id):[];
  const manual=last?.terminalProgress?.manuallySentAt && last.terminalProgress.manuallySentDocumentId;
  const count=deliveries.filter(stop=>saved(stop).length).length ||
    (deliveries.length===1 && !last.pods?.length && legacyReceived ? 1 : 0);
  return {podSummary:count+' of '+deliveries.length+' PODs',lastDelivery:last?.key,
    lastPodIds:JSON.stringify(ids.filter(id=>id!==manual)),reportedByOffice:ids.includes(manual)};
}

export function submissionVerified(rows,stopKey,documentIds){
  return Boolean(stopKey && documentIds.length && Array.isArray(rows) && documentIds.every(id=>rows.some(row=>
    row.stopKey===stopKey && row.kind==='pod' && row.status==='accepted' && row.documentId===id)));
}
