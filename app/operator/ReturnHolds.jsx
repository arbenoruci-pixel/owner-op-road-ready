'use client';
import {useState,useEffect} from 'react';
import {returnRpc,mailLabel} from './productReturns.js';
import CompanyOriginalLink from './CompanyOriginalLink.jsx';
import css from './productReturn.module.css';

function Hold({client,row,done}){
  const [note,setNote]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  async function resolve(){
    setBusy(true);
    try{
      if(!await returnRpc(client,'rr_resolve_product_return',{p_id:row.id,p_resolution:note.trim()}))throw Error();
      done();
    }catch{setMessage('Could not confirm resolution. Refresh before retrying.');}
    finally{setBusy(false);}
  }
  return <details className={css.box}>
    <summary>Invoice hold · #{row.load_number}{row.delivery?' · Delivery '+row.delivery:''} · {row.state==='review'?'Check broker email':'Product return'}</summary>
    <div className={css.stack}>
      <strong>{mailLabel(row)}</strong>
      <span>{new Date(row.reported_at).toLocaleString()} · {row.note||'Driver reported a product return.'}</span>
      {row.photos.map((id,i)=><CompanyOriginalLink key={id} id={id} label={'Return photo '+(i+1)}/>)}
      {row.photos.length<row.expected&&<small>Some photos are pending or missing.</small>}
      <small>Check for any prior invoice submission. This hold stops new submissions only. Once resolved, normal billing checks apply. Review changed paperwork before sending.</small>
      <label>Confirmed resolution<textarea value={note} maxLength={500} disabled={busy} onChange={e=>setNote(e.target.value)}/></label>
      <button type="button" disabled={busy||!note.trim()} onClick={resolve}>Resolve return &amp; release this hold</button>
      {message&&<span role="alert">{message}</span>}
    </div>
  </details>;
}

export default function ReturnHolds({client,refresh,done}){
  const [rows,setRows]=useState([]),[failed,setFailed]=useState(false),[tick,reload]=useState(0);
  useEffect(()=>{
    let live=true;
    returnRpc(client,'rr_product_returns',{p_load_id:null}).then(value=>{
      if(live){setRows(value);setFailed(false);}
    }).catch(()=>{if(live)setFailed(true);});
    return ()=>{live=false;};
  },[client,refresh,tick]);
  return <>
    {failed&&<button type="button" onClick={()=>reload(n=>n+1)}>Retry checking product returns</button>}
    {rows.map(row=><Hold key={row.id} row={row} client={client} done={()=>{reload(n=>n+1);done?.();}}/>)}
  </>;
}
