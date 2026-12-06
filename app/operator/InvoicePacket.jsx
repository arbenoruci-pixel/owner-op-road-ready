'use client';

import React,{useEffect,useRef,useState} from 'react';
import {loadOriginal,rows,usd} from './portalData.js';
import {chicagoDay} from './financials.js';
import {readBillingIds} from './companyBilling.js';
import {canPrepareDraft} from './officeInvoices.js';
import {getCompanyScan} from './companyScanStore.js';
import CompanyDocumentViewer,{namedOriginal,downloadOriginal} from './CompanyDocumentViewer.jsx';
import CompanyBilling from './CompanyBilling.jsx';
import css from './invoicePacket.module.css';

const fields=['id','status','gross_cents','broker_name','load_number','billing_channel','load_type',
  'actual_delivery_date','final_pod_id','pickup_address','delivery_address'];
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
      .eq('load_id',id).eq('is_current',true).in('kind',['ratecon','pod','invoice'])),
  ]);
  const next=fresh.data?.[0];
  if(fresh.error||trip.error||!trip.data||!same(snapshot(load),snapshot(trip.data))||
    !canPrepareDraft(next,billing)||next.load_id!==id||!same(evidence(next),evidence(draft))||
    billing.revision!==draft.officeBilling.revision||billing.invoice_number||
    available.filter(d=>d.kind==='ratecon').length!==1||available.some(d=>d.kind==='invoice')||
    packet.date!==chicagoDay())throw Error(changed);
  for(let i=0;i<packet.sources.length;i+=4){
    await Promise.all(packet.sources.slice(i,i+4).map(async({doc,revision})=>{
      const current=available.find(d=>d.id===doc.id);
      if(!current||!same(identity(current),identity(doc)))throw Error(changed);
      const answer=await client.rpc('rr_company_scan_read',{p_document_id:doc.id});
      if(answer.error||answer.data?.revision!==revision)throw Error(changed);
    }));
  }
}

export default function InvoicePacket(props){
  const {load,draft,ratecon,documents}=props;
  if(!load||!ratecon||!Array.isArray(documents)||!canPrepareDraft(draft,draft?.officeBilling))return null;
  const key=JSON.stringify([snapshot(load),draft,identity(ratecon),documents.map(identity)]);
  return <Packet key={key} {...props}/>;
}

function Packet({client,draft,load,ratecon,documents,onRefresh}){
  const [packet,setPacket]=useState(null),[problem,setProblem]=useState(''),[notice,setNotice]=useState('');
  const [viewing,setViewing]=useState(false),[viewed,setViewed]=useState(false),[reviewed,setReviewed]=useState(false);
  const [busy,setBusy]=useState(false),[shared,setShared]=useState(false),[downloaded,setDownloaded]=useState(false);
  const [retryTap,setRetryTap]=useState(false),[recorded,setRecorded]=useState(false);
  const live=useRef(false),lock=useRef(false),checkedUntil=useRef(0),preview=useRef(null);
  useEffect(()=>{
    let active=true;
    live.current=true;
    async function prepare(){
      const {buildCompanyInvoicePacket}=await import('./companyInvoicePacket.js');
      const sources=[],date=chicagoDay();
      const result=await buildCompanyInvoicePacket({load,draft,billing:draft.officeBilling,ratecon,documents,date,
        readFile:async doc=>{
          if(!active)throw Error('Closed');
          const original=namedOriginal(await loadOriginal(client,doc),doc.file_name);
          const current=await getCompanyScan(client,doc,original);
          sources.push({doc,revision:current.revision});
          return current;
        }});
      if(!active)return;
      let shareable=false;
      try{shareable=Boolean(navigator.share&&navigator.canShare?.({files:[result.file]}));}catch{}
      setPacket({...result,sources,date,shareable});
    }
    prepare().catch(err=>{if(active)setProblem(err.message||'The packet could not be prepared.');});
    function invalidate(){checkedUntil.current=0;setRetryTap(false);}
    document.addEventListener('visibilitychange',invalidate);
    return ()=>{active=false;live.current=false;document.removeEventListener('visibilitychange',invalidate);};
  },[client]);

  if(recorded)return <strong role="status">Invoiced</strong>;
  if(problem)return <div className={css.packet}><p role="alert">{problem}</p>
    <button type="button" onClick={()=>onRefresh?.()}>Refresh invoice</button></div>;
  if(!packet)return <p role="status">Preparing invoice and documents…</p>;
  const repairs=packet.correctedIds.length;
  const allowed=!busy&&!shared&&(!repairs||reviewed);
  const compose='mailto:'+packet.recipient+'?subject='+encodeURIComponent(packet.subject)+'&body='+
    encodeURIComponent('Please find the invoice, rate confirmation and signed delivery documents attached.\n\nNarta Express LLC');

  async function copy(value,message){
    try{await navigator.clipboard.writeText(value);setNotice(message);}
    catch{setNotice(value);}
  }
  async function handoff(action){
    if(!allowed||lock.current)return;
    lock.current=true;setBusy(true);setNotice('');
    try{
      // Some iPhones require a second, synchronous gesture after network checks.
      if(action!=='share'||!retryTap||Date.now()>checkedUntil.current){
        try{await checkCurrent(client,load,draft,packet);}
        catch{if(live.current)setProblem(changed);return;}
        if(!live.current||document.hidden)return;
        checkedUntil.current=Date.now()+15000;
      }
      if(action==='download'){
        downloadOriginal(packet.file);
        setDownloaded(true);
        setNotice('Attach '+packet.file.name+' in your business mailbox before sending.');
      }else if(action==='compose'){
        window.location.href=compose;
      }else{
        if(navigator.userActivation?.isActive===false){
          setRetryTap(true);
          setNotice('Checks passed. Tap Share PDF to choose your mail app.');
          return;
        }
        await navigator.share({files:[packet.file],title:packet.subject});
        setShared(true);
        setNotice('Check Sent Items before marking this invoice as sent.');
      }
      setRetryTap(false);
    }catch(error){
      if(error.name==='NotAllowedError'&&!retryTap&&action==='share'){
        setRetryTap(true);
        setNotice('Checks passed. Tap Share PDF to choose your mail app.');
      }else{
        setRetryTap(false);
        setNotice(error.name==='AbortError'?'Sharing canceled.':'Could not open the mail app. Download the PDF and attach it manually.');
      }
    }finally{lock.current=false;setBusy(false);}
  }

  return <section className={css.packet} aria-label="Invoice packet" data-operator-update-pending={busy||undefined}>
    <div className={css.heading}><strong>{packet.number}</strong><strong>{usd(load.gross_cents)}</strong></div>
    <small>1 PDF · {packet.pageCount} pages · {packet.sources.length-1} POD {packet.sources.length===2?'file':'files'}</small>
    <div className={css.line}><span>{packet.recipient}</span>
      <button type="button" aria-label="Copy FirstLine email address" onClick={()=>copy(packet.recipient,'Email address copied.')}>Copy</button>
    </div>
    <button type="button" ref={preview} onClick={()=>setViewing(true)}>Preview invoice &amp; documents</button>
    {viewing&&<CompanyDocumentViewer previewOnly file={packet.file} onClose={()=>{
      setViewing(false);setViewed(true);requestAnimationFrame(()=>preview.current?.focus());
    }}/>}
    {repairs>0&&!shared&&<label className={css.review}>
      <input type="checkbox" disabled={!viewed||busy} checked={reviewed} onChange={e=>setReviewed(e.target.checked)}/>
      {viewed?'I checked the corrected pages.':'Preview the PDF to check '+repairs+' corrected '+(repairs===1?'file.':'files.')}
    </label>}
    {!shared&&<>
      <small>Check Sent Items for {packet.number} first. Use your Narta Hotmail account.</small>
      {packet.shareable&&<button type="button" className={css.main} disabled={!allowed} onClick={()=>handoff('share')}>
        {busy?'Checking…':retryTap?'Share PDF':'Share PDF to email'}</button>}
      <div className={css.buttons}>
        <button type="button" className={packet.shareable?undefined:css.main} disabled={!allowed} onClick={()=>handoff('download')}>Download PDF</button>
        <button type="button" onClick={()=>copy(packet.subject,'Subject copied.')}>Copy subject</button>
      </div>
      {downloaded&&<button type="button" disabled={!allowed} onClick={()=>handoff('compose')}>Open email · Attach PDF manually</button>}
    </>}
    {notice&&<small role="status">{notice}</small>}
    {!busy&&draft.officeBilling.can_edit&&<details open={shared||undefined}><summary>Already sent?</summary>
      <CompanyBilling load={load} billing={draft.officeBilling} onSaved={()=>{setRecorded(true);onRefresh?.();}}/>
    </details>}
  </section>;
}
