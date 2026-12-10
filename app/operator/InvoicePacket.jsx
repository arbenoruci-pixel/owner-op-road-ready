'use client';

import React,{useEffect,useRef,useState} from 'react';
import {rows,usd} from './portalData.js';
import {chicagoDay} from './financials.js';
import {readBillingIds} from './companyBilling.js';
import {canPrepareDraft} from './officeInvoices.js';
import {invoiceSource,sendInvoice,canStart,packetStatus,mailLimit} from './invoiceWizard.js';
import {canShareInvoiceFile,invoiceEmailCheckMs,invoiceEmailLink,openInvoiceEmail} from './invoiceEmailHandoff.js';
import CompanyDocumentViewer,{downloadOriginal} from './CompanyDocumentViewer.jsx';
import CompanyBilling from './CompanyBilling.jsx';
import FirstLineDelivery from './FirstLineDelivery.jsx';
import css from './invoicePacket.module.css';

const fields=['id','status','gross_cents','broker_name','load_number','billing_channel','load_type',
  'actual_delivery_date','final_pod_id','pickup_address','delivery_address','cancelled_at'];
const snapshot=load=>fields.map(key=>load[key]??null);
const identity=doc=>[doc.id,doc.load_id,doc.kind,doc.sha256,doc.byte_size,doc.mime_type,doc.is_ready,doc.is_current];
const evidence=draft=>[draft.draft_id,draft.updated_at,draft.gross_cents,draft.broker_name,draft.load_number,
  draft.deliveries.total,draft.deliveries.covered.map(s=>[s.delivery,s.document_id]).sort(),
  draft.notifications.map(d=>[d.document_id,d.sha256,d.review_status,d.verified_for_billing,d.addendum]).sort()];
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const changed='The invoice or a document changed. Refresh before sharing.';

async function checkCurrent(client,load,draft,packet){
  const id=load.id;
  const [[billing],fresh,trip,available]=await Promise.all([
    readBillingIds(client,[id]),
    client.rpc('rr_lease_pod_invoice_drafts',{p_after_load_id:null,p_limit:1,p_load_id:id}),
    client.from('rr_lease_loads').select(fields.join(',')).eq('id',id).single(),
    rows(client.from('rr_lease_documents').select('id,load_id,kind,sha256,byte_size,mime_type,is_ready,is_current')
      .eq('load_id',id).eq('is_current',true).in('kind',['ratecon','pod','invoice','supporting','expense'])),
  ]);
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
      if(doc.kind==='expense')return;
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
  const [retryTap,setRetryTap]=useState(false),[recorded,setRecorded]=useState(false);
  const [confirm,setConfirm]=useState(false),[outcome,setOutcome]=useState('');
  const [original,setOriginal]=useState(null),[optimizing,compress]=useState(false);
  const optimization=useRef(null);
  useEffect(()=>()=>optimization.current?.abort(),[]);
  const live=useRef(false),lock=useRef(false),checkedUntil=useRef(0),preview=useRef(null),decision=useRef(null),emailPanel=useRef(null);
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
      const result=await buildCompanyInvoicePacket({load,draft,billing:draft.officeBilling,ratecon,documents,date,charges,
        readFile:async doc=>{
          if(!active)throw Error('Closed');
          const current=await invoiceSource(client,doc);
          const seen=checked.find(row=>row.doc.id===doc.id);
          if(seen&&current.revision!==seen.revision)throw Error(changed);
          sources.push({doc,revision:current.revision});
          return current;
        }});
      if(!active)return;
      setPacket({...result,sources,date,shareable:canShareInvoiceFile(result.file)});
    }
    prepare().catch(err=>{if(active)setProblem(err.message||'The packet could not be prepared.');});
    function invalidate(){checkedUntil.current=0;setRetryTap(false);}
    document.addEventListener('visibilitychange',invalidate);
    return ()=>{active=false;live.current=false;document.removeEventListener('visibilitychange',invalidate);};
  },[client]);

  const edit=<button type="button" disabled={busy} onClick={onBack}>Edit charges</button>;
  if(['accepted','review','sending','invoiced'].includes(outcome))return <section className={css.outcome} aria-live="polite">
    <span>{packet.number} · {usd(packet.totalCents)}</span>
    {outcome==='accepted'&&<small>Outlook accepted the email to {packet.recipient} for sending.</small>}
    <FirstLineDelivery state={outcome==='accepted'?'pending':outcome}/>
    <button type="button" onClick={()=>onRefresh?.()}>Refresh invoice</button>
  </section>;
  if(recorded)return <strong role="status">Invoice status saved</strong>;
  if(problem)return <div className={css.packet}><p role="alert">{problem}</p>{edit}
    <button type="button" onClick={()=>onRefresh?.()}>Refresh invoice</button></div>;
  if(!packet)return <p role="status">Preparing invoice and documents…</p>;
  const repairs=packet.correctedIds.length;
  const needsReview=repairs>0||Boolean(original);
  const allowed=!busy&&!shared&&!mobile&&(!needsReview||reviewed);
  const direct=owner&&packet.file.size<=mailLimit;
  function changePdf(file){
    setPacket(current=>({...current,file,shareable:canShareInvoiceFile(file)}));
    setViewed(false);setReviewed(false);setDownloaded(false);setConfirm(false);
    setManual(false);setShareFailed(false);setRetryTap(false);checkedUntil.current=0;setNotice('');
  }
  function closePreview(){
    setViewing(null);setViewed(true);
    if(viewing==='send'&&direct)setConfirm(true);
    else requestAnimationFrame(()=>preview.current?.focus());
  }
  async function reviewForSend(){
    if(!owner||lock.current||shared||mobile||viewing)return;
    setManual(false);setNotice('');
    if(direct){
      if(viewed)setConfirm(true);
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
  async function submit(){
    if(!confirm||!viewed||!allowed||!direct||lock.current)return;
    lock.current=true;setBusy(true);setNotice('');
    try{
      await checkCurrent(client,load,draft,packet);
      if(!live.current||document.hidden)return;
      const result=await sendInvoice(client,load,draft,packet,charges);
      if(!live.current)return;
      setOutcome(result);
      if(['retry','unavailable'].includes(result))setNotice('Could not confirm submission. Check Hotmail Sent Items and your inbox for a FirstLine receipt or an Undeliverable notice before sending again.');
      if(['invalid','denied','stale'].includes(result))setProblem('Invoice could not be sent. Refresh and check the latest documents and billing access.');
    }catch{if(live.current)setProblem(changed);}
    finally{lock.current=false;setBusy(false);setConfirm(false);}
  }
  const compose=invoiceEmailLink(packet);

  async function copy(value,message){
    try{await navigator.clipboard.writeText(value);setNotice(message);}
    catch{setNotice(value);}
  }
  async function handoff(action){
    if(!allowed||lock.current)return;
    lock.current=true;setBusy(true);setNotice('');
    if(action==='prepare-email'){setConfirm(false);setManual(true);setShareFailed(false);}
    try{
      // Validate on a separate tap. The final share/download/compose action
      // then runs immediately with fresh user activation, including on iPhone.
      const gesture=['share','download','compose'].includes(action);
      if(!gesture||!retryTap||Date.now()>checkedUntil.current){
        try{await checkCurrent(client,load,draft,packet);}
        catch{if(live.current)setProblem(changed);return;}
        if(!live.current||document.hidden)return;
        checkedUntil.current=Date.now()+invoiceEmailCheckMs;
        if(gesture){
          setManual(true);setRetryTap(true);
          setNotice('Documents checked. Tap '+(action==='share'?'Open email with PDF':action==='download'?'Download PDF':'Open email · Attach PDF manually')+' to continue.');
          return;
        }
      }
      if(action==='prepare-email'){
        setConfirm(false);setManual(true);setRetryTap(true);
        setNotice('Documents checked. Choose how to open your email below. You press Send in your mail app.');
        return;
      }else if(action==='mobile'){
        downloadOriginal(packet.file);
        setConfirm(false);setMobile(true);
      }else if(action==='download'){
        downloadOriginal(packet.file);
        setDownloaded(true);
        setNotice('Attach '+packet.file.name+' in your business mailbox before sending.');
      }else if(action==='compose'){
        window.location.href=compose;
        setShared(true);
        setNotice('Finish in your email app. Attach '+packet.file.name+' from Files before sending, then check Hotmail Sent Items.');
      }else{
        await openInvoiceEmail(packet,{checkedUntil:checkedUntil.current});
        setShared(true);
        setNotice('The share window opened with the PDF. Finish the email in your selected app, then check Hotmail Sent Items before marking this invoice as sent.');
      }
      if(action!=='download')setRetryTap(false);
    }catch(error){
      if(action==='share'&&error.name!=='AbortError')setShareFailed(true);
      setNotice(error.name==='AbortError'?'Sharing canceled. You can try again or download the PDF.':
        'Could not open the mail app with the PDF. Download it below, then attach it in your email.');
    }finally{lock.current=false;setBusy(false);}
  }

  return <section className={css.packet} aria-label="Invoice packet" data-operator-update-pending={busy||undefined}>
    <div className={css.heading}><strong>{packet.number}</strong><strong>{usd(packet.totalCents)}</strong></div>
    <div className={css.line}><span>Freight</span><b>{usd(charges.freightCents)}</b></div>
    {!charges.receipts.length&&<small>No lumper receipt included. Use Edit charges to add one.</small>}
    {charges.receipts.map((r,i)=><div key={r.docId} className={css.line}>
      <span>Lumper {i+1} · {r.payer==='broker'?'Broker paid':r.treatment==='included'?'In rate':'We paid'}</span>
      <b>+{usd(r.treatment==='reimburse'?r.cents:0)}</b>
    </div>)}
    <small>1 PDF · {packet.pageCount} pages · Rate con · {packet.podCount} POD {packet.podCount===1?'file':'files'}{charges.receipts.length?' · '+charges.receipts.length+' receipt'+(charges.receipts.length===1?'':'s'):''}</small>
    <div className={css.line}><span>{packet.recipient}</span>
      <button type="button" aria-label="Copy FirstLine email address" onClick={()=>copy(packet.recipient,'Email address copied.')}>Copy</button>
    </div>
    {original&&<div className={css.line}><small>Optimized for email · All {packet.pageCount} pages</small>
      <button type="button" disabled={busy||shared} onClick={()=>{changePdf(original);setOriginal(null);}}>Use original size</button></div>}
    <button type="button" ref={preview} disabled={busy} onClick={()=>setViewing('preview')}>Preview invoice &amp; documents</button>
    {viewing&&<CompanyDocumentViewer previewOnly file={packet.file} onClose={closePreview}
      reviewAction={viewing==='send'&&direct&&<button type="button" onClick={closePreview}>Continue to confirmation</button>}/>}
    {needsReview&&!shared&&<label className={css.review}>
      <input type="checkbox" disabled={!viewed||busy} checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>
      {original?(viewed?'I checked the optimized PDF for legibility.':'Preview and check the optimized pages.'):
        viewed?'I checked the corrected pages.':'Preview the PDF to check '+repairs+' corrected '+(repairs===1?'file.':'files.')}
    </label>}
    {mobile&&<div className={css.confirm} aria-live="polite">
      <b>Upload in FirstLine Mobile</b>
      <span>Open FirstLine Mobile and submit {packet.file.name} from Files. Saving the PDF does not submit it.</span>
      <a href="https://www.bankeasy.com/firstlinefunding-group/about-us/mobile-app" target="_blank" rel="noopener noreferrer">FirstLine Mobile instructions</a>
      <small>Check for a receipt before marking the invoice. Use only one submission method.</small>
      <button type="button" onClick={()=>{setMobile(false);setNotice('Check FirstLine before submitting this invoice.');}}>I haven’t submitted it · Go back</button>
    </div>}
    {!shared&&!mobile&&<button type="button" className={css.main} disabled={!allowed} onClick={()=>handoff('prepare-email')}>
      {busy&&manual?'Checking documents…':'Email it myself'}</button>}
    {!shared&&!mobile&&owner&&(confirm&&direct?<div className={css.confirm} ref={decision}>
      <b>Send {usd(packet.totalCents)} to FirstLine?</b>
      <small>From nartaexpress@hotmail.com to {packet.recipient}. Check Hotmail Sent Items and your inbox for a FirstLine receipt or an Undeliverable notice before sending again.</small>
      <button type="button" className={css.main} disabled={!allowed||!viewed} onClick={submit}>{busy?'Submitting…':'Confirm send'}</button>
      <button type="button" disabled={!allowed||!viewed} onClick={()=>handoff('mobile')}>Save PDF for FirstLine Mobile</button>
      <small>Use FirstLine Mobile to submit without email. Choose only one method.</small>
      <button type="button" disabled={busy} onClick={()=>setConfirm(false)}>Cancel</button>
    </div>:<>
      {!direct?<small>The full PDF exceeds 2.75 MB. Send to FirstLine prepares a smaller copy for your review.</small>:
        !viewed&&<small>Review the PDF before you confirm sending.</small>}
      {optimizing?<button type="button" onClick={()=>optimization.current?.abort()}>Optimizing… Cancel</button>:
        <button className={css.main} type="button" disabled={busy} onClick={reviewForSend}>Send to FirstLine</button>}
    </>)}
    {manual&&!shared&&!mobile&&<section className={css.confirm} ref={emailPanel} aria-label="Email invoice yourself">
      <b>Send from your email app</b>
      <small>{packet.file.name} · {packet.pageCount} pages · Invoice, rate confirmation and {packet.podCount} signed POD {packet.podCount===1?'file':'files'}{charges.receipts.length?', plus receipts':''}.</small>
      <div className={css.line}><span>To: {packet.recipient}</span>
        <button type="button" onClick={()=>copy(packet.recipient,'Email address copied.')}>Copy email</button></div>
      <div className={css.line}><span>Subject: {packet.subject}</span>
        <button type="button" onClick={()=>copy(packet.subject,'Subject copied.')}>Copy subject</button></div>
      {packet.shareable&&!shareFailed?<>
        <button type="button" className={css.main} disabled={!allowed} onClick={()=>handoff('share')}>Open email with PDF</button>
        <small>Choose Outlook in the share menu. Use nartaexpress@hotmail.com, paste the recipient if needed, check the attached PDF, then tap Send.</small>
      </>:<>
        <small>File sharing is unavailable here. Save the PDF, then attach it in Outlook.</small>
        {packet.shareable&&shareFailed&&<button type="button" disabled={!allowed} onClick={()=>handoff('prepare-email')}>Try opening email again</button>}
      </>}
      <button type="button" disabled={!allowed} onClick={()=>handoff('download')}>Download PDF</button>
      {downloaded&&<>
        <button type="button" disabled={!allowed} onClick={()=>handoff('compose')}>Open email · Attach PDF manually</button>
        <small>Attach {packet.file.name} from Files before you press Send.</small>
      </>}
      <button type="button" disabled={busy} onClick={()=>{setManual(false);setRetryTap(false);checkedUntil.current=0;setNotice('');}}>Close email options</button>
    </section>}
    {shared&&<div className={css.confirm} aria-live="polite">
      <b>Finish in your email app</b>
      <small>The invoice is still unmarked. After you send it, check Sent Items in your Narta Hotmail account.</small>
      <button type="button" onClick={()=>{setShared(false);setManual(true);setRetryTap(false);checkedUntil.current=0;setNotice('Check Sent Items before sending this invoice.');}}>I haven’t sent it · Go back</button>
    </div>}
    {notice&&<small role="status">{notice}</small>}
    {!shared&&!confirm&&!mobile&&<>
      {owner&&<details>
        <summary>Submit without email</summary>
        <small>Preview this PDF, save it to Files, then upload it in FirstLine Mobile. Skip email if you submit there.</small>
        <button type="button" disabled={!allowed||!viewed} onClick={()=>handoff('mobile')}>Save PDF for FirstLine Mobile</button>
      </details>}
      {edit}
      {!owner&&<small>Direct sending is available to the owner.</small>}
    </>}
    {!confirm&&!busy&&packet.totalCents===load.gross_cents&&draft.officeBilling.can_edit&&<details open={shared||mobile||undefined}><summary>Already sent?</summary>
      <CompanyBilling load={load} billing={draft.officeBilling} onSaved={()=>{setRecorded(true);onRefresh?.();}}/>
    </details>}
  </section>;
}
