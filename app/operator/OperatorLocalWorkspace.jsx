'use client';

import React,{useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {PortalSession,usePortalClient} from './PortalSession.jsx';
import Step3Workspace,{api} from './Step3Workspace.jsx';
import {createOperatorLocalClient} from './operatorLocalClient.js';
import {bindOperatorWorkflowQueue,createOperatorWorkflowQueue,unbindOperatorWorkflowQueue} from './operatorWorkflowQueue.js';
import {installOperatorWorkflowRetention} from './operatorWorkflowRetention.js';
import {installOperatorDocumentExecutors,projectOperatorWorkflowDocuments} from './operatorWorkflowDocuments.js';
import {bindOperatorOfflineScope,unbindOperatorOfflineScope,operatorOfflineStore} from './operatorOfflineData.js';
import {checkStepLoads,savedStepIssue,scopedSteps} from './operatorWorkflowIssues.js';
import styles from './operatorWorkflowIssues.module.css';

export function WorkflowSaveStatus({queue,driver,onOpenLoad}){
  const client=usePortalClient();
  const status=useSyncExternalStore(queue.subscribe,queue.snapshot,queue.snapshot);
  const entries=scopedSteps(status.entries,queue.scope);
  const pending=entries.filter(row=>row.state!=='confirmed');
  const issues=pending.filter(row=>['review','blocked'].includes(row.state));
  const loadIds=JSON.stringify([...new Set(issues.map(row=>row.loadId))]);
  const [expanded,setExpanded]=useState(false),[lookup,setLookup]=useState(null);
  const [checking,setChecking]=useState(false),[checked,setChecked]=useState('');
  const [revision,setRevision]=useState(0);
  const checkLock=useRef(false);
  const detailsId=React.useId();

  useEffect(()=>{
    let active=true;
    const ids=JSON.parse(loadIds);
    if(!ids.length){
      setLookup(null);
      if(!status.error){setExpanded(false);setChecked('');}
      return;
    }
    // Expanding only reads load status. It never replays the saved action.
    async function read(){
      const [saved,...routes]=await Promise.all(['loads',...ids.map(id=>'route:'+id)].map(key=>
        operatorOfflineStore.readSnapshot(queue.scope,key).catch(()=>null)));
      if(!active)return;
      const cached=saved?.value?.loads||[];
      const cachedRoutes=new Map(ids.map((id,i)=>[id,Array.isArray(routes[i]?.value)?routes[i].value:[]]));
      setLookup(previous=>!expanded&&previous?.loadIds===loadIds&&previous.state==='current'?
        previous:{loadIds,cachedRoutes,loads:cached,state:expanded?'checking':'cached'});
      if(!expanded)return;
      try{
        if(navigator.onLine===false)throw Error('Offline');
        const loads=await checkStepLoads(client.networkClient||client,queue.scope,ids);
        if(active)setLookup({loadIds,cachedRoutes,loads,state:'current'});
      }catch{
        if(active)setLookup({loadIds,cachedRoutes,loads:cached,state:'offline'});
      }
    }
    void read();
    return()=>{active=false;};
  },[loadIds,expanded,revision,queue,client,status.error]);

  async function check(){
    if(checkLock.current)return;
    checkLock.current=true;setChecking(true);setChecked('');
    try{
      const next=await queue.checkUpdates({verifyOnly:true});
      const count=scopedSteps(next.entries,queue.scope).filter(row=>['review','blocked'].includes(row.state)).length;
      setChecked(next.error||(navigator.onLine===false?'Reconnect to check for updates.':
        count===1?'One saved step still needs attention.':count?count+' saved steps still need attention.':'No steps need attention.'));
      setRevision(value=>value+1);
    }catch{setChecked('Could not check updates. Try again when connected.');}
    finally{checkLock.current=false;setChecking(false);}
  }

  if(!pending.length&&!status.error)return null;
  if(!issues.length&&!status.error)return <div role="status" aria-label="Saved steps" data-workflow-pending={pending.length}
    style={{fontSize:14,lineHeight:1.45,margin:'4px 0 12px',color:'#a9c4b9'}}>
    {status.busy?'Saved · updating…':'Saved on this phone · updates send automatically'}
  </div>;
  const source=lookup?.loadIds===loadIds?lookup:null;
  const details=issues.map(row=>savedStepIssue(row,queue.scope,entries,source?.loads||[],source?.cachedRoutes));
  return <aside aria-label="Saved steps" className={styles.panel} data-workflow-pending={pending.length||undefined}>
    <button type="button" className={styles.summary} aria-expanded={expanded} aria-controls={detailsId}
      onClick={()=>{setChecked('');setExpanded(!expanded);}}>
      <span><strong>Saved steps need attention{issues.length?' · '+issues.length:''}</strong>
        <span>{driver||'Your driver account'} · This phone</span>
        {details.length>0&&<span>{details[0].label} · {details[0].task}</span>}</span>
      <span>{expanded?'Hide':'Details'} <span aria-hidden="true">{expanded?'⌃':'⌄'}</span></span>
    </button>
    <div id={detailsId} hidden={!expanded}>
      <p>These are driver updates from this phone. They do not change settlement payments.</p>
      {status.error&&<p role="alert">{status.error} Reconnect and check updates from this account.</p>}
      {source?.state==='offline'&&<p role="status">Current load status unavailable. Showing information saved on this phone.</p>}
      {details.map((info,index)=>{
        const row=issues[index];
        return <section key={row.requestId} className={styles.step} aria-label={info.label+' · '+info.task}>
          <strong>{info.label}{source?.state==='current'&&info.status?' · '+info.status:''}</strong>
          <div>{info.task}</div>
          {info.time&&<time dateTime={row.occurredAt}>Saved here · {info.time}</time>}
          <p>{info.reason}</p>
          {info.progress&&<p>{info.progress}</p>}
          <p>{info.next}</p>
          {info.waiting>0&&<p>{info.waiting===1?'Another saved step is waiting for this one.':info.waiting+' saved steps are waiting for this one.'}</p>}
          {source?.state==='current'&&!info.canOpen&&<p>This load is unavailable in your workspace. Verify the load number with dispatch.</p>}
          {info.canOpen&&onOpenLoad&&<button type="button" onClick={()=>{setExpanded(false);onOpenLoad(row);}}>Open {info.label}</button>}
        </section>;
      })}
      <div className={styles.actions}>
        <button type="button" onClick={check} disabled={checking||source?.state==='checking'}>
          {checking||source?.state==='checking'?'Checking…':'Check updates'}
        </button>
        <span role="status">{checked}</span>
      </div>
    </div>
  </aside>;
}

export default function OperatorLocalWorkspace(props){
  const network=usePortalClient();
  const current=useRef(props.session),denied=useRef(props.onAccessDenied);
  current.current=props.session;denied.current=props.onAccessDenied;
  const scope=useMemo(()=>({userId:props.session.user.id,operatorId:props.operator.id}),[props.session.user.id,props.operator.id]);
  const runtime=useMemo(()=>{
    const client=createOperatorLocalClient({client:network,scope,session:()=>current.current,onDenied:error=>denied.current?.(error)});
    const driver=props.operator.workspace_kind==='carrier'?props.operator.carrier_user_id===scope.userId:props.operator.driver_user_id===scope.userId;
    const queue=driver?createOperatorWorkflowQueue({scope,client:network}):null;
    if(queue){
      bindOperatorWorkflowQueue(client,queue);
      client.operatorLocalFirst.setRouteProjector((loadId,route)=>projectOperatorWorkflowDocuments(client,loadId,queue.overlayRoute(loadId,route)));
    }
    return {client,queue};
  },[network,scope,props.operator.workspace_kind,props.operator.carrier_user_id,props.operator.driver_user_id]);
  useEffect(()=>{
    const {client,queue}=runtime;
    client.operatorLocalFirst.start();
    if(queue)bindOperatorWorkflowQueue(client,queue);
    const binding=bindOperatorOfflineScope(client,scope);
    const removeExecutors=queue?installOperatorDocumentExecutors(queue,{client:network,requestApi:api}):null;
    const removeRetention=queue?installOperatorWorkflowRetention(queue):null;
    let previous='',confirmed='',needsRefresh=false,refreshTimer;
    const unsubscribe=queue?.subscribe(()=>{
      const state=queue.snapshot();
      const fingerprint=JSON.stringify(state.entries.map(row=>[row.requestId,row.state,row.result,row.lastError]));
      const acknowledgements=JSON.stringify(state.entries.filter(row=>row.state==='confirmed').map(row=>[row.requestId,row.result]));
      if(confirmed!==acknowledgements){confirmed=acknowledgements;needsRefresh=true;}
      if(previous!==fingerprint){previous=fingerprint;client.operatorLocalFirst.notify();}
      if(needsRefresh&&!state.busy){needsRefresh=false;clearTimeout(refreshTimer);refreshTimer=setTimeout(()=>client.operatorLocalFirst.invalidate(),350);}
    });
    queue?.start();
    void queue?.recoverVerified?.().catch(()=>{});
    const refresh=()=>{if(!document.hidden){client.operatorLocalFirst.invalidate();void queue?.recoverVerified?.().catch(()=>{});}};
    window.addEventListener('online',refresh);window.addEventListener('pageshow',refresh);
    document.addEventListener('visibilitychange',refresh);
    void navigator.storage?.persist?.().catch(()=>{});
    return()=>{
      window.removeEventListener('online',refresh);window.removeEventListener('pageshow',refresh);
      document.removeEventListener('visibilitychange',refresh);
      clearTimeout(refreshTimer);unsubscribe?.();removeRetention?.();queue?.stop();removeExecutors?.();
      unbindOperatorWorkflowQueue(client,queue);unbindOperatorOfflineScope(client,binding);
      client.operatorLocalFirst.stop();
    };
  },[runtime,scope,network]);
  return <PortalSession.Provider value={runtime.client}>
    <Step3Workspace {...props} saveStatus={runtime.queue?openLoad=><WorkflowSaveStatus
      key={'saved-steps:'+scope.userId+':'+scope.operatorId} queue={runtime.queue} driver={props.operator.driver_name||props.operator.company_name} onOpenLoad={openLoad}/>:null}/>
  </PortalSession.Provider>;
}
