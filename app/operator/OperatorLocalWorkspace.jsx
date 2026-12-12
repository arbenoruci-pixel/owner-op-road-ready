'use client';

import React,{useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {PortalSession,usePortalClient} from './PortalSession.jsx';
import Step3Workspace,{api} from './Step3Workspace.jsx';
import {createOperatorLocalClient} from './operatorLocalClient.js';
import {bindOperatorWorkflowQueue,createOperatorWorkflowQueue,unbindOperatorWorkflowQueue} from './operatorWorkflowQueue.js';
import {installOperatorWorkflowRetention} from './operatorWorkflowRetention.js';
import {installOperatorDocumentExecutors,projectOperatorWorkflowDocuments} from './operatorWorkflowDocuments.js';
import {bindOperatorOfflineScope,unbindOperatorOfflineScope} from './operatorOfflineData.js';

export function WorkflowSaveStatus({queue}){
  const status=useSyncExternalStore(queue.subscribe,queue.snapshot,queue.snapshot);
  const pending=status.entries.filter(row=>row.state!=='confirmed');
  const issue=pending.find(row=>['review','blocked'].includes(row.state));
  const [checking,setChecking]=useState(false),[checked,setChecked]=useState(null);
  const checkLock=useRef(false);
  async function check(){
    if(checkLock.current)return;
    checkLock.current=true;setChecking(true);setChecked(null);
    try{
      const next=await queue.checkUpdates();
      const remaining=next.entries.find(row=>row.requestId===issue?.requestId&&row.state!=='confirmed');
      setChecked({id:remaining?.requestId||issue?.requestId||null,message:remaining?
        'Still needs review. Your original is safe on this phone. Open the delivery to review it.':
        next.error||'Updates checked.'});
    }catch{setChecked({id:issue?.requestId||null,message:'Could not check updates. Try again when connected.'});}
    finally{checkLock.current=false;setChecking(false);}
  }
  if(!pending.length&&!status.error)return null;
  return <div role="status" aria-label="Saved steps" data-workflow-pending={pending.length||undefined}
    style={{fontSize:14,lineHeight:1.45,margin:'4px 0 12px',color:issue||status.error?'#ffd17d':'#a9c4b9'}}>
    {issue?<><strong>Saved steps need attention.</strong> {issue.lastError}</>:
      status.error?<><strong>Your saved steps are on this phone.</strong> {status.error}</>:
      status.busy?'Saved · updating…':'Saved on this phone · updates send automatically'}
    {(issue||status.error)&&<button type="button" disabled={checking} onClick={check} style={{marginLeft:8}}>{checking?'Checking…':'Check updates'}</button>}
    {checked&&checked.id===(issue?.requestId||null)&&<div role="status">{checked.message}</div>}
  </div>;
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
    <Step3Workspace {...props} saveStatus={runtime.queue?<WorkflowSaveStatus queue={runtime.queue}/>:null}/>
  </PortalSession.Provider>;
}
