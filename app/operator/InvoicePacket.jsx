'use client';

import React,{useEffect,useRef,useState} from 'react';
import {rows,usd} from './portalData.js';
import {chicagoDay} from './financials.js';
import {readBillingIds} from './companyBilling.js';
import {canPrepareDraft} from './officeInvoices.js';
import {invoiceSource,sendInvoice,canStart,packetStatus,mailLimit} from './invoiceWizard.js';
import {canShareInvoiceFile,canShareInvoiceFiles,invoiceEmailCheckMs,invoiceEmailCheckValid,openInvoiceEmail,
  selectedInvoiceAttachments,createInvoiceEmailDraft,recoverFailedInvoiceEmail} from './invoiceEmailHandoff.js';
import CompanyDocumentViewer,{downloadOriginal} from './CompanyDocumentViewer.jsx';
import CompanyBilling from './CompanyBilling.jsx';
import FirstLineDelivery from './FirstLineDelivery.jsx';
import {automaticInvoiceState,readAutomaticInvoice,automaticInvoiceReasons,automaticInvoiceHold} from './invoiceAutomationReview.js';
import css from './invoicePacket.module.css';
import {readInvoiceSupplements,mergeInvoiceSupplements} from './invoiceSupplements.js';

const fields=['id','status','gross_cents','broker_name','load_number','billing_channel','load_type',
  'actual_delivery_date','final_pod_id','pickup_address','delivery_address','cancelled_at'];
const snapshot=load=>fields.map(key=>load[key]??null);
const identity=doc=>[doc.id,doc.load_id,doc.kind,doc.sha256,doc.byte_size,doc.mime_type,doc.is_ready,doc.is_current];
const evidence=draft=>[draft.draft_id,draft.updated_at,draft.gross_cents,draft.broker_name,draft.load_number,
  draft.deliveries.total,draft.deliveries.covered.map(s=>[s.delivery,s.document_id]).sort(),
  draft.notifications.map(d=>[d.document_id,d.sha256,d.review_status,d.verified_for_billing,d.addendum]).sort()];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const changed='The invoice or a document changed. Refresh before sharing.';

async function checkCurrent(client,load,draft,packet,requireAutomatic=false){
  const id=load.id;
  const automation=await readAutomaticInvoice(client,id);
  if(automation?.manual_allowed===false||(requireAutomatic&&!automation))throw Error(automaticInvoiceHold);
  const [[billing],fresh,trip,currentDocs,supplements]=await Promise.all([
    readBillingIds(client,[id]),
    client.rpc('rr_lease_pod_invoice_drafts',{p_after_load_id:null,p_limit:1,p_load_id:id}),
    client.from('rr_lease_loads').select(fields.join(',')).eq('id',id).single(),
    rows(client.from('rr_lease_documents').select('id,load_id,kind,sha256,byte_size,mime_type,is_ready,is_current')
      .eq('load_id',id).eq('is_current',true).in('kind',['ratecon','pod','invoice','supporting','expense'])),
    readInvoiceSupplements(client,id),
  ]);
  const available=mergeInvoiceSupplements(currentDocs,supplements);
  if(!same(supplements.map(d=>d.id).sort(),packet.sources.filter(s=>s.doc.invoice_supplement).map(s=>s.doc.id).sort()))throw Error(changed);
  const next=fresh.data?.[0];
  const prior=await packetStatus(client,id);
  if(!canStart(prior))throw Error(changed);
  if(fresh.error||trip.error||!trip.data||!same(snapshot(load),snapshot(trip.data))||
    !canPrepareDraft(next,billing)||next.load_id!==id||!same(evidence(next),evidence(draft))||
    billing.revision!==draft.officeBilling.revision||billing.invoice_number||
    available.filter(d=>d.kind==='ratecon').length!==1||available.some(d=>d.kind==='invoice')||
    packet.date!==chicagoDay())throw Error(changed);
  for(let i=0;i<packet.sources.length;i+=4){
    await Promise.all(packet.sources.slice(i,i+4).map(async({doc,revision})=>{
      if(doc.localFile)return;
      const current=available.find(d=>d.id===doc.id);
      if(!current||!same(identity(current),identity(doc)))throw Error(changed);
      if(doc.kind==='expense'||doc.invoice_supplement===true)return;
      const answer=await client.rpc('rr_company_scan_read',{p_document_id:doc.id});
      if(answer.error||answer.data?.revision!==revision)throw Error(changed);
    }));
  }
}

export default function InvoicePacket(props){
  const {load,draft,ratecon,documents}=props;
  if(!load||!ratecon||!Array.isArray(documents)||!canPrepareDraft(draft,draft?.officeBilling))return null;
  const key=JSON.stringify([snapshot(load),draft,identity(ratecon),documents.map(identity),props.charges,props.checked.map(s=>s.revision)]);
  return <Packet key={key} {...props}/>;
}

function Packet({client,draft,load,ratecon,documents,onRefresh,charges,checked,owner,onBack}){
  const [packet,setPacket]=useState(null),[problem,setProblem]=useState(''),[notice,setNotice]=useState('');
  const [viewing,setViewing]=useState(null),[viewed,setViewed]=useState(false),[reviewed,setReviewed]=useState(false);
  const [busy,setBusy]=useState(false),[shared,setShared]=useState(false),[downloaded,setDownloaded]=useState(false);
  const [mobile,setMobile]=useState(false);
  const [manual,setManual]=useState(false),[shareFailed,setShareFailed]=useState(false);
  const [invoiceResendReady,setInvoiceResendReady]=useState(false);
  const [automation,setAutomation]=useState(null),[autoChecked,setAutoChecked]=useState(false),[autoTick,recheckAuto]=useState(0);
  const [signedReview,setSignedReview]=useState(false),[autoUncertain,setAutoUncertain]=useState(false),[autoNotice,setAutoNotice]=useState('');
  const [selectedIds,setSelectedIds]=useState([]),[attachmentViewing,setAttachmentViewing]=useState(null);
  const [emailDraft,setEmailDraft]=useState(null),[draftBusy,setDraftBusy]=useState(false);
  const [manualCheck,setManualCheck]=useState('idle'),[checkError,setCheckError]=useState(''),[checkAttempt,recheck]=useState(0);
  const [recorded,setRecorded]=useState(false);
  const [confirm,setConfirm]=useState(false),[outcome,setOutcome]=useState('');
  const [original,setOriginal]=useState(null),[optimizing,compress]=useState(false);
  const optimization=useRef(null);
  useEffect(()=>()=>optimization.current?.abort(),[]);
  useEffect(()=>{
    let active=true;
    if(!owner)return;
    client.rpc('rr_company_resend_invoice_ready').then(({data,error})=>{
      if(!active)return;
      const enabled=!error&&data===true;
      setInvoiceResendReady(enabled);
      if(enabled)setManual(false);
    }).catch(()=>{if(active)setInvoiceResendReady(false);});
    return ()=>{active=false;};
  },[client,owner]);
  useEffect(()=>{
    let active=true;setAutoChecked(false);
    readAutomaticInvoice(client,load.id).then(value=>{
      if(!active)return;
      setAutomation(value);setAutoChecked(true);
      if(value)setAutoUncertain(false);
    });
    return ()=>{active=false;};
  },[client,load.id,autoTick]);
  const live=useRef(false),lock=useRef(false),checkedUntil=useRef(0),preview=useRef(null),decision=useRef(null),emailPanel=useRef(null),reviewBox=useRef(null);
  const repairs=packet?.correctedIds.length||0;
  const needsReview=repairs>0||Boolean(original);
  useEffect(()=>{
    if(confirm)decision.current?.scrollIntoView({block:'center'});
  },[confirm]);
  useEffect(()=>{
    if(manual)emailPanel.current?.scrollIntoView({block:'nearest'});
  },[manual]);
  useEffect(()=>{
    let active=true;
    live.current=true;
    async function prepare(){
      const {buildCompanyInvoicePacket}=await import('./companyInvoicePacket.js');
      const sources=[],date=chicagoDay();
      const supplements=await readInvoiceSupplements(client,load.id);
      const packetDocuments=mergeInvoiceSupplements(documents,supplements);
      const result=await buildCompanyInvoicePacket({load,draft,billing:draft.officeBilling,ratecon,documents:packetDocuments,date,charges,
        readFile:async doc=>{
          if(!active)throw Error('Closed');
          const current=await invoiceSource(client,doc);
          const seen=checked.find(row=>row.doc.id===doc.id);
          if(seen&&current.revision!==seen.revision)throw Error(changed);
          sources.push({doc,revision:current.revision});
          return current;
        }});
      if(!active)return;
      setSelectedIds(result.attachments.map(item=>item.id));
      setPacket({...result,sources,date,shareable:canShareInvoiceFile(result.file)});
    }
    prepare().catch(err=>{if(active)setProblem(err.message||'The packet could not be prepared.');});
    return ()=>{active=false;live.current=false;};
  },[client]);
  useEffect(()=>{
    let active=true,revision=0,timer,cancelCheck;
    checkedUntil.current=0;
    setCheckError('');
    if(!manual||!packet||shared||mobile||problem||needsReview&&!reviewed||!autoChecked||!automation?.manual_allowed||autoUncertain){
      setManualCheck('idle');
      return;
    }
    async function verify(){
      const current=++revision;
      clearTimeout(timer);
      cancelCheck?.();
      checkedUntil.current=0;
      setCheckError('');
      if(document.hidden){setManualCheck('waiting');return;}
      setManualCheck('checking');
      let cancelWait;
      try{
        const deadline=new Promise((_,reject)=>{
          const timeout=setTimeout(()=>reject(Error('check_timeout')),20000);
          cancelWait=()=>{clearTimeout(timeout);reject(Error('check_cancelled'));};
        });
        cancelCheck=cancelWait;
        await Promise.race([checkCurrent(client,load,draft,packet,true),deadline]);
        if(!active||current!==revision||document.hidden)return;
        checkedUntil.current=Date.now()+invoiceEmailCheckMs;
        setManualCheck('ready');
        // Renew before expiry so the next tap performs the named action.
        timer=setTimeout(verify,invoiceEmailCheckMs-5000);
      }catch(error){
        if(!active||current!==revision)return;
        setManualCheck('error');
        setCheckError([changed,automaticInvoiceHold].includes(error.message)?error.message:error.message==='check_timeout'?
          'The document check took too long. Check your connection, then recheck documents.':
          'Could not check the current documents. Check your connection and try again.');
      }finally{
        cancelWait?.();
        if(cancelCheck===cancelWait)cancelCheck=null;
      }
    }
    function visibility(){
      if(document.hidden){
        revision++;clearTimeout(timer);cancelCheck?.();checkedUntil.current=0;setManualCheck('waiting');
      }else verify();
    }
    verify();
    document.addEventListener('visibilitychange',visibility);
    return ()=>{active=false;revision++;clearTimeout(timer);cancelCheck?.();checkedUntil.current=0;document.removeEventListener('visibilitychange',visibility);};
  },[client,load,draft,packet,manual,shared,mobile,problem,needsReview,reviewed,checkAttempt,autoChecked,automation,autoUncertain]);

  const edit=<button type="button" disabled={busy} onClick={onBack}>Edit charges</button>;
  if(['accepted','review','sending','invoiced'].includes(outcome))return <section className={css.outcome} aria-live="polite">
    <span>{packet.number} · {usd(packet.totalCents)}</span>
    {outcome==='accepted'&&<small>Resend submitted the invoice to {packet.recipient}. Awaiting FirstLine delivery and processing confirmation.</small>}
    <FirstLineDelivery state={outcome==='accepted'?'pending':outcome}/>
    <button type="button" onClick={()=>onRefresh?.()}>Refresh invoice</button>
  </section>;
  if(recorded)return <strong role="status">Invoice status saved</strong>;
  if(problem)return <div className={css.packet}><p role="alert">{problem}</p>{edit}
    <button type="button" onClick={()=>onRefresh?.()}>Refresh invoice</button></div>;
  if(!packet)return <p role="status">Preparing invoice and documents…</p>;
  const automaticBlocked=autoUncertain||automation?.manual_allowed===false;
  const handoffKnown=autoChecked&&automation?.manual_allowed===true&&!autoUncertain;
  const allowed=!busy&&!shared&&!mobile&&!automaticBlocked&&(!needsReview||reviewed);
  const manualReady=allowed&&manualCheck==='ready';
  const direct=owner&&packet.file.size<=mailLimit;
  const chosen=selectedInvoiceAttachments(packet,selectedIds.length?selectedIds:undefined);
  const shareable=canShareInvoiceFiles(chosen.map(item=>item.file));
  const draftReady=emailDraft?.status==='ready';
  const selectionLocked=busy||draftReady||['preparing','review'].includes(emailDraft?.status);
  function changePdf(file){
    setPacket(current=>({...current,file,shareable:canShareInvoiceFile(file)}));
    setViewed(false);setReviewed(false);setSignedReview(false);setDownloaded(false);setConfirm(false);
    setManual(false);setShareFailed(false);checkedUntil.current=0;setNotice('');
  }
  function closePreview(){
    setViewing(null);setViewed(true);
    if(viewing==='email')requestAnimationFrame(()=>{
      (reviewBox.current||emailPanel.current)?.scrollIntoView({block:'center'});
      reviewBox.current?.querySelector('input')?.focus({preventScroll:true});
    });
    else requestAnimationFrame(()=>preview.current?.focus());
  }
  async function reviewForSend(){
    if(!owner||!invoiceResendReady||automaticBlocked||lock.current||shared||mobile||viewing||emailDraft)return;
    setManual(false);setNotice('');
    if(direct){
      if(viewed||!needsReview)void submit(true);
      else setViewing('send');
      return;
    }
    if(original)return;
    const controller=new AbortController();
    optimization.current=controller;
    lock.current=true;setBusy(true);compress(true);setNotice('');
    try{
      const {compactInvoicePacket}=await import('./compactInvoicePacket.js');
      const file=await compactInvoicePacket(packet.file,{signal:controller.signal,maxBytes:mailLimit});
      if(!live.current||controller.signal.aborted)return;
      if(file.size>mailLimit){setNotice('Still too large for direct sending. Share or download the full PDF.');return;}
      setOriginal(packet.file);changePdf(file);setViewing('send');
    }catch{if(live.current&&!controller.signal.aborted)setNotice('This PDF could not fit the email limit safely. Share or download the full PDF below.');}
    finally{optimization.current=null;lock.current=false;setBusy(false);compress(false);}
  }
  async function submit(reviewApproved=false){
    if(!owner||!invoiceResendReady||automaticBlocked||!direct||busy||shared||mobile||emailDraft||lock.current||
      (needsReview&&!reviewed&&!reviewApproved))return;
    lock.current=true;setBusy(true);setNotice('');
    if(reviewApproved){setViewed(true);setReviewed(true);}
    try{
      await checkCurrent(client,load,draft,packet);
      if(!live.current||document.hidden)return;
      const result=await sendInvoice(client,load,draft,packet,charges);
      if(!live.current)return;
      setOutcome(result);
      if(result==='retry'){
        setManual(true);setConfirm(false);setDraftBusy(true);setEmailDraft({status:'preparing'});
        setNotice('Sending failed. Preparing an unsent Hotmail draft with your reviewed attachments…');
        const recovered=await recoverFailedInvoiceEmail(client,result,load,draft,packet,charges,chosen.map(item=>item.id));
        if(!live.current)return;
        setEmailDraft(recovered);
        setNotice(recovered.status==='ready'?
          'Sending failed. Your Hotmail draft is ready with '+recovered.attachmentCount+' attachments. Open it and press Send.':
          'Sending failed. The draft still needs attention. Use the email options below to continue.');
      }
      if(result==='unavailable')setNotice('Could not confirm submission. Check the email provider’s submission record and office replies for a FirstLine receipt or an undeliverable notice before sending again.');
      if(result==='stale')setNotice('The invoice or its documents changed. Refresh invoice before sending.');
      if(result==='denied')setNotice('Only the authorized billing owner can send this invoice. Refresh or check billing access.');
      if(result==='invalid')setNotice('The invoice file did not pass validation. Refresh invoice to rebuild it.');
    }catch(error){if(live.current){
      if(error.message===automaticInvoiceHold){setAutoUncertain(true);setAutoNotice(automaticInvoiceHold);recheckAuto(n=>n+1);}
      else setProblem(changed);
    }}
    finally{lock.current=false;setBusy(false);setDraftBusy(false);setConfirm(false);}
  }
  async function copy(value,message){
    try{await navigator.clipboard.writeText(value);setNotice(message);}
    catch{setNotice(value);}
  }
  function openEmailOptions(){
    if(busy||lock.current||shared||mobile||!handoffKnown)return;
    setConfirm(false);setManual(true);setShareFailed(false);setNotice('');
    if(needsReview&&!viewed)setViewing('email');
  }
  async function prepareOutlookDraft(){
    if(!owner||!manualReady||lock.current||draftReady)return;
    if(!invoiceEmailCheckValid(checkedUntil.current)||document.hidden){
      checkedUntil.current=0;setManualCheck('expired');
      setCheckError('The document check expired. Recheck documents to continue.');
      return;
    }
    lock.current=true;setBusy(true);setDraftBusy(true);setNotice('');
    let popup;
    try{
      // Open from the tap so iPhone popup protection does not discard the
      // eventual verified Outlook draft link after asynchronous preparation.
      try{
        popup=window.open('about:blank','_blank');
        if(popup){popup.opener=null;popup.document.title='Preparing invoice email';popup.document.body.textContent='Preparing invoice and attachments in Outlook…';}
      }catch{popup=null;}
      const result=await createInvoiceEmailDraft(client,load,draft,packet,charges,chosen.map(item=>item.id));
      if(!live.current){popup?.close();return;}
      setEmailDraft(result);
      if(result.status==='ready'){
        try{if(popup&&!popup.closed)popup.location.replace(result.webLink);}catch{popup?.close();}
        setNotice('Outlook draft saved with '+result.attachmentCount+' attachments. Review it and press Send in Outlook.');
      }else popup?.close();
    }catch(error){
      popup?.close();
      if(live.current){
        setEmailDraft({status:error.message==='attachments_too_large'?'too_large':'unavailable'});
        setNotice(error.message==='attachments_changed'?changed:'');
      }
    }finally{lock.current=false;setBusy(false);setDraftBusy(false);}
  }
  async function saveForMobile(){
    if(!allowed||!handoffKnown||lock.current)return;
    lock.current=true;setBusy(true);setNotice('');
    try{
      await checkCurrent(client,load,draft,packet,true);
      if(!live.current||document.hidden)return;
      downloadOriginal(packet.file);
      setConfirm(false);setMobile(true);
    }catch(error){if(live.current){
      if(error.message===automaticInvoiceHold){setAutoUncertain(true);setAutoNotice(automaticInvoiceHold);recheckAuto(n=>n+1);}
      else setProblem(changed);
    }}
    finally{lock.current=false;setBusy(false);}
  }
  async function handoff(action){
    if(!manualReady||!handoffKnown||lock.current)return;
    // A suspended tab can miss the renewal timer. Show an explicit expired
    // state instead of consuming the tap for a hidden asynchronous recheck.
    if(!invoiceEmailCheckValid(checkedUntil.current)||document.hidden){
      checkedUntil.current=0;setManualCheck('expired');
      setCheckError('The document check expired. Recheck documents to continue.');
      return;
    }
    lock.current=true;setBusy(true);setNotice('');
    try{
      // No asynchronous work precedes these native browser actions.
      if(action==='download'){
        downloadOriginal(packet.file);
        setDownloaded(true);
        setNotice('Attach '+packet.file.name+' in your business mailbox before sending.');
      }else{
        await openInvoiceEmail(packet,{checkedUntil:checkedUntil.current,selectedIds:chosen.map(item=>item.id)});
        if(!live.current)return;
        setShared(true);
        setNotice('The share request completed for '+chosen.length+' files. Check the attachments in your email app and send from Narta Hotmail.');
      }
    }catch(error){
      if(!live.current)return;
      if(action==='share'&&error.name!=='AbortError')setShareFailed(true);
      setNotice(error.name==='AbortError'?'Sharing canceled. You can try again or download the PDF.':
        'Could not open the mail app with the PDF. Download it below, then attach it in your email.');
    }finally{lock.current=false;setBusy(false);}
  }
  async function approveAutomatic(){
    if(lock.current||!owner||!automation?.enabled||!automation.can_review||automaticBlocked||
      !signedReview||!viewed||shared||mobile||emailDraft)return;
    lock.current=true;setBusy(true);setAutoNotice('');
    let submitted=false;
    try{
      await checkCurrent(client,load,draft,packet);
      if(!live.current||document.hidden)return;
      submitted=true;setAutoUncertain(true);
      const {data,error}=await client.rpc('rr_company_auto_invoice_review',{
        p_load_id:load.id,p_sources:packet.sources.map(({doc,revision})=>({id:doc.id,sha256:doc.sha256,revision})),
        p_charges:charges,p_signed:true,
      });
      if(error||!['reviewed','held'].includes(data?.status)||!Array.isArray(data.blocking_reasons))throw Error();
      const fresh=await readAutomaticInvoice(client,load.id);
      if(!live.current)return;
      setAutomation(fresh);setAutoChecked(true);setAutoUncertain(!fresh);setSignedReview(false);
      setAutoNotice(data.status==='reviewed'?'Approved for automatic submission. FirstLine receipt and payment remain separate.':
        automaticInvoiceReasons(data.blocking_reasons));
    }catch(error){
      if(live.current){
        setAutoUncertain(submitted||error.message===automaticInvoiceHold);
        if(error.message===automaticInvoiceHold)recheckAuto(n=>n+1);
        setAutoNotice(submitted?'Could not confirm automatic approval. Refresh its status before sending another copy.':
          error.message===automaticInvoiceHold?automaticInvoiceHold:changed);
      }
    }finally{lock.current=false;setBusy(false);}
  }
  async function revokeAutomatic(){
    if(lock.current||!owner||!automation?.can_revoke)return;
    lock.current=true;setBusy(true);setAutoUncertain(true);setAutoNotice('');
    try{
      const {data,error}=await client.rpc('rr_company_auto_invoice_revoke',{p_load_id:load.id});
      const fresh=!error&&automaticInvoiceState(data,load.id);
      if(!fresh)throw Error();
      if(!live.current)return;
      setAutomation(fresh);setAutoChecked(true);setAutoUncertain(false);setSignedReview(false);
      setAutoNotice(fresh.manual_allowed?'Automatic approval canceled for this invoice.':automaticInvoiceHold);
    }catch{if(live.current)setAutoNotice('Could not confirm cancellation. Refresh automatic submission before sending another copy.');}
    finally{lock.current=false;setBusy(false);}
  }
  const reviewControl=needsReview&&!shared&&<label className={css.review} ref={reviewBox}>
    <input type="checkbox" disabled={!viewed||busy} checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>
    {original?(viewed?'I checked the optimized PDF for legibility.':'Preview and check the optimized pages.'):
      viewed?'I checked the corrected pages.':'Preview the PDF to check '+repairs+' corrected '+(repairs===1?'file.':'files.')}
  </label>;
  const draftMessages={
    preparing:'Your Outlook draft is being prepared. Check again to reopen the same draft.',
    review:'The draft result needs checking. Check again to recover the same draft before creating another email.',
    stale:changed,
    invoiced:'This invoice already has a submission or changed billing record. Refresh its status before sending.',
    too_large:'Outlook draft preparation supports up to 20 files and 18 MB. Share the selected files or download the full packet below.',
    denied:'Only the Narta owner can prepare a draft in the business mailbox.',
    unavailable:'Could not prepare the Outlook draft. Try again or use the file sharing options below.',
    invalid:'The selected documents could not be verified. Refresh the invoice and try again.',
    retry:'Outlook could not prepare the draft. Try again or use the file sharing options below.',
  };

  return <section className={css.packet} aria-label="Invoice packet" data-operator-update-pending={busy||undefined}>
    <strong role="status">{outcome==='retry'?(draftReady?'Draft · ready to resend':
      draftBusy?'Sending failed · preparing draft':'Sending failed · prepare draft'):'Invoice ready'}</strong>
    <div className={css.heading}><strong>{packet.number}</strong><strong>{usd(packet.totalCents)}</strong></div>
    <div className={css.line}><span>Freight</span><b>{usd(charges.freightCents)}</b></div>
    {!charges.receipts.length&&<small>{charges.lumperDecision==='broker'?'Broker paid · +$0.00. Signed POD included.':'No lumper · +$0.00.'}</small>}
    {charges.receipts.map((r,i)=><div key={r.docId} className={css.line}>
      <span>Receipt {i+1} · {r.payer==='broker'?'Broker paid':r.treatment==='included'?'In rate':'We paid'}</span>
      <b>+{usd(r.treatment==='reimburse'?r.cents:0)}</b>
    </div>)}
    <small>1 PDF · {packet.pageCount} pages · Rate con · {packet.podCount} POD {packet.podCount===1?'file':'files'}{charges.receipts.length?' · '+charges.receipts.length+' receipt'+(charges.receipts.length===1?'':'s'):''}</small>
    <div className={css.line}><span>{packet.recipient}</span>
      <button type="button" aria-label="Copy FirstLine email address" onClick={()=>copy(packet.recipient,'Email address copied.')}>Copy</button>
    </div>
    {automaticBlocked&&<div className={css.confirm} role="status">
      <strong>{autoUncertain?'Checking automatic approval':({pending:'Queued for automatic submission',preparing:'Preparing automatic invoice',ready:'Ready for automatic submission',sending:'Automatic submission in progress',submitted:'Submitted automatically · awaiting FirstLine receipt'})[automation?.status]||'Automatic submission needs review'}</strong>
      <small>{automaticInvoiceHold}</small>
      {automation?.can_revoke&&<button type="button" disabled={busy} onClick={revokeAutomatic}>Cancel automatic approval</button>}
      <button type="button" disabled={busy} onClick={()=>recheckAuto(n=>n+1)}>Refresh automatic status</button>
    </div>}
    {autoChecked&&!automation&&!autoUncertain&&<div className={css.confirm}>
      <small>Check automatic submission before sharing or uploading another copy.</small>
      <button type="button" disabled={busy} onClick={()=>recheckAuto(n=>n+1)}>Refresh automatic status</button>
    </div>}
    {autoNotice&&<small role="status">{autoNotice}</small>}
    {original&&<div className={css.line}><small>Optimized for email · All {packet.pageCount} pages</small>
      <button type="button" disabled={busy||shared} onClick={()=>{changePdf(original);setOriginal(null);}}>Use original size</button></div>}
    <button type="button" ref={preview} disabled={busy} onClick={()=>setViewing('preview')}>Preview invoice &amp; documents</button>
    {owner&&automation?.enabled&&automation.can_review&&!automaticBlocked&&!shared&&!mobile&&!emailDraft&&<details>
      <summary>Use automatic sending</summary>
      <small>Preview the current packet, then approve automatic submission to FirstLine. The approved documents and charges will be checked again before sending.</small>
      <label className={css.review}><input type="checkbox" checked={signedReview} disabled={!viewed||busy}
        onChange={e=>setSignedReview(e.target.checked)}/>I reviewed the signed RateCon, signed PODs and all invoice charges.</label>
      <button type="button" disabled={busy||!viewed||!signedReview} onClick={approveAutomatic}>Allow automatic sending to FirstLine</button>
    </details>}
    {viewing&&<CompanyDocumentViewer previewOnly file={packet.file} onClose={closePreview}
      reviewAction={viewing==='email'?<button type="button" onClick={closePreview}>Continue to email</button>:
        viewing==='send'&&direct&&<button type="button" disabled={busy} onClick={()=>{setViewing(null);void submit(true);}}>Done · Send to FirstLine</button>}/>}
    {attachmentViewing&&<CompanyDocumentViewer previewOnly file={attachmentViewing.file} onClose={()=>setAttachmentViewing(null)}/>}
    <details open={manual||undefined}><summary>Documents ({packet.attachments.length})</summary>
    <fieldset className={css.attachments} aria-label="Email attachments">
      <legend>Email attachments</legend>
      <small>{chosen.length} files selected · Each selected file is attached separately in Outlook.</small>
      {packet.attachments.map(item=><div className={css.attachment} key={item.id}>
        <label><input type="checkbox" checked={chosen.some(selected=>selected.id===item.id)} disabled={selectionLocked||item.required}
          onChange={event=>{setSelectedIds(ids=>event.target.checked?[...ids,item.id]:ids.filter(id=>id!==item.id));setShareFailed(false);setEmailDraft(null);}}/>
          <span>{item.label}{item.required?' · Required':''}<small>{item.file.name} · {item.pageCount} {item.pageCount===1?'page':'pages'}</small></span>
        </label>
        <div className={css.fileActions}>
          <button type="button" disabled={busy} aria-label={'Preview '+item.label} onClick={()=>setAttachmentViewing(item)}>Preview</button>
          <button type="button" disabled={busy} aria-label={'Download '+item.label} onClick={()=>downloadOriginal(item.file)}>Download</button>
        </div>
      </div>)}
    </fieldset></details>
    {mobile&&<div className={css.confirm} aria-live="polite">
      <b>Upload in FirstLine Mobile</b>
      <span>Open FirstLine Mobile and submit {packet.file.name} from Files. Saving the PDF does not submit it.</span>
      <a href="https://www.bankeasy.com/firstlinefunding-group/about-us/mobile-app" target="_blank" rel="noopener noreferrer">FirstLine Mobile instructions</a>
      <small>Check for a receipt before marking the invoice. Use only one submission method.</small>
      <button type="button" onClick={()=>{setMobile(false);setNotice('Check FirstLine before submitting this invoice.');}}>I haven’t submitted it · Go back</button>
    </div>}
    {!shared&&!mobile&&!automaticBlocked&&owner&&invoiceResendReady&&outcome!=='retry'&&!emailDraft&&!['stale','invalid','denied','unavailable'].includes(outcome)&&<>
      {needsReview&&!viewed&&<small>Check the corrected pages in the preview before sending.</small>}
      {!direct&&<small>The PDF will be optimized for email and shown for review.</small>}
      {optimizing?<button type="button" onClick={()=>optimization.current?.abort()}>Optimizing… Cancel</button>:
        <button className={css.main} type="button" disabled={busy} onClick={reviewForSend}>{busy?'Sending…':'Send to FirstLine'}</button>}
    </>}
    {['stale','invalid','denied','unavailable'].includes(outcome)&&<button type="button" disabled={busy} onClick={()=>onRefresh?.()}>Refresh invoice</button>}
    {!shared&&!mobile&&!manual&&handoffKnown&&!['unavailable','stale','invalid','denied'].includes(outcome)&&
      <button type="button" disabled={busy} onClick={openEmailOptions}>Email it myself</button>}
    {manual&&!shared&&!mobile&&handoffKnown&&<section className={css.confirm} ref={emailPanel} aria-label="Email invoice yourself">
      <b>Prepare your invoice email</b>
      <small>{chosen.length} selected attachments · You review and press Send in Outlook.</small>
      <div className={css.line}><span>To: {packet.recipient}</span>
        <button type="button" onClick={()=>copy(packet.recipient,'Email address copied.')}>Copy email</button></div>
      <div className={css.line}><span>Subject: {packet.subject}</span>
        <button type="button" onClick={()=>copy(packet.subject,'Subject copied.')}>Copy subject</button></div>
      {reviewControl}
      {needsReview&&!reviewed?<small>Check the reviewed PDF above, then confirm the pages to open your email.</small>:
        checkError?<small role="alert">{checkError}</small>:
        <small role="status">{manualCheck==='ready'?'Documents checked · Ready to open your email.':
          manualCheck==='waiting'?'Return to MyLoad to check the documents.':
          'Checking current documents…'}</small>}
      {['error','expired'].includes(manualCheck)&&<button type="button" disabled={busy} onClick={()=>recheck(n=>n+1)}>Recheck documents</button>}
      {checkError===changed&&<button type="button" disabled={busy} onClick={()=>onRefresh?.()}>Refresh invoice</button>}
      {owner&&(draftReady?<div className={css.draftReady} role="status">
        <strong>Outlook draft ready · {emailDraft.attachmentCount} attachments</strong>
        <a className={css.draftLink} href={emailDraft.webLink} target="_blank" rel="noopener noreferrer">Open saved Outlook draft</a>
        <small>The draft is saved in nartaexpress@hotmail.com. Review its files and press Send there. This invoice remains unmarked.</small>
      </div>:<button type="button" className={css.main} disabled={!manualReady||['stale','invoiced','denied'].includes(emailDraft?.status)} onClick={prepareOutlookDraft}>
        {draftBusy?'Preparing Outlook draft…':['preparing','review'].includes(emailDraft?.status)?'Check Outlook draft again':'Open Outlook with attachments'}
      </button>)}
      {emailDraft?.status==='needs_connection'&&<div className={css.draftReady}>
        <small>Microsoft permission is needed to save drafts and attach files. Microsoft will ask to let RoadReady read and manage mail in nartaexpress@hotmail.com. You press Send yourself.</small>
        <a className={css.draftLink} href={emailDraft.connectUrl} target="_blank" rel="noopener noreferrer">Enable Outlook drafts</a>
        <small>After completing Microsoft’s connection, return here and tap Open Outlook with attachments.</small>
      </div>}
      {emailDraft&&draftMessages[emailDraft.status]&&<small role="alert">{draftMessages[emailDraft.status]}</small>}
      {shareable&&!shareFailed?<>
        <button type="button" disabled={!manualReady} onClick={()=>handoff('share')}>Share selected files</button>
        <small>Choose Outlook or Mail in the share menu, use nartaexpress@hotmail.com, and check the selected files are attached before sending.</small>
      </>:<>
        <small>Device file sharing is unavailable here. Use the Outlook draft above or download the packet below.</small>
        {shareable&&shareFailed&&<button type="button" disabled={busy} onClick={openEmailOptions}>Try sharing files again</button>}
      </>}
      <button type="button" disabled={!manualReady} onClick={()=>handoff('download')}>Download full packet PDF</button>
      {downloaded&&<small>The downloaded packet includes the invoice and all reviewed documents. Attach {packet.file.name} from Files if you compose an email manually.</small>}
      <button type="button" disabled={busy} onClick={()=>{setManual(false);checkedUntil.current=0;setNotice('');}}>Close email options</button>
    </section>}
    {shared&&<div className={css.confirm} aria-live="polite">
      <b>Finish in your email app</b>
      <small>The invoice is still unmarked. After you send it, check Sent Items in your Narta Hotmail account.</small>
      <button type="button" onClick={()=>{setShared(false);setManual(true);checkedUntil.current=0;setNotice('Check Sent Items before sending this invoice.');}}>I haven’t sent it · Go back</button>
    </div>}
    {notice&&<small role="status">{notice}</small>}
    {!shared&&!confirm&&!mobile&&<>
      {owner&&handoffKnown&&<details>
        <summary>Submit without email</summary>
        <small>Preview this PDF, save it to Files, then upload it in FirstLine Mobile. Skip email if you submit there.</small>
        <button type="button" disabled={!allowed||!viewed} onClick={saveForMobile}>Save PDF for FirstLine Mobile</button>
      </details>}
      {edit}
      {!owner&&<small>Direct sending is available to the owner.</small>}
    </>}
    {!automaticBlocked&&!confirm&&!busy&&packet.totalCents===load.gross_cents&&draft.officeBilling.can_edit&&<details open={shared||mobile||undefined}><summary>Already sent?</summary>
      <CompanyBilling load={load} billing={draft.officeBilling} onSaved={()=>{setRecorded(true);onRefresh?.();}}/>
    </details>}
  </section>;
}
