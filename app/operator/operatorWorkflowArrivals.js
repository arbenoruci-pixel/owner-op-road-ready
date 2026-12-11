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
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},
    start(){active=true;unsubscribe=workflow.subscribe(refresh);refresh();void migrate();},
    stop(){active=false;unsubscribe?.();},
    retry:async()=>{await migrate();return workflow.retry({force:true});},
    async capture(loadId,stopKey,notifyBroker=false,basis){
      const result=await workflow.arrive(loadId,stopKey,{notifyBroker,basis});refresh();return result;
    },
    dismiss(){/* Saved commands remain available until the server acknowledges them. */},
  };
}
