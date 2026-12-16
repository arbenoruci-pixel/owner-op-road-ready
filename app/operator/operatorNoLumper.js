import {saveDeliveryLumper} from './deliveryLumper.js';
import {isReadConnectionFailure} from './operatorRead.js';

const conflict=message=>Object.assign(Error(message),{reviewRequired:true});
const basis=stop=>({routeVersion:stop.workflowRouteVersion||'initial',driverVersion:stop.workflowDriverVersion||'initial'});
export const lumperConnectionLost=error=>error?.code==='OPERATOR_REQUEST_UNCONFIRMED'||isReadConnectionFailure(error)||isReadConnectionFailure(error?.cause);
export function noLumperCommand(queue,load,stop){
  if(!queue||queue.scope.operatorId!==load.operator_id)return null;
  const {routeVersion,driverVersion}=basis(stop);
  return queue.forStop(load.id,stop.key).findLast(row=>row.kind==='lumper_none'&&
    row.payload?.routeVersion===routeVersion&&row.payload?.driverVersion===driverVersion) || null;
}

// Only the explicit zero-cost answer can travel through this outbox. Paid
// receipts retain their original interactive confirmation and email rules.
export async function queueNoLumper(queue,load,stop,form){
  if(!queue||queue.scope.operatorId!==load.operator_id||stop.kind!=='delivery'||stop.doneAt||
     form?.hasLumper!=='no'||form.payer!=='none'||form.amount||form.file)
    throw Error('Confirm the lumper answer on this delivery.');
  const payload=basis(stop);
  return queue.enqueue({kind:'lumper_none',loadId:load.id,stopKey:stop.key,payload,
    dedupeKey:JSON.stringify(['lumper_none',load.id,stop.key,payload.routeVersion,payload.driverVersion])});
}

export async function replayNoLumper(command,{client,scope,isCurrent}){
  if(command.kind!=='lumper_none'||scope.operatorId!==command.operatorId||scope.userId!==command.userId||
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
  const report=await saveDeliveryLumper(client,command.loadId,command.stopKey,{hasLumper:'no',payer:'none'});
  if(report.amount_cents!==0||report.document_id!==null)
    throw conflict('The lumper answer was not confirmed. Ask dispatch to check the receipt.');
  return report;
}
