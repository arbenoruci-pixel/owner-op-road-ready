'use client';
import React,{useEffect,useState,useSyncExternalStore} from 'react';
import {unfinished,dispatchChecks} from './stopSync.js';
import {finishHold} from './stopFinish.js';

const warning={background:'#991b1b',color:'#fff',padding:14,borderRadius:12,margin:'8px 0',lineHeight:1.45};
export function FinishWarning({queue}){
  const status=useSyncExternalStore(queue.subscribe,queue.snapshot,queue.snapshot);
  const rows=status.entries.filter(r=>r.userId===queue.scope.userId&&r.operatorId===queue.scope.operatorId&&unfinished(r));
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
  if(!rows.length)return null;
  const held=rows.some(row=>finishHold(status.entries,row));
  if(!held&&waiting)return <aside role="status" style={{...warning,background:'#154362'}}>
    <strong>Finish saved · Sync pending ({rows.length})</strong><br/>
    Continue in MyLoad. Keep it open until files sync. No need to resend.
  </aside>;
  return <aside role="alert" style={warning}>
    <strong>Finish not confirmed by server ({rows.length})</strong><br/>
    Keep MyLoad open until confirmed. Do not resend documents.
    {waiting?' Sync retries automatically when connected.':' Review saved steps or contact dispatch.'}
  </aside>;
}

export function DispatchWarnings({client,operators,owner}){
  const ids=JSON.stringify(operators.filter(o=>o.carrier_user_id===owner).map(o=>o.id).sort());
  const [state,setState]=useState(null);
  useEffect(()=>{
    let stopped=false,busy=false;
    async function scan(){
      if(stopped||busy||document.hidden||navigator.onLine===false)return;
      busy=true;
      const controller=new AbortController();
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
    return()=>{stopped=true;clearInterval(timer);window.removeEventListener('online',scan);document.removeEventListener('visibilitychange',scan);};
  },[client,ids]);
  if(state?.ids!==ids)return null;
  return <>
    {state.error&&<small role="status">Dispatch document check unavailable. Retrying…</small>}
    {state.alerts.map(a=><aside key={a.id} role="alert" style={warning}>
      <strong>Dispatch · #{a.number} · {operators.find(o=>o.id===a.operator)?.driver_name} · {a.kind}</strong><br/>
      {a.kind==='pickup'?'BOL':'POD'} email unconfirmed after 5 minutes. Check with driver before resending.
    </aside>)}
  </>;
}
