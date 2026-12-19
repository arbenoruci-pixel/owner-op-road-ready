'use client';
import {useEffect,useRef,useState} from 'react';
import {isTestLoad} from './loadIdentity.js';
import {addLoadSupplement} from './loadSupplement.js';
import {reportReturn,linkReturnPhotos,mailLabel,returnRpc,returnInvoiceLabel} from './productReturns.js';
import css from './productReturn.module.css';

export default function ProductReturn({client,load,stop}){
  if(isTestLoad(load)||load.cancelled_at||/^demo[-_]/i.test(load.load_number))return null;
  return <ReturnForm key={load.id+':'+(stop?.key||'')} client={client} loadId={load.id} stopKey={stop?.key}/>;
}

function ReturnForm({client,loadId,stopKey}){
  const [files,setFiles]=useState([]),[note,setNote]=useState(''),[busy,setBusy]=useState('');
  const [row,setRow]=useState(null),[warning,warn]=useState(''),[tick,reload]=useState(0);
  const locked=useRef(false),request=useRef(null),camera=useRef(),library=useRef();
  useEffect(()=>{
    let live=true;
    if(busy)return;
    returnRpc(client,'rr_product_returns',{p_load_id:loadId}).then(rows=>{
      if(live&&!locked.current)setRow(rows.find(x=>!x.resolved_at&&(!stopKey||x.stop_key===stopKey))||null);
    }).catch(()=>{if(live){setRow(r=>r?{...r,invoice_state:'unavailable'}:r);if(tick)warn('Could not refresh. Check with dispatch.');}});
    return ()=>{live=false;};
  },[client,loadId,stopKey,tick,busy]);
  useEffect(()=>{
    if(!row||(!['queued','preparing','sending'].includes(row.state)&&row.invoice_state!=='processing'))return;
    const timer=setTimeout(()=>reload(n=>n+1),15000);
    return ()=>clearTimeout(timer);
  },[row,tick]);
  const saved=(row?.photos?.length||0)+(row?.late_photos?.length||0);
  const remaining=Math.max(0,(row?.expected||0)-saved);
  const progress=n=>setBusy('Linked '+n+' of '+(row?.expected||files.length)+' photos…');
  async function recover(event){
    const extra=Array.from(event.target.files||[]);
    event.target.value='';
    if(locked.current||!row||!extra.length)return;
    if(extra.length>remaining){warn('Choose up to '+remaining+' missing photo(s).');return;}
    locked.current=true;setBusy('Saving missing photos…');warn('');
    try{
      const result=await linkReturnPhotos({client,loadId,row,files:extra,upload:addLoadSupplement,onProgress:progress});
      if(result.missing)warn('Check saved photos with dispatch before retrying.');
      client.operatorLocalFirst?.invalidate?.();
    }catch{warn('Refresh and check saved photos with dispatch.');}
    finally{locked.current=false;setBusy('');reload(n=>n+1);}
  }
  function pick(e){
    const next=[...files,...Array.from(e.target.files||[])];
    e.target.value='';
    if(next.length>8){warn('Choose up to 8 photos per report.');return;}
    warn('');setFiles(next);
  }
  async function report(){
    if(locked.current)return;
    locked.current=true;setBusy('Recording return…');warn('');
    try{
      request.current??=crypto.randomUUID();
      const result=await reportReturn({client,loadId,stopKey,note,files,requestId:request.current,upload:addLoadSupplement,
        onProgress:progress,onHold:r=>{setRow(r);setBusy(files.length?'Saving photos…':'Saving report…');
          window.dispatchEvent(new CustomEvent('myload:billing-change',{detail:{loadId}}));}});
      if(files.length)client.operatorLocalFirst?.invalidate?.();
      if(result.missing)warn('Check the photo count. Dispatch must review any photos saved after the broker notice.');
      request.current=null;setFiles([]);setNote('');
    }catch{warn('Return and invoice hold unconfirmed. Retry online or call dispatch now.');}
    finally{locked.current=false;setBusy('');}
  }
  if(row)return <div className={css.box} role="status" data-operator-update-pending={busy||undefined}>
    <strong>Return reported · {returnInvoiceLabel(row)}</strong>
    <span>{mailLabel(row)}</span>
    {row.expected>0&&<small>{saved} of {row.expected} return photos saved.</small>}
    {!!row.late_photos?.length&&<small>{row.late_photos.length} late photo(s) saved for dispatch review.</small>}
    {remaining>0&&!busy&&<>
      <input hidden ref={library} type="file" multiple accept="image/*" onChange={recover}/>
      <button type="button" onClick={()=>library.current.click()}>Add missing photos ({remaining})</button>
    </>}
    {busy&&<span>{busy} Keep MyLoad open.</span>}
    {warning&&<small>{warning}</small>}
    <button type="button" disabled={!!busy} onClick={()=>reload(n=>n+1)}>Refresh status</button>
  </div>;
  return <details className={css.box}>
    <summary>Return product · Optional</summary>
    <div className={css.stack} data-operator-update-pending={busy||undefined}>
      <label>Details for broker (optional)
        <textarea maxLength={500} disabled={!!busy} placeholder="Quantity, item and reason for return" value={note} onChange={e=>setNote(e.target.value)}/>
      </label>
      <input hidden ref={camera} type="file" accept="image/*" capture="environment" onChange={pick}/>
      <input hidden ref={library} type="file" multiple accept="image/*" onChange={pick}/>
      <div className={css.actions}>
        <button type="button" disabled={!!busy} onClick={()=>camera.current.click()}>Add photo</button>
        <button type="button" disabled={!!busy} onClick={()=>library.current.click()}>Photo library</button>
      </div>
      {files.map((f,i)=><button key={i} type="button" disabled={!!busy} onClick={()=>setFiles(files.filter((_,j)=>i!==j))}>Remove {i+1} · {f.name}</button>)}
      <small>Request broker instructions and pause unsent invoices. For an invoice already in progress, contact dispatch. Photos are optional. Finish stays available.</small>
      <button className={css.confirm} type="button" disabled={!!busy} onClick={report}>{busy||'Report return & notify broker'}</button>
      {warning&&<small role="alert">{warning}</small>}
    </div>
  </details>;
}
