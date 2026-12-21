import {operatorOfflineStore,operatorOfflineScope} from './operatorOfflineData.js';
import {operatorWorkflowStore,workflowJson,withWorkflowStorageLock} from './operatorWorkflowStore.js';
import {isRetiredTestLoad} from './loadIdentity.js';

import {guardOperatorQueue,hasRunnableSteps,trackOperatorWrite} from './operatorUpdate.js';

const bindings=new WeakMap();
const pendingStates=new Set(['pending','sending','review','blocked']);
const uuid=()=>globalThis.crypto?.randomUUID?.();
const safeId=value=>typeof value==='string'&&value.length>0&&value.length<=300&&!/[\u0000-\u001f]/.test(value);
const stateError=message=>Object.assign(Error(message),{reviewRequired:true});
const canonical=value=>JSON.stringify(value,(_,item)=>item&&typeof item==='object'&&!Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(key=>[key,item[key]])):item);

export function bindOperatorWorkflowQueue(client,queue){bindings.set(client,queue);return queue;}
export function getOperatorWorkflowQueue(client){return bindings.get(client)||null;}
export function unbindOperatorWorkflowQueue(client,queue){if(!queue||bindings.get(client)===queue)bindings.delete(client);}

function projectedStop(stop,command){
  const result={...stop,key:command.stopKey};
  const stamp=command.occurredAt,progress={...result.terminalProgress};
  if(command.action==='arrive')result.arrivedAt=result.arrivedAt||stamp;
  if(command.action==='check_in')progress.checkedInAt=progress.checkedInAt||stamp;
  if(command.action==='handled')progress.handledAt=progress.handledAt||stamp;
  if(command.action==='broker_ok')progress.brokerOkAt=progress.brokerOkAt||stamp;
  if(command.action?.startsWith('sent:')){
    progress.manuallySentAt=progress.manuallySentAt||stamp;
    progress.manuallySentDocumentId=progress.manuallySentDocumentId||command.action.slice(5);
  }
  if(command.action==='pickup_close')result.pickupReopened=false;
  if(Object.keys(progress).length)result.terminalProgress=progress;
  return result;
}

// Advancing the driver's focus requires an intact, live dependency chain.
// A suspended email, held original or missing step keeps the stop visible.
function heldFinish(command,byId){
  const pending=[command],seen=new Set();
  while(pending.length){
    const row=pending.pop();
    if(!row||row.reviewRequired||!['pending','sending','confirmed'].includes(row.state))return true;
    if(row.state==='confirmed'||seen.has(row.requestId))continue;
    seen.add(row.requestId);
    for(const id of row.dependencies||[])pending.push(byId.get(id));
  }
  return false;
}

// Only driver-entered state is projected. Email/provider, office notification,
// and upload receipt fields always come from an acknowledged server response.
export function overlayOperatorWorkflowRoute(route,entries,loadId){
  if(!Array.isArray(route))return route;
  const commands=entries.filter(row=>row.loadId===loadId&&row.kind==='workflow').sort((a,b)=>a.sequence-b.sequence);
  const byId=new Map(entries.filter(row=>row.loadId===loadId).map(row=>[row.requestId,row]));
  return route.map(stop=>{
    const own=commands.filter(row=>row.stopKey===stop.key);
    // A cached projection alone cannot authorize the next stop.
    if(!own.length)return stop.finishPending?{...stop,finishHeld:true}:stop;
    let next=stop;
    const pending=[];
    // Old app builds persisted an optimistic tap time in the read snapshot.
    // Remove only that projection. Retain independent server times.
    if(stop.pendingSync&&own.some(command=>command.action==='complete'&&
        stop.localRequestIds?.includes(command.requestId)&&stop.doneAt===command.occurredAt)){
      const {doneAt,...rest}=stop;
      next=rest;
      if(rest.terminalProgress?.completedAt===doneAt){
        const {completedAt,...progress}=rest.terminalProgress;
        next.terminalProgress=progress;
      }
    }
    let finishPending=false,finishHeld=false;
    for(const command of own){
      const changedRoute=stop.workflowRouteVersion&&command.payload?.routeVersion&&stop.workflowRouteVersion!==command.payload.routeVersion;
      const changedDriver=stop.workflowDriverVersion&&command.payload?.driverVersion&&stop.workflowDriverVersion!==command.payload.driverVersion;
      if(changedRoute||changedDriver)continue;
      if(command.state==='confirmed'){
        // Reconciliation has already validated this exact stop and request.
        // Keep live route policy/assignment fields, and fill only saved steps.
        const before=next;
        next=projectedStop(next,{...command,occurredAt:command.action==='arrive'&&command.result?.arrivedAt||command.occurredAt});
        const acknowledged=command.result;
        if(acknowledged?.terminalProgress)next={...next,terminalProgress:{...next.terminalProgress,...Object.fromEntries(Object.entries(acknowledged.terminalProgress).filter(([key,value])=>value!=null&&!before.terminalProgress?.[key]))}};
        if(acknowledged?.doneAt&&!before.doneAt)next={...next,doneAt:acknowledged.doneAt};
        if(command.action==='arrive'&&acknowledged?.arrivedAt){
          // A later server read may carry a corrected time or a newer notice.
          // Replace only our own optimistic tap or fill a missing field.
          if(before.pendingSync&&before.localRequestIds?.includes(command.requestId)&&before.arrivedAt===command.occurredAt)
            next.arrivedAt=acknowledged.arrivedAt;
          for(const key of ['officeNotice','brokerArrivalNotice','facilityArrivalNotice']){
            if(next[key]==null&&acknowledged[key]!=null)next[key]=acknowledged[key];
          }
        }
      }else if(pendingStates.has(command.state)){
        // Finish requires a server receipt, including when mail was already sent.
        if(command.action==='complete'){
          finishPending=true;
          finishHeld=finishHeld||command.payload?.routeVersion!==(stop.workflowRouteVersion||'initial')||
            command.payload?.driverVersion!==(stop.workflowDriverVersion||'initial')||heldFinish(command,byId);
        }
        else if(command.action==='arrive'&&heldFinish(command,byId))next={...next,arrivalNeedsReview:true};
        else next=projectedStop(next,command);
        pending.push(command.requestId);
      }
    }
    if(pending.length)return {...next,localOnly:true,pendingSync:true,localRequestIds:pending,
      finishPending:finishPending&&!next.doneAt,finishHeld:finishPending&&!next.doneAt&&finishHeld};
    // The base route may itself contain an older local projection.
    const {localOnly:_,pendingSync:__,localRequestIds:___,finishPending:____,finishHeld:_____,...clean}=next;
    return clean;
  });
}

// A revised itinerary can leave a local Finish waiting on a reviewed email
// after dispatch has already closed that stop. Only a chronological link is
// eligible. Explicit prerequisites, documents and prior reviews stay intact.
function changedArrivalOrder(row,byId){
  if(row.kind!=='workflow'||row.action!=='arrive'||!row.orderedAfter||row.dependencies?.length!==1||
    row.dependencies[0]!==row.orderedAfter||row.reviewRequired||!row.payload?.routeVersion||
    !row.payload.driverVersion)return null;
  const finish=byId.get(row.orderedAfter);
  if(!finish||finish.kind!=='workflow'||finish.action!=='complete'||finish.stopKey===row.stopKey||
    finish.state!=='pending'||finish.reviewRequired||finish.dependencies?.length!==1||
    !finish.payload?.routeVersion||
    finish.payload.driverVersion!==row.payload.driverVersion)return null;
  const mail=byId.get(finish.dependencies[0]);
  if(!mail||mail.kind!=='send'||mail.state!=='review'||mail.stopKey!==finish.stopKey||mail.recoveryConflict||
     mail.dependencies.some(id=>byId.get(id)?.state!=='confirmed'))return null;
  if([mail,finish].some(item=>item.epoch!==row.epoch||item.userId!==row.userId||
     item.operatorId!==row.operatorId||item.loadId!==row.loadId))return null;
  const proofIds=(mail.payload.files||[]).map(file=>file.documentRequestId
    ? byId.get(file.documentRequestId)?.result?.id : file.serverId||file.id);
  return {mail,finish,proofIds};
}

async function verifyArrivalOrder(client,row,{mail,finish,proofIds}){
  const {data,error}=await client.rpc('rr_lease_driver_route',{p_load_id:row.loadId});
  if(error||!Array.isArray(data))return null;
  const prior=data.filter(stop=>stop.key===finish.stopKey),current=data.filter(stop=>stop.key===row.stopKey);
  if(prior.length!==1||current.length!==1||
    prior[0].kind!==mail.payload.purpose||prior[0].pickupReopened||prior[0].arrivalNeedsReview||
    prior[0].workflowRouteVersion!==row.payload.routeVersion||
    prior[0].workflowDriverVersion!==row.payload.driverVersion||
    current[0].workflowDriverVersion!==row.payload.driverVersion||
    current[0].workflowRouteVersion!==row.payload.routeVersion||current[0].arrivalNeedsReview||
    current[0].arrivalEnabled===false||current[0].doneAt||data.indexOf(prior[0])>=data.indexOf(current[0])||
    data.slice(data.indexOf(prior[0])+1,data.indexOf(current[0])).some(stop=>
      !stop.doneAt||stop.arrivalNeedsReview||stop.pickupReopened))return null;
  // Register an actual subsequent arrival independently of a prior
  // paperwork review. Never infer a departure or a send from this event.
  // If the route changed, only a server-closed prior stop is trustworthy.
  const previous=prior[0];
  if(!Number.isFinite(Date.parse(previous.doneAt))){
    const handled=Date.parse(previous.terminalProgress?.handledAt);
    const files=previous.kind==='delivery'?previous.pods:previous.bolFiles;
    if(finish.payload.routeVersion!==row.payload.routeVersion ||
       previous.terminalRules?.awaitBrokerOk!==false || mail.payload.stop?.terminalRules?.awaitBrokerOk===true ||
       previous.terminalWorkflow!==true || !Number.isFinite(handled) || !(handled<=Date.parse(row.occurredAt)) ||
       !proofIds.length || !Array.isArray(files) || !proofIds.every(id=>id && files.some(file=>
         file.id===id && !file.rejected && !file.pending && file.original!==false &&
         !file.pendingSync && !file.localOnly && file.is_ready!==false && file.is_current!==false)))return null;
  }
  return [mail.requestId,finish.requestId];
}

function withDeadline(work,ms,label){
  let timer;
  return Promise.race([Promise.resolve().then(work),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error(label)),ms);})]).finally(()=>clearTimeout(timer));
}

export function createOperatorWorkflowQueue({scope:input,client,authority=operatorOfflineStore,store=operatorWorkflowStore,
  online=()=>globalThis.navigator?.onLine!==false,now=Date.now,makeRequestId=uuid,operationTimeoutMs=120000,
  events=()=>globalThis.window,document=()=>globalThis.document}={}){
  const scope=Object.freeze(operatorOfflineScope(input));
  const listeners=new Set(),executors=new Map(),maintenance=new Set();
  const owner=makeRequestId()||String(now())+'-owner';
  let active=false,grant=null,loading=null,running=null,recovering=null,checking=null,appendChain=Promise.resolve(),timer=null,cleanupEvents=null;
  let lastMaintenance=0, wakePending=false;
  const nextPickupCheck=new Map();
  const urgent=()=>hasRunnableSteps(view.entries);
  let view=Object.freeze({entries:[],ready:false,busy:false,error:''});
  function publish(changes){
    if(changes.entries&&changes.entries!==view.entries&&JSON.stringify(changes.entries)===JSON.stringify(view.entries))changes={...changes,entries:view.entries};
    if(Object.entries(changes).every(([key,value])=>view[key]===value))return;
    view=Object.freeze({...view,...changes});for(const fn of listeners)fn();
  }
  async function valid(){return !!grant&&await authority.validateWorkflowGrant(scope,grant.epoch);}
  async function restore(){
    if(loading)return loading;
    loading=(async()=>{
      const permission=await authority.readWorkflowGrant(scope);
      if(!permission){grant=null;publish({entries:[],ready:true,busy:false,error:''});return false;}
      if(grant&&grant.epoch!==permission.epoch){grant=null;publish({entries:[],ready:true,busy:false,error:''});return false;}
      grant=permission;
      const entries=await store.list(scope,grant.epoch);
      if(!await valid()){publish({entries:[],ready:true,busy:false,error:''});return false;}
      publish({entries,ready:true,error:''});return true;
    })().catch(error=>{publish({ready:true,error:error?.message||'This phone could not open saved steps.'});throw error;})
      .finally(()=>{loading=null;});
    return loading;
  }
  function replace(...rows){
    const byId=new Map(view.entries.map(item=>[item.requestId,item]));
    for(const row of rows){
      if(row.state==='archived')byId.delete(row.requestId);
      else byId.set(row.requestId,row);
    }
    publish({entries:[...byId.values()].sort((a,b)=>a.sequence-b.sequence),error:''});
  }
  async function update(command,changes){
    const next=await store.update(scope,command.epoch,command.requestId,changes);
    if(grant?.epoch===command.epoch&&await valid())replace(next);
    return next;
  }
  async function setAlertDismissed(requestId,dismissed){
    const epoch=grant?.epoch;
    if(!active||!epoch||!safeId(requestId))return false;
    return withWorkflowStorageLock(scope,async()=>{
      const command=view.entries.find(row=>row.requestId===requestId&&row.epoch===epoch&&
        row.userId===scope.userId&&row.operatorId===scope.operatorId);
      if(!command||!['review','blocked'].includes(command.state)||!!command.alertDismissed===dismissed||
        !active||grant?.epoch!==epoch||!await valid())return false;
      const next=await update(command,{alertDismissed:dismissed});
      return active&&grant?.epoch===epoch&&['review','blocked'].includes(next.state)&&
        next.alertDismissed===dismissed&&await valid();
    });
  }
  const context=command=>{
    const epoch=command?.epoch||grant?.epoch;
    return {client,scope,queue,isCurrent:async()=>active&&grant?.epoch===epoch&&await valid()};
  };
  async function cleanup(command){
    const confirmed=executors.get(command.kind)?.confirmed;
    if(!confirmed||command.state!=='confirmed'||command.cleanupDone||!active||grant?.epoch!==command.epoch||!await valid())return;
    await confirmed(command,command.result,context(command));
    if(active&&grant?.epoch===command.epoch&&await valid())await update(command,{cleanupDone:true});
  }
  async function executeWorkflow(command){
    let action=command.action;
    const payload={...command.payload};
    if(action.startsWith('sent:')&&payload.documentRequestId){
      const documentCommand=view.entries.find(row=>row.requestId===payload.documentRequestId&&row.kind==='document'&&row.loadId===command.loadId&&row.stopKey===command.stopKey&&row.state==='confirmed');
      if(!documentCommand?.result?.id)throw stateError('The saved document needs to finish uploading before recording the send.');
      action='sent:'+documentCommand.result.id;delete payload.documentRequestId;
    }
    const {data,error}=await client.rpc('rr_driver_workflow_apply',{
      p_request_id:command.requestId,p_operator_id:scope.operatorId,p_load_id:command.loadId,p_stop_key:command.stopKey,
      p_action:action,p_occurred_at:command.occurredAt,p_payload:payload,
    });
    if(error)throw Object.assign(Error(error.message||'The saved step could not be confirmed.'),error);
    if(data?.requestId!==command.requestId||data?.stop?.key!==command.stopKey)throw Error('The step is saved on this phone while its confirmation is checked.');
    const stop=data.stop;
    const field={check_in:'checkedInAt',handled:'handledAt',broker_ok:'brokerOkAt'}[action];
    if((action==='arrive'&&!stop.arrivedAt)||(field&&!stop.terminalProgress?.[field])||(action==='complete'&&!stop.doneAt)||
      (action.startsWith('sent:')&&!stop.terminalProgress?.manuallySentAt))throw Error('The saved step is waiting for its server receipt.');
    return workflowJson(stop);
  }
  executors.set('workflow',{execute:executeWorkflow});

  async function replay(options={}){
    if(recovering||!active||!online()||!await restore()||!await valid())return;
    const epoch=grant.epoch;
    const {data,error}=await withDeadline(()=>client.auth.getSession(),10000,'Sign-in is still being checked.');
    if(!active||error||data?.session?.user?.id!==scope.userId||!await valid())return;
    if(!await store.acquireLease(scope,epoch,owner))return;
    let lease=true;
    const heartbeat=setInterval(()=>{void store.acquireLease(scope,epoch,owner).then(value=>{lease=value;}).catch(()=>{lease=false;});},30000);
    publish({busy:true});
    try{
      // Another tab may have finished commands before this tab acquired the lease.
      await restore();
      if(!options.verifyOnly)for(const row of view.entries.filter(item=>item.state==='confirmed'&&!item.cleanupDone)){
        try{await cleanup(row);}catch{/* Retain original bytes until cleanup can be saved. */}
      }
      const attempted=new Set();
      const checkedReview=new Set();
      while(active&&online()&&lease&&await valid()){
        const byId=new Map(view.entries.map(row=>[row.requestId,row]));
        // After runnable steps, check held pickups for an office receipt.
        // Never execute a review-state upload or send.
        const held=view.entries.find(row=>row.state==='review'&&
          (options.checkReview||(row.kind==='send'&&row.payload?.purpose==='pickup'&&
            !view.entries.some(step=>['pending','sending'].includes(step.state)&&!attempted.has(step.requestId)&&
              (options.force||!(step.nextAttemptAt>now()))&&step.dependencies.every(id=>byId.get(id)?.state==='confirmed'))&&
            (nextPickupCheck.get(row.requestId)||0)<=now()))&&
          !row.recoveryConflict&&!checkedReview.has(row.requestId)&&typeof executors.get(row.kind)?.reconcile==='function'&&
          row.dependencies.every(id=>byId.get(id)?.state==='confirmed'));
        if(held){
          checkedReview.add(held.requestId);
          // Use the existing online replay cycle, including after a restart.
          // Only inspect the receipt. Never retry a held provider request.
          if(held.kind==='send')nextPickupCheck.set(held.requestId,now()+15000);
          try{
            const result=await withDeadline(()=>executors.get(held.kind).reconcile(held,context(held)),held.kind==='send'?6000:30000,'The saved original still needs verification.');
            if(result&&active&&lease&&await valid()){
              nextPickupCheck.delete(held.requestId);
              const acknowledged=await update(held,{state:'confirmed',result:workflowJson(result),confirmedAt:now(),nextAttemptAt:0,lastError:''});
              try{await cleanup(acknowledged);}catch{/* Preserve bytes until cleanup is durable. */}
            }
          }catch{/* No proof: leave the held command and original unchanged. */}
          continue;
        }
        // A status check can verify existing server receipts. It must not
        // start pending uploads, emails or stop actions, even for other loads.
        if(options.verifyOnly)break;
        const candidates=view.entries.filter(row=>['pending','sending'].includes(row.state)&&!attempted.has(row.requestId));
        let command=null,releasedOrder=null;
        const changedOrders=[];
        for(const candidate of candidates){
          if(!executors.has(candidate.kind))continue;
          if(!options.force&&candidate.nextAttemptAt>now())continue;
          if(candidate.dependencies.some(id=>!byId.has(id))){
            await update(candidate,{state:'review',lastError:'A required saved step is missing. Reopen this load and contact dispatch.'});continue;
          }
          if(candidate.dependencies.some(id=>byId.get(id)?.state!=='confirmed')){
            const order=changedArrivalOrder(candidate,byId);
            if(order)changedOrders.push({candidate,order});
            continue;
          }
          command=candidate;break;
        }
        // An unavailable route must not delay ordinary work on other loads.
        if(!command)for(const {candidate,order} of changedOrders){
          if(!active||!lease||!online()||!await valid())break;
          attempted.add(candidate.requestId);
          releasedOrder=await withDeadline(()=>verifyArrivalOrder(client,candidate,order),8000,
            'Waiting for dispatch to confirm the updated route.').catch(()=>null);
          if(releasedOrder){command=candidate;break;}
        }
        if(!command)break;
        attempted.add(command.requestId);
        const {data:currentAuth,error:currentAuthError}=await withDeadline(()=>client.auth.getSession(),10000,'Sign-in is still being checked.');
        if(!active||!lease||currentAuthError||currentAuth?.session?.user?.id!==scope.userId||!await valid())break;
        const sending=await update(command,{state:'sending',attempts:(command.attempts||0)+1,startedAt:now(),lastError:''});
        if(sending.state!=='sending')continue;
        if(!active||!lease||!await valid())break;
        try{
          const result=await withDeadline(()=>executors.get(command.kind).execute(sending,context(sending)),operationTimeoutMs,'This step is saved while its server confirmation is checked.');
          if(!await valid())break;
          if(sending.kind==='send'&&result?.status!=='accepted'){
            const pair=byId.get(result?.requestId);
            // The office owns the unsent mail. Release only the paired Finish
            // that already has its own server time. Its normal replay still
            // obtains the full stop receipt under the same request ID.
            if(result?.status!=='office_hold'||!sending.payload?.finishPacket||sending.payload.purpose!=='delivery'||
               result.sentParts!==0||result.parts!==1||result.stopKey!==sending.stopKey||!Number.isFinite(Date.parse(result.doneAt))||
               pair?.kind!=='workflow'||pair.action!=='complete'||pair.state!=='pending'||pair.reviewRequired||
               pair.loadId!==sending.loadId||pair.stopKey!==sending.stopKey||pair.epoch!==sending.epoch||
               pair.operatorId!==sending.operatorId||pair.userId!==sending.userId||
               pair.dependencies?.length!==1||pair.dependencies[0]!==sending.requestId)
              throw Error('Waiting for the reviewed email acknowledgement.');
          }
          // Remember the retired ordering edge only after this exact arrival
          // receives its own authenticated server acknowledgement.
          const acknowledged=await update(sending,{state:'confirmed',result:workflowJson(result),confirmedAt:now(),nextAttemptAt:0,lastError:'',
            ...(releasedOrder&&{releasedOrder})});
          try{await cleanup(acknowledged);}catch{/* An acknowledged command keeps bytes until durable cleanup succeeds. */}
        }catch(error){
          if(!await valid())break;
          const auth=error?.authRequired===true||error?.status===401||['PGRST301','PGRST302'].includes(error?.code);
          const review=error?.reviewRequired===true||['22023','42501','P0001','23503','23505'].includes(error?.code);
          await update(sending,{state:auth?'blocked':review?'review':'pending',
            lastError:String(error?.message||'This step is saved and will retry.').slice(0,500),
            nextAttemptAt:now()+Math.min(120000,1000*2**Math.min(7,sending.attempts||1))});
          if(auth)break;
        }
      }
    }finally{
      clearInterval(heartbeat);
      await store.releaseLease(scope,epoch,owner).catch(()=>{});
      publish({busy:false});
      if(!options.verifyOnly&&active&&maintenance.size&&now()-lastMaintenance>3600000)await queue.maintain().catch(()=>{});
    }
  }

  function prepare(input,capturedAt){
    if(!safeId(input?.loadId)||!safeId(input?.stopKey)||!['workflow','document','send','lumper_none','lumper_broker','lumper_carrier'].includes(input?.kind))throw Error('Open the assigned load and stop before saving this step.');
    if(input.userId&&input.userId!==scope.userId||input.operatorId&&input.operatorId!==scope.operatorId)throw Error('This step belongs to a different workspace.');
    const requestId=input.requestId||makeRequestId();
    if(!safeId(requestId))throw Error('This phone could not create a safe request for the step.');
    const occurredAt=capturedAt;
    if(!Number.isFinite(Date.parse(occurredAt))||Date.parse(occurredAt)>now()+60000)throw Error('Check this phone’s time before saving the step.');
    const payload=workflowJson(input.payload||{}),dependencies=[...new Set(input.dependencies||[])];
    if(dependencies.some(id=>!safeId(id)||id===requestId))throw Error('The required saved steps could not be verified.');
    if(payload.scope&&['userId','operatorId'].some(key=>payload.scope[key]!==scope[key]))throw Error('The saved document belongs to a different workspace.');
    if(dependencies.some(id=>!view.entries.some(row=>row.requestId===id&&row.loadId===input.loadId)))throw Error('The required saved steps belong to another load or are unavailable.');
    if(input.kind==='workflow'&&!(new Set(['arrive','check_in','handled','broker_ok','complete','pickup_close']).has(input.action)||/^sent:[A-Za-z0-9_-]+$/.test(input.action||'')))throw Error('This driver step cannot be saved.');
    const signature=canonical({kind:input.kind,loadId:input.loadId,stopKey:input.stopKey,action:input.action||'',payload});
    return {requestId,kind:input.kind,loadId:input.loadId,stopKey:input.stopKey,action:input.action||'',payload,dependencies,
      dedupeKey:input.dedupeKey||requestId,signature,occurredAt,createdAt:now(),state:'pending',attempts:0,nextAttemptAt:0,lastError:''};
  }
  function workflowInput(loadId,stopKey,action,basis,options={}){
    const routeVersion=basis?.workflowRouteVersion||'initial',driverVersion=basis?.workflowDriverVersion||'initial';
    return {kind:'workflow',loadId,stopKey,action,occurredAt:options.occurredAt,requestId:options.requestId,
      payload:{routeVersion,driverVersion,...options.payload},dependencies:options.dependencies,
      dedupeKey:JSON.stringify(['workflow',loadId,stopKey,action,routeVersion,driverVersion])};
  }
  function persist(input,finish){
    // Capture the tap before waiting for membership, storage or another write.
    const capturedAt=finish?.occurredAt||input?.occurredAt||new Date(now()).toISOString();
    const operation=async()=>{
      if(!await restore()||!await valid())throw Error('Open your signed-in workspace before saving this step.');
      const epoch=grant.epoch;
      const record=finish&&input.existingRequestId
        ?{loadId:input.loadId,stopKey:input.stopKey,existingRequestId:input.existingRequestId}
        :prepare(input,capturedAt);
      const saved=finish
        ?await store.appendMailAndFinish(scope,epoch,record,prepare(finish,capturedAt))
        :await store.append(scope,epoch,record);
      if(grant?.epoch!==epoch||!await valid())throw Error('The account changed before this step could be saved.');
      if(finish)replace(saved.mail,saved.finish);
      else replace(saved);
      if(active)void queue.retry({wake:true});
      return saved;
    };
    const task=appendChain.catch(()=>{}).then(()=>withWorkflowStorageLock(scope,operation));
    appendChain=task;return trackOperatorWrite(task);
  }

  const queue={
    scope,
    subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},
    snapshot:()=>view,
    entries:()=>view.entries,
    list(filter={}){return view.entries.filter(row=>Object.entries(filter).every(([key,value])=>row[key]===value));},
    forStop(loadId,stopKey){return view.entries.filter(row=>row.loadId===loadId&&row.stopKey===stopKey);},
    overlayRoute(loadId,route){return overlayOperatorWorkflowRoute(route,view.entries,loadId);},
    dismissAlert(requestId){return setAlertDismissed(requestId,true);},
    restoreAlert(requestId){return setAlertDismissed(requestId,false);},
    async retireTestLoads(loads){
      const epoch=grant?.epoch;
      if(!active||!epoch||!Array.isArray(loads)||!store.retireTestLoads)return 0;
      // Only match scoped load records, never a typed number or queued mail
      // payload. Conflicting records for the same ID leave the work intact.
      const retired=new Set(),excluded=new Set();
      for(const load of loads){
        if(!safeId(load?.id))continue;
        if(load.operator_id===scope.operatorId&&isRetiredTestLoad(load))retired.add(load.id);
        else excluded.add(load.id);
      }
      const ids=new Set(view.entries.filter(row=>row.epoch===epoch&&row.userId===scope.userId&&
        row.operatorId===scope.operatorId&&retired.has(row.loadId)&&!excluded.has(row.loadId)&&
        ['pending','blocked','review'].includes(row.state)).map(row=>row.loadId));
      if(!ids.size)return 0;
      return withWorkflowStorageLock(scope,async()=>{
        if(!active||grant?.epoch!==epoch||!await valid())return 0;
        const count=await store.retireTestLoads(scope,epoch,ids);
        // A separate tab may already have archived the same steps. Always
        // re-read the committed snapshot, without starting replay or recovery.
        if(loading)await loading;
        if(!active||grant?.epoch!==epoch||!await valid())return 0;
        await restore();
        return count;
      });
    },
    register(kind,execute,options={}){
      if(kind==='workflow')throw Error('Driver step replay uses the verified workflow endpoint.');
      const handler=typeof execute==='function'?{execute,...options}:execute;
      if(typeof handler?.execute!=='function')throw Error('A saved step needs a replay handler.');
      executors.set(kind,handler);
      if(active)void queue.retry({wake:true});
      return()=>{if(executors.get(kind)===handler)executors.delete(kind);};
    },
    registerMaintenance(run){maintenance.add(run);return()=>maintenance.delete(run);},
    async maintain(){
      if(!active||!maintenance.size||!store.pendingLoads||!await valid())return false;
      return withWorkflowStorageLock(scope,async()=>{
        if(!active||!await valid())return false;
        const epoch=grant.epoch,protectedLoadIds=await store.pendingLoads(scope);
        const entries=await store.list(scope,epoch);
        for(const run of maintenance){
          if(!active||grant?.epoch!==epoch||!await valid())return false;
          await run({...context({epoch}),entries,protectedLoadIds});
        }
        lastMaintenance=now();return true;
      },{required:true});
    },
    enqueue(input){return persist(input);},
    async enqueueMailAndFinish(input,{basis,occurredAt}={}){
      if(!basis||basis.key!==input?.stopKey||basis.doneAt||
        (input.existingRequestId?!safeId(input.existingRequestId):input.kind!=='send')||
        (input.userId&&input.userId!==scope.userId)||(input.operatorId&&input.operatorId!==scope.operatorId))
        throw Error('Review the saved email for this stop before finishing.');
      return persist(input,workflowInput(input.loadId,input.stopKey,'complete',basis,{occurredAt}));
    },
    async record(loadId,stopKey,action,{basis,payload={},dependencies=[],occurredAt,requestId}={}){
      const capturedAt=occurredAt||new Date(now()).toISOString();
      let original=basis;
      if(!original&&authority.readSnapshot){
        const cached=await authority.readSnapshot(scope,'route:'+loadId);
        original=Array.isArray(cached?.value)?cached.value.find(stop=>stop.key===stopKey):null;
      }
      const command=await queue.enqueue(workflowInput(loadId,stopKey,action,original,{occurredAt:capturedAt,requestId,payload,dependencies}));
      const result=overlayOperatorWorkflowRoute([original||{key:stopKey}],view.entries,loadId)[0];
      return {...result,localRequestId:command.requestId};
    },
    arrive(loadId,stopKey,{notifyBroker=false,payload={},...options}={}){
      return queue.record(loadId,stopKey,'arrive',{...options,payload:{...payload,notifyBroker}});
    },
    refresh:restore,
    async hasRecoverable(){
      if(!await restore()||!store.hasRecoverable)return false;
      return store.hasRecoverable(scope,grant.epoch);
    },
    recoverVerified(){
      if(recovering)return recovering;
      recovering=(async()=>{
        if(!online()||!await restore()||!store.hasRecoverable||!store.recoverVerified||!await store.hasRecoverable(scope,grant.epoch))return false;
        const epoch=grant.epoch;
        const {data:auth,error:authError}=await withDeadline(()=>client.auth.getSession(),10000,'Sign in to resume your saved work.');
        if(authError||auth?.session?.user?.id!==scope.userId)return false;
        const {data,error}=await withDeadline(()=>client.rpc('rr_lease_open_driver_workspace'),10000,'Saved work will resume after workspace access is verified.');
        if(error||!Array.isArray(data)||!data.some(row=>row.id===scope.operatorId&&['leased','carrier'].includes(row.workspace_kind)&&
          (row.driver_user_id===scope.userId||row.carrier_user_id===scope.userId)))return false;
        if(grant?.epoch!==epoch||!await valid())return false;
        // Finish this tab's active replay before moving receipt dependencies.
        if(running)await running;
        if(!await valid()||!await store.acquireLease(scope,epoch,owner))return false;
        try{
          if(grant?.epoch!==epoch||!await valid())return false;
          await withWorkflowStorageLock(scope,async()=>{
            if(grant?.epoch!==epoch||!await valid())return;
            await store.recoverVerified(scope,epoch);
          });
          if(!await valid())return false;
          await restore();
        }finally{await store.releaseLease(scope,epoch,owner).catch(()=>{});}
        return true;
      })().catch(()=>false).finally(()=>{recovering=null;if(active)void queue.retry({wake:true});});
      return recovering;
    },
    checkUpdates({verifyOnly=false}={}){
      if(checking)return checking;
      checking=(async()=>{
        if(running)await running;
        // Use existing membership verification for blocked steps, without
        // resetting a review decision or changing the original file.
        if(!verifyOnly&&view.entries.some(row=>row.state==='blocked'))await queue.recoverVerified();
        if(running)await running;
        await queue.retry({force:true,checkReview:true,verifyOnly});
        return view;
      })().finally(()=>{checking=null;});
      return checking;
    },
    retry(options={}){
      // Coalesce a reconnect or new submission during a pass without concurrent sends.
      if(running&&active&&options.wake&&!options.verifyOnly&&!options.checkReview)wakePending=true;
      if(!running)running=replay(options).catch(error=>{publish({error:error?.message||'Saved steps will retry automatically.'});}).finally(()=>{
        running=null;
        if(wakePending){
          wakePending=false;
          if(active&&online())void queue.retry();
        }
      });
      return running;
    },
    start(){
      if(active)return;
      active=true;
      const releaseUpdateGuard=guardOperatorQueue(queue);
      const target=typeof events==='function'?events():events;
      const page=typeof document==='function'?document():document;
      const retry=event=>{if(!page?.hidden||urgent())void queue.retry({force:event?.type==='online',wake:true});};
      const resume=()=>{if(active&&online()&&urgent())void queue.retry({wake:true});};
      target?.addEventListener?.('focus',resume);
      target?.addEventListener?.('pagehide',resume);
      const fast=setInterval(()=>{if(active&&online()&&urgent())void queue.retry();},4000);
      target?.addEventListener?.('online',retry);target?.addEventListener?.('pageshow',retry);
      target?.addEventListener?.('storage',retry);page?.addEventListener?.('visibilitychange',retry);
      cleanupEvents=()=>{releaseUpdateGuard();clearInterval(fast);target?.removeEventListener?.('focus',resume);target?.removeEventListener?.('pagehide',resume);target?.removeEventListener?.('online',retry);target?.removeEventListener?.('pageshow',retry);target?.removeEventListener?.('storage',retry);page?.removeEventListener?.('visibilitychange',retry);};
      timer=setInterval(()=>{if(!page?.hidden)void queue.retry();},15000);
      void restore().then(()=>queue.retry()).catch(()=>{});
    },
    stop(){active=false;clearInterval(timer);timer=null;cleanupEvents?.();cleanupEvents=null;},
  };
  return queue;
}
