import {operatorOfflineStore} from './operatorOfflineData.js';
import {stopDocumentStore} from './pendingStopDocuments.js';

// Called during an idle replay under the browser-wide workflow storage lock.
// Cache pressure may remove an old acknowledged preview, never unfinished work.
export function installOperatorWorkflowRetention(queue,{cache=operatorOfflineStore,documents=stopDocumentStore}={}){
  return queue.registerMaintenance(async({scope,entries,protectedLoadIds,isCurrent})=>{
    if(!await isCurrent())return;
    const saved=await cache.readSnapshot(scope,'loads');
    if(!Array.isArray(saved?.value?.loads))return;
    const protectedLoads=new Set(protectedLoadIds),eligible=[];
    for(const load of saved.value.loads){
      if(load.operator_id!==scope.operatorId||load.status!=='delivered'||protectedLoads.has(load.id))continue;
      const completions=entries.filter(row=>row.loadId===load.id&&row.kind==='workflow'&&row.action==='complete'&&row.state==='confirmed'&&row.result?.doneAt);
      if(!completions.length)continue;
      const snapshot=await cache.readSnapshot(scope,'route:'+load.id),route=snapshot?.value;
      if(!Array.isArray(route)||!route.length)continue;
      const allDone=route.every(stop=>{
        if(stop.arrivalNeedsReview||stop.pickupReopened||stop.pods?.some(pod=>pod.rejected))return false;
        const confirmed=completions.find(row=>row.stopKey===stop.key&&
          (!stop.workflowRouteVersion||row.payload.routeVersion===stop.workflowRouteVersion)&&
          (!stop.workflowDriverVersion||row.payload.driverVersion===stop.workflowDriverVersion));
        return !!(confirmed?.result.doneAt||stop.doneAt&&!stop.localOnly&&!stop.pendingSync);
      });
      if(allDone)eligible.push(load.id);
    }
    if(!eligible.length||!await isCurrent())return;
    await documents.pruneConfirmed(scope,{eligibleLoadIds:eligible,protectedLoadIds,purgeCompletedBol:true});
  });
}
