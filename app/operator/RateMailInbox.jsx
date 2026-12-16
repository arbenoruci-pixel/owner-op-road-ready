'use client';
import React,{useEffect,useRef,useState} from 'react';
import s from './brokerRequirementsReview.module.css';
import ui from './companyRateImport.module.css';
import {verifiedRateOriginal} from './rateMailOriginal.js';
import {inboxView,reviewSummary} from './rateMailReview.js';

function Candidate({row,busy,enabled,onOpen}){
  const {heading,reason,driver,route}=reviewSummary(row);
  return <article className={s.source}>
    <strong>{heading||row.subject}</strong>
    {reason&&<span className={ui.reason} data-review={row.autoState==='review'}>{reason}</span>}
    {route&&<p>{route}</p>}
    {driver&&<p>Driver on PDF · {driver}</p>}
    {heading&&<small>{row.subject}</small>}
    <small>{row.sender} · {new Date(row.receivedAt).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT</small>
    <p>{row.name}</p>
    <button type="button" disabled={!!busy||!enabled} onClick={()=>onOpen(row)}>{busy===row.id?'Retrieving original…':'Review & auto-fill'}</button>
  </article>;
}

export default function RateMailInbox({client,onOpen}){
  const [state,setState]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(null),[notice,setNotice]=useState('');
  const [expanded,setExpanded]=useState(false);
  const active=useRef(false),lock=useRef(false),sequence=useRef(0);
  async function refresh(){
    const request=++sequence.current;
    try{
      const {data,error}=await client.rpc('rr_company_rate_mail_inbox');
      if(error||!data||!Array.isArray(data.files))throw Error();
      if(active.current&&request===sequence.current){setState(data);setError('');}
    }catch{
      if(active.current&&request===sequence.current)setError('Could not refresh incoming rate confirmations. Check Outlook or retry.');
    }
  }
  useEffect(()=>{
    active.current=true;void refresh();
    function visible(){if(document.visibilityState==='visible'&&!lock.current)void refresh();}
    const timer=setInterval(visible,120000);
    document.addEventListener('visibilitychange',visible);
    return()=>{active.current=false;sequence.current++;clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[client]);
  async function open(row){
    if(lock.current||!state?.enabled)return;
    lock.current=true;setBusy(row.id);setNotice('');
    try{
      const {data,error,response}=await client.functions.invoke('rr-broker-watch',{body:{action:'rate-pdf',fileId:row.id},timeout:55000});
      if(!active.current)return;
      if(data?.alreadyFiled||error?.context?.status===409||response?.status===409){
        setNotice(data?.alreadyFiled?'This PDF is already filed'+(data.loadNumber?' on load #'+data.loadNumber:'')+'.':
          'This PDF has changed or may already be on file. Check the load and original in Outlook before assigning.');
        await refresh();return;
      }
      if(error)throw Error('The email attachment could not be retrieved. Check the original Outlook message.');
      if(!await verifiedRateOriginal(data,row.size,response))throw Error('The original PDF could not be verified. Open the original email.');
      const file=new File([data],row.name,{type:'application/pdf'});
      if(active.current)onOpen(file,row);
    }catch(e){if(active.current)setNotice(e.message||'Check the original in Outlook.');}
    finally{lock.current=false;if(active.current)setBusy(null);}
  }
  const {rows,total,status}=inboxView(state,error);
  return <details className={ui.queue} onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary><span>Incoming Rate Cons</span>
      <span role="status" data-attention={Boolean(total||error)}>{status}</span>
    </summary>
    {expanded&&<section className={s.review} aria-label="Incoming rate confirmations">
      <div className={s.actions}><small>Review the original PDF before assigning a driver.</small>
        <button type="button" disabled={!!busy} onClick={()=>{setNotice('');void refresh();}}>Refresh</button></div>
      {state&&!state.enabled&&<small>Broker Watch is off. Enable it in Company Control or import a PDF manually.</small>}
      {state?.pendingMessages>0&&<small>Checking {state.pendingMessages} more {state.pendingMessages===1?'email':'emails'} for PDFs.</small>}
      {error&&<p role="alert" className={s.warning}>{error}</p>}
      {notice&&<p role="status">{notice}</p>}
      {state?.enabled&&!rows.length&&!state.pendingMessages&&!error&&<small>No PDFs waiting for review.</small>}
      {rows.length>1&&<small>For a TQL rate and separate driver instructions, use Import rate confirmation and select both PDFs together.</small>}
      {rows.length>0&&<div className={ui.queueList} tabIndex={0} role="region" aria-label="Pending rate confirmations">
        {rows.map(row=><Candidate key={row.id} row={row} busy={busy} enabled={state.enabled} onOpen={open}/>)}
      </div>}
      {total>rows.length&&<small>Showing {rows.length} of {total} PDFs. More appear as you file these.</small>}
    </section>}
  </details>;
}
