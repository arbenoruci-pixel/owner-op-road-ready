'use client';

import React,{useEffect,useRef,useState} from 'react';
import sheet from './stopArrivalGuide.module.css';
import css from './step3.module.css';

function ToolDialog({title,children,cancel,busy=false}) {
  const ref=useRef(null);
  useEffect(()=>{
    const dialog=ref.current;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog ref={ref} className={sheet.mailDialog} aria-label={title} data-operator-update-pending="true"
    onCancel={event=>{event.preventDefault();if(!busy)cancel();}}>
    <div className={sheet.sheetBody}>
      <header className={sheet.sheetHeading}><h3>{title}</h3><button type="button" disabled={busy} onClick={cancel}>Cancel</button></header>
      {children}
    </div>
  </dialog>;
}

export function StartLoadDialog({load,action,activate,finish}) {
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const locked=useRef(false);
  async function start() {
    if(locked.current)return;
    locked.current=true;setBusy(true);setError('');
    try { await activate();finish(true); }
    catch { setError('Could not confirm this load was started. Check your connection and try again.'); }
    finally { locked.current=false;setBusy(false); }
  }
  return <ToolDialog title="Start load" busy={busy} cancel={()=>finish(false)}>
    <strong>{load.broker_name} · #{load.load_number}</strong>
    <p>Start this load for your truck to {action}.</p>
    {error && <p role="alert">{error}</p>}
    <button className={css.primary} type="button" disabled={busy} onClick={start}>{busy ? 'Starting…' : 'Start load'}</button>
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
