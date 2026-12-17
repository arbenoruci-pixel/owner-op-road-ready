import {nextAfterCompletedDelivery,stopStillOpen,syncingFinish} from './stopGuide.js';

// The next receiver may be expected even while an earlier visit has paperwork
// outstanding. Only a completed intervening visit waives out-of-order confirmation.
export function expectedArrivalStop(stops,status,{activeDriver=false,pendingAt=()=>null}={}){
  if(!activeDriver)return stops.find(stop=>stopStillOpen(stop,stops,status));
  const remaining=stops.filter(stop=>(stopStillOpen(stop,stops,status)||stop.finishPending&&!stop.doneAt)&&!syncingFinish(stop));
  if(stops.some(stop=>stop.arrivalNeedsReview||pendingAt(stop)?.state==='review'))return remaining[0];
  const reportedAt=stop=>stop.arrivedAt||pendingAt(stop)?.arrivedAt||pendingAt(stop)?.reportedAt;
  return nextAfterCompletedDelivery(stops,remaining,reportedAt)||remaining[0];
}

// Compatibility facade for the established Arrive control. Every new tap goes
// through the same durable outbox as the subsequent check-in/photos/finish.
export function workflowArrivalQueue(workflow,{storage=()=>globalThis.localStorage}={}){
  const {userId,operatorId}=workflow.scope;
  const prefix='rr:pending-arrivals:'+encodeURIComponent(userId)+':'+encodeURIComponent(operatorId)+':';
  const lookup=(loadId,stopKey)=>prefix+encodeURIComponent(loadId)+':'+encodeURIComponent(stopKey);
  let entries={},active=false,unsubscribe,migration;
  const listeners=new Set();
  function refresh(){
    const next={};
    for(const command of workflow.snapshot().entries.filter(row=>row.kind==='workflow'&&row.action==='arrive')){
      next[lookup(command.loadId,command.stopKey)]={userId,operatorId,loadId:command.loadId,stopKey:command.stopKey,
        durable:true,reportedAt:command.occurredAt,autoBrokerArrival:command.payload.notifyBroker===true,
        state:command.state==='confirmed'?'confirmed':['review','blocked'].includes(command.state)?'review':'local',
        reason:command.lastError||'',...(command.state==='confirmed'?command.result:{}),localOnly:command.state!=='confirmed'};
    }
    if(JSON.stringify(next)===JSON.stringify(entries))return;
    entries=next;for(const notify of listeners)notify();
  }
  function migrate(){
    if(migration)return migration;
    migration=(async()=>{
      try{
        const local=storage(),records=[];
        for(let index=0;index<local.length;index++){
          const key=local.key(index);if(!key?.startsWith(prefix))continue;
          const encoded=local.getItem(key),entry=JSON.parse(encoded||'null');
          if(entry?.userId===userId&&entry.operatorId===operatorId&&key===lookup(entry.loadId,entry.stopKey)&&
            ['local','checking'].includes(entry.state)&&Number.isFinite(Date.parse(entry.reportedAt)))records.push([key,entry,encoded]);
        }
        for(const [key,entry,encoded] of records){
          if(!active)return;
          await workflow.arrive(entry.loadId,entry.stopKey,{notifyBroker:entry.autoBrokerArrival===true,occurredAt:entry.reportedAt});
          // Remove the legacy reminder only after the IndexedDB outbox commits.
          if(local.getItem(key)===encoded)local.removeItem(key);
        }
      }catch{/* A retained legacy arrival is reconsidered on the next retry. */}
    })().finally(()=>{migration=null;});
    return migration;
  }
  return {localFirst:true,lookup,snapshot:()=>entries,
    // Bridge the short gap between a committed arrival and a refreshed route.
    // Only the driver's queued paperwork wizard may use this local timestamp.
    wizardStop(load,stop){
      if(!active||load.operator_id!==operatorId||load.load_type!=='FREIGHT'||load.cancelled_at||
        !['assigned','picked_up'].includes(load.status)||!['pickup','delivery'].includes(stop.kind)||
        !Object.hasOwn(stop,'arrivedAt')||stop.arrivedAt||stop.doneAt||stop.arrivalNeedsReview||
        stop.arrivalEnabled===false||!stop.arrivalTimeEnabled||stop.pods?.length||stop.finishPending||
        !stop.workflowRouteVersion||!stop.workflowDriverVersion)return stop;
      const pending=entries[lookup(load.id,stop.key)];
      if(!pending?.durable||pending.state==='review')return stop;
      const state=workflow.snapshot();
      if(!state.ready||state.error)return stop;
      const saved=state.entries.findLast(row=>row.kind==='workflow'&&row.action==='arrive'&&
        row.loadId===load.id&&row.stopKey===stop.key);
      if(!saved?.epoch||!saved.requestId||saved.userId!==userId||saved.operatorId!==operatorId||
        saved.occurredAt!==pending.reportedAt||saved.reviewRequired||
        saved.payload?.routeVersion!==stop.workflowRouteVersion||
        saved.payload?.driverVersion!==stop.workflowDriverVersion)return stop;
      if(saved.state==='confirmed'){
        const receipt=saved.result;
        return receipt?.key===stop.key&&receipt.arrivedAt&&!receipt.arrivalNeedsReview&&!receipt.doneAt
          ?{...stop,arrivedAt:receipt.arrivedAt}:stop;
      }
      if(!['pending','sending'].includes(saved.state)||!Number.isFinite(Date.parse(saved.occurredAt)))return stop;
      // Earlier steps may still be sending. A missing or held dependency
      // cannot unlock a later stop, even if its reminder was dismissed.
      const needed=new Set(saved.dependencies);
      for(let i=state.entries.length-1;i>=0&&needed.size;i--){
        const row=state.entries[i];
        if(!needed.delete(row.requestId))continue;
        if(row.epoch!==saved.epoch||row.userId!==userId||row.operatorId!==operatorId||
          row.loadId!==load.id||row.reviewRequired)return stop;
        if(row.state==='confirmed')continue;
        if(!['pending','sending'].includes(row.state))return stop;
        for(const id of row.dependencies||[])needed.add(id);
      }
      return needed.size?stop:{...stop,arrivedAt:saved.occurredAt,localOnly:true,pendingSync:true,
        localRequestIds:[...new Set([...(stop.localRequestIds||[]),saved.requestId])]};
    },
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},
    start(){active=true;unsubscribe=workflow.subscribe(refresh);refresh();void migrate();},
    stop(){active=false;unsubscribe?.();},
    retry:async()=>{await migrate();return workflow.retry({force:true});},
    // Only an explicit combined tap may check in. If the second write fails,
    // keep the durable arrival and let the existing check-in action resume it.
    async captureWithCheckIn(loadId,stopKey,notifyBroker,basis){
      if(!active || basis?.key!==stopKey || basis.arrivedAt || basis.doneAt || basis.arrivalNeedsReview ||
         !basis.arrivalTimeEnabled || basis.arrivalEnabled===false || !basis.workflowRouteVersion ||
         !basis.workflowDriverVersion || basis.terminalProgress?.checkedInAt)
        throw Error('Refresh the stop before checking in.');
      const arrived=await workflow.arrive(loadId,stopKey,{notifyBroker,basis});
      refresh();
      if(!active || !arrived?.localRequestId || arrived.key!==stopKey || !arrived.arrivedAt ||
         entries[lookup(loadId,stopKey)]?.state==='review')
        throw Error('Review the saved arrival before checking in.');
      if(arrived.terminalProgress?.checkedInAt)return arrived;
      const checked=await workflow.record(loadId,stopKey,'check_in',{
        basis:arrived, occurredAt:arrived.arrivedAt, dependencies:[arrived.localRequestId],
      });
      if(!checked?.terminalProgress?.checkedInAt)throw Error('Check in separately to continue.');
      return checked;
    },
    async capture(loadId,stopKey,notifyBroker=false,basis){
      const result=await workflow.arrive(loadId,stopKey,{notifyBroker,basis});refresh();return result;
    },
    dismiss(){/* Saved commands remain available until the server acknowledges them. */},
  };
}

// A fresh route owns the assignment and all confirmed timestamps. Only use a
// local step while its exact request and any unsent predecessors remain valid.
export function deliveryProgress(queue,loadId,stop,receipt){
  const scopeKey=JSON.stringify([loadId,stop.key,stop.workflowRouteVersion,stop.workflowDriverVersion]);
  const immediate=receipt?.scopeKey===scopeKey&&receipt.data?.key===stop.key?receipt.data:{};
  const live=stop.terminalProgress||{};
  const progress={...immediate.terminalProgress,...Object.fromEntries(Object.entries(live).filter(([,v])=>v))};
  const ids=new Set([...(stop.localRequestIds||[]),...(immediate.localRequestIds||[])]);
  let held=!!stop.arrivalNeedsReview;
  if(queue&&ids.size){
    const rows=queue.forStop(loadId,stop.key);
    const index=new Map((queue.snapshot?.().entries||rows).filter(row=>row.loadId===loadId).map(row=>[row.requestId,row]));
    const visit={arrive:stop.arrivedAt,check_in:progress.checkedInAt,handled:progress.handledAt};
    for(const id of ids){
      const row=index.get(id);
      if(!row){held=true;break;}
      if(row.kind!=='workflow'||!Object.hasOwn(visit,row.action)||visit[row.action]!==row.occurredAt)continue;
      if(row.stopKey!==stop.key||row.payload?.routeVersion!==(stop.workflowRouteVersion||'initial')||
         row.payload?.driverVersion!==(stop.workflowDriverVersion||'initial')){held=true;break;}
      const needed=[row],seen=new Set();
      while(needed.length){
        const item=needed.pop();
        if(!item||item.reviewRequired||item.epoch!==row.epoch||item.userId!==queue.scope?.userId||
          item.operatorId!==queue.scope?.operatorId||!['pending','sending','confirmed'].includes(item.state)){
          held=true;break;
        }
        if(item.state==='confirmed'||seen.has(item.requestId))continue;
        seen.add(item.requestId);
        for(const dep of item.dependencies||[])needed.push(index.get(dep));
      }
    }
  }
  return {scopeKey,progress,held,doneAt:immediate.doneAt};
}
