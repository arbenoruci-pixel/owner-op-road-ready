'use client';
import React,{useEffect,useState} from 'react';
import {DEVICE_EVENT,deviceSessionStatus} from '../../../../lib/owner-op-cloud/deviceSessionV110463.js';
import {learningEvent,learningState,setLearning,learnNext} from '../../../../lib/reader-ai/backgroundLearning.js';
import {auditAccountId} from '../smart-import/truckAuditData.js';
import {listLearningSamples,readMyLoadAuditOriginal} from '../smart-import/myLoadAuditSource.js';

function device(owner){
  const d=deviceSessionStatus();
  return owner&&owner===auditAccountId()&&d?.uid===owner&&d.active&&!d.receive&&d.sid&&Number.isSafeInteger(d.generation)
    ?JSON.stringify([owner,d.sid,d.generation]):'';
}

export function LearningControl({owner}){
  const [data,refresh]=useState(()=>learningState(owner)),[error,setError]=useState('');
  useEffect(()=>{
    const update=()=>refresh(learningState(owner));
    update();window.addEventListener(learningEvent,update);window.addEventListener('roadready-layout-progress',update);
    return ()=>{window.removeEventListener(learningEvent,update);window.removeEventListener('roadready-layout-progress',update);};
  },[owner]);
  if(!device(owner))return null;
  function toggle(){
    if(!device(owner))return;
    try{
      setLearning(owner,!data.enabled);
      window.dispatchEvent(new Event(learningEvent));setError('');
    }catch{setError('Cannot update learning on this phone.');}
  }
  return <details className="rr-linked-info">
    <summary>Smart Scan · Learn BOL and POD layouts {data.enabled?'(on)':'(off)'}</summary>
    <p>When RoadReady is open and idle, check the first page of recent MyLoad originals on this device.
      Keep field positions and duplicate checks only. Suggestions need two different loads.</p>
    {data.enabled&&<p role="status">{data.samples.length} recent files processed · {data.templates.length} recurring field positions</p>}
    <button type="button" onClick={toggle}>{data.enabled?'Stop and clear learned positions':'Learn from MyLoad on this phone'}</button>
    {error&&<p role="alert">{error}</p>}
  </details>;
}

// Work only in a visible, idle owner session. Any navigation, new interaction,
// device change or foreground scan stops the current job.
export function useFreightLearning(enabled){
  useEffect(()=>{
    if(!enabled)return;
    let timer,idle,request,disposed=false,watching=false;
    const available=()=>!disposed&&!document.hidden&&navigator.onLine!==false&&!navigator.connection?.saveData&&
      !document.querySelector('.smart-scan-v105,[data-roadready-capture],video[src],video[autoplay],[aria-modal="true"]');
    function stop(){
      clearTimeout(timer);
      if(idle!==undefined)window.cancelIdleCallback?.(idle);
      request?.abort();request=null;
    }
    function pause(){
      if(!watching)return;
      stop();
      timer=setTimeout(schedule,1000);
    }
    function schedule(){
      stop();
      const owner=auditAccountId(),session=device(owner);
      const settings=learningState(owner);
      watching=Boolean(session&&settings.enabled&&!document.hidden&&!disposed);
      if(!watching)return;
      const wait=Math.min(4*3600000,Math.max(20000,settings.next-Date.now()));
      timer=setTimeout(()=>{
        async function work(){
          if(!available()||device(owner)!==session){timer=setTimeout(schedule,60000);return;}
          const job=new AbortController();request=job;
          const active=()=>available()&&device(owner)===session;
          try{
            await learnNext({owner,signal:job.signal,active,list:listLearningSamples,read:readMyLoadAuditOriginal,
              recognize:async(blob,options)=>{
                const {localFreightPages}=await import('../../../../lib/reader-ai/localFreightPages.js');
                if(!active()||job.signal.aborted)return [];
                return localFreightPages(blob,options);
              }});
            if(!job.signal.aborted&&active())window.dispatchEvent(new Event('roadready-layout-progress'));
          }catch{/* Offline, locked or unavailable sources leave foreground scanning alone. */}
          finally{
            if(request===job&&!disposed){
              request=null;
              timer=setTimeout(schedule,5*60000);
            }
          }
        }
        if(window.requestIdleCallback)idle=window.requestIdleCallback(work);
        else void work();
      },wait);
    }
    const events=['visibilitychange','pagehide','pageshow','online','offline',DEVICE_EVENT,learningEvent];
    const changed=e=>{if(!e.key||e.key.startsWith('roadready-freight-learning-v1:')||e.key==='owner-op-account-data-owner-v1')schedule();};
    window.addEventListener('storage',changed);
    window.addEventListener('pointerdown',pause);window.addEventListener('keydown',pause);
    events.forEach(name=>window.addEventListener(name,schedule));
    schedule();
    return ()=>{disposed=true;stop();
      window.removeEventListener('pointerdown',pause);window.removeEventListener('keydown',pause);
      window.removeEventListener('storage',changed);
      events.forEach(name=>window.removeEventListener(name,schedule));};
  },[enabled]);
}
