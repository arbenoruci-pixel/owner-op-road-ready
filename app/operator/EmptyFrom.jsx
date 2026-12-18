'use client';

import React,{createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {usePortalClient} from './PortalSession.jsx';
import {readDeadline} from './operatorRead.js';
import {mergeOrigins,originForLoad,saveOrigin,validOriginZip} from './emptyFrom.js';
import {dispatchMileage,tripMileageDetails} from './tripMileage.js';
import {isTestLoad} from './loadIdentity.js';
import {Totals} from './MileageSheet.jsx';
import css from './mileageSheet.module.css';

const OriginContext=createContext(null);
const zipOf=text=>text?.trim().match(/(?:^|[\s,])(\d{5})(?:-\d{4})?(?:[\s,]+(?:USA?|United States))?$/i)?.[1] || '';

// One read per workspace, independent of stop actions, invoices and the logbook.
export function EmptyFromProvider({operatorId,refresh,children}) {
  const client=usePortalClient();
  const confirmed=useRef(new Map());
  const [rows,setRows]=useState(null);
  const [failed,setFailed]=useState(false);
  const generation=useRef(0);
  const fetchRows=useCallback(async()=>{
    const ticket=++generation.current;
    try{
      const {data,error}=await readDeadline(client.rpc('rr_load_empty_from_zips',{p_operator_id:operatorId}));
      if(ticket!==generation.current)return;
      if(error || !Array.isArray(data))throw Error();
      for(const item of data) {
        const mine=confirmed.current.get(item.load_id);
        if(mine && Date.parse(item.changed_at)>=Date.parse(mine.changed_at))confirmed.current.delete(item.load_id);
      }
      setRows(mergeOrigins(data,confirmed.current));
      setFailed(false);
    }catch{if(ticket===generation.current)setFailed(true);}
  },[client,operatorId]);
  useEffect(()=>{
    const visible=()=>{if(document.visibilityState==='visible' && navigator.onLine!==false)void fetchRows();};
    const off=client.operatorLocalFirst?.subscribe(visible);
    const timer=setInterval(visible,60000);
    window.addEventListener('online',visible);
    document.addEventListener('visibilitychange',visible);
    void fetchRows();
    return ()=>{generation.current++;off?.();clearInterval(timer);window.removeEventListener('online',visible);document.removeEventListener('visibilitychange',visible);};
  },[fetchRows,refresh]);
  async function save(load,zip,expected) {
    if(load.operator_id!==operatorId || navigator.onLine===false)throw Error('Connect to the internet to save this ZIP.');
    try{
      const row=await readDeadline(saveOrigin(client,load,zip,expected),15000);
      confirmed.current.set(load.id,row);
      setRows(current=>new Map(current).set(load.id,row));
      setFailed(false);
    }catch(error){
      if(error.code==='OPERATOR_READ_TIMEOUT')throw Error('Save not confirmed. Reopen this load to check the ZIP.');
      throw error;
    }finally{
      client.operatorLocalFirst?.invalidate();
      void fetchRows();
    }
  }
  return <OriginContext.Provider value={{operatorId,rows,failed,save,retry:fetchRows}}>{children}</OriginContext.Provider>;
}

export function useEmptyFrom(load,stops,previous) {
  const store=useContext(OriginContext);
  if(!store || store.operatorId!==load.operator_id || isTestLoad(load))return null;
  const zip=originForLoad(store.rows,load);
  const dispatch=dispatchMileage(load,stops).empty;
  const from=dispatch!=null?'Dispatch':zip || (previous?'Last drop'+(zipOf(previous)?' · '+zipOf(previous):''):'Set ZIP');
  return {zip,dispatch,from,ready:!!store.rows,failed:store.failed,retry:store.retry,
    save:(value,expected)=>store.save(load,value,expected)};
}

export function EmptyFromSheet({load,stops,previous,origin,metrics,readings,close}) {
  const dialog=useRef(null);
  const [initial]=useState(origin.zip);
  const [value,setValue]=useState(initial || '');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  useEffect(()=>{
    const el=dialog.current;
    el.showModal();
    return ()=>el.close();
  },[]);
  const valid=validOriginZip(value);
  const supported=valid && !!metrics.index?.has(value);
  const preview=supported ? tripMileageDetails(load,stops,value,metrics.index) : null;
  const changed=initial!==origin.zip;
  const pickup=stops[0]?.address || load.pickup_address || 'Address pending';
  const allowed=origin.ready && !changed && origin.dispatch==null && !busy && !origin.failed;
  async function commit(zip){
    if(!allowed || lock.current || (zip!==null && (!supported || zip===initial)))return;
    setBusy(true);lock.current=true;setError('');
    try{await origin.save(zip,initial);close();}
    catch(e){setError(e.message || 'Could not save the starting ZIP. Try again.');}
    finally{lock.current=false;setBusy(false);}
  }
  if(typeof document==='undefined')return null;
  return createPortal(<dialog ref={dialog} aria-label="Empty from" className={css.sheet}
    data-operator-update-pending="true" onClick={event=>event.stopPropagation()}
    onCancel={event=>{event.preventDefault();if(!busy)close();}}>
    <div className={css.top}>
      <div className={css.heading}><span>MYLOAD {load.load_number && ' · #'+load.load_number}</span>
        <button type="button" disabled={busy} aria-label="Close starting ZIP" onClick={close}>×</button></div>
      <h2>Empty from</h2>
    </div>
    <p>Enter where the empty drive starts. This ZIP is shared with the driver and dispatch for this load only.</p>
    <form onSubmit={event=>{event.preventDefault();void commit(value);}}>
      <label className={css.originInput}>Starting ZIP
        <input type="text" inputMode="numeric" autoComplete="off" placeholder="5-digit ZIP" pattern="[0-9]{5}" maxLength={5}
          value={value} disabled={busy} onChange={event=>{setValue(event.target.value.replace(/\D/g,'').slice(0,5));setError('');}}/>
      </label>
      <div className={css.target}><b>Pickup</b><span>{pickup}</span></div>
      {origin.dispatch!=null ? <p>Dispatch has confirmed {origin.dispatch} empty miles. Clear that figure in dispatch to use a starting ZIP.</p> :
        <>
          {preview && <Totals metrics={preview} cents={load.gross_cents} showLoadedRate/>}
          {readings && <p>Odometer readings are active on this device. Remove them in Miles to display shared estimates here.</p>}
          {value.length===5 && !supported && !metrics.loading && <p role="alert">{metrics.index?'ZIP not found. Check the five digits.':'Reconnect to verify the ZIP.'}</p>}
          {supported && preview.empty==null && <p>Local or unrecognized route. Empty miles are unavailable for this pair.</p>}
          {preview?.empty!=null && <p>{preview.source==='coarse'?'Approximate city distance':'Estimated miles'} from {value} to pickup.</p>}
          {origin.failed && <button type="button" className={css.secondary} onClick={origin.retry}>Retry loading shared ZIP</button>}
          {changed && <p role="alert">The shared ZIP changed. Close and reopen to see the latest choice.</p>}
          {error && <p role="alert">{error}</p>}
          <button type="submit" className={css.primary} disabled={!allowed || !supported || value===initial}>{busy?'Saving…':'Save ZIP'}</button>
          {initial && <button type="button" className={css.secondary} disabled={!allowed} onClick={()=>commit(null)}>
            {previous?'Use previous delivery':'Remove starting ZIP'}
          </button>}
          {previous && <p>Previous delivery · {previous}</p>}
        </>}
    </form>
  </dialog>,document.body);
}
