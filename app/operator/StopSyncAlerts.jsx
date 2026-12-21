'use client';
import React,{useEffect,useState,useSyncExternalStore} from 'react';
import {unfinished,dispatchChecks,submissionVerified} from './stopSync.js';
import {finishHold} from './stopFinish.js';

const warning={background:'#991b1b',color:'#fff',padding:14,borderRadius:12,margin:'8px 0',lineHeight:1.45};
export function FinishWarning({queue,history}){
  const status=useSyncExternalStore(queue.subscribe,queue.snapshot,queue.snapshot);
  const rows=status.entries.filter(r=>r.userId===queue.scope.userId&&r.operatorId===queue.scope.operatorId&&unfinished(r)&&!history?.has(r.requestId));
  const waiting=rows.some(r=>r.state==='pending'||r.state==='sending');
  useEffect(()=>{
    if(!waiting||!navigator.wakeLock?.request)return;
    let stopped=false,lock,asking=false;
    async function acquire(){
      if(stopped||document.hidden||asking||lock&&!lock.released)return;
      asking=true;
      try{
        lock=await navigator.wakeLock.request('screen');
        if(stopped)await lock.release();
      }catch{/* The warning remains visible without a screen lock. */}
      finally{asking=false;}
    }
    function release(){stopped=true;document.removeEventListener('visibilitychange',acquire);lock?.release().catch(()=>{});}
    void acquire();
    document.addEventListener('visibilitychange',acquire);
    const timer=setTimeout(release,300000);
    return()=>{clearTimeout(timer);release();};
  },[waiting]);
  // WorkflowSaveStatus already shows normal progress. Interrupt only for a hold.
  const held=rows.filter(row=>finishHold(status.entries,row));
  if(!held.length)return null;
  return <aside role="alert" style={warning}>
    <strong>Finish not confirmed by server ({held.length})</strong><br/>
    Review saved steps with dispatch. Do not resend documents.
  </aside>;
}

export function DispatchWarnings({client,operators,owner,onSnapshot}){
  const ids=JSON.stringify(operators.filter(o=>o.carrier_user_id===owner).map(o=>o.id).sort());
  const [state,setState]=useState(null);
  useEffect(()=>{
    let stopped=false,busy=false,controller;
    async function scan(){
      if(stopped||busy||document.hidden||navigator.onLine===false)return;
      busy=true;
      controller=new AbortController();
      const deadline=setTimeout(()=>controller.abort(),25000);
      try{
        const alerts=await dispatchChecks(client,JSON.parse(ids),controller.signal);
        if(!stopped)setState({alerts,ids});
      }catch{
        if(!stopped)setState(old=>({alerts:old?.ids===ids?old.alerts:[],ids,error:true}));
      }finally{busy=false;clearTimeout(deadline);}
    }
    void scan();
    const timer=setInterval(scan,30000);
    window.addEventListener('online',scan);
    document.addEventListener('visibilitychange',scan);
    return()=>{stopped=true;controller?.abort();clearInterval(timer);window.removeEventListener('online',scan);document.removeEventListener('visibilitychange',scan);};
  },[client,ids]);
  // Share the same receipt check with the owner inbox. Never start a second poll.
  useEffect(()=>{
    onSnapshot?.(state?.ids===ids?{...state,owner}:null);
  },[state,ids,owner,onSnapshot]);
  useEffect(()=>()=>onSnapshot?.(null),[onSnapshot]);
  // The office inbox already renders these same checks, grouped per load.
  // Standalone driver preview still needs its own strip.
  if(onSnapshot||state?.ids!==ids)return null;
  const {alerts,error}=state;
  const problem=error&&<small role="status">Dispatch document check unavailable. Retrying…</small>;
  if(!alerts.length)return problem||null;
  const action=alerts.filter(a=>a.level==='action');
  const review=alerts.filter(a=>a.level==='review');
  const waiting=alerts.filter(a=>a.level==='waiting');
  const counts=[action.length&&'Action needed ('+action.length+')',review.length&&review.length+' to verify',
    waiting.length&&waiting.length+' waiting'].filter(Boolean).join(' · ');
  return <aside aria-label="Dispatch document checks" style={{overflowWrap:'anywhere',lineHeight:1.4}}>
    {problem}
    <details style={{border:'1px solid #64748b88',borderRadius:12,padding:'0 12px'}}>
      <summary style={{cursor:'pointer',padding:'12px 0',minHeight:44,boxSizing:'border-box'}}>
        <strong>Dispatch</strong> · {counts}
        {action.length>0&&<span role="alert" style={{display:'block',marginTop:4}}>
          <b style={{background:'#991b1b',color:'#fff',borderRadius:6,padding:'1px 5px'}}>#{action[0].number}</b> {action[0].label}
        </span>}
      </summary>
      {[...action,...review,...waiting].map(a=><div key={a.id} style={{padding:'10px 0',borderTop:'1px solid #64748b66'}}>
        {a!==action[0]&&<strong>#{a.number} · {a.label}</strong>}
        <div>{operators.find(o=>o.id===a.operator)?.driver_name}</div>
        <div>{a.message}</div>
      </div>)}
    </details>
  </aside>;
}

// Consult existing receipts only. Reopening this summary must never create a packet.
export function DeliveryReceipt({client,loadId,receipt,refresh}){
  const {lastDelivery,lastPodIds,reportedByOffice}=receipt;
  const [result,setResult]=useState(null);
  const identity=JSON.stringify([loadId,lastDelivery,lastPodIds]);
  useEffect(()=>{
    if(!lastDelivery || !lastPodIds || lastPodIds==='[]')return;
    let cancelled=false;
    async function check(){
      try{
        const {data,error}=await client.rpc('rr_driver_stop_mail_receipts',{p_load_id:loadId});
        if(!cancelled)setResult({identity,verified:!error&&submissionVerified(data,lastDelivery,JSON.parse(lastPodIds))});
      }catch{if(!cancelled)setResult({identity,verified:false});}
    }
    void check();
    return ()=>{cancelled=true;};
  },[client,loadId,lastDelivery,lastPodIds,identity,refresh]);
  if(!lastPodIds || lastPodIds==='[]')return reportedByOffice?'Final POD · Marked sent by office':null;
  return result?.identity!==identity?'Checking final POD email…':result.verified?
    'Final POD email · Submitted':'Final POD email · Unconfirmed. Check with dispatch before resending.';
}
