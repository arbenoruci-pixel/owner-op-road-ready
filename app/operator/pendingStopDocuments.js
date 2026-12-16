// Pending paperwork belongs to one signed-in account and one assigned stop.
// This store contains phone-only copies; a committed local write is never an upload receipt.
import {arrivalPhotoName} from './arrivalTemperature.js';
const DB_NAME = 'road-ready-stop-documents-v1';
const DB_VERSION = 1;
const LOCAL_ERROR = 'This phone could not save a recovery copy. Keep this screen open and try again, or free some storage.';
const jobs = new Map();
const DAY=24*60*60*1000;

// Pure selection keeps the retention policy reviewable. Pending work and
// currently used originals are exempt even when they exceed the cache budget.
export function confirmedOriginalsToPrune(rows,{eligibleLoadIds=[],protectedLoadIds=[],now=Date.now(),maxFiles=100,maxBytes=128*1024*1024,retentionMs=30*DAY,minAgeMs=DAY,purgeCompletedBol=false}={}){
  const eligible=new Set(eligibleLoadIds),protectedLoads=new Set(protectedLoadIds);
  const lastUse=row=>Math.max(Number(row.createdAt)||0,Number(row.syncedAt)||0,Number(row.lastUsedAt)||0);
  const bytes=row=>(Number(row.byteSize)||0)+(Number(row.originalByteSize)||0);
  const acknowledged=rows.filter(row=>row.synced===true&&row.ready===true&&row.serverDocument?.id&&/^[0-9a-f]{64}$/i.test(row.sha256||''))
    .sort((a,b)=>lastUse(b)-lastUse(a)||a.key.localeCompare(b.key));
  let count=0,total=0;
  return acknowledged.filter(row=>{
    count++;total+=bytes(row);
    if(!eligible.has(row.loadId)||protectedLoads.has(row.loadId))return false;
    // Release only the synchronized BOL recovery copy. Keep the server
    // original for audit, billing and proof of pickup.
    if(purgeCompletedBol&&row.category==='bol'&&row.serverDocument?.kind==='bol')return true;
    if(now-lastUse(row)<minAgeMs)return false;
    return count>maxFiles||total>maxBytes||now-lastUse(row)>retentionMs;
  });
}

export function stopDocumentScopeKey(scope) {
  const fields = ['userId','operatorId','loadId','stopKey','purpose'];
  if (!scope || fields.some(field=>typeof scope[field]!=='string' || !scope[field])) {
    throw Error('Sign in and open the assigned stop before saving paperwork.');
  }
  return JSON.stringify(fields.map(field=>scope[field]));
}

export async function documentQueueScope(client,load,stop,purpose) {
  let userId;
  if (client?.demoPickup) userId='training-demo';
  else if(client?.operatorLocalFirst){
    const identity=await client.operatorLocalFirst.identity();
    userId=identity?.operatorId===load?.operator_id?identity.userId:null;
  }else {
    try {
      const {data,error}=await client.auth.getSession();
      userId=!error && data?.session?.user?.id;
    } catch { /* A missing or expired account cannot borrow another account's recovery scope. */ }
  }
  const scope={userId,operatorId:load?.operator_id || 'assigned-load',loadId:load?.id,stopKey:stop?.key,purpose};
  stopDocumentScopeKey(scope);
  return scope;
}

export async function verifyDocumentQueueScope(client,scope) {
  if (client?.demoPickup && scope?.userId==='training-demo') return;
  if(client?.operatorLocalFirst){
    const identity=await client.operatorLocalFirst.identity();
    if(identity?.userId!==scope?.userId||identity?.operatorId!==scope?.operatorId)throw Error('Sign in to the same workspace to resume these saved pages.');
    return;
  }
  let matches=false;
  try {const {data,error}=await client.auth.getSession();matches=!error&&data?.session?.user?.id===scope?.userId;}catch{}
  if (!matches) throw Error('Sign in to the same account to resume these saved pages.');
}

// Called before showing Finish after a reload, even while the Files component
// is unmounted. It reads state only; the driver keeps control of sending/finishing.
export function stopDocumentRecovery(rows=[],draft=null) {
  // A finished file committed to the durable workflow outbox is ready for
  // review. Only unfinished preparations and scanner drafts need recovery.
  // `synced` is set exclusively after an acknowledged server result.
  const pending=rows.filter(row=>!row.deferred && !stopDocumentLocallyReady(row)),retained=rows.filter(row=>row.deferred);
  const pages=Array.isArray(draft?.pages)?draft.pages.length:0;
  const waiting=Array.isArray(draft?.waiting)?draft.waiting.length:0;
  const batch=Array.isArray(draft?.uploadBatch?.parts)?draft.uploadBatch.parts:[];
  const scannerPages=Math.max(pages+waiting,batch.reduce((count,part)=>count+(Number(part.count)||1),0));
  return {pendingFiles:pending.length,retainedFiles:retained.length,scannerPages,hasPending:pending.length>0||scannerPages>0};
}

export function stopDocumentLocallyReady(row) {
  return row?.ready===true && row?.durable===true && (row.queued===true || row.synced===true) &&
    /^[0-9a-f]{64}$/i.test(row.sha256 || '') && row.file instanceof Blob && row.file.size>0;
}

export async function readStopDocumentRecovery(client,load,stop,purpose) {
  const scope=await documentQueueScope(client,load,stop,purpose);
  const [rows,draft]=await Promise.all([stopDocumentStore.list(scope),stopDocumentStore.readDraft(scope)]);
  await verifyDocumentQueueScope(client,scope);
  const recovery=stopDocumentRecovery(rows,draft);
  if(purpose==='pickup' && recovery.pendingFiles && !recovery.scannerPages &&
     rows.every(row=>row.deferred || stopDocumentLocallyReady(row) || arrivalPhotoName(row.file?.name))) {
    return {...recovery,scope,arrivalPhotosOnly:true};
  }
  return {...recovery,scope};
}

function serialize(key,run) {
  const previous=jobs.get(key) || Promise.resolve();
  const task=previous.catch(()=>{}).then(run);
  jobs.set(key,task);
  void task.finally(()=>{if(jobs.get(key)===task)jobs.delete(key);}).catch(()=>{});
  return task;
}

// File names are explicit because some WebKit versions restore stored Files as Blobs.
function pack(value) {
  if (typeof Blob!=='undefined' && value instanceof Blob) return {
    __stopDocumentBlob:true,blob:value,name:value.name || 'document',type:value.type,
    lastModified:Number.isFinite(value.lastModified)?value.lastModified:Date.now(),
  };
  if (Array.isArray(value)) return value.map(pack);
  if (value && typeof value==='object') return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,pack(item)]));
  return value;
}

function unpack(value) {
  if (value?.__stopDocumentBlob && value.blob instanceof Blob) {
    return new File([value.blob],value.name,{type:value.type,lastModified:value.lastModified});
  }
  if (Array.isArray(value)) return value.map(unpack);
  if (value && typeof value==='object') return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,unpack(item)]));
  return value;
}

export function createStopDocumentStore({indexedDB=()=>globalThis.indexedDB,now=()=>Date.now(),timeoutMs=15000}={}) {
  let opening;
  async function database() {
    if (opening) return opening;
    opening=new Promise((resolve,reject)=>{
      let request,settled=false;
      const fail=error=>{if(settled)return;settled=true;clearTimeout(timer);reject(error);};
      const timer=setTimeout(()=>fail(Error(LOCAL_ERROR)),timeoutMs);
      try {
        const factory=typeof indexedDB==='function'?indexedDB():indexedDB;
        if (!factory) throw Error(LOCAL_ERROR);
        request=factory.open(DB_NAME,DB_VERSION);
      } catch {fail(Error(LOCAL_ERROR));return;}
      request.onupgradeneeded=()=>{
        const db=request.result;
        if (!db.objectStoreNames.contains('pending')) {
          const pending=db.createObjectStore('pending',{keyPath:'key'});
          pending.createIndex('scope','scope',{unique:false});
        }
        if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts',{keyPath:'scope'});
      };
      request.onerror=()=>fail(Error(LOCAL_ERROR));
      request.onblocked=()=>fail(Error('Close other MyLoad tabs, then reopen this stop to recover its pages.'));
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

  async function transaction(stores,mode,run) {
    const db=await database();
    return new Promise((resolve,reject)=>{
      let tx,result,settled=false;
      const failed=()=>{
        if(settled)return;settled=true;clearTimeout(timer);
        try{tx?.abort();}catch{}
        try{db.close();}catch{}
        opening=undefined;reject(Error(LOCAL_ERROR));
      };
      const timer=setTimeout(failed,timeoutMs);
      try {
        tx=db.transaction(stores,mode);
        tx.oncomplete=()=>{if(settled)return;settled=true;clearTimeout(timer);resolve(result);};
        tx.onabort=tx.onerror=failed;
        run(tx,value=>{result=value;});
      } catch {failed();}
    });
  }

  function transact(storeName,mode,run) {
    return transaction(storeName,mode,(tx,set)=>run(tx.objectStore(storeName),set));
  }

  function record(scope,row) {
    const key=stopDocumentScopeKey(scope);
    if (!row?.id || typeof row.id!=='string' || !(row.file instanceof Blob) || row.file.size<1) {
      throw Error('Choose a complete document before saving it on this phone.');
    }
    return {key:JSON.stringify([key,row.id]),scope:key,id:row.id,file:pack(row.file),
      category:row.category,ready:row.ready===true,deferred:row.deferred===true,
      queued:row.queued===true,synced:row.synced===true,sha256:row.sha256 || '',
      ...(row.synced===true&&{syncedAt:Number(row.syncedAt)||now()}),
      ...(Number.isFinite(row.lastUsedAt)&&{lastUsedAt:row.lastUsedAt}),
      ...(row.serverDocument && {serverDocument:pack(row.serverDocument)}),
      ...(row.originalFile instanceof Blob && {originalFile:pack(row.originalFile)}),
      createdAt:Number(row.createdAt)||now()};
  }

  return {
    async put(scope,row) {
      const item=record(scope,row);
      return serialize(item.scope,()=>transact('pending','readwrite',(store,set)=>{
        store.put(item);set({...row,createdAt:item.createdAt,...(item.syncedAt&&{syncedAt:item.syncedAt}),durable:true});
      }));
    },
    async list(scope) {
      const key=stopDocumentScopeKey(scope);
      return serialize(key,()=>transact('pending','readonly',(store,set)=>{
        const request=store.index('scope').getAll(key);
        request.onsuccess=()=>set(request.result.map(({key:_,scope:__,...row})=>({...unpack(row),durable:true})).sort((a,b)=>a.createdAt-b.createdAt || a.id.localeCompare(b.id)));
      }));
    },
    async touch(scope,ids){
      const key=stopDocumentScopeKey(scope),selected=[...new Set(ids||[])];
      if(!selected.length)return;
      return serialize(key,()=>transact('pending','readwrite',store=>{
        for(const id of selected){
          const read=store.get(JSON.stringify([key,id]));
          read.onsuccess=()=>{if(read.result?.synced&&now()-(Number(read.result.lastUsedAt)||0)>60*60*1000)store.put({...read.result,lastUsedAt:now()});};
        }
      }));
    },
    async pruneConfirmed(workspace,options={}){
      if(!workspace?.userId||!workspace.operatorId)throw Error('Open the verified workspace before managing saved originals.');
      return transaction(['pending','drafts'],'readwrite',(tx,set)=>{
        const pending=tx.objectStore('pending'),drafts=tx.objectStore('drafts');
        const files=pending.getAll(),draftRead=drafts.getAll();let rows,draftRows;
        const belongs=key=>{try{const fields=JSON.parse(key);return fields[0]===workspace.userId&&fields[1]===workspace.operatorId?fields:null;}catch{return null;}};
        const select=()=>{
          if(!rows||!draftRows)return;
          const protectedLoadIds=new Set(options.protectedLoadIds||[]);
          for(const draft of draftRows){const fields=belongs(draft.scope);if(fields)protectedLoadIds.add(fields[2]);}
          const owned=rows.flatMap(row=>{
            const fields=belongs(row.scope);if(!fields)return [];
            return [{...row,loadId:fields[2],byteSize:row.file?.blob?.size||0,originalByteSize:row.originalFile?.blob?.size||0}];
          });
          const removals=confirmedOriginalsToPrune(owned,{...options,protectedLoadIds:[...protectedLoadIds],now:now()});
          let removedBytes=0;
          for(const row of removals){pending.delete(row.key);removedBytes+=row.byteSize+row.originalByteSize;}
          set({removedFiles:removals.length,removedBytes});
        };
        files.onsuccess=()=>{rows=files.result||[];select();};draftRead.onsuccess=()=>{draftRows=draftRead.result||[];select();};
      });
    },
    async remove(scope,id) {
      const key=stopDocumentScopeKey(scope);
      return serialize(key,()=>transact('pending','readwrite',store=>{store.delete(JSON.stringify([key,id]));}));
    },
    async replace(scope,parentId,rows) {
      const key=stopDocumentScopeKey(scope),items=rows.map(row=>record(scope,row));
      if (!items.length || new Set(items.map(row=>row.id)).size!==items.length) throw Error('The prepared document pages could not be saved. Try again.');
      return serialize(key,()=>transact('pending','readwrite',(store,set)=>{
        store.delete(JSON.stringify([key,parentId]));
        for(const item of items)store.put(item);
        set(items.map(({key:_,scope:__,...row})=>({...unpack(row),durable:true})));
      }));
    },
    async readDraft(scope) {
      const key=stopDocumentScopeKey(scope);
      return serialize(key,()=>transact('drafts','readonly',(store,set)=>{
        const request=store.get(key);request.onsuccess=()=>set(request.result?unpack(request.result.value):null);
      }));
    },
    async saveDraft(scope,value) {
      const key=stopDocumentScopeKey(scope),packed=pack(value);
      return serialize(key,()=>transact('drafts','readwrite',store=>{store.put({scope:key,value:packed,updatedAt:now()});}));
    },
    async removeDraft(scope) {
      const key=stopDocumentScopeKey(scope);
      return serialize(key,()=>transact('drafts','readwrite',store=>{store.delete(key);}));
    },
    async discardDraft(scope) {
      const key=stopDocumentScopeKey(scope);
      return serialize(key,()=>transaction(['drafts','pending'],'readwrite',tx=>{
        const drafts=tx.objectStore('drafts'),pending=tx.objectStore('pending'),read=drafts.get(key);
        read.onsuccess=()=>{
          for(const part of read.result?.value?.uploadBatch?.parts || []) {
            if(typeof part.id==='string') {
              const fileKey=JSON.stringify([key,part.id]),saved=pending.get(fileKey);
              saved.onsuccess=()=>{if(!saved.result?.queued && !saved.result?.synced)pending.delete(fileKey);};
            }
          }
          drafts.delete(key);
        };
      }));
    },
  };
}

export const stopDocumentStore=createStopDocumentStore();
