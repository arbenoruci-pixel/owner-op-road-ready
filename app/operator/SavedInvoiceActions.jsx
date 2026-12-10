'use client';

import React,{useEffect,useRef,useState} from 'react';
import {usd} from './portalData.js';
import {deliveryState} from './companyBilling.js';
import {canEmailSavedInvoice,checkSavedInvoiceForEmail,createSavedInvoiceDraft,readSavedInvoice,savedInvoiceDraftReady,savedInvoiceOwner,savedInvoiceRecipient} from './savedInvoice.js';
import {canShareInvoiceFile,invoiceEmailCheckMs,invoiceEmailCheckValid,openInvoiceEmail} from './invoiceEmailHandoff.js';
import {downloadOriginal} from './CompanyDocumentViewer.jsx';
import css from './invoiceReview.module.css';

const draftMessages={
  preparing:'A draft is being prepared. Check again to open the same draft.',
  review:'Could not confirm the draft. Check Hotmail Drafts, or use the saved PDF below.',
  stale:'The invoice changed. Refresh it before preparing another draft.',
  denied:'Hotmail draft access is unavailable. You can share or download the verified PDF below.',
  unavailable:'Hotmail could not prepare the draft. You can share or download the PDF below.',
  retry:'Hotmail could not prepare the draft. Try again or use the PDF below.',
  invalid:'Hotmail could not prepare this attachment. Use the verified PDF below.',
  too_large:'This PDF is too large for a Hotmail draft here. Download or share the original PDF.',
};

export default function SavedInvoiceActions(props){
  const {load,doc}=props,billing=props.billing||{};
  const key=JSON.stringify([load.id,doc.id,doc.sha256,billing.load_id,billing.revision,billing.status,billing.source,
    billing.invoice_number,billing.invoice_total_cents,deliveryState(billing),billing.can_edit,billing.canConfirmDelivery]);
  return <SavedInvoicePanel key={key} {...props}/>;
}

function SavedInvoicePanel({client,load,doc,billing,onView,onRefresh,busy=false,single=false}){
  const [working,setWorking]=useState(''),[file,setFile]=useState(null),[problem,setProblem]=useState('');
  const [open,setOpen]=useState(false),[owner,setOwner]=useState(null),[accessError,setAccessError]=useState(''),[accessAttempt,retryAccess]=useState(0);
  const [emailDraft,setEmailDraft]=useState(null),[reopened,setReopened]=useState(false);
  const [until,setUntil]=useState(0),[check,setCheck]=useState('idle'),[notice,setNotice]=useState(''),[attempt,recheck]=useState(0);
  const lock=useRef(false),live=useRef(true),autoDraft=useRef(false),panel=useRef(null),draftGeneration=useRef(0);
  const canEmail=canEmailSavedInvoice(billing,load.id,owner===true);
  const ready=Boolean(file)&&check==='ready'&&invoiceEmailCheckValid(until);
  const shareable=canShareInvoiceFile(file);
  const recorded=billing?.status==='invoiced',delivery=deliveryState(billing);
  const number=billing?.invoice_number||'NEX-'+load.load_number;
  const subject='Narta Express LLC | Invoice '+number+' | Load '+load.load_number;
  const draftReady=canEmail&&check!=='error'&&emailDraft?.status==='ready';
  const outlook=recorded&&billing.source==='outlook';
  useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
  useEffect(()=>{
    let active=true,version=0;
    async function refreshAccess(){
      const current=++version,generation=draftGeneration.current;
      setOwner(null);setAccessError('');setEmailDraft(null);
      try{
        const [value,draft]=await Promise.all([savedInvoiceOwner(client,load.id),savedInvoiceDraftReady(client,load,doc,billing)]);
        if(!active||current!==version)return;
        setOwner(value);
        if(generation===draftGeneration.current)setEmailDraft(value?draft:null);
        if(value&&draft?.status==='ready')autoDraft.current=true;
      }catch(error){if(active&&current===version)setAccessError(error.message);}
    }
    const visibility=()=>{if(!document.hidden)refreshAccess();};
    refreshAccess();document.addEventListener('visibilitychange',visibility);
    return ()=>{active=false;version++;document.removeEventListener('visibilitychange',visibility);};
  },[client,load.id,doc.id,doc.sha256,billing?.revision,accessAttempt]);
  // Provider readiness expires. Refresh only its persisted verification while
  // visible; returning from Hotmail also removes sent or missing draft links.
  useEffect(()=>{
    if(!draftReady)return;
    const timer=setTimeout(()=>{if(!document.hidden)retryAccess(n=>n+1);},60000);
    return ()=>clearTimeout(timer);
  },[draftReady,emailDraft?.webLink,emailDraft?.checkedAt]);
  useEffect(()=>{
    if(open)panel.current?.scrollIntoView({block:'nearest'});
  },[open]);
  // Renew metadata/access while open so the final native-share tap keeps its
  // browser user gesture and never starts an asynchronous file download.
  useEffect(()=>{
    if(!open||!file||!canEmail){setUntil(0);setCheck('idle');return;}
    let active=true,version=0,timer;
    async function verify(){
      const current=++version;clearTimeout(timer);setUntil(0);
      if(document.hidden){setCheck('waiting');return;}
      setCheck('checking');
      try{
        await checkSavedInvoiceForEmail(client,load,doc,billing);
        if(!active||version!==current||document.hidden)return;
        setCheck('ready');setUntil(Date.now()+invoiceEmailCheckMs);
        timer=setTimeout(verify,invoiceEmailCheckMs-5000);
      }catch(error){if(active&&version===current){setCheck('error');setEmailDraft(null);setProblem(error.message);}}
    }
    const visibility=()=>{if(document.hidden){version++;clearTimeout(timer);setUntil(0);setCheck('waiting');}else verify();};
    verify();document.addEventListener('visibilitychange',visibility);
    return ()=>{active=false;version++;clearTimeout(timer);document.removeEventListener('visibilitychange',visibility);};
  },[client,load,doc,billing,open,file,canEmail,attempt]);

  async function checkedFile(){
    if(file){await checkSavedInvoiceForEmail(client,load,doc,billing);return file;}
    return readSavedInvoice(client,load,doc,{forEmail:true,billing});
  }
  async function prepare(action){
    if(lock.current||busy)return;
    lock.current=true;setWorking(action);setProblem('');setNotice('');
    if(action==='email')setOpen(true);
    try{
      const original=action==='download'?await readSavedInvoice(client,load,doc):await checkedFile();
      if(!live.current)return;
      if(action==='download')downloadOriginal(original);
      else {setFile(original);setUntil(Date.now()+invoiceEmailCheckMs);setCheck('ready');recheck(n=>n+1);}
    }catch(error){if(live.current){setCheck('error');setUntil(0);setEmailDraft(null);setProblem(error.message||'Could not open the saved invoice. Refresh and try again.');}}
    finally{lock.current=false;if(live.current)setWorking('');}
  }
  async function prepareDraft(previousClaimId){
    if(lock.current||busy||!canEmail||!outlook)return;
    lock.current=true;draftGeneration.current++;setWorking('draft');setOpen(true);setProblem('');setNotice('');
    try{
      const original=await checkedFile();
      if(!live.current)return;
      setFile(original);setCheck('ready');setUntil(Date.now()+invoiceEmailCheckMs);
      const result=await createSavedInvoiceDraft(client,load,doc,billing,{previousClaimId});
      if(!live.current)return;
      setEmailDraft(result);recheck(n=>n+1);
    }catch(error){if(live.current){setCheck('error');setUntil(0);setEmailDraft(null);setProblem(error.message||'Could not prepare this saved invoice.');}}
    finally{lock.current=false;if(live.current)setWorking('');}
  }
  // A verified failed delivery goes back to an unsent draft. Repeated page
  // loads reuse the same server claim; this never sends or changes billing.
  useEffect(()=>{
    if(delivery!=='failed'||!canEmail||!outlook||autoDraft.current||busy||working||lock.current)return;
    autoDraft.current=true;prepareDraft();
  },[delivery,canEmail,outlook,busy,working]);

  async function share(){
    if(lock.current||busy||!canEmail||!ready)return;
    lock.current=true;setWorking('share');setProblem('');
    try{
      await openInvoiceEmail({file,subject,attachments:[{id:'invoice',kind:'invoice',label:'Saved invoice PDF',file}]},{checkedUntil:until});
      if(live.current)setNotice('Sharing opened for this PDF. Send it in your email app and check the delivery result.');
    }catch(error){
      if(live.current&&error.name!=='AbortError')setProblem('Could not open file sharing. Download the PDF and attach it in Hotmail.');
    }finally{lock.current=false;if(live.current){setWorking('');setUntil(0);recheck(n=>n+1);}}
  }
  async function notReceived(){
    if(lock.current||busy||!canEmail||!outlook||reopened)return;
    lock.current=true;setWorking('status');setProblem('');
    try{
      await checkSavedInvoiceForEmail(client,load,doc,billing);
      const {data,error}=await client.rpc('rr_company_reopen_delivery',{p_load_id:load.id,p_expected_revision:billing.revision,
        p_reference:'Owner marked invoice '+number+' not received from the Resend invoice panel.'});
      if(error||data!==true)throw Error('Could not update delivery status. Refresh the invoice.');
      if(!live.current)return;
      setReopened(true);setNotice('Marked not received. Previous delivery evidence stays in the history.');
      onRefresh?.();
    }catch(error){if(live.current){setCheck('error');setUntil(0);setEmailDraft(null);setProblem(error.message);}}
    finally{lock.current=false;if(live.current)setWorking('');}
  }
  const disabled=busy||Boolean(working);
  const statusLabel=draftReady?'Draft · ready to resend':delivery==='failed'?'Delivery failed · prepare draft':null;
  return <div className={css.savedInvoice} aria-label={'Saved invoice '+doc.file_name} data-operator-update-pending={open||working?'true':undefined}>
    <div className={css.actions}>
      <button type="button" disabled={disabled} onClick={onView}>{single?'View existing invoice':'View '+doc.file_name}</button>
      <button type="button" disabled={disabled} onClick={()=>prepare('download')}>{working==='download'?'Preparing PDF…':'Download invoice PDF'}</button>
    </div>
    {canEmail&&<div className={css.actions}>
      <button className={css.primary} type="button" disabled={disabled} aria-expanded={open} onClick={()=>prepare('email')}>
        {working==='email'?'Checking saved PDF…':recorded?'Resend invoice':'Email invoice'}
      </button>
      {outlook&&!reopened&&<button type="button" disabled={disabled} onClick={notReceived}>{working==='status'?'Updating…':'Not received'}</button>}
    </div>}
    {statusLabel&&<strong className={css.draftState} data-ready={draftReady?'true':undefined} role="status">{statusLabel}</strong>}
    {accessError&&<><p role="alert">{accessError}</p><div className={css.actions}><button type="button" onClick={()=>retryAccess(n=>n+1)}>Check resend access</button></div></>}
    {open&&canEmail&&<div className={css.savedEmail} ref={panel}>
      <strong>{number} · {usd(billing.invoice_total_cents??load.gross_cents)}</strong>
      <small>This uses the existing invoice PDF and invoice number.</small>
      {delivery==='received'&&<small>A FirstLine receipt was recorded earlier. Resending creates another copy of the same invoice.</small>}
      <label>FirstLine email<input readOnly value={savedInvoiceRecipient} onFocus={e=>e.currentTarget.select()}/></label>
      <label>Email subject<input readOnly value={subject} onFocus={e=>e.currentTarget.select()}/></label>
      {outlook&&<>
        {draftReady?<>
          <a className={css.draftLink} href={emailDraft.webLink} target="_blank" rel="noopener noreferrer">Open draft in Hotmail</a>
          <small>Draft ready with the invoice PDF attached. Press Send in Hotmail.</small>
        </>:emailDraft?.status==='needs_connection'?<>
          <small>Hotmail needs permission to attach the PDF. The email sharing and download options remain available.</small>
          <a href={emailDraft.connectUrl} target="_blank" rel="noopener noreferrer">Connect Hotmail for attachments</a>
          <button className={css.primary} type="button" disabled={disabled||!ready} onClick={()=>prepareDraft()}>Check Hotmail again</button>
        </>:emailDraft?.status==='previous_sent'?<>
          <small>The earlier draft was sent. Create another copy if you still need to resend.</small>
          <button className={css.primary} type="button" disabled={disabled||!ready} onClick={()=>prepareDraft(emailDraft.previousClaimId)}>Create another resend draft</button>
        </>:<>
          {emailDraft&&<small>{draftMessages[emailDraft.status]||draftMessages.review}</small>}
          <button className={css.primary} type="button" disabled={disabled||!ready} onClick={()=>prepareDraft()}>
            {working==='draft'?'Preparing Hotmail draft…':'Prepare resend in Hotmail'}
          </button>
        </>}
      </>}
      {file&&shareable&&<button className={css.primary} type="button" disabled={disabled||!ready} onClick={share}>{working==='share'?'Opening…':'Share by email'}</button>}
      {file&&<small>{shareable?'Share by email attaches this PDF through Mail or Outlook. Use the FirstLine address above.':'Download the PDF and attach it in Hotmail.'}</small>}
      {check==='checking'&&<small role="status">Checking the saved invoice and current access…</small>}
      {check==='error'&&<div className={css.actions}><button type="button" disabled={disabled} onClick={()=>prepare('email')}>Check saved invoice again</button></div>}
      <a href="https://outlook.live.com/mail/0/inbox" target="_blank" rel="noopener noreferrer">Open Hotmail</a>
      <div className={css.actions}><button type="button" disabled={disabled} onClick={()=>setOpen(false)}>Close resend options</button></div>
    </div>}
    {notice&&<small role="status">{notice}</small>}
    {problem&&<p role="alert">{problem}</p>}
  </div>;
}
