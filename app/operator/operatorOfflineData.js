// Last confirmed MyLoad information on this device. These records are read-only
// evidence for the offline view; they never grant cloud access or queue writes.
const DATABASE = 'road-ready-operator-offline-v1';
const SESSION_KEY = 'road-ready-leased-operator-v1';
const MARKER_PREFIX = 'rr:operator-offline:account:';
const DAY = 24 * 60 * 60 * 1000;
const RETENTION = 30 * DAY;
const MAX_SNAPSHOT_BYTES = 2 * 1024 * 1024;
const MAX_SNAPSHOTS = 240;
const MAX_METADATA_BYTES = 24 * 1024 * 1024;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_FILES = 64;
const MAX_FILE_TOTAL = 64 * 1024 * 1024;
const CORE_SNAPSHOTS = new Set(['loads','pay','wallet','truck']);
const STORAGE_ERROR = 'This phone could not save information for offline use.';
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value);
const bindings = new WeakMap();

export function operatorOfflineScope(scope) {
  if (!validId(scope?.userId) || !validId(scope?.operatorId)) throw Error('Open your own signed-in workspace first.');
  return {userId:scope.userId,operatorId:scope.operatorId};
}

export function bindOperatorOfflineScope(client, scope) {
  const next = Object.freeze(operatorOfflineScope(scope));
  bindings.set(client,next);
  return next;
}

export function unbindOperatorOfflineScope(client, scope) {
  const current = bindings.get(client);
  if (!scope || current === scope) bindings.delete(client);
}

export const currentOperatorOfflineScope = client => bindings.get(client) || null;

export function readStoredOperatorIdentity(storage) {
  try {
    const saved = JSON.parse((storage || globalThis.localStorage).getItem(SESSION_KEY) || 'null');
    // Supabase v2 stores the session at the root. Older wrappers may hold it in
    // currentSession. A remembered email alone is never an offline identity.
    const session = saved?.currentSession || saved;
    if (!validId(session?.user?.id) || typeof session.access_token !== 'string' || !session.access_token) return null;
    return {userId:session.user.id,email:typeof session.user.email === 'string' ? session.user.email.trim().toLowerCase() : ''};
  } catch { return null; }
}

function safeJson(value) {
  const encoded = JSON.stringify(value, (key,item) => {
    if (['access_token','refresh_token','provider_token','provider_refresh_token','code_verifier','password','authorization'].includes(key.toLowerCase())) {
      throw Error('Session secrets cannot be stored in an offline information copy.');
    }
    if (typeof Blob !== 'undefined' && item instanceof Blob) throw Error('Store original files separately from information.');
    return item;
  });
  if (encoded === undefined) throw Error('No information was returned to save.');
  const bytes = new TextEncoder().encode(encoded).byteLength;
  if (bytes > MAX_SNAPSHOT_BYTES) throw Error('This information is too large for the offline copy.');
  return {value:JSON.parse(encoded),bytes};
}

function membersFor(userId, operators) {
  if (!validId(userId) || !Array.isArray(operators)) throw Error('Verify workspace access online first.');
  return operators.filter(operator => validId(operator?.id) && ['carrier','leased'].includes(operator.workspace_kind) &&
    (operator.carrier_user_id === userId || operator.driver_user_id === userId));
}

function originalMetadata(doc) {
  const keys = ['id','operator_id','load_id','kind','category','slot_key','title','file_name','mime_type','byte_size','sha256','revision','is_current','is_ready','issued_on','expires_on'];
  return Object.fromEntries(keys.filter(key=>Object.hasOwn(doc,key)).map(key=>[key,doc[key]]));
}

export function createOperatorOfflineStore({indexedDB=()=>globalThis.indexedDB, storage=()=>globalThis.localStorage, now=Date.now, timeoutMs=8000} = {}) {
  let opening;
  const memoryMarkers = new Map();
  const membershipWrites = new Map();
  const selectionWrites = new Map();
  const getStorage = () => typeof storage === 'function' ? storage() : storage;
  const newEpoch = () => globalThis.crypto?.randomUUID?.() || String(now())+'-'+Math.random();

  function missingMarker(userId) {
    // A removed/missing marker is a revoked grant. Give a later online
    // verification a new epoch so it cannot revive old records after a failed
    // database purge or a failed localStorage tombstone write.
    const value={epoch:newEpoch(),blocked:true};
    memoryMarkers.set(userId,value);
    return value;
  }

  function marker(userId) {
    const memory = memoryMarkers.get(userId);
    if (memory?.blocked) return memory;
    try {
      const saved = JSON.parse(getStorage()?.getItem(MARKER_PREFIX+userId) || 'null');
      if (saved && typeof saved.epoch === 'string' && typeof saved.blocked === 'boolean') return saved;
      return missingMarker(userId);
    } catch { return missingMarker(userId); }
  }

  function setMarker(userId, value) {
    memoryMarkers.set(userId,value);
    let target;
    try {
      target = getStorage();
      if (!target) throw Error(STORAGE_ERROR);
      target.setItem(MARKER_PREFIX+userId,JSON.stringify(value));
    } catch (error) {
      memoryMarkers.set(userId,{epoch:value.epoch,blocked:true});
      // Removing an existing entry normally still works when storage is full.
      // A missing marker fails closed on the next launch as well as this one.
      try {target?.removeItem(MARKER_PREFIX+userId);} catch {}
      throw error;
    }
  }

  function sameEpoch(userId, epoch, allowBlocked=false) {
    const current = marker(userId);
    return current.epoch === epoch && (allowBlocked || !current.blocked);
  }

  function validRecord(record, userId, epoch) {
    return record?.userId === userId && record.epoch === epoch && Number.isFinite(record.savedAt) &&
      record.savedAt <= now()+60000 && record.savedAt >= now()-RETENTION && sameEpoch(userId,epoch);
  }

  async function database() {
    if (opening) return opening;
    opening = new Promise((resolve,reject) => {
      let request, settled=false;
      const timer=setTimeout(()=>finish(Error(STORAGE_ERROR)),timeoutMs);
      function finish(error,db) {
        if (settled) {db?.close();return;}
        settled=true;clearTimeout(timer);
        error ? reject(error) : resolve(db);
      }
      try {
        const factory=typeof indexedDB==='function'?indexedDB():indexedDB;
        if (!factory) throw Error(STORAGE_ERROR);
        request=factory.open(DATABASE,1);
        request.onupgradeneeded=()=>{
          const db=request.result;
          if (!db.objectStoreNames.contains('records')) {
            const records=db.createObjectStore('records',{keyPath:'key'});
            records.createIndex('userId','userId',{unique:false});
            records.createIndex('scope','scope',{unique:false});
          }
          if (!db.objectStoreNames.contains('files')) db.createObjectStore('files',{keyPath:'key'});
        };
        request.onerror=()=>finish(Error(STORAGE_ERROR));
        request.onblocked=()=>finish(Error('Close other MyLoad tabs to prepare offline information.'));
        request.onsuccess=()=>{
          const db=request.result;
          db.onversionchange=()=>{db.close();opening=undefined;};
          finish(null,db);
        };
      } catch {finish(Error(STORAGE_ERROR));}
    }).catch(error=>{opening=undefined;throw error;});
    return opening;
  }

  async function transact(mode, run) {
    const db=await database();
    return new Promise((resolve,reject)=>{
      let tx,result,settled=false;
      const timer=setTimeout(()=>{try{tx?.abort();}catch{} finish(Error(STORAGE_ERROR));},timeoutMs);
      function finish(error) {if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve(result);}
      try {
        tx=db.transaction(['records','files'],mode);
        tx.oncomplete=()=>finish();tx.onabort=tx.onerror=()=>finish(Error(STORAGE_ERROR));
        run(tx.objectStore('records'),tx.objectStore('files'),value=>{result=value;});
      } catch {try{tx?.abort();}catch{}finish(Error(STORAGE_ERROR));}
    });
  }

  const get = key => transact('readonly',(records,files,set)=>{const request=records.get(key);request.onsuccess=()=>set(request.result||null);});
  const all = (index,key) => transact('readonly',(records,files,set)=>{const request=records.index(index).getAll(key);request.onsuccess=()=>set(request.result||[]);});
  const scopeKey = scope => JSON.stringify([scope.userId,scope.operatorId]);
  const memberKey = userId => JSON.stringify(['membership',userId]);

  async function permission(scope,{afterMembership=false}={}) {
    const resolved=operatorOfflineScope(scope);
    const epoch=marker(resolved.userId).epoch;
    // A verified server membership is saved without blocking the live view.
    // Its first snapshots must wait for that same bounded write to finish.
    if(afterMembership)await membershipWrites.get(resolved.userId);
    if (!sameEpoch(resolved.userId,epoch)) return null;
    const record=await get(memberKey(resolved.userId));
    if (!validRecord(record,resolved.userId,epoch) || !record.value.operators.some(operator=>operator.id===resolved.operatorId)) return null;
    return {scope:resolved,epoch};
  }

  async function writeRecord(record, blob) {
    if (!sameEpoch(record.userId,record.epoch)) return false;
    await transact('readwrite',(records,files,set)=>{
      if (!sameEpoch(record.userId,record.epoch)) return;
      records.put(record);
      if (blob) files.put({key:record.key,blob});
      const request=records.index('userId').getAll(record.userId);
      request.onsuccess=()=>{
        // A history route refresh may write many optional records.
        // Keep the four tab summaries ahead of route/document detail, while
        // applying the same count, byte and age limits to the whole cache.
        const core=item=>item.type==='snapshot'&&CORE_SNAPSHOTS.has(item.kind)?1:0;
        const entries=request.result.sort((a,b)=>core(b)-core(a) || b.savedAt-a.savedAt || (a.key===record.key?-1:b.key===record.key?1:0));
        let snapshots=0,metadataBytes=0,originals=0,fileBytes=0;
        for (const item of entries) {
          if (item.type==='membership') continue;
          const expired=!validRecord(item,record.userId,record.epoch);
          if(expired){records.delete(item.key);files.delete(item.key);continue;}
          if(item.type==='selection'){
            continue;
          }
          const exceeds=item.type==='original'
            ? ++originals>MAX_FILES || (fileBytes+=item.byteSize)>MAX_FILE_TOTAL
            : ++snapshots>MAX_SNAPSHOTS || (metadataBytes+=item.byteSize)>MAX_METADATA_BYTES;
          if (exceeds) {records.delete(item.key);files.delete(item.key);}
        }
        set(true);
      };
    });
    return sameEpoch(record.userId,record.epoch);
  }

  const store = {
    revokeUser(userId) {
      if (!validId(userId)) return;
      selectionWrites.delete(userId);
      const value={epoch:newEpoch(),blocked:true};
      // Update memory before durable storage. Even a stalled IndexedDB purge
      // cannot expose old records; a new login keeps this new epoch.
      setMarker(userId,value);
    },
    async forgetUser(userId) {
      store.revokeUser(userId);
      await transact('readwrite',(records,files)=>{
        const request=records.index('userId').getAllKeys(userId);
        request.onsuccess=()=>{for(const key of request.result){records.delete(key);files.delete(key);}};
      });
    },
    saveMembership(userId,operators,{email=''}={}) {
      const operation=(async()=>{
        const own=membersFor(userId,operators);
        if (!own.length) {await store.forgetUser(userId);return null;}
        const start=marker(userId),savedAt=now(),json=safeJson({operators:own,email:String(email).trim().toLowerCase()});
        await transact('readwrite',(records,files)=>{
          if (!sameEpoch(userId,start.epoch,true)) return;
          records.put({key:memberKey(userId),type:'membership',userId,operatorId:'',scope:'',epoch:start.epoch,savedAt,value:json.value,byteSize:json.bytes});
          const request=records.index('userId').getAll(userId);
          request.onsuccess=()=>{
            const ids=new Set(own.map(operator=>operator.id));
            for(const record of request.result) if(record.type!=='membership'&&(!ids.has(record.operatorId)||record.epoch!==start.epoch)) {
              records.delete(record.key);files.delete(record.key);
            }
          };
        });
        if (!sameEpoch(userId,start.epoch,true)) return null;
        setMarker(userId,{epoch:start.epoch,blocked:false});
        return {userId,email:json.value.email,operators:json.value.operators,verifiedAt:savedAt};
      })();
      membershipWrites.set(userId,operation);
      return operation.finally(()=>{if(membershipWrites.get(userId)===operation)membershipWrites.delete(userId);});
    },
    async readMembership(userId) {
      if (!validId(userId)) return null;
      const current=marker(userId);
      if (current.blocked) return null;
      const record=await get(memberKey(userId));
      return validRecord(record,userId,current.epoch)
        ? {userId,...record.value,verifiedAt:record.savedAt} : null;
    },
    // A queued action belongs to the exact local account grant that captured
    // it. Re-verifying membership after sign-out creates a different epoch;
    // it must never silently revive an older account's pending actions.
    async readWorkflowGrant(input) {
      const grant=await permission(input,{afterMembership:true});
      return grant ? Object.freeze({...grant.scope,epoch:grant.epoch}) : null;
    },
    async validateWorkflowGrant(input,epoch) {
      if(!validId(input?.userId)||typeof epoch!=='string' || !sameEpoch(input.userId,epoch))return false;
      const grant=await permission(input);
      return !!grant && grant.epoch===epoch && sameEpoch(grant.scope.userId,epoch);
    },
    async saveSnapshot(input,kind,value,{epoch:expectedEpoch}={}) {
      if (typeof kind!=='string' || !/^(loads|pay|wallet|truck|route:[A-Za-z0-9_-]{1,160}|docs:[A-Za-z0-9_-]{1,160}|query:[a-f0-9]{64})$/.test(kind)) throw Error('Unknown saved information section.');
      const grant=await permission(input,{afterMembership:true});if(!grant)return false;
      if(expectedEpoch!==undefined&&grant.epoch!==expectedEpoch)return false;
      const {scope,epoch}=grant,json=safeJson(value);
      return writeRecord({key:JSON.stringify(['snapshot',scope.userId,scope.operatorId,kind]),type:'snapshot',...scope,scope:scopeKey(scope),epoch,kind,savedAt:now(),value:json.value,byteSize:json.bytes});
    },
    async readSnapshot(input,kind) {
      const grant=await permission(input);if(!grant)return null;
      const {scope,epoch}=grant,record=await get(JSON.stringify(['snapshot',scope.userId,scope.operatorId,kind]));
      return validRecord(record,scope.userId,epoch)?{value:record.value,savedAt:record.savedAt}:null;
    },
    async readSnapshots(input) {
      const grant=await permission(input);if(!grant)return [];
      const {scope,epoch}=grant,entries=await all('scope',scopeKey(scope));
      return entries.filter(record=>record.type==='snapshot'&&validRecord(record,scope.userId,epoch))
        .map(record=>({kind:record.kind,value:record.value,savedAt:record.savedAt}));
    },
    async saveOriginal(input,doc,blob,{namespace='load',expectedEpoch}={}) {
      if (!['load','wallet'].includes(namespace) || !validId(doc?.id) || doc.is_ready!==true || !/^[0-9a-f]{64}$/i.test(doc.sha256||'') ||
        !(blob instanceof Blob) || !Number.isSafeInteger(doc.byte_size) || blob.size!==doc.byte_size || blob.size<1 || blob.size>MAX_FILE_BYTES) throw Error('This original cannot be saved for offline use.');
      const grant=await permission(input,{afterMembership:true});if(!grant)return false;
      if(expectedEpoch!==undefined&&grant.epoch!==expectedEpoch)return false;
      const {scope,epoch}=grant;
      if(doc.operator_id && doc.operator_id!==scope.operatorId) throw Error('This original belongs to another workspace.');
      const sum=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
      const hash=Array.from(new Uint8Array(sum),byte=>byte.toString(16).padStart(2,'0')).join('');
      if(hash!==doc.sha256.toLowerCase())throw Error('The saved file differs from the original.');
      const document=originalMetadata(doc);
      return writeRecord({key:JSON.stringify(['original',scope.userId,scope.operatorId,namespace,doc.id]),type:'original',...scope,scope:scopeKey(scope),epoch,namespace,savedAt:now(),document,byteSize:blob.size},blob);
    },
    async readOriginal(input,id,{namespace='load'}={}) {
      const grant=await permission(input);if(!grant)return null;
      const {scope,epoch}=grant,key=JSON.stringify(['original',scope.userId,scope.operatorId,namespace,id]);
      const record=await get(key);
      if(!validRecord(record,scope.userId,epoch))return null;
      const blob=await transact('readonly',(records,files,set)=>{const request=files.get(key);request.onsuccess=()=>set(request.result?.blob||null);});
      if(!(blob instanceof Blob)||blob.size!==record.byteSize||!sameEpoch(scope.userId,epoch))return null;
      const sum=await crypto.subtle.digest('SHA-256',await blob.arrayBuffer());
      const hash=Array.from(new Uint8Array(sum),byte=>byte.toString(16).padStart(2,'0')).join('');
      if(hash!==record.document.sha256.toLowerCase()||!sameEpoch(scope.userId,epoch))return null;
      return {document:record.document,blob,savedAt:record.savedAt,namespace:record.namespace};
    },
    async listOriginals(input) {
      const grant=await permission(input);if(!grant)return [];
      const {scope,epoch}=grant,entries=await all('scope',scopeKey(scope));
      return entries.filter(record=>record.type==='original'&&validRecord(record,scope.userId,epoch))
        .sort((a,b)=>b.savedAt-a.savedAt).map(record=>({document:record.document,savedAt:record.savedAt,namespace:record.namespace}));
    },
    async saveWorkspaceSelection(input) {
      const scope=operatorOfflineScope(input),request={};
      selectionWrites.set(scope.userId,request);
      try {
        const grant=await permission(scope,{afterMembership:true});
        if(!grant||selectionWrites.get(scope.userId)!==request)return false;
        const key=JSON.stringify(['selection',scope.userId]),existing=await get(key);
        if(selectionWrites.get(scope.userId)!==request)return false;
        if(validRecord(existing,scope.userId,grant.epoch)&&existing.operatorId===scope.operatorId)return true;
        return await writeRecord({key,type:'selection',...scope,
          scope:scopeKey(scope),epoch:grant.epoch,savedAt:now(),byteSize:0});
      }finally{if(selectionWrites.get(scope.userId)===request)selectionWrites.delete(scope.userId);}
    },
    async readWorkspacePreferences(userId) {
      const empty={selectedOperatorId:'',workspaces:[]};
      const membership=await store.readMembership(userId);
      if(!membership)return empty;
      const epoch=marker(userId).epoch,allowed=new Set(membership.operators.map(operator=>operator.id));
      const entries=(await all('userId',userId)).filter(record=>validRecord(record,userId,epoch)&&allowed.has(record.operatorId));
      const saved=new Map();
      for(const record of entries){
        if(!['snapshot','original'].includes(record.type))continue;
        const workspace=saved.get(record.operatorId)||{operatorId:record.operatorId,snapshotCount:0,fileCount:0,savedAt:0};
        workspace[record.type==='snapshot'?'snapshotCount':'fileCount']++;
        workspace.savedAt=Math.max(workspace.savedAt,record.savedAt);saved.set(record.operatorId,workspace);
      }
      return {selectedOperatorId:entries.find(record=>record.type==='selection')?.operatorId||'',workspaces:[...saved.values()]};
    },
  };
  return store;
}

export const operatorOfflineStore = createOperatorOfflineStore();
