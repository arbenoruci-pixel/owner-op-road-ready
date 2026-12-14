'use client';
import React,{useEffect,useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {stopStillOpen} from './stopGuide.js';
import {DraftDocument} from './PodInvoiceDrafts.jsx';
import {canPrepareDraft} from './officeInvoices.js';
import {deliveryState} from './companyBilling.js';
import css from './companyTarget.module.css';

const messages={
  checking:'Checking invoice status…',
  accepted:'The office email was accepted for sending. The office will review the documents for FirstLine.',
  sending:'An invoice request is in progress. Check the status before continuing.',
  review:'Email delivery is uncertain. Check the office mailbox before taking further action.',
  retry:'The request was not sent. Try again when the office mailbox is available.',
  invoiced:'An invoice is already on file.',
  denied:'Invoice requests are available to authorized office staff.',
  unavailable:'Could not check the invoice status.',
  uncertain:'Could not confirm the email request. Check the status before trying again.',
  ineligible:'Check delivery completion and the POD for each stop before requesting an invoice.',
  eligible:'Email the office to review this load and prepare the invoice for FirstLine.',
};
const valid=status=>Object.hasOwn(messages,status)&&!['checking','uncertain','unavailable'].includes(status);
export function InvoiceButtonLabel({children='Generate invoice'}){
  return <><svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
    <path d="M5 3h14v18l-3-2-4 2-4-2-3 2zM8 8h8M8 12h8M8 16h5"/>
  </svg>{children}</>;
}
function InvoiceRequest({load,trip,draft,onInvoice,tracking,billing}){
  const client=usePortalClient(),lock=useRef(false);
  const [status,setStatus]=useState('checking'),[attempt,recheck]=useState(0);
  useEffect(()=>{
    let live=true;
    setStatus('checking');
    async function check(){
      try{
        const {data,error}=await client.rpc('rr_company_invoice_request_status',{p_load_id:load.id});
        if(live)setStatus(!error&&valid(data)?data:'unavailable');
      }catch{if(live)setStatus('unavailable');}
    }
    check();
    return ()=>{live=false;};
  },[client,load.id,attempt]);
  // The inbox only preloads recent drafts. The invoice screen reads this load by ID.
  const mainAction=onInvoice;
  const ready=['eligible','retry'].includes(status)&&trip.completed;
  async function send(){
    if(!ready||lock.current)return;
    lock.current=true;setStatus('submitting');
    try{
      const {data,error}=await client.functions.invoke('rr-invoice-request',{body:{loadId:load.id}});
      const result=error?await error.context?.json?.():data;
      setStatus(valid(result?.status)&&result.status!=='eligible'&&!(error&&result.status==='accepted')?result.status:'uncertain');
    }catch{setStatus('uncertain');}
    finally{lock.current=false;}
  }
  const showDraft=trip.completed&&['eligible','retry','accepted'].includes(status)&&
    draft?.load_id===load.id&&Number(draft.gross_cents)===Number(load.gross_cents)&&
    draft.load_number===load.load_number&&draft.broker_name===load.broker_name&&canPrepareDraft(draft,billing);
  const canCheck=['sending','unavailable','uncertain','review'].includes(status);
  return <div className={css.request} data-operator-update-pending={status==='submitting'||undefined}>
    {mainAction&&<button className={css.send} type="button" onClick={()=>onInvoice(load.id)}>
      <InvoiceButtonLabel>{billing?.load_id===load.id&&deliveryState(billing)==='failed'?'Resend invoice to FirstLine':status==='invoiced'?'Open invoice':'Generate invoice'}</InvoiceButtonLabel>
    </button>}
    {showDraft&&<small>{draft.deliveries.total}/{draft.deliveries.total} deliveries verified · Ready to review</small>}
    <details className={css.moreInvoice} open={(!mainAction||!['eligible','retry'].includes(status))||undefined}>
    <summary>{status==='invoiced'?'Invoice details':'Email the office'}</summary>
    <div role="status" aria-live="polite">
      {status==='accepted'&&<strong>Invoice requested</strong>}
      {status==='invoiced'&&<strong>{tracking?'Invoice on file':'Invoiced'}{draft?.invoice_number?' · #'+draft.invoice_number.replace(/^#/,''):''}</strong>}
      <p>{status==='submitting'?'Sending request…':messages[status]}</p>
    </div>
    {showDraft&&<DraftDocument draft={draft} prepare/>}
    {(ready||status==='submitting')&&<button className={css.send} type="button" disabled={!ready} onClick={send}>
      <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
        <rect x="2.5" y="4.5" width="19" height="15" rx="3"/><path d="m3 6 9 7 9-7"/>
      </svg>{status==='submitting'?'Requesting…':'Request invoice'}</button>}
    {canCheck&&<button type="button" onClick={()=>recheck(n=>n+1)}>Check status</button>}
    </details>
  </div>;
}

export default function CompanyTripProgress({load,route,trip,draft,onInvoice,billed=false,tracking=false,billing,filedInvoice}){
  const drops=route.filter(s=>s.kind==='delivery');
  const steps=route.map(s=>{
    const receipt=s.kind==='delivery'&&s.pods?.length>0;
    const done=Boolean(s.doneAt)||(!s.terminalWorkflow&&Boolean(receipt))||
      (s.kind==='pickup'&&!stopStillOpen(s,route,load.status));
    const arrived=s.arrivedAt||s.terminalProgress?.checkedInAt;
    const note=done?receipt?'POD received':s.kind==='pickup'&&s.bolFiles?.length?'BOL on file':'Complete':
      arrived?'Arrived':trip.completed?'Check record':'Upcoming';
    return {key:s.key,label:(s.kind==='pickup'?'Pickup':'Delivery')+' '+s.number,done,note};
  });
  const current=trip.key==='active'?steps.findIndex(s=>!s.done):-1;
  const delivered=drops.filter(s=>!stopStillOpen(s,route,load.status)).length;
  const summary=trip.completed&&drops.length&&delivered===drops.length?delivered+'/'+drops.length+' delivered':trip.stage;
  return <section aria-label="Trip progress" className={css.trip}>
    <div><h4>Trip progress</h4><span>{summary}</span></div>
    {steps.length?<ol>{steps.map((step,i)=><li key={step.key} data-step={step.done?'done':current===i?'current':'pending'}>
      <span aria-hidden="true">{step.done?'✓':i+1}</span><b>{step.label}</b>
      <small>{i===current&&step.note==='Upcoming'?'Next stop':step.note}</small>
    </li>)}</ol>:<p>Stop details unavailable.</p>}
    {filedInvoice||(load.billing_channel==='FIRSTLINE_FACTORED'&&trip.completed&&
      (billed&&onInvoice?<div className={css.request}>
        <button className={css.send} type="button" onClick={()=>onInvoice(load.id)}><InvoiceButtonLabel>{billing?.load_id===load.id&&deliveryState(billing)==='failed'?'Resend invoice to FirstLine':'Open invoice'}</InvoiceButtonLabel></button>
      </div>:<InvoiceRequest load={load} tracking={tracking} trip={trip} draft={draft} onInvoice={onInvoice} billing={billing}/>))}
  </section>;
}
