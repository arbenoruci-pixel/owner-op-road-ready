import {sha256} from './driverRecordUpload.js';
import {invoiceCents,decimal} from './invoiceWizard.js';
import {bolMime} from './pickupBol.js';
import {stopDocumentStore} from './pendingStopDocuments.js';
import {saveDeliveryLumper} from './deliveryLumper.js';
import {isReadConnectionFailure} from './operatorRead.js';

const conflict=message=>Object.assign(Error(message),{reviewRequired:true});
const basis=stop=>({routeVersion:stop.workflowRouteVersion||'initial',driverVersion:stop.workflowDriverVersion||'initial'});
export const lumperConnectionLost=error=>error?.code==='OPERATOR_REQUEST_UNCONFIRMED'||isReadConnectionFailure(error)||isReadConnectionFailure(error?.cause);
export function noLumperCommand(queue,load,stop){
  return findAnswer(queue,load,stop,['lumper_none']);
}
export function lumperAnswerCommand(queue,load,stop){
  return findAnswer(queue,load,stop,['lumper_none','lumper_broker','lumper_carrier']);
}
function findAnswer(queue,load,stop,kinds){
  if(!queue||queue.scope.operatorId!==load.operator_id)return null;
  const {routeVersion,driverVersion}=basis(stop);
  return queue.forStop(load.id,stop.key).findLast(row=>kinds.includes(row.kind)&&
    row.payload?.routeVersion===routeVersion&&row.payload?.driverVersion===driverVersion) || null;
}

// Use different command kinds so an older client cannot mistake a
// broker payment for a driver reporting no lumper.
export async function queueNoLumper(queue,load,stop,form){
  if(!queue||queue.scope.operatorId!==load.operator_id||stop.kind!=='delivery'||stop.doneAt||
     form?.hasLumper!=='no'||form.payer!=='none'||form.amount||form.file)
    throw Error('Confirm the lumper answer on this delivery.');
  return enqueueAnswer(queue,load,stop,'lumper_none');
}

export async function queueBrokerPaid(queue,load,stop,form){
  if(!queue||queue.scope.operatorId!==load.operator_id||stop.kind!=='delivery'||stop.doneAt||
     form?.hasLumper!=='yes'||form.payer!=='broker')
    throw Error('Confirm the broker payment on this delivery.');
  return enqueueAnswer(queue,load,stop,'lumper_broker');
}

// Store receipt bytes separately. A later edit to the draft must never replace
// the exact receipt approved by the driver, even after a restart.
const receiptScope=(queueScope,loadId,stopKey)=>({userId:queueScope.userId,operatorId:queueScope.operatorId,loadId,stopKey,purpose:'lumper'});
const receiptId=({routeVersion,driverVersion,cents,digest})=>JSON.stringify([routeVersion,driverVersion,cents,digest]);
export async function queueCarrierPaid(queue,load,stop,form){
  const cents=invoiceCents(form?.amount);
  if(!queue||queue.scope.operatorId!==load.operator_id||stop.kind!=='delivery'||stop.doneAt||
     form?.hasLumper!=='yes'||form.payer!=='carrier'||!cents||cents>10000000||!(form.file instanceof Blob)||!form.file.name)
    throw Error('Confirm the amount and attach the lumper receipt on this delivery.');
  const mime=bolMime(form.file),digest=await sha256(await form.file.arrayBuffer());
  const payload={...basis(stop),cents,digest,mime};
  const prior=lumperAnswerCommand(queue,load,stop);
  if(prior){
    if(prior.kind!=='lumper_carrier'||receiptId(prior.payload)!==receiptId(payload)||prior.payload.mime!==mime)
      throw conflict('A different lumper answer is already saved. Ask dispatch to check.');
    return prior;
  }
  const scope=receiptScope(queue.scope,load.id,stop.key);
  await stopDocumentStore.put(scope,{id:receiptId(payload),file:form.file,category:'lumper',sha256:digest,ready:true,queued:true});
  return enqueueAnswer(queue,load,stop,'lumper_carrier',payload);
}

function enqueueAnswer(queue,load,stop,kind,payload=basis(stop)){
  const prior=lumperAnswerCommand(queue,load,stop);
  if(prior&&prior.kind!==kind)throw conflict('A different lumper answer is already saved. Ask dispatch to check.');
  return queue.enqueue({kind,loadId:load.id,stopKey:stop.key,payload,
    dedupeKey:JSON.stringify([kind,load.id,stop.key,payload.routeVersion,payload.driverVersion])});
}

export function replayNoLumper(command,context){
  return replayAnswer(command,context,'lumper_none','none');
}
export function replayBrokerPaid(command,context){
  return replayAnswer(command,context,'lumper_broker','broker');
}
export function replayCarrierPaid(command,context){
  return replayAnswer(command,context,'lumper_carrier','carrier');
}

export async function releaseCarrierReceipt(command,report,{scope,isCurrent}){
  if(command.kind!=='lumper_carrier'||scope.userId!==command.userId||scope.operatorId!==command.operatorId||
     report?.payer!=='carrier'||!report.document_id||report.load_id!==command.loadId||report.stop_key!==command.stopKey||
     report.sha256!==command.payload.digest||report.amount_cents!==command.payload.cents||!await isCurrent())return;
  await stopDocumentStore.remove(receiptScope(scope,command.loadId,command.stopKey),receiptId(command.payload));
}

async function replayAnswer(command,{client,scope,isCurrent},kind,payer){
  if(command.kind!==kind||scope.operatorId!==command.operatorId||scope.userId!==command.userId||
     !command.payload?.routeVersion||!command.payload.driverVersion||!await isCurrent())
    throw conflict('Reopen this delivery in the same driver workspace.');
  const {data,error}=await client.rpc('rr_lease_driver_route',{p_load_id:command.loadId});
  if(error)throw Object.assign(Error('Could not verify the delivery.'),{code:error.code,status:error.status});
  const stops=Array.isArray(data)?data.filter(stop=>stop.key===command.stopKey&&stop.kind==='delivery'):[];
  if(stops.length!==1 || stops[0].arrivalNeedsReview ||
     stops[0].workflowRouteVersion!==command.payload.routeVersion || stops[0].workflowDriverVersion!==command.payload.driverVersion)
    throw conflict('The route or driver changed. Verify the lumper answer with dispatch.');
  if(!await isCurrent())throw conflict('Reopen this delivery in the same driver workspace.');
  if(payer==='carrier'){
    const {cents,digest,mime}=command.payload;
    const rows=await stopDocumentStore.list(receiptScope(scope,command.loadId,command.stopKey));
    const row=rows.find(item=>item.id===receiptId(command.payload));
    let mimeType;
    try{mimeType=bolMime(row?.file);}catch{throw conflict('Review the saved receipt format with dispatch.');}
    if(!row?.ready||!row.durable||!row.queued||row.category!=='lumper'||!(row.file instanceof Blob)||
       !Number.isSafeInteger(cents)||cents<=0||invoiceCents(decimal(cents))!==cents||
       row.sha256!==digest||await sha256(await row.file.arrayBuffer())!==digest||mimeType!==mime)
      throw conflict('The saved lumper receipt is missing or changed. Review this stop with dispatch.');
    if(!await isCurrent())throw conflict('Reopen this delivery in the same driver workspace.');
    // The save RPC is idempotent and verifies load, stop, amount and SHA-256.
    return saveDeliveryLumper(client,command.loadId,command.stopKey,{hasLumper:'yes',payer,amount:decimal(cents),file:row.file});
  }
  // The server locks this load, checks assignment, and accepts only an exact
  // match on replay. A conflicting paid report must hold all later commands.
  const report=await saveDeliveryLumper(client,command.loadId,command.stopKey,{hasLumper:payer==='broker'?'yes':'no',payer});
  if(report.amount_cents!==0||report.document_id!==null)
    throw conflict('The lumper answer was not confirmed. Ask dispatch to check the receipt.');
  return report;
}
