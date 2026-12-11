'use client';

import React,{useEffect,useRef,useState} from 'react';
import {readLoadStartStatus,startVerifiedLoad,START_CHECK_UNAVAILABLE} from './startLoadRequest.js';
import sheet from './stopArrivalGuide.module.css';
import css from './step3.module.css';

function ToolDialog({title,children,cancel,busy=false,cancelLabel='Cancel'}) {
  const ref=useRef(null);
  useEffect(()=>{
    const dialog=ref.current;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog ref={ref} className={sheet.mailDialog} aria-label={title} data-operator-update-pending="true"
    onCancel={event=>{event.preventDefault();if(!busy)cancel();}}>
    <div className={sheet.sheetBody}>
      <header className={sheet.sheetHeading}><h3>{title}</h3><button type="button" disabled={busy} onClick={cancel}>{cancelLabel}</button></header>
      {children}
    </div>
  </dialog>;
}

export function StartLoadDialog({load,action,activate,checkStatus,finish}) {
  const [error,setError]=useState('');
  const [busy,setBusy]=useState('');
  const [uncertain,setUncertain]=useState(false);
  const locked=useRef(false),mounted=useRef(true),request=useRef(null);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;request.current?.abort();};},[]);
  async function run(statusOnly=false) {
    if(locked.current || (!statusOnly&&uncertain))return;
    locked.current=true;setBusy('checking');setError('');
    const controller=new AbortController();request.current=controller;
    try {
      const started=statusOnly
        ? await readLoadStartStatus(checkStatus,{signal:controller.signal})
        : await startVerifiedLoad({checkStatus,activate,signal:controller.signal,onStart:()=>{if(mounted.current)setBusy('starting');}});
      if(!mounted.current)return;
      if(started)finish(true);
      else {setUncertain(false);setError('The load is still waiting to start. You can try Start load again.');}
    }
    catch(cause){if(mounted.current){setUncertain(true);setError(cause.message || START_CHECK_UNAVAILABLE);}}
    finally {locked.current=false;if(mounted.current)setBusy('');}
  }
  return <ToolDialog title="Start load" busy={busy==='starting'} cancel={()=>finish(false)} cancelLabel={uncertain?'Close':'Cancel'}>
    <strong>{load.broker_name} · #{load.load_number}</strong>
    <p>Start this load for your truck to {action}.</p>
    {error && <p role="alert">{error}</p>}
    {uncertain && <button type="button" disabled={Boolean(busy)} onClick={()=>run(true)}>{busy==='checking'?'Checking…':'Check start status'}</button>}
    <button className={css.primary} type="button" disabled={Boolean(busy)||uncertain} onClick={()=>run()}>{busy==='starting'?'Starting…':busy==='checking'?'Checking…':'Start load'}</button>
  </ToolDialog>;
}

export function DeliveryPicker({deliveries,select,cancel}) {
  return <ToolDialog title="Choose delivery for POD" cancel={cancel}>
    {deliveries.map(stop=><button key={stop.key} className={css.deliveryChoice} type="button" onClick={()=>select(stop)}>
      <strong>Delivery {stop.number}</strong><span>{stop.place || stop.address || 'Address pending'}</span>
      {stop.place && stop.address && stop.place!==stop.address && <small>{stop.address}</small>}
    </button>)}
  </ToolDialog>;
}

export function openStopPaperwork(loadId,stop,{scan=false}={}) {
  const panel=document.getElementById((stop.kind==='pickup' ? 'rr-pickup-bol-' : 'rr-delivery-pod-')+loadId+'-'+stop.key);
  if(!panel)return;
  const row=panel.closest('li');
  const stopDisclosure=row?.querySelector(':scope > details');
  if(stopDisclosure && !stopDisclosure.open)stopDisclosure.querySelector(':scope > summary')?.click();
  if(panel.tagName==='DETAILS')panel.open=true;
  if(scan && stop.kind==='delivery' && panel.tagName==='DETAILS'){
    const camera=panel.querySelector('[data-scan-signed-pod]');
    if(camera && !camera.disabled){camera.click();return;}
  }
  requestAnimationFrame(()=>{
    panel.querySelector('summary,button,input:not([hidden])')?.focus({preventScroll:true});
    panel.scrollIntoView({block:'center'});
  });
}
