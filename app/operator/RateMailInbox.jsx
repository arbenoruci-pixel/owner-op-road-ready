'use client';
import React,{useEffect,useRef,useState} from 'react';
import s from './brokerRequirementsReview.module.css';
import {verifiedRateOriginal} from './rateMailOriginal.js';

export default function RateMailInbox({client,onOpen}){
  const [state,setState]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(null),[notice,setNotice]=useState('');
  const active=useRef(false),lock=useRef(false);
  async function refresh(){
    try{
      const {data,error}=await client.rpc('rr_company_rate_mail_inbox');
      if(error||!data||!Array.isArray(data.files))throw Error('Rate confirmation inbox is unavailable.');
      if(active.current){setState(data);setError('');}
    }catch(e){if(active.current)setError(e.message);}
  }
  useEffect(()=>{
    active.current=true;void refresh();
    const timer=setInterval(()=>{if(document.visibilityState==='visible')void refresh();},120000);
    return()=>{active.current=false;clearInterval(timer);};
  },[client]);
  async function open(row){
    if(lock.current||!state?.enabled)return;
    lock.current=true;setBusy(row.id);setNotice('');setError('');
    try{
      const {data,error,response}=await client.functions.invoke('rr-broker-watch',{body:{action:'rate-pdf',fileId:row.id},timeout:55000});
      if(!active.current)return;
      if(error)throw Error('The email attachment could not be retrieved. Check the original Outlook message.');
      if(data?.alreadyFiled){setNotice('This exact PDF is already filed'+(data.loadNumber?' on load #'+data.loadNumber:'')+'. No duplicate was created.');await refresh();return;}
      if(!await verifiedRateOriginal(data,row.size,response))throw Error('The original PDF could not be verified. Open the original email.');
      const file=new File([data],row.name,{type:'application/pdf'});
      if(active.current)onOpen(file,row.id);
    }catch(e){if(active.current)setError(e.message);}
    finally{lock.current=false;if(active.current)setBusy(null);}
  }
  const rows=state?.files||[];
  return <section className={s.review} aria-label="Incoming rate confirmations">
    <div className={s.actions}><strong>Incoming Rate Cons</strong><small>{state?.total||0} awaiting review</small>
      <button type="button" disabled={!!busy} onClick={refresh}>Refresh</button></div>
    <small>Automatically finds possible rate confirmations in Hotmail. Opens the original in Smart Reader; dispatch confirms every assignment.</small>
    {!state&&!error&&<p role="status">Checking the Rate Con inbox…</p>}
    {state&&!state.enabled&&<small>Broker Watch is off. Enable it in Company Inbox to collect new emails.</small>}
    {state?.pendingMessages>0&&<small>{state.pendingMessages} matching emails still being checked for PDFs.</small>}
    {error&&<p role="alert" className={s.warning}>{error}</p>}
    {notice&&<p role="status">{notice}</p>}
    {state&&state.enabled&&!rows.length&&!state.pendingMessages&&<small>No new PDF candidates found.</small>}
    {rows.map(row=><article className={s.source} key={row.id}>
      <strong>{row.name}</strong><p>{row.subject}</p><small>{row.sender} · {new Date(row.receivedAt).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT</small>
      <button type="button" disabled={!!busy||!state.enabled} onClick={()=>open(row)}>{busy===row.id?'Retrieving original…':'Review & auto-fill'}</button>
    </article>)}
    {state?.total>rows.length&&<small>Showing the 50 most recent candidates. Review them before checking older items.</small>}
    {rows.length>1&&<small>Multiple documents remain separate. For a TQL rate and matching driver instructions, use the existing two-PDF import when necessary.</small>}
  </section>;
}
