// Durable driver commands are separate from the evictable read cache. A
// committed transaction is required before the UI may advance a local step.
const DATABASE='road-ready-operator-workflow-v1';
const LOCAL_ERROR='This phone could not save this step. Keep this screen open and try again, or free some storage.';
const MAX_COMMANDS=2000;
const lumperKinds=new Set(['lumper_none','lumper_broker','lumper_carrier']);

export const workflowScopeKey=scope=>{
  if(!scope || ['userId','operatorId'].some(key=>typeof scope[key]!=='string'||!scope[key]))throw Error('Open your signed-in workspace first.');
  return JSON.stringify([scope.userId,scope.operatorId]);
};

// Pruning acknowledged originals spans the command and document databases.
// A browser-wide lock keeps a new dependent command from racing that cleanup.
// Browsers without Web Locks simply retain their acknowledged originals.
export function withWorkflowStorageLock(scope,run,{required=false}={}){
  const locks=globalThis.navigator?.locks;
  if(!locks?.request)return required?Promise.resolve(false):Promise.resolve().then(run);
  return locks.request('rr:operator-workflow-storage:'+workflowScopeKey(scope),{mode:'exclusive'},run);
}

export function workflowJson(value) {
  const text=JSON.stringify(value,(key,item)=>{
    if(['access_token','refresh_token','provider_token','provider_refresh_token','authorization','password','code_verifier'].includes(key.toLowerCase()))
      throw Error('Account credentials cannot be saved in a driver action.');
    if(typeof Blob!=='undefined'&&item instanceof Blob)throw Error('Save original document bytes before queuing the document reference.');
    return item;
  });
  if(text===undefined||new TextEncoder().encode(text).byteLength>512*1024)throw Error('This step is too large to save on this phone.');
  return JSON.parse(text);
}

export function createOperatorWorkflowStore({indexedDB=()=>globalThis.indexedDB,timeoutMs=8000,now=Date.now}={}) {
  let opening;
  async function database(){
    if(opening)return opening;
    opening=new Promise((resolve,reject)=>{
      let request,settled=false;
      const fail=()=>{if(settled)return;settled=true;clearTimeout(timer);reject(Error(LOCAL_ERROR));};
      const timer=setTimeout(fail,timeoutMs);
      try{
        const factory=typeof indexedDB==='function'?indexedDB():indexedDB;
        if(!factory)throw Error(LOCAL_ERROR);
        request=factory.open(DATABASE,1);
      }catch{fail();return;}
      request.onupgradeneeded=()=>{
        const db=request.result;
        const commands=db.createObjectStore('commands',{keyPath:'requestId'});
        commands.createIndex('scope','scope',{unique:false});
        commands.createIndex('userId','userId',{unique:false});
        commands.createIndex('dedupe','dedupe',{unique:true});
        db.createObjectStore('metadata',{keyPath:'key'});
      };
      request.onerror=request.onblocked=fail;
      request.onsuccess=()=>{
        const db=request.result;
        if(settled){db.close();return;}
        settled=true;clearTimeout(timer);
        db.onversionchange=()=>{db.close();opening=undefined;};
        resolve(db);
      };
    }).catch(error=>{opening=undefined;throw error;});
    return opening;
  }
  async function transaction(mode,run){
    const db=await database();
    return new Promise((resolve,reject)=>{
      let tx,result,settled=false,cause;
      const fail=error=>{
        if(settled)return;settled=true;clearTimeout(timer);
        try{tx?.abort();}catch{}
        try{db.close();}catch{}
        opening=undefined;reject(error instanceof Error?error:Error(LOCAL_ERROR));
      };
      const timer=setTimeout(()=>fail(Error(LOCAL_ERROR)),timeoutMs);
      try{
        tx=db.transaction(['commands','metadata'],mode);
        tx.oncomplete=()=>{if(settled)return;settled=true;clearTimeout(timer);resolve(result);};
        tx.onerror=tx.onabort=()=>fail(cause||Error(LOCAL_ERROR));
        run(tx.objectStore('commands'),tx.objectStore('metadata'),value=>{result=value;},error=>{cause=error;tx.abort();});
      }catch(error){fail(error);}
    });
  }
  const scoped=(entry,scope,epoch)=>entry?.scope===workflowScopeKey(scope)&&entry.epoch===epoch&&
    entry.userId===scope.userId&&entry.operatorId===scope.operatorId;
  // Remain inside the same live IndexedDB transaction, including duplicate
  // lookups. The second command must depend on the actual saved request ID.
  function appendCommand(commands,metadata,scope,epoch,record,set,fail){
    const scopeKey=workflowScopeKey(scope);
    const dedupe=JSON.stringify([scopeKey,epoch,record.dedupeKey||record.requestId]);
    const read=commands.get(record.requestId);
    read.onsuccess=()=>{
      if(read.result){
        const existing=read.result;
        if(!scoped(existing,scope,epoch)||existing.signature!==record.signature||existing.state==='archived'){fail(Error('The saved request belongs to a different step.'));return;}
        set(existing);return;
      }
      const duplicate=commands.index('dedupe').get(dedupe);
      duplicate.onsuccess=()=>{
        if(duplicate.result){
          if(duplicate.result.signature!==record.signature||duplicate.result.state==='archived'){fail(Error('This saved step changed. Reopen the stop before continuing.'));return;}
          set(duplicate.result);return;
        }
        const rows=commands.index('scope').getAll(scopeKey);
        rows.onsuccess=()=>{
          if(rows.result.some(row=>row.loadId===record.loadId&&row.state==='archived')){fail(Error('This practice load has been retired.'));return;}
          // Do not create a parallel chain while another login's original is
          // quarantined. Only live membership verification can adopt its IDs.
          if(rows.result.some(row=>row.epoch!==epoch&&row.loadId===record.loadId&&
            (row.state!=='confirmed'||row.dedupeKey===record.dedupeKey))){
            fail(Error('Reconnect to verify the saved steps for this load before continuing.'));return;
          }
          const current=rows.result.filter(row=>row.epoch===epoch&&row.state!=='archived');
          // Older clients dedupe each payer separately. Check across those
          // keys inside this write transaction, even without Web Locks.
          if(lumperKinds.has(record.kind)){
            const answer=current.find(row=>lumperKinds.has(row.kind)&&row.loadId===record.loadId&&
              row.stopKey===record.stopKey&&row.payload?.routeVersion===record.payload?.routeVersion&&
              row.payload?.driverVersion===record.payload?.driverVersion);
            if(answer){
              if(answer.kind!==record.kind||answer.signature!==record.signature){
                fail(Error('A different lumper answer is already saved. Ask dispatch to check.'));return;
              }
              set(answer);return;
            }
          }
          if(current.filter(row=>row.state!=='confirmed').length>=MAX_COMMANDS){fail(Error('This phone has too many waiting steps. Reconnect before adding another.'));return;}
          const metaKey=JSON.stringify(['sequence',scopeKey,epoch]),seq=metadata.get(metaKey);
          seq.onsuccess=()=>{
            const sequence=(Number(seq.result?.value)||0)+1;
            // Keep the driver's order across stops on the same load. A
            // delayed pickup upload must finish before its later delivery.
            const loadRows=current.filter(row=>row.loadId===record.loadId);
            const released=new Set(loadRows.filter(row=>row.state==='confirmed'&&row.releasedOrder)
              .flatMap(row=>row.releasedOrder));
            const predecessor=loadRows.filter(row=>row.state!=='confirmed'&&!released.has(row.requestId))
              .sort((a,b)=>b.sequence-a.sequence)[0];
            const dependencies=[...new Set([...(record.dependencies||[]),...(predecessor?[predecessor.requestId]:[])])];
            // Explicit prerequisites must never be mistaken for an order-only
            // link when dispatch changes the route between stops.
            const orderedAfter=record.kind==='workflow'&&record.action==='arrive'&&predecessor&&
              !record.dependencies?.includes(predecessor.requestId)?predecessor.requestId:null;
            const next={...record,...scope,scope:scopeKey,epoch,dedupe,sequence,dependencies,
              ...(orderedAfter&&{orderedAfter}),version:1,id:record.requestId};
            commands.add(next);metadata.put({key:metaKey,value:sequence});set(next);
          };
        };
      };
    };
  }
  return {
    async list(scope,epoch){
      const key=workflowScopeKey(scope);
      return transaction('readonly',(commands,metadata,set)=>{
        const read=commands.index('scope').getAll(key);
        read.onsuccess=()=>set((read.result||[]).filter(row=>scoped(row,scope,epoch)&&row.state!=='archived').sort((a,b)=>a.sequence-b.sequence));
      });
    },
    async append(scope,epoch,input){
      const record=workflowJson(input);
      return transaction('readwrite',(commands,metadata,set,fail)=>{
        appendCommand(commands,metadata,scope,epoch,record,set,fail);
      });
    },
    async appendMailAndFinish(scope,epoch,mailInput,finishInput){
      const send=workflowJson(mailInput),finish=workflowJson(finishInput);
      if(finish.kind!=='workflow'||finish.action!=='complete'||finish.loadId!==send.loadId||finish.stopKey!==send.stopKey||
        (!send.existingRequestId&&send.kind!=='send'))throw Error('Review the saved email for this stop before finishing.');
      return transaction('readwrite',(commands,metadata,set,fail)=>{
        const stageFinish=mail=>{
          if(!scoped(mail,scope,epoch)||mail.kind!=='send'||mail.loadId!==finish.loadId||mail.stopKey!==finish.stopKey||
            !['pending','sending','confirmed'].includes(mail.state)||mail.reviewRequired||
            (mail.state==='confirmed'&&mail.result?.status!=='accepted')){
            fail(Error('Review the saved email for this stop before finishing.'));return;
          }
          const next={...finish,dependencies:[...new Set([...finish.dependencies,mail.requestId])]};
          appendCommand(commands,metadata,scope,epoch,next,saved=>{
            // Never attach new mail to an unrelated, older Finish or silently
            // reuse a held Finish. Abort also rolls back the first insert.
            if(saved.sequence<=mail.sequence||!['pending','sending','confirmed'].includes(saved.state)||
              (mail.state!=='confirmed'&&!saved.dependencies.includes(mail.requestId))){
              fail(Error('This stop already has a different Finish. Reopen the load to review it.'));return;
            }
            set({mail,finish:saved});
          },fail);
        };
        if(send.existingRequestId){
          const read=commands.get(send.existingRequestId);
          read.onsuccess=()=>stageFinish(read.result);
        }else appendCommand(commands,metadata,scope,epoch,send,stageFinish,fail);
      });
    },
    async update(scope,epoch,requestId,changes){
      const next=workflowJson(changes);
      return transaction('readwrite',(commands,metadata,set,fail)=>{
        const read=commands.get(requestId);
        read.onsuccess=()=>{
          const existing=read.result;
          if(!scoped(existing,scope,epoch)){fail(Error('This saved step is unavailable for this account.'));return;}
          // Neither a suspended sender nor a late receipt may requeue an
          // archived practice step. A reminder never changes replay state.
          if(existing.state==='archived'){set(existing);return;}
          if(Object.hasOwn(next,'alertDismissed')){
            if(!['review','blocked'].includes(existing.state)||typeof next.alertDismissed!=='boolean'){set(existing);return;}
            const record={...existing,alertDismissed:next.alertDismissed};
            commands.put(record);set(record);return;
          }
          // A suspended tab can finish after another tab has retried the same
          // request. Its late transport failure cannot undo a real receipt.
          if(existing.state==='confirmed'&&next.state&&next.state!=='confirmed'){set(existing);return;}
          if(existing.recoveryConflict&&next.state&&next.state!=='review'){set(existing);return;}
          const allowed=['state','attempts','nextAttemptAt','lastError','result','confirmedAt','cleanupDone','startedAt'];
          if(existing.kind==='workflow'&&existing.action==='arrive'&&existing.orderedAfter&&
            next.state==='confirmed'&&next.result?.key===existing.stopKey&&next.result.arrivedAt&&
            Array.isArray(next.releasedOrder)&&next.releasedOrder.length===2&&next.releasedOrder[1]===existing.orderedAfter)
            allowed.push('releasedOrder');
          const record={...existing,...Object.fromEntries(allowed.filter(key=>Object.hasOwn(next,key)).map(key=>[key,next[key]]))};
          if(existing.state!==record.state)delete record.alertDismissed;
          commands.put(record);set(record);
        };
      });
    },
    // Called only with IDs verified by the queue as retired test loads.
    // Archive each load's waiting chain atomically. Keep original payloads,
    // dependency edges, prior states, file references and receipts intact.
    async retireTestLoads(scope,epoch,loadIds){
      const ids=new Set(loadIds),scopeKey=workflowScopeKey(scope);
      return transaction('readwrite',(commands,metadata,set)=>{
        const read=commands.index('scope').getAll(scopeKey);
        read.onsuccess=()=>{
          const rows=read.result;
          const candidates=new Map();
          for(const row of rows){
            if(!ids.has(row.loadId)||!scoped(row,scope,epoch))continue;
            if(row.state==='sending')ids.delete(row.loadId);
            if(['pending','review','blocked'].includes(row.state))candidates.set(row.requestId,row);
          }
          for(const row of rows){
            for(const id of row.dependencies||[]){
              const original=candidates.get(id);
              if(original&&(row.loadId!==original.loadId||!candidates.has(row.requestId)))ids.delete(original.loadId);
            }
          }
          const archivedAt=now();
          let count=0;
          for(const row of candidates.values()){
            if(!ids.has(row.loadId))continue;
            commands.put({...row,state:'archived',archivedState:row.state,archivedAt});count++;
          }
          set(count);
        };
      });
    },
    async hasRecoverable(scope,epoch){
      const key=workflowScopeKey(scope);
      return transaction('readonly',(commands,metadata,set)=>{
        const read=commands.index('scope').getAll(key);
        read.onsuccess=()=>set((read.result||[]).some(row=>row.state!=='archived'&&(row.epoch!==epoch||row.state==='blocked')));
      });
    },
    async pendingLoads(scope){
      const key=workflowScopeKey(scope);
      return transaction('readonly',(commands,metadata,set)=>{
        const read=commands.index('scope').getAll(key);
        // Preserve the original files of archived practice loads as well
        // as quarantined prior-login work and this login's pending work.
        read.onsuccess=()=>set([...new Set((read.result||[]).filter(row=>row.state!=='confirmed').map(row=>row.loadId))]);
      });
    },
    // This method is called only after the queue verifies the same live
    // membership against the server. Cached membership alone cannot adopt a
    // previous login's commands. Original IDs, timestamps and bytes stay put.
    async recoverVerified(scope,epoch){
      const scopeKey=workflowScopeKey(scope);
      return transaction('readwrite',(commands,metadata,set)=>{
        const read=commands.index('scope').getAll(scopeKey);
        read.onsuccess=()=>{
          const rows=read.result.filter(row=>row.state!=='archived').sort((a,b)=>a.createdAt-b.createdAt||a.sequence-b.sequence||a.requestId.localeCompare(b.requestId));
          const occupied=new Set(read.result.filter(row=>row.epoch===epoch).map(row=>row.dedupe));
          // Older builds allowed conflicting requests while recovering. Keep
          // all receipts and originals, but replay neither ambiguous attempt.
          const seen=new Set(),collisions=new Set();
          for(const row of rows){
            if(!row.dedupeKey)continue;
            if(seen.has(row.dedupeKey))collisions.add(row.dedupeKey);
            seen.add(row.dedupeKey);
          }
          let sequence=0,count=0;
          for(const row of rows){
            let dedupe=row.dedupe;
            if(row.epoch!==epoch){
              const key=JSON.stringify([scopeKey,epoch,row.dedupeKey||row.requestId]);
              dedupe=occupied.has(key)?JSON.stringify([scopeKey,epoch,row.dedupeKey||row.requestId,'recovered',row.requestId]):key;
              occupied.add(dedupe);count++;
            }
            const conflict=row.state!=='confirmed'&&collisions.has(row.dedupeKey);
            const resumed=row.state==='blocked'&&!conflict;
            commands.put({...row,epoch,dedupe,sequence:++sequence,
              ...(conflict?{state:'review',recoveryConflict:true,alertDismissed:false,
                lastError:'Two saved requests overlap. Check the original receipt with dispatch before continuing.'}:{}),
              ...(resumed?{state:'pending',nextAttemptAt:0,lastError:'',alertDismissed:false}:{})});
            if(resumed||conflict)count++;
          }
          metadata.put({key:JSON.stringify(['sequence',scopeKey,epoch]),value:sequence});set(count);
        };
      });
    },
    async acquireLease(scope,epoch,owner,ttl=120000){
      const key=JSON.stringify(['lease',workflowScopeKey(scope),epoch]);
      return transaction('readwrite',(commands,metadata,set)=>{
        const read=metadata.get(key);
        read.onsuccess=()=>{
          const current=read.result;
          if(current&&current.owner!==owner&&current.until>now()){set(false);return;}
          metadata.put({key,owner,until:now()+ttl});set(true);
        };
      });
    },
    async releaseLease(scope,epoch,owner){
      const key=JSON.stringify(['lease',workflowScopeKey(scope),epoch]);
      return transaction('readwrite',(commands,metadata)=>{
        const read=metadata.get(key);
        read.onsuccess=()=>{if(read.result?.owner===owner)metadata.delete(key);};
      });
    },
  };
}

export const operatorWorkflowStore=createOperatorWorkflowStore();
