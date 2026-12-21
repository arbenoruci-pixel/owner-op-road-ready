import {isRetiredTestLoad} from './loadIdentity.js';
import {readDeadline} from './operatorRead.js';

const actions={arrive:'Arrival',check_in:'Check-in',broker_ok:'Broker confirmation',
  complete:'Finish stop',pickup_close:'Finish pickup paperwork'};
const documents={bol:'BOL',pod:'POD',cargo:'Cargo photo',seal:'Seal photo'};
const statuses={closed:'Closed',cancelled:'Cancelled',delivered:'Delivered',picked_up:'Picked up',assigned:'Assigned',staging:'Staging'};
const savedTime=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric',
  year:'numeric',hour:'numeric',minute:'2-digit',timeZoneName:'short'});

export function scopedSteps(entries,scope){
  return entries.filter(row=>row.userId===scope.userId&&row.operatorId===scope.operatorId);
}

// Read only the signed-in driver's loads. The company inbox may be showing
// another driver and their selected settlement has no bearing on this queue.
export async function checkStepLoads(client,scope,ids,{routes=true}={}){
  if(!ids.length)return [];
  if(ids.length>60){
    const batches=[];
    for(let start=0;start<ids.length;start+=60)batches.push(checkStepLoads(client,scope,ids.slice(start,start+60),{routes}));
    return (await Promise.all(batches)).flat();
  }
  const {data,error}=await readDeadline(client.from('rr_lease_loads')
    .select('id,operator_id,load_number,status,cancelled_at,broker_rules,final_pod_id')
    .eq('operator_id',scope.operatorId).in('id',ids));
  if(error||!Array.isArray(data))throw Error('Could not check current loads.');
  const loads=data.filter(load=>load.operator_id===scope.operatorId&&ids.includes(load.id));
  if(!routes)return loads;
  // The regular load view can include locally projected progress. Only a
  // direct read can establish which stop timestamps are already on the server.
  return Promise.all(loads.map(async load=>{
    if(isRetiredTestLoad(load)||(typeof routes==='function'&&!routes(load)))return load;
    try{
      const {data:route,error}=await readDeadline(client.rpc('rr_lease_driver_route',{p_load_id:load.id}));
      if(!error&&Array.isArray(route))return {...load,serverStops:route};
    }catch{/* A route may be unavailable even when the load is visible. */}
    return load;
  }));
}

// Presentation only. A dispatcher can finish a delivery while the phone is
// holding a broker email for review. Never acknowledge or replay either row.
export function completedMailHistory(entries,scope,loads){
  const rows=scopedSteps(entries,scope);
  const history=new Set();
  for(const mail of rows){
    if(mail.kind!=='send'||mail.state!=='review'||mail.payload?.purpose!=='delivery'||
       mail.recoveryConflict||!mail.epoch||!mail.stopKey||!mail.requestId)continue;
    const load=loads.find(item=>item.id===mail.loadId&&item.operator_id===scope.operatorId);
    if(!load?.final_pod_id||load.cancelled_at||!['delivered','closed'].includes(load.status)||
       !Array.isArray(load.serverStops))continue;
    const matches=load.serverStops.filter(stop=>stop.key===mail.stopKey);
    const stop=matches[0];
    if(matches.length!==1||stop.kind!=='delivery'||!Number.isFinite(Date.parse(stop.doneAt))||
       stop.arrivalNeedsReview||stop.pickupReopened||stop.localOnly||stop.pendingSync||
       !stop.pods?.some(pod=>pod.id===load.final_pod_id&&pod.original===true&&!pod.rejected&&
         !pod.pending&&!pod.pendingSync&&!pod.localOnly&&pod.is_current!==false))continue;
    // Keep every document, conflict, and unrelated dependency visible.
    const sameStop=row=>row.loadId===mail.loadId&&row.stopKey===mail.stopKey&&row.epoch===mail.epoch;
    if(mail.dependencies?.some(id=>!rows.some(row=>row.requestId===id&&row.state==='confirmed'&&
       row.epoch===mail.epoch&&row.loadId===mail.loadId)))continue;
    const waitingOn=id=>rows.filter(row=>row.state!=='confirmed'&&row.dependencies?.includes(id));
    const waiting=waitingOn(mail.requestId);
    if(waiting.length){
      const finish=waiting[0];
      if(waiting.length!==1||!sameStop(finish)||finish.kind!=='workflow'||finish.action!=='complete'||
         finish.state!=='pending'||finish.reviewRequired||finish.recoveryConflict||
         finish.dependencies.length!==1||waitingOn(finish.requestId).length||
         finish.payload?.routeVersion!==stop.workflowRouteVersion||
         finish.payload?.driverVersion!==stop.workflowDriverVersion)continue;
      history.add(finish.requestId);
    }
    history.add(mail.requestId);
  }
  return history;
}

// Match by scoped ID. A number typed on this phone is only a display hint.
export function stepAlerts(entries,scope,loads){
  const retired=loads.filter(load=>load.operator_id===scope.operatorId&&isRetiredTestLoad(load));
  const excluded=new Set(retired.map(load=>load.id));
  const pending=scopedSteps(entries,scope).filter(row=>row.state!=='confirmed'&&!excluded.has(row.loadId));
  const held=pending.filter(row=>row.state==='review'||row.state==='blocked');
  // Dismissing a reminder never dismisses other work waiting on it.
  const dismissed=held.filter(row=>row.alertDismissed);
  const dependencies=new Set(pending.flatMap(row=>row.dependencies||[]));
  const blocking=dismissed.filter(row=>dependencies.has(row.requestId));
  return {retired,pending,held,issues:held.filter(row=>!row.alertDismissed),dismissed,blocking};
}

function task(row,routeStop){
  const {action,kind,payload={}}=row;
  const stop=/^(pickup|delivery)(?:[-_](\d+))?$/i.exec(row.stopKey);
  const purpose=routeStop?.kind||stop?.[1].toLowerCase()||payload.stop?.kind||payload.purpose||payload.scope?.purpose;
  const label=purpose==='pickup'?'Pickup':purpose==='delivery'?'Delivery':'Stop';
  const number=routeStop?.number||stop?.[2];
  const name=label+(number?' '+number:!stop&&!routeStop?' …'+row.stopKey.slice(-6):'');
  let step=actions[action]||'Stop update';
  if(action==='handled')step=purpose==='pickup'?'Loading':purpose==='delivery'?'Unloading':'Freight handling';
  if(action?.startsWith('sent:'))step='Manual email confirmation';
  if(kind==='lumper_none')step='No lumper confirmation';
  if(kind==='lumper_broker')step='Broker-paid lumper confirmation';
  if(kind==='lumper_carrier')step='Lumper receipt upload';
  if(kind==='send')step='Broker email';
  if(kind==='document'){
    const file=documents[payload.category]||(purpose==='delivery'?'POD':'Document');
    step=file+(payload.mode==='reclassify'?' type change':' upload');
  }
  return name+' · '+step;
}

function serverProgress(row,load,stop){
  if(!load?.serverStops||row.kind!=='workflow')return '';
  if(!stop)return 'The saved stop is missing from the current route.';
  if(row.payload?.routeVersion&&stop.workflowRouteVersion&&row.payload.routeVersion!==stop.workflowRouteVersion)
    return 'The current route differs from the one saved on this phone.';
  const fields={arrive:stop.arrivedAt,check_in:stop.terminalProgress?.checkedInAt,
    handled:stop.terminalProgress?.handledAt,broker_ok:stop.terminalProgress?.brokerOkAt,complete:stop.doneAt};
  if(!Object.hasOwn(fields,row.action))return '';
  const stamp=Date.parse(fields[row.action]);
  return Number.isFinite(stamp)?'Server time for this step · '+savedTime.format(new Date(stamp)):
    'The current route shows no server time for this step.';
}

function guidance(row,load){
  const error=row.lastError||'';
  if(row.state==='blocked'||/sign in/i.test(error))return [
    'The app could not verify your sign-in.',
    'Reconnect and sign in to the same driver account to resume syncing.'];
  if(/no longer active/i.test(error))return [
    'This load was no longer active.',
    'Check the stop history or copy the details for dispatch.'];
  if(/route or driver|stop changed|paperwork changed|pickup is no longer available/i.test(error))return [
    error,'Ask dispatch to verify the assigned driver and stop before repeating this step.'];
  if(/assigned load unavailable/i.test(error))return [
    'The server could not find this load in your assignments.',
    'Ask dispatch to check which driver has this load.'];
  if(/device time/i.test(error))return [error,'Check the date and time on this phone and confirm the stop time with dispatch.'];
  if(['lumper_none','lumper_broker','lumper_carrier'].includes(row.kind))return [
    error||'The server could not confirm the lumper answer.',
    'Ask dispatch to verify the delivery and any receipt before closing the stop.'];
  if(row.kind==='send'||row.action?.startsWith('sent:'))return [
    error||'The app could not confirm the email status.',
    'Check the stop email history and verify receipt with dispatch before sending another copy.'];
  if(row.kind==='document')return [
    error||'The server has not confirmed this document.',
    'Compare the files for this stop with your original. Check with dispatch before uploading again.'];
  return [error||'The server did not confirm this step.',
    ['closed','cancelled'].includes(load?.status)?
      'Check the load history with dispatch before repeating this step.':
      'Compare the stop history with the time shown here. Ask dispatch to correct any missing step.'];
}

export function savedStepIssue(row,scope,entries,loads,cachedRoutes){
  if(row.userId!==scope.userId||row.operatorId!==scope.operatorId)return null;
  const load=loads.find(item=>item.id===row.loadId&&item.operator_id===scope.operatorId);
  const liveStop=load?.serverStops?.find(stop=>stop.key===row.stopKey);
  const savedStop=cachedRoutes?.get(row.loadId)?.find(stop=>stop.key===row.stopKey);
  const related=scopedSteps(entries,scope).filter(item=>item.loadId===row.loadId);
  const number=load?.load_number||related.find(item=>item.payload?.loadNumber)?.payload.loadNumber;
  const [reason,next]=guidance(row,load);
  const progress=serverProgress(row,load,liveStop);
  const waiting=related.filter(item=>item.state!=='confirmed'&&item.dependencies?.includes(row.requestId)).length;
  return {label:number?'Load #'+number:'Load reference …'+row.loadId.slice(-8),task:task(row,savedStop||liveStop),
    progress,
    time:Number.isFinite(Date.parse(row.occurredAt))?savedTime.format(new Date(row.occurredAt)):'',
    status:statuses[load?.status]||'',canOpen:!!load&&!isRetiredTestLoad(load),reason,waiting,
    next:waiting?next+' Other saved steps are on hold. Dismissing this reminder does not release them.':progress.startsWith('Server time for this step')?'If the times match, dismiss this alert.':next};
}
