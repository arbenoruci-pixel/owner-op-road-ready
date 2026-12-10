'use client';

import React,{useEffect,useRef,useState} from 'react';
import {canEmailSavedInvoice,readSavedInvoice,savedInvoiceRecipient} from './savedInvoice.js';
import {canShareInvoiceFile,invoiceEmailCheckMs,invoiceEmailCheckValid,openInvoiceEmail} from './invoiceEmailHandoff.js';
import {downloadOriginal} from './CompanyDocumentViewer.jsx';
import css from './invoiceReview.module.css';

export default function SavedInvoiceActions({client,load,doc,billing,onView,busy=false,single=false}){
  const [working,setWorking]=useState(''),[file,setFile]=useState(null),[problem,setProblem]=useState('');
  const [until,setUntil]=useState(0),[notice,setNotice]=useState('');
  const lock=useRef(false),live=useRef(true);
  const canEmail=canEmailSavedInvoice(billing,load.id);
  const ready=Boolean(file)&&invoiceEmailCheckValid(until);
  const shareable=canShareInvoiceFile(file);
  const number=billing?.invoice_number||'NEX-'+load.load_number;
  const subject='Narta Express LLC | Invoice '+number+' | Load '+load.load_number;
  useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
  useEffect(()=>{
    if(!until)return;
    const expire=()=>setUntil(0);
    const timer=setTimeout(expire,Math.max(0,until-Date.now()));
    const hide=()=>{if(document.hidden)expire();};
    document.addEventListener('visibilitychange',hide);
    return ()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',hide);};
  },[until]);
  async function prepare(action){
    if(lock.current||busy)return;
    lock.current=true;setWorking(action);setProblem('');setNotice('');setUntil(0);
    try{
      const original=await readSavedInvoice(client,load,doc,{forEmail:action==='email',billing});
      if(!live.current)return;
      setFile(original);
      if(action==='download')downloadOriginal(original);
      else setUntil(Date.now()+invoiceEmailCheckMs);
    }catch(error){if(live.current)setProblem(error.message||'Could not open the saved invoice. Refresh and try again.');}
    finally{lock.current=false;if(live.current)setWorking('');}
  }
  async function share(){
    if(lock.current||busy||!canEmail||!ready)return;
    lock.current=true;setWorking('share');setProblem('');
    try{
      await openInvoiceEmail({file,subject,attachments:[{id:'invoice',kind:'invoice',label:'Saved invoice PDF',file}]},{checkedUntil:until});
      if(live.current)setNotice('PDF shared. Check Hotmail and FirstLine for the delivery result.');
    }catch(error){
      if(live.current&&error.name!=='AbortError')setProblem('Could not open file sharing. Download the PDF and attach it in Hotmail.');
    }finally{lock.current=false;if(live.current){setWorking('');setUntil(0);}}
  }
  const disabled=busy||Boolean(working);
  return <div className={css.savedInvoice} aria-label={'Saved invoice '+doc.file_name}>
    <div className={css.actions}>
      <button className={css.primary} type="button" disabled={disabled} onClick={onView}>{single?'View existing invoice':'View '+doc.file_name}</button>
      <button type="button" disabled={disabled} onClick={()=>prepare('download')}>{working==='download'?'Preparing PDF…':'Download invoice PDF'}</button>
    </div>
    {canEmail&&<>
      <small>Use the saved invoice PDF. Check Hotmail for a later FirstLine receipt before sending.</small>
      {!ready?<div className={css.actions}><button type="button" disabled={disabled} onClick={()=>prepare('email')}>
        {working==='email'?'Checking saved PDF…':'Prepare email with saved PDF'}
      </button></div>:<div className={css.savedEmail}>
        <label>FirstLine email<input readOnly value={savedInvoiceRecipient} onFocus={e=>e.currentTarget.select()}/></label>
        <label>Email subject<input readOnly value={subject} onFocus={e=>e.currentTarget.select()}/></label>
        <small>{shareable?'Choose Mail or Outlook in the share menu and use the FirstLine address above.':'Download the invoice PDF, then attach it in Hotmail.'}</small>
        {shareable&&<button className={css.primary} type="button" disabled={disabled} onClick={share}>{working==='share'?'Opening…':'Share invoice PDF'}</button>}
        <a href="https://outlook.live.com/mail/0/inbox" target="_blank" rel="noopener noreferrer">Open Hotmail</a>
      </div>}
    </>}
    {notice&&<small role="status">{notice}</small>}
    {problem&&<p role="alert">{problem}</p>}
  </div>;
}
