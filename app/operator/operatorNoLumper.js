import {saveDeliveryLumper} from './deliveryLumper.js';
import {isReadConnectionFailure} from './operatorRead.js';

const conflict=message=>Object.assign(Error(message),{reviewRequired:true});
const basis=stop=>({routeVersion:stop.workflowRouteVersion||'initial',driverVersion:stop.workflowDriverVersion||'initial'});
export const lumperConnectionLost=error=>error?.code==='OPERATOR_REQUEST_UNCONFIRMED'||isReadConnectionFailure(error)||isReadConnectionFailure(error?.cause);
export function noLumperCommand(queue,load,stop){
  return findAnswer(queue,load,stop,['lumper_none']);
}
export function lumperAnswerCommand(queue,load,stop){
  return findAnswer(queue,load,stop,['lumper_none','lumper_broker']);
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

function enqueueAnswer(queue,load,stop,kind){
  const prior=lumperAnswerCommand(queue,load,stop);
  if(prior&&prior.kind!==kind)throw conflict('A different lumper answer is already saved. Ask dispatch to check.');
  const payload=basis(stop);
  return queue.enqueue({kind,loadId:load.id,stopKey:stop.key,payload,
    dedupeKey:JSON.stringify([kind,load.id,stop.key,payload.routeVersion,payload.driverVersion])});
}

export function replayNoLumper(command,context){
  return replayAnswer(command,context,'lumper_none','none');
}
export function replayBrokerPaid(command,context){
  return replayAnswer(command,context,'lumper_broker','broker');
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
  // The server locks this load, checks assignment, and accepts only an exact
  // match on replay. A conflicting paid report must hold all later commands.
  const report=await saveDeliveryLumper(client,command.loadId,command.stopKey,{hasLumper:payer==='broker'?'yes':'no',payer});
  if(report.amount_cents!==0||report.document_id!==null)
    throw conflict('The lumper answer was not confirmed. Ask dispatch to check the receipt.');
  return report;
}
