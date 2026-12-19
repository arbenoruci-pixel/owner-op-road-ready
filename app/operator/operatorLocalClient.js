import {operatorOfflineStore,operatorOfflineScope} from './operatorOfflineData.js';
import {isAccessDenied,isReadConnectionFailure,readDeadline} from './operatorRead.js';

// Only the personal MyLoad tree receives this adapter. Auth, dispatch mutations,
// accounting, DOT and logbook clients retain their existing network contracts.
const TABLES=new Set(['rr_lease_loads','rr_lease_documents','rr_lease_wallet_documents',
  'rr_lease_wallet_requirements','rr_lease_settlement_totals','rr_lease_settlements','rr_lease_freight_payments',
  'rr_lease_adjustments','rr_lease_cost_reviews','rr_lease_owner_expenses','v_driver_ledger_entries']);
const READS=new Set(['rr_load_empty_from_zips','rr_lease_driver_route','rr_lease_step3_pod_status','rr_driver_open_terminal_loads',
  'rr_lease_pod_correction_loads','rr_pickup_attachments','rr_pickup_mail_status','rr_pickup_bol_list',
  'rr_driver_stop_mail_receipts','rr_driver_bol_mail_status','rr_driver_detention_stops','rr_driver_notices',
  'rr_lease_own_pay_weeks','rr_lease_maintenance_receipt_history','rr_lease_driver_weekly_cost_rates',
  'rr_driver_quarter_activity','rr_driver_quarter_legacy_loads','rr_lease_owner_legacy_loads','rr_pod_delivery_outcomes']);
const MUTATIONS=new Set(['insert','upsert','update','delete']);
const OFFLINE={message:'This action will be available when the connection returns.',code:'OPERATOR_OFFLINE'};
const missing={message:'This information has not been saved on this phone yet.',code:'OPERATOR_NOT_SAVED'};
const failed=error=>({data:null,error,status:error?.status||0,statusText:'',count:null});
const clone=value=>value==null?value:JSON.parse(JSON.stringify(value));
function stable(value){
  if(Array.isArray(value))return value.map(stable);
  if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])]));
  return value;
}
export function operatorReadSignature(type,name,args,calls){
  return JSON.stringify(stable([type,name,args,calls.filter(([method])=>method!=='abortSignal')]));
}
async function signatureKey(signature){
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(signature));
  return 'query:'+Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
}
const filterValue=(calls,column)=>calls.find(([method,args])=>method==='eq'&&args[0]===column)?.[1][1];

// A release-207 coarse snapshot can seed the same UI before the first query
// cache has been written. It remains scoped to the verified workspace.
function selectSavedRows(source,calls){
  if(!Array.isArray(source))return null;
  let rows=source.slice();
  for(const [method,args] of calls){
    const [column,value]=args;
    if(method==='eq')rows=rows.filter(row=>row[column]===value);
    else if(method==='neq')rows=rows.filter(row=>row[column]!==value);
    else if(method==='in')rows=rows.filter(row=>value.includes(row[column]));
    else if(method==='is')rows=rows.filter(row=>row[column]===value);
    else if(method==='not'&&args[1]==='in'){
      const values=String(args[2]).replace(/^\(|\)$/g,'').split(',');rows=rows.filter(row=>!values.includes(row[column]));
    }else if(!['select','order','range','limit','single','maybeSingle','abortSignal'].includes(method))return null;
  }
  for(const [,args] of calls.filter(([method])=>method==='order').reverse()){
    const [column,options]=args,direction=options?.ascending===false?-1:1;
    rows.sort((a,b)=>a[column]===b[column]?0:(a[column]>b[column]?1:-1)*direction);
  }
  for(const [method,args] of calls){
    if(method==='range')rows=rows.slice(args[0],args[1]+1);
    if(method==='limit')rows=rows.slice(0,args[0]);
  }
  const single=calls.some(([method])=>method==='single'||method==='maybeSingle');
  if(single&&rows.length>1)return null;
  return {data:single?rows[0]||null:rows,error:null,count:rows.length,status:200,statusText:'OK'};
}

export function createOperatorLocalClient({client,scope:input,session=()=>null,store=operatorOfflineStore,
  online=()=>typeof navigator==='undefined'||navigator.onLine!==false,now=Date.now,onDenied=()=>{}}){
  const scope=operatorOfflineScope(input);
  const memory=new Map(),running=new Map(),attempted=new Map(),listeners=new Set(),knownLoads=new Set(),knownSettlements=new Set(),knownDocuments=new Set();
  let closed=false,notification,projectRoute=(id,route)=>route;
  const currentSession=()=>typeof session==='function'?session():session;
  const emit=()=>{if(closed||notification)return;notification=setTimeout(()=>{notification=null;for(const notify of listeners)notify();},30);};
  const permission=()=>store.readWorkflowGrant(scope);
  function deny(error){
    memory.clear();
    try{store.revokeUser(scope.userId);}catch{}
    try{onDenied(error);}catch{}
    emit();
  }
  const current=()=>!closed&&currentSession()?.user?.id===scope.userId;
  const valid=async grant=>{
    if(!grant||!current())return false;
    const allowed=await store.validateWorkflowGrant(scope,grant.epoch);
    return Boolean(allowed)&&current();
  };
  function rememberLoads(name,result){
    if(!Array.isArray(result?.data))return;
    if(name==='rr_lease_loads')for(const load of result.data){
      if(load.operator_id===scope.operatorId)knownLoads.add(load.id);
    }
    if(name==='rr_lease_settlement_totals')for(const row of result.data){
      if(row.operator_id===scope.operatorId&&row.settlement_id)knownSettlements.add(row.settlement_id);
    }
    if(name==='rr_lease_settlements')for(const row of result.data){
      if(row.id&&(row.operator_id===scope.operatorId||row.operator_id==null))knownSettlements.add(row.id);
    }
    if(name==='rr_lease_documents')for(const row of result.data){
      if(row.id&&knownLoads.has(row.load_id))knownDocuments.add(row.id);
    }
  }
  async function ownsLoad(id){
    if(knownLoads.has(id))return true;
    const snapshot=await store.readSnapshot(scope,'loads');
    for(const load of snapshot?.value?.loads||[])if(load.operator_id===scope.operatorId)knownLoads.add(load.id);
    return knownLoads.has(id);
  }
  async function ownsSettlement(id){
    if(knownSettlements.has(id))return true;
    const saved=await store.readSnapshots(scope);
    for(const snapshot of saved){
      const rows=snapshot.kind==='pay'?snapshot.value?.weeks:snapshot.value?.data;
      if(!Array.isArray(rows))continue;
      for(const row of rows)if(row.operator_id===scope.operatorId&&row.settlement_id)knownSettlements.add(row.settlement_id);
    }
    return knownSettlements.has(id);
  }
  async function ownsDocument(id){
    if(knownDocuments.has(id))return true;
    const snapshots=await store.readSnapshots(scope);
    for(const row of snapshots){
      const docs=row.kind.startsWith('docs:')?row.value:row.value?.data;
      if(!Array.isArray(docs))continue;
      for(const doc of docs)if(doc.id&&doc.load_id&&await ownsLoad(doc.load_id))knownDocuments.add(doc.id);
    }
    return knownDocuments.has(id);
  }
  async function cacheable(type,name,args,calls){
    if(calls.some(([method])=>MUTATIONS.has(method)))return false;
    if(type==='rpc'){
      if(!READS.has(name))return false;
      if(name==='rr_pod_delivery_outcomes'&&(Object.hasOwn(args||{},'p_action')||Object.hasOwn(args||{},'p_attempt')))return false;
      const operator=args?.p_operator_id||args?.p_operator;
      if(operator&&operator!==scope.operatorId)return false;
      if(args?.p_load_id&&!await ownsLoad(args.p_load_id))return false;
      return Boolean(operator||args?.p_load_id);
    }
    if(!TABLES.has(name)||!calls.some(([method])=>method==='select'))return false;
    const operator=filterValue(calls,'operator_id');
    if(operator)return operator===scope.operatorId;
    if(name==='rr_lease_cost_reviews'){
      const id=filterValue(calls,'settlement_id');if(id)return ownsSettlement(id);
    }
    if(name==='rr_lease_documents'){
      const loadId=filterValue(calls,'load_id');
      if(loadId)return ownsLoad(loadId);
      const id=filterValue(calls,'id');if(id)return ownsDocument(id);
    }
    return false;
  }
  async function legacy(type,name,args,calls){
    if(type==='rpc'){
      const kind=name==='rr_lease_driver_route'?'route:'+args.p_load_id:
        ['rr_lease_step3_pod_status','rr_driver_open_terminal_loads'].includes(name)?'loads':
        name==='rr_lease_maintenance_receipt_history'?'truck':null;
      if(!kind)return null;
      const saved=await store.readSnapshot(scope,kind);if(!saved)return null;
      const data=name==='rr_lease_step3_pod_status'?saved.value.pods:
        name==='rr_driver_open_terminal_loads'?saved.value.openTerminalIds:saved.value;
      return data==null?null:{data,error:null,status:200,count:null,statusText:'OK',
        ...(name==='rr_lease_driver_route'&&{routeReadAt:saved.savedAt})};
    }
    const kind=name==='rr_lease_loads'?'loads':name==='rr_lease_documents'?'docs:'+filterValue(calls,'load_id'):
      ['rr_lease_wallet_documents','rr_lease_wallet_requirements'].includes(name)?'wallet':null;
    if(!kind)return null;
    const saved=await store.readSnapshot(scope,kind);if(!saved)return null;
    const source=name==='rr_lease_loads'?saved.value.loads:name==='rr_lease_wallet_documents'?saved.value.docs:
      name==='rr_lease_wallet_requirements'?saved.value.requirements:saved.value;
    return selectSavedRows(source,calls);
  }
  function execute(type,name,args,calls){
    let query=type==='rpc'?client.rpc(name,args):client.from(name);
    for(const [method,values] of calls)query=query[method](...values);
    return Promise.resolve(query);
  }
  async function refresh(key,type,name,args,calls,grant){
    if(running.has(key))return running.get(key);
    const task=(async()=>{
      const startedAt=now();
      attempted.set(key,startedAt);
      let response;
      try{response=await readDeadline(execute(type,name,args,calls),8000);}
      catch(error){response=failed(error);}
      if(closed||!await valid(grant))return failed({message:'Workspace access changed.',code:'42501'});
      if(response.error){
        const error={...response.error,status:response.status||response.error.status};
        if(isAccessDenied(error))deny(error);
        return response;
      }
      const safe={data:clone(response.data),error:null,status:response.status||200,statusText:response.statusText||'OK',count:response.count??null};
      // A read started before an upload may finish after its receipt. Keep
      // the start time with the signed-in snapshot, including across restart.
      if(name==='rr_lease_driver_route')safe.routeReadAt=startedAt;
      const changed=JSON.stringify(memory.get(key))!==JSON.stringify(safe);
      memory.set(key,safe);rememberLoads(name,safe);
      await store.saveSnapshot(scope,key,safe,{epoch:grant.epoch}).catch(()=>false);
      if(closed||!await valid(grant)){memory.delete(key);return failed({message:'Workspace access changed.',code:'42501'});}
      if(changed)emit();
      return safe;
    })().finally(()=>running.delete(key));
    running.set(key,task);return task;
  }
  // A POD acknowledgement can precede the next route snapshot by several
  // queued uploads. Refresh only this load, without expiring unrelated reads.
  const podTimers=new Map();
  let waitingPods=new Map();
  function clearPodRefreshes(){
    for(const timer of podTimers.values())clearTimeout(timer);
    podTimers.clear();
  }
  function schedulePodRoute(loadId,epoch){
    clearTimeout(podTimers.get(loadId));
    const timer=setTimeout(async()=>{
      try{
        if(!current()||!online())return;
        const grant=await permission();
        if(!grant||grant.epoch!==epoch||!await ownsLoad(loadId))return;
        const name='rr_lease_driver_route',args={p_load_id:loadId};
        const key=await signatureKey(operatorReadSignature('rpc',name,args,[]));
        // A read started before the upload can return an older file list.
        // Follow it with one new read instead of joining that stale request.
        if(running.has(key))await running.get(key);
        if(!await valid(grant)||!online()||podTimers.get(loadId)!==timer)return;
        await refresh(key,'rpc',name,args,[],grant);
      }catch{/* The normal idle refresh and reconnect path remain available. */}
      finally{if(podTimers.get(loadId)===timer)podTimers.delete(loadId);}
    },120);
    podTimers.set(loadId,timer);
  }
  function observePodReceipts({entries,ready,busy}){
    if(!busy||!ready)clearPodRefreshes();
    const waiting=new Map();
    if(ready&&!closed)for(const row of entries){
      if(row.kind!=='document'||row.payload?.purpose!=='delivery'||row.payload.mode||
        row.userId!==scope.userId||row.operatorId!==scope.operatorId||!row.epoch||!row.loadId)continue;
      // Only an observed transition counts. Initial hydration can contain
      // hundreds of previously acknowledged originals.
      if(row.state!=='confirmed'){waiting.set(row.requestId,row.epoch);continue;}
      const doc=row.result;
      if(busy&&waitingPods.get(row.requestId)===row.epoch&&doc?.id&&doc.load_id===row.loadId&&
        doc.kind==='pod'&&doc.is_ready===true&&doc.operator_visible===true)schedulePodRoute(row.loadId,row.epoch);
    }
    waitingPods=waiting;
  }
  async function project(name,args,response){
    if(name==='rr_lease_driver_route'&&Array.isArray(response?.data)){
      const {routeReadAt,...result}=response;
      return {...result,data:await projectRoute(args.p_load_id,clone(response.data),routeReadAt)};
    }
    return clone(response);
  }
  async function run(type,name,args,calls){
    if(!current())return failed({message:'Workspace account changed.',code:'42501'});
    const allowed=await cacheable(type,name,args,calls);
    if(!allowed){if(!online())return failed(OFFLINE);return execute(type,name,args,calls);}
    const grant=await permission();
    if(!grant){if(!online())return failed({message:'Verify workspace access first.',code:'42501'});return execute(type,name,args,calls);}
    const key=await signatureKey(operatorReadSignature(type,name,args,calls));
    let saved=memory.get(key);
    if(!saved){
      const snapshot=await store.readSnapshot(scope,key);
      saved=snapshot?.value||await legacy(type,name,args,calls);
      if(saved){
        if(name==='rr_lease_driver_route'&&snapshot?.value&&saved.routeReadAt==null)
          saved={...saved,routeReadAt:snapshot.savedAt};
        memory.set(key,saved);rememberLoads(name,saved);
      }
    }
    if(!await valid(grant))return failed({message:'Workspace access changed.',code:'42501'});
    if(saved){
      if(online()&&now()-(attempted.get(key)||0)>15000)void refresh(key,type,name,args,calls,grant);
      return project(name,args,saved);
    }
    if(!online())return failed(missing);
    return project(name,args,await refresh(key,type,name,args,calls,grant));
  }
  function query(type,name,args={},calls=[]){
    let promise;
    const result=()=>promise||(promise=run(type,name,args,calls));
    return new Proxy({}, {get(_target,key){
      if(key==='then')return (resolve,reject)=>result().then(resolve,reject);
      if(key==='catch')return reject=>result().catch(reject);
      if(key==='finally')return finish=>result().finally(finish);
      if(typeof key!=='string')return undefined;
      return (...values)=>query(type,name,args,[...calls,[key,values]]);
    }});
  }
  const local={scope,ownsLoad,observePodReceipts,subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},notify:emit,
    setRouteProjector(projector){projectRoute=projector;},
    waitForRefresh(){return Promise.allSettled([...running.values()]);},
    async identity(){
      if(closed||currentSession()?.user?.id!==scope.userId)return null;
      const grant=await permission();
      if(!grant||!await valid(grant))return null;
      return !closed&&currentSession()?.user?.id===scope.userId?{...scope}:null;
    },
    invalidate(){attempted.clear();emit();},
    start(){closed=false;},stop(){closed=true;clearPodRefreshes();waitingPods.clear();clearTimeout(notification);notification=null;listeners.clear();},
    async session(){
      const remembered=currentSession();
      if(closed||remembered?.user?.id!==scope.userId)return {data:{session:null},error:{message:'Workspace account changed.',code:'42501'}};
      const saved=async()=>{
        if(closed||!await permission()||currentSession()?.user?.id!==scope.userId)return {data:{session:null},error:{message:'Workspace access changed.',code:'42501'}};
        return {data:{session:{...remembered,offlineOnly:true}},error:null};
      };
      if(!online())return saved();
      const starting=await permission().catch(()=>null);
      try{
        const result=await readDeadline(client.auth.getSession(),6000);
        if(closed||currentSession()?.user?.id!==scope.userId||starting&&!await valid(starting))return {data:{session:null},error:{message:'Workspace account changed.',code:'42501'}};
        if(result.error&&isReadConnectionFailure(result.error))return saved();
        if(result.error&&isAccessDenied(result.error))deny(result.error);
        if(!result.error&&(!result.data?.session||result.data.session.user?.id!==scope.userId)){
          const error={message:'Workspace account changed. Sign in again.',code:'42501'};deny(error);return {data:{session:null},error};
        }
        return result;
      }catch(error){
        if(isAccessDenied(error)){deny(error);return {data:{session:null},error};}
        if(!isReadConnectionFailure(error))return {data:{session:null},error};
        return saved();
      }
    },
  };
  const auth=new Proxy(client.auth,{get(target,key){if(key==='getSession')return local.session;const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});
  return new Proxy(client,{get(target,key){
    if(key==='operatorLocalFirst')return local;
    if(key==='networkClient')return client;
    if(key==='auth')return auth;
    if(key==='from')return name=>query('from',name);
    if(key==='rpc')return (name,args={})=>query('rpc',name,args);
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
}
