'use client';
import {useRef,useState,useEffect} from 'react';
import {returnRpc,mailLabel,resolveReturnWithEvidence,returnInvoiceLabel} from './productReturns.js';
import {addLoadSupplement} from './loadSupplement.js';
import CompanyOriginalLink from './CompanyOriginalLink.jsx';
import css from './productReturn.module.css';

function Hold({client,row,done,onReview}){
  const [note,setNote]=useState(''),[message,setMessage]=useState(''),[busy,setBusy]=useState(false);
  const [documents,setDocuments]=useState([]),[selected,setSelected]=useState([]),[reviewed,setReviewed]=useState(false);
  const [opened,setOpened]=useState(false),[loaded,setLoaded]=useState(false),[resolved,setResolved]=useState(false);
  const input=useRef(null),lock=useRef(false);
  async function refresh(){
    try{
      const value=await returnRpc(client,'rr_product_return_resolution_documents',{p_id:row.id});
      setDocuments(value);setLoaded(true);return value;
    }catch{setMessage('Could not check saved return receipts. Try opening this return again.');return null;}
  }
  useEffect(()=>{if(opened&&!loaded)void refresh();},[opened]);
  async function upload(event){
    const files=Array.from(event.target.files||[]);event.target.value='';
    if(lock.current||!files.length)return;
    if(files.length+selected.length>8){setMessage('Choose up to 8 resolution documents.');return;}
    lock.current=true;setBusy(true);setReviewed(false);setMessage('Saving return receipt… Keep this screen open.');
    let saved=0;
    try{
      for(const file of files){
        const ids=await addLoadSupplement(client,row.load_id,'pod',file);
        setSelected(value=>[...new Set([...value,...ids])]);saved++;
      }
      await refresh();setMessage('Receipt saved. Open it and confirm the resolution below.');
    }catch(error){
      await refresh();setMessage((saved?saved+' files saved. ':'')+(error?.message||'Upload unconfirmed. Check the saved files before retrying.'));
    }finally{lock.current=false;setBusy(false);}
  }
  async function resolve(){
    if(lock.current)return;
    lock.current=true;setBusy(true);setMessage('');
    try{
      await resolveReturnWithEvidence({client,id:row.id,note:note.trim()||'Goods returned to receiver; reviewed receipt attached.',documents:selected,reviewed});
      setResolved(true);setMessage('Return resolved. Check the invoice amount and documents before sending.');
    }catch(error){setMessage(error?.message||'Could not confirm resolution. Refresh before retrying.');}
    finally{lock.current=false;setBusy(false);}
  }
  function toggle(id,checked){
    setSelected(value=>checked?[...new Set([...value,id])]:value.filter(x=>x!==id));setReviewed(false);
  }
  return <details className={css.box} onToggle={event=>setOpened(event.currentTarget.open)}>
    <summary>{resolved?'Return resolved':returnInvoiceLabel(row)} · #{row.load_number}{row.delivery?' · Delivery '+row.delivery:''}</summary>
    <div className={css.stack} data-operator-update-pending={busy||undefined}>
      {resolved?<>
        <strong>Goods returned / issue resolved</strong>
        <span role="status">{message}</span>
        <small>Other holds and normal billing checks still apply. Existing invoices are kept.</small>
        <button type="button" className={css.confirm} onClick={()=>{done();onReview?.(row.load_id);}}>Review invoice</button>
      </>:<>
        <strong>{mailLabel(row)}</strong>
        <span>{new Date(row.reported_at).toLocaleString()} · {row.note||'Driver reported a product return.'}</span>
        {['processing','invoiced'].includes(row.invoice_state)&&<strong>Check the existing invoice before any correction. Do not send a duplicate.</strong>}
        <details><summary>Return photos · {(row.photos?.length||0)+(row.late_photos?.length||0)}/{row.expected}</summary>
          {(row.photos||[]).map((id,i)=><CompanyOriginalLink key={id} id={id} label={'Return photo '+(i+1)}/>)}
          {(row.photos?.length||0)+(row.late_photos?.length||0)<row.expected&&<small>Some photos are pending or missing.</small>}
        </details>
        {!!row.late_photos?.length&&<div className={css.stack}>
          <strong>Review {row.late_photos.length} late photo(s) for a follow-up</strong>
          <small>Open the original broker thread, confirm the team and attach the missing originals before replying. Nothing is sent here.</small>
          {row.late_photos.map((id,i)=><CompanyOriginalLink key={id} id={id} label={'Late return photo '+(i+1)}/>)}
          <button type="button" onClick={async()=>{
            try{await navigator.clipboard.writeText('Please see the additional return photos for load #'+row.load_number+'. Please confirm receipt.');
              setMessage('Follow-up text copied. Attach the photos to the verified conversation.');}
            catch{setMessage('Open the original broker thread and attach the late photos.');}
          }}>Copy follow-up text</button>
        </div>}
        <strong>Goods returned / issue resolved</strong>
        <input hidden ref={input} type="file" multiple accept="image/*,application/pdf,.pdf" onChange={upload}/>
        <button type="button" disabled={busy} onClick={()=>input.current.click()}>Add return receipt / POD</button>
        {!loaded&&<button type="button" disabled={busy} onClick={refresh}>Check saved receipts</button>}
        {documents.map(doc=><div key={doc.id}>
          <label><input type="checkbox" disabled={busy} checked={selected.includes(doc.id)}
            onChange={event=>toggle(doc.id,event.target.checked)}/>Use {doc.file_name}</label>
          <CompanyOriginalLink id={doc.id} label={'Open '+doc.file_name}/>
        </div>)}
        <label>Resolution note (optional)<textarea value={note} maxLength={500} disabled={busy}
          placeholder="Goods returned to receiver; signed receipt attached. Add details for a different resolution."
          onChange={event=>{setNote(event.target.value);setReviewed(false);}}/></label>
        <label><input type="checkbox" disabled={busy||!selected.length} checked={reviewed} onChange={event=>setReviewed(event.target.checked)}/>
          {note.trim()?'I reviewed these documents and confirm the resolution above.':'I reviewed the receipt and confirm the goods were returned to the receiver.'}
        </label>
        <small>The receipt stays with this load and its next invoice packet. Resolving this return releases only this hold. It sends no broker email.</small>
        <button type="button" className={css.confirm} disabled={busy||!selected.length||!reviewed} onClick={resolve}>
          {busy?'Saving…':'Confirm return resolved'}
        </button>
        {message&&<span role="status">{message}</span>}
      </>}
    </div>
  </details>;
}

export default function ReturnHolds({client,refresh,done,onReview}){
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
    {rows.map(row=><Hold key={row.id} row={failed?{...row,invoice_state:'unavailable'}:row} client={client} onReview={onReview} done={()=>{reload(n=>n+1);done?.();}}/>)}
  </>;
}
