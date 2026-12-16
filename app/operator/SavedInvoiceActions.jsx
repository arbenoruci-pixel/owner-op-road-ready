'use client';

import React,{useEffect,useRef,useState} from 'react';
import {usd} from './portalData.js';
import {reconciliationInfo} from './invoiceReconciliation.js';
import {deliveryState} from './companyBilling.js';
import {canEmailSavedInvoice,checkSavedInvoiceForEmail,createSavedInvoiceDraft,readSavedInvoice,savedInvoiceDraftReady,savedInvoiceOwner,savedInvoiceRecipient,canReviewSavedRate,readSavedRateRevision,checkSavedRateForEmail,readSavedInvoiceWithRate} from './savedInvoice.js';
import {canShareInvoiceFiles,invoiceEmailCheckMs,invoiceEmailCheckValid,openInvoiceEmail} from './invoiceEmailHandoff.js';
import CompanyDocumentViewer,{downloadOriginal} from './CompanyDocumentViewer.jsx';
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
    billing.invoice_number,billing.invoice_total_cents,deliveryState(billing),billing.reconciliation?.recognizedAt,billing.can_edit,billing.canConfirmDelivery,props.ratecon?.id,props.ratecon?.sha256]);
  return <SavedInvoicePanel key={key} {...props}/>;
}

function SavedInvoicePanel({client,load,doc,billing,ratecon,onView,onRefresh,busy=false,single=false}){
  const [working,setWorking]=useState(''),[file,setFile]=useState(null),[problem,setProblem]=useState('');
  const [rateMeta,setRateMeta]=useState(null),[rateFile,setRateFile]=useState(null),[rateViewing,setRateViewing]=useState(false);
  const rateKey=useRef(null);
  const [open,setOpen]=useState(false),[owner,setOwner]=useState(null),[accessError,setAccessError]=useState(''),[accessAttempt,retryAccess]=useState(0);
  const [emailDraft,setEmailDraft]=useState(null),[reopened,setReopened]=useState(false);
  const [domain,setDomain]=useState({ready:null,state:'checking'}),[domainAttempt,setDomainAttempt]=useState(false);
  const [until,setUntil]=useState(0),[check,setCheck]=useState('idle'),[notice,setNotice]=useState(''),[attempt,recheck]=useState(0);
  const lock=useRef(false),live=useRef(true),autoOpen=useRef(false),autoDraft=useRef(false),panel=useRef(null),draftGeneration=useRef(0);
  const rateRequired=canReviewSavedRate(load,billing,doc,ratecon);
  const updatedRate=rateRequired&&rateMeta?.corrected===true;
  const [replyReviewed,setReplyReviewed]=useState(false);
  const eligible=canEmailSavedInvoice(billing,load.id,owner===true)&&(!rateRequired||Boolean(rateMeta));
  const checkReply=eligible&&reconciliationInfo(billing)?.receipt==='recognized'&&!replyReviewed;
  const canEmail=eligible&&!checkReply;
  const ready=Boolean(file)&&(!updatedRate||Boolean(rateFile))&&check==='ready'&&invoiceEmailCheckValid(until);
  const shareable=canShareInvoiceFiles(updatedRate?[file,rateFile]:[file]);
  const verifyAccess=()=>rateRequired?checkSavedRateForEmail(client,load,doc,billing,ratecon,rateMeta):
    checkSavedInvoiceForEmail(client,load,doc,billing);
  const recorded=billing?.status==='invoiced',delivery=deliveryState(billing);
  const number=billing?.invoice_number||'NEX-'+load.load_number;
  const subject='Narta Express LLC | Invoice '+number+' | Load '+load.load_number;
  const draftReady=canEmail&&!updatedRate&&check!=='error'&&emailDraft?.status==='ready';
  const outlook=recorded&&billing.source==='outlook';
  const domainPath=outlook&&domain.ready!==false;
  const domainCanSend=canEmail&&domain.ready===true&&domain.state==='none'&&delivery==='failed'&&!domainAttempt;
  useEffect(()=>{live.current=true;return ()=>{live.current=false;};},[]);
  useEffect(()=>{
    let active=true,version=0;
    async function refreshAccess(){
      const current=++version,generation=draftGeneration.current;
      setOwner(null);setAccessError('');setEmailDraft(null);setRateMeta(null);setDomain({ready:null,state:'checking'});
      try{
        const value=await savedInvoiceOwner(client,load.id);
        const rate=value&&rateRequired?await readSavedRateRevision(client,load,ratecon):null;
        const [sender,attemptState]=value&&outlook?await Promise.all([client.rpc('rr_company_resend_invoice_ready'),client.rpc('rr_company_saved_domain_resend_state',{p_load_id:load.id})]):[{data:false},{data:'none'}];
        const domainReady=sender.error?null:sender.data===true;
        const domainState=attemptState.error?'unavailable':attemptState.data;
        const draft=value&&!rate?.corrected&&domainReady===false?await savedInvoiceDraftReady(client,load,doc,billing):null;
        if(!active||current!==version)return;
        const key=JSON.stringify(rate);
        if(rateKey.current!==key){setFile(null);setRateFile(null);setRateViewing(false);setUntil(0);setCheck('idle');}
        rateKey.current=key;setRateMeta(rate);setOwner(value);setDomain({ready:domainReady,state:domainState});
        if(generation===draftGeneration.current)setEmailDraft(value?draft:null);
        if(value&&draft?.status==='ready')autoDraft.current=true;
      }catch(error){if(active&&current===version)setAccessError(error.message);}
    }
    const visibility=()=>{if(!document.hidden)refreshAccess();};
    refreshAccess();document.addEventListener('visibilitychange',visibility);
    return ()=>{active=false;version++;document.removeEventListener('visibilitychange',visibility);};
  },[client,load.id,doc.id,doc.sha256,billing?.revision,rateRequired,ratecon?.id,ratecon?.sha256,accessAttempt,outlook]);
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
        await verifyAccess();
        if(!active||version!==current||document.hidden)return;
        setCheck('ready');setUntil(Date.now()+invoiceEmailCheckMs);
        timer=setTimeout(verify,invoiceEmailCheckMs-5000);
      }catch(error){if(active&&version===current){setCheck('error');setEmailDraft(null);setProblem(error.message);}}
    }
    const visibility=()=>{if(document.hidden){version++;clearTimeout(timer);setUntil(0);setCheck('waiting');}else verify();};
    verify();document.addEventListener('visibilitychange',visibility);
    return ()=>{active=false;version++;clearTimeout(timer);document.removeEventListener('visibilitychange',visibility);};
  },[client,load,doc,billing,open,file,canEmail,attempt,rateMeta,ratecon,rateRequired]);

  async function checkedFile(){
    if(file){await verifyAccess();return file;}
    const original=await readSavedInvoice(client,load,doc,{forEmail:true,billing});
    if(rateRequired)await verifyAccess();
    return original;
  }
  async function prepare(action){
    if(lock.current||busy)return;
    lock.current=true;setWorking(action);setProblem('');setNotice('');
    if(action==='email')setOpen(true);
    try{
      // Domain resend uses the archived server bytes; do not wait for a browser download.
      if(action==='email'&&domainPath){await verifyAccess();return;}
      if(action==='email'&&updatedRate){
        const bundle=await readSavedInvoiceWithRate(client,load,doc,billing,ratecon,rateMeta);
        if(!live.current)return;
        setFile(bundle.file);setRateFile(bundle.rateFile);
        setUntil(Date.now()+invoiceEmailCheckMs);setCheck('ready');recheck(n=>n+1);
      }else{
        const original=action==='download'?await readSavedInvoice(client,load,doc):await checkedFile();
        if(!live.current)return;
        if(action==='download')downloadOriginal(original);
        else {setFile(original);setRateFile(null);setUntil(Date.now()+invoiceEmailCheckMs);setCheck('ready');recheck(n=>n+1);}
      }
    }catch(error){if(live.current){setCheck('error');setUntil(0);setEmailDraft(null);setProblem(error.message||'Could not open the saved invoice. Refresh and try again.');}}
    finally{lock.current=false;if(live.current)setWorking('');}
  }
  async function prepareDraft(previousClaimId){
    if(lock.current||busy||!canEmail||!outlook||updatedRate||domain.ready!==false)return;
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
  // Show the existing failed-invoice recovery controls automatically. This
  // opening step only reads the saved invoice and verifies current access.
  useEffect(()=>{
    if(delivery!=='failed'||!canEmail||autoOpen.current||busy||working||lock.current)return;
    autoOpen.current=true;void prepare('email');
  },[delivery,canEmail,busy,working,domain.ready]);
  // Preserve the existing unsent Hotmail-draft recovery when domain sending is
  // unavailable. Repeated openings reuse its claim and never submit an email.
  useEffect(()=>{
    if(delivery!=='failed'||!canEmail||!outlook||updatedRate||domain.ready!==false||autoDraft.current||busy||working||lock.current)return;
    autoDraft.current=true;prepareDraft();
  },[delivery,canEmail,outlook,updatedRate,busy,working,domain.ready]);

  async function share(){
    if(lock.current||busy||!canEmail||!ready)return;
    lock.current=true;setWorking('share');setProblem('');
    try{
      const attachments=[{id:'invoice',kind:'invoice',label:'Saved invoice PDF',file}];
      if(updatedRate)attachments.push({id:'ratecon',kind:'ratecon',label:'Updated Rate Confirmation (use this copy)',file:rateFile});
      await openInvoiceEmail({file,subject,attachments},{checkedUntil:until});
      if(live.current)setNotice(updatedRate?'Sharing opened with the invoice and updated RateCon. Use FirstLine as recipient and check the delivery result.':'Sharing opened for this PDF. Send it in your email app and check the delivery result.');
    }catch(error){
      if(live.current&&error.name!=='AbortError')setProblem('Could not open file sharing. Download the PDF and attach it in Hotmail.');
    }finally{lock.current=false;if(live.current){setWorking('');setUntil(0);recheck(n=>n+1);}}
  }
  async function sendDomain(){
    if(lock.current||busy||!domainCanSend)return;
    lock.current=true;setWorking('domain');setProblem('');setNotice('');
    try{
      await verifyAccess();
      setDomainAttempt(true);
      const {data,error}=await client.functions.invoke('rr-company-packet-send',{body:{mode:'resend_saved',approved:true,
        loadId:load.id,documentId:doc.id,revision:billing.revision,sha256:doc.sha256,
        rate:updatedRate?{id:ratecon.id,revision:rateMeta.revision,sha256:rateMeta.sha256}:null}});
      if(error||!data||data.status!=='submitted')throw Error('Could not confirm submission. Check the existing invoice and provider activity before retrying. No second send was started.');
      if(live.current){setDomain({ready:true,state:'submitted'});setNotice('Submitted from docs@nartaexpress.com. Waiting for FirstLine receipt. Do not send the old Hotmail draft.');onRefresh?.();}
    }catch(error){if(live.current)setProblem(error.message||'Submission requires review. Do not resend automatically.');}
    finally{lock.current=false;if(live.current)setWorking('');}
  }
  async function checkDomainAttempt(){
    if(lock.current||busy||!outlook||!canEmail)return;
    lock.current=true;setWorking('domain-check');setProblem('');setNotice('');
    try{
      await verifyAccess();
      const [sender,state]=await Promise.all([client.rpc('rr_company_resend_invoice_ready'),client.rpc('rr_company_saved_domain_resend_state',{p_load_id:load.id})]);
      if(sender.error||state.error||!['none','sending','review','submitted'].includes(state.data))throw Error('Could not verify the prior submission.');
      if(!live.current)return;
      setDomain({ready:sender.data===true,state:state.data});
      if(state.data==='none'){
        setDomainAttempt(false);
        setNotice('No domain submission was recorded. If delivery still failed, you may submit the original invoice once.');
      }else setNotice(state.data==='submitted'?'Submitted from the verified email. Await FirstLine receipt.':'Existing submission requires review. Do not send another copy.');
    }catch(error){if(live.current)setProblem(error.message||'Could not verify the resend status.');}
    finally{lock.current=false;if(live.current)setWorking('');}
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
  const statusLabel=domainPath?(domain.state==='submitted'?'Domain resend submitted · awaiting receipt':domain.state==='sending'||domain.state==='review'?'Domain resend · review existing submission':delivery==='failed'?'Invoice email failed · verified domain resend':null):updatedRate?'Updated RateCon · ready for resend':draftReady?'Draft · ready to resend':delivery==='failed'?'Invoice email failed · prepare draft':null;
  return <div className={css.savedInvoice} aria-label={'Saved invoice '+doc.file_name} data-operator-update-pending={open||working?'true':undefined}>
    <div className={css.actions}>
      <button type="button" disabled={disabled} onClick={onView}>{single?'View existing invoice':'View '+doc.file_name}</button>
      <button type="button" disabled={disabled} onClick={()=>prepare('download')}>{working==='download'?'Preparing PDF…':'Download invoice PDF'}</button>
    </div>
    {checkReply&&<div className={css.actions}>
      <small>FirstLine reply found. Check the original before attempting another copy.</small>
      <a href="https://outlook.live.com/mail/0/inbox" target="_blank" rel="noopener noreferrer">Verify in Outlook</a>
      <button type="button" disabled={disabled} onClick={()=>{autoDraft.current=true;setReplyReviewed(true);}}>I checked the reply · show options</button>
    </div>}
    {canEmail&&<div className={css.actions}>
      {!(open&&domainPath)&&<button className={css.primary} type="button" disabled={disabled} aria-expanded={open} onClick={()=>prepare('email')}>
        {working==='email'?'Checking saved PDF…':recorded?'Resend invoice':'Email invoice'}
      </button>}
      {outlook&&!reopened&&!domainAttempt&&domain.state!=='sending'&&domain.state!=='review'&&<button type="button" disabled={disabled} onClick={notReceived}>{working==='status'?'Updating…':'Not received'}</button>}
    </div>}
    {statusLabel&&!checkReply&&delivery!=='received'&&<strong className={css.draftState} data-ready={draftReady?'true':undefined} role="status">{statusLabel}</strong>}
    {accessError&&<><p role="alert">{accessError}</p><div className={css.actions}><button type="button" onClick={()=>retryAccess(n=>n+1)}>Check resend access</button></div></>}
    {open&&canEmail&&<div className={css.savedEmail} ref={panel}>
      <strong>{number} · {usd(billing.invoice_total_cents??load.gross_cents)}</strong>
      <small>{updatedRate?'Same invoice number and amount. The updated RateCon is a second attachment; do not send the older Hotmail draft.':'This uses the existing invoice PDF and invoice number.'}</small>
      {delivery==='received'&&<small>A FirstLine receipt was recorded earlier. Resending creates another copy of the same invoice.</small>}
      <label>FirstLine email<input readOnly value={savedInvoiceRecipient} onFocus={e=>e.currentTarget.select()}/></label>
      <label>Email subject<input readOnly value={subject} onFocus={e=>e.currentTarget.select()}/></label>
      {domainPath&&<>
        <small>From: docs@nartaexpress.com · CC / Reply-To: nartaexpress@hotmail.com</small>
        {domainCanSend?<><small>Send the same invoice once, including the updated signed RateCon if needed. The server verifies the archived PDFs before submitting. Do not send the older Hotmail draft.</small>
          <button className={css.primary} type="button" disabled={disabled} onClick={()=>void sendDomain()}>{working==='domain'?'Submitting…':'Send invoice to FirstLine'}</button></>:<><small>{domain.state==='submitted'?'Already submitted from docs@nartaexpress.com. Check for FirstLine receipt.':domain.state==='review'||domain.state==='sending'||domainAttempt?'Existing submission needs verification. Do not send another copy.':domain.ready!==true||domain.state==='unavailable'?'Checking verified sender and prior submission…':'Confirm a failed delivery before resending.'}</small>
          {domain.state!=='submitted'&&<button type="button" disabled={disabled} onClick={()=>void checkDomainAttempt()}>{working==='domain-check'?'Checking…':'Check resend status'}</button>}
        </>}
      </>}
      {outlook&&!updatedRate&&!domainPath&&<>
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
      {updatedRate&&rateFile&&<div className={css.actions}>
        <button type="button" disabled={disabled} onClick={()=>setRateViewing(true)}>View updated RateCon</button>
        <button type="button" disabled={disabled||!ready} onClick={()=>downloadOriginal(rateFile)}>Download updated RateCon</button>
      </div>}
      {rateViewing&&rateFile&&<CompanyDocumentViewer previewOnly file={rateFile} onClose={()=>setRateViewing(false)}/>}
      {!domainPath&&file&&shareable&&<button className={css.primary} type="button" disabled={disabled||!ready} onClick={share}>{working==='share'?'Opening…':updatedRate?'Share invoice & updated RateCon':'Share by email'}</button>}
      {!domainPath&&file&&<small>{updatedRate?(shareable?'Both files will be shared through Mail or Outlook. Use the FirstLine address above.':'Download the invoice and updated RateCon, then attach both in Hotmail.'):(shareable?'Share by email attaches this PDF through Mail or Outlook. Use the FirstLine address above.':'Download the PDF and attach it in Hotmail.')}</small>}
      {check==='checking'&&<small role="status">Checking the saved invoice and current access…</small>}
      {check==='error'&&!domainPath&&<div className={css.actions}><button type="button" disabled={disabled} onClick={()=>prepare('email')}>Check saved invoice again</button></div>}
      {!domainPath&&<a href="https://outlook.live.com/mail/0/inbox" target="_blank" rel="noopener noreferrer">Open Hotmail</a>}
      <div className={css.actions}><button type="button" disabled={disabled} onClick={()=>setOpen(false)}>Close resend options</button></div>
    </div>}
    {notice&&<small role="status">{notice}</small>}
    {problem&&<p role="alert">{problem}</p>}
  </div>;
}
