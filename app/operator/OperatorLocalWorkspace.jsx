'use client';
import {FinishWarning} from './StopSyncAlerts.jsx';

import React,{useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {PortalSession,usePortalClient} from './PortalSession.jsx';
import Step3Workspace,{api} from './Step3Workspace.jsx';
import {createOperatorLocalClient} from './operatorLocalClient.js';
import {bindOperatorWorkflowQueue,createOperatorWorkflowQueue,unbindOperatorWorkflowQueue} from './operatorWorkflowQueue.js';
import {installOperatorWorkflowRetention} from './operatorWorkflowRetention.js';
import {installOperatorDocumentExecutors,projectOperatorWorkflowDocuments} from './operatorWorkflowDocuments.js';
import {bindOperatorOfflineScope,unbindOperatorOfflineScope,operatorOfflineStore} from './operatorOfflineData.js';
import {checkStepLoads,completedMailHistory,savedStepIssue,scopedSteps,stepAlerts} from './operatorWorkflowIssues.js';
import styles from './operatorWorkflowIssues.module.css';

function StepAlert({row,info,driver,open,change,disabled}){
  const [copied,setCopied]=useState('');
  async function copy(){
    const message=[driver,info.label,info.status,info.task,info.time,info.reason,info.progress].filter(Boolean).join(' · ');
    try{await navigator.clipboard.writeText(message);setCopied('Details copied.');}
    catch{setCopied('Select and copy the details above.');}
  }
  return <section className={styles.step} aria-label={info.label+' · '+info.task}>
    <strong>{info.label}{info.status?' · '+info.status:''}</strong>
    <div>{info.task}</div>
    {info.time&&<time dateTime={row.occurredAt}>Saved here · {info.time}</time>}
    <p>{info.reason} {info.progress}</p>
    <p>{info.canOpen?info.next:'Copy the details for dispatch to check the assignment.'}</p>
    {info.waiting>0&&<p>{info.waiting===1?'Another step is waiting for this one.':info.waiting+' steps are waiting for this one.'}</p>}
    <div className={styles.buttons}>
      {info.canOpen&&open&&<button type="button" onClick={open}>Open {info.label}</button>}
      <button type="button" onClick={copy}>Copy details</button>
      <button type="button" disabled={disabled} onClick={change}>Dismiss alert</button>
    </div>
    {copied&&<span role="status">{copied}</span>}
  </section>;
}

export function WorkflowSaveStatus({queue,driver,onOpenLoad,showDismissed,driverView,docs,refresh}){
  const client=usePortalClient();
  const status=useSyncExternalStore(queue.subscribe,queue.snapshot,queue.snapshot);
  const entries=scopedSteps(status.entries,queue.scope);
  const loadIds=JSON.stringify([...new Set(entries.filter(row=>['review','blocked'].includes(row.state)).map(row=>row.loadId))]);
  const deliveryIds=JSON.stringify(driverView?entries.filter(row=>row.kind==='send'&&row.state==='review'&&
    row.payload?.purpose==='delivery').map(row=>row.loadId):[]);
  const [expanded,setExpanded]=useState(false),[lookup,setLookup]=useState(null);
  const [checking,setChecking]=useState(false),[checked,setChecked]=useState('');
  const [changing,setChanging]=useState(false),[error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  const checkLock=useRef(false);
  const detailsId=React.useId();
  const source=lookup?.loadIds===loadIds?lookup:null;
  const history=driverView&&source?.state==='current'?completedMailHistory(entries,queue.scope,source.loads):new Set();
  const {pending,held,issues,dismissed,blocking}=stepAlerts(entries.filter(row=>!history.has(row.requestId)),queue.scope,source?.loads||[]);

  useEffect(()=>{
    if(loadIds==='[]')return;
    const refresh=()=>{if(!document.hidden)setRevision(n=>n+1);};
    window.addEventListener('online',refresh);
    window.addEventListener('pageshow',refresh);
    document.addEventListener('visibilitychange',refresh);
    return()=>{
      window.removeEventListener('online',refresh);
      window.removeEventListener('pageshow',refresh);
      document.removeEventListener('visibilitychange',refresh);
    };
  },[loadIds]);
  useEffect(()=>{
    let active=true;
    const ids=JSON.parse(loadIds);
    if(!ids.length){
      setLookup(null);
      if(!status.error){setExpanded(false);setChecked('');}
      return;
    }
    // The ordinary Loads snapshot already filters out retired tests. Check
    // their identity on start even if the driver never expands this banner.
    async function read(){
      const cached=async key=>operatorOfflineStore.readSnapshot(queue.scope,key).catch(()=>null);
      const routeCache=expanded?Promise.all(ids.map(id=>cached('route:'+id))):[];
      let loads,state;
      try{
        if(navigator.onLine===false)throw Error('Offline');
        const deliveries=new Set(JSON.parse(deliveryIds));
        loads=await checkStepLoads(client.networkClient||client,queue.scope,ids,{routes:expanded||
          (load=>deliveries.has(load.id)&&load.final_pod_id&&['delivered','closed'].includes(load.status))});
        state='current';
      }catch{
        loads=(await cached('loads'))?.value?.loads||[];
        state='offline';
      }
      if(!active)return;
      const routes=await routeCache;
      if(!active)return;
      const cachedRoutes=new Map(ids.map((id,i)=>[id,Array.isArray(routes[i]?.value)?routes[i].value:[]]));
      setLookup({loadIds,cachedRoutes,loads,state});
      if(state==='current'){
        await queue.retireTestLoads(loads).catch(()=>{
          // Do not delete anything on a storage failure. The verified test
          // stays out of this view and will be archived on the next refresh.
        });
      }
    }
    void read();
    return()=>{active=false;};
  },[loadIds,deliveryIds,expanded,revision,refresh,queue,client,status.error]);

  async function check(){
    if(checkLock.current)return;
    checkLock.current=true;setChecking(true);setChecked('');
    try{
      const next=await queue.checkUpdates({verifyOnly:true});
      const alerts=stepAlerts(next.entries.filter(row=>!history.has(row.requestId)),queue.scope,source?.loads||[]);
      const count=alerts.issues.length+alerts.blocking.length;
      setChecked(next.error||(navigator.onLine===false?'Reconnect to check for updates.':
        count===1?'One saved step still needs attention.':count?count+' saved steps still need attention.':'No open alerts.'));
      setRevision(value=>value+1);
    }catch{setChecked('Could not check updates. Try again when connected.');}
    finally{checkLock.current=false;setChecking(false);}
  }
  async function change(row){
    if(changing)return;
    setChanging(true);setError('');setChecked('');
    try{
      const changed=await (row.alertDismissed?queue.restoreAlert(row.requestId):queue.dismissAlert(row.requestId));
      if(!changed)throw Error();
      if(!row.alertDismissed&&issues.length===1)setExpanded(false);
      if(row.alertDismissed)setExpanded(true);
    }catch{setError('Could not update this reminder. Try again on this phone.');}
    finally{setChanging(false);}
  }

  // Never flash all the raw, unclassified test commands during startup.
  if(loadIds!=='[]'&&!source&&!status.error)return null;
  const describe=row=>savedStepIssue(row,queue.scope,entries,source?.loads||[],source?.cachedRoutes);
  const mailHistory=docs?entries.filter(row=>row.kind==='send'&&history.has(row.requestId)):[];
  if(!pending.length&&!status.error&&!mailHistory.length)return null;
  const first=issues.length?describe(issues[0]):null;
  const blocker=blocking.length?describe(blocking[0]):null;
  return <>
    <FinishWarning queue={queue} history={history}/>
    {mailHistory.length>0&&<details className={styles.dismissed}>
      <summary>Completed deliveries · Email review ({mailHistory.length})</summary>
      {mailHistory.map(row=><div key={row.requestId}>
        <strong>{describe(row).label} · Delivery complete</strong>
        <span>Broker email unconfirmed. Check with dispatch before resending.</span>
        {onOpenLoad&&<button type="button" onClick={()=>onOpenLoad(row)}>Open load</button>}
      </div>)}
    </details>}
    {error&&<p role="alert">{error}</p>}
    {first||blocker||status.error?<aside aria-label="Saved steps" className={styles.panel} data-workflow-pending={pending.length||undefined}>
      <button type="button" className={styles.summary} aria-expanded={expanded} aria-controls={detailsId}
        onClick={()=>{setChecked('');setExpanded(!expanded);}}>
        <span><strong>Saved steps need attention{issues.length?' · '+issues.length:''}</strong>
          {!expanded&&blocker&&<span role="alert">{blocker.label} · Sync blocked by a dismissed step</span>}
          {!expanded&&first&&<span>{first.label} · {first.task}</span>}
          <span>{driver||'Your driver account'} · This phone</span></span>
        <span>{expanded?'Hide':'Details'} <span aria-hidden="true">{expanded?'⌃':'⌄'}</span></span>
      </button>
      <div id={detailsId} hidden={!expanded}>
        {status.error&&<p role="alert">{status.error} Reconnect and check updates from this account.</p>}
        {source?.state==='offline'&&<p role="status">Offline · Showing information saved on this phone.</p>}
        {expanded&&blocking.map(row=><section key={row.requestId} className={styles.step}>
          <strong>{describe(row).label} · {describe(row).task}</strong>
          <p role="alert">Later steps are still waiting. Restore the reminder to review this hold with dispatch.</p>
          <button type="button" disabled={changing||checking} onClick={()=>change(row)}>Restore reminder</button>
        </section>)}
        {expanded&&issues.map(row=><StepAlert key={row.requestId} row={row} info={describe(row)} driver={driver}
          disabled={changing||checking} change={()=>change(row)}
          open={onOpenLoad&&(()=>{setExpanded(false);onOpenLoad(row);})}/>)}
        <div className={styles.actions}>
          {first&&<small>Dismiss hides the reminder on this phone. Restore it under Load → Dismissed alerts. No step is sent or marked complete.</small>}
          <button type="button" onClick={check} disabled={checking||changing}>{checking?'Checking…':'Check updates'}</button>
          <span role="status">{checked}</span>
        </div>
      </div>
    </aside>:pending.length>0&&!held.length&&<div role="status" aria-label="Saved steps" data-workflow-pending={pending.length} className={styles.sync}>
      {pending.some(row=>row.kind==='workflow' && row.action==='complete') ?
        'Saved on this phone · Server confirmation pending. Keep MyLoad open. No need to scan again.' :
        status.busy?'Saved · updating…':'Saved on this phone · Keep MyLoad open until sync finishes'}
    </div>}
    {showDismissed&&dismissed.length>0&&<details className={styles.dismissed}>
      <summary>Dismissed alerts · {dismissed.length}</summary>
      {dismissed.map(row=>{
        const info=describe(row);
        return <div key={row.requestId}>
          <strong>{info.label} · {info.task}</strong>
          <span>{info.time}</span>
          <button type="button" disabled={checking||changing} onClick={()=>change(row)}>Restore alert</button>
        </div>;
      })}
    </details>}
  </>;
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
      client.operatorLocalFirst.setRouteProjector((loadId,route,routeReadAt)=>
        projectOperatorWorkflowDocuments(client,loadId,queue.overlayRoute(loadId,route),routeReadAt));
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
      client.operatorLocalFirst.observePodReceipts(state);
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
    <Step3Workspace {...props} saveStatus={runtime.queue?(openLoad,showDismissed,view)=><WorkflowSaveStatus showDismissed={showDismissed} {...view}
      key={'saved-steps:'+scope.userId+':'+scope.operatorId} queue={runtime.queue} driver={props.operator.driver_name||props.operator.company_name} onOpenLoad={openLoad}/>:null}/>
  </PortalSession.Provider>;
}
