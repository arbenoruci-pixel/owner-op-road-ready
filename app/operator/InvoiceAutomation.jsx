'use client';
import React,{useRef,useState} from 'react';
import d from './nartaDashboard.module.css';

const labels={ready:'Ready for automatic submission',pending:'Waiting for verified check',queued:'Waiting for verified check',preparing:'Preparing invoice',sending:'Submitting',accepted:'Submitted · awaiting FirstLine receipt',submitted:'Submitted · awaiting FirstLine receipt',review:'Needs review',held:'Needs review',blocked:'Needs review',stale:'Documents changed · review again',disabled:'Paused'};
const reasons={
  owner_required:'Company owner review required',future_delivery_required:'Completed before automatic sending was enabled',
  delivery_review_required:'Confirm delivery details',existing_invoice_requires_review:'Check the existing invoice submission',
  approved_rate_and_pods_required:'Approve the rate confirmation and signed PODs',
  signed_documents_and_charges_review_required:'Review the signed documents and charges',
  charges_review_required:'Confirm invoice charges and who paid the lumper',driver_lumper_report_changed:'Driver lumper report changed · review again',
  source_changed:'Documents changed · review again',document_unavailable:'A document could not be verified',
  unsupported_document:'Review this document in the invoice',packet_too_large:'Use the invoice review to prepare the attachment',
  invalid_packet:'Review the invoice packet',stale:'Invoice evidence changed · review again',
  sender_unavailable:'Invoice sender needs attention',submission_uncertain:'Check the existing send result before another attempt',
  owner_revoked:'Automatic submission cancelled · manual review available',
};
function valid(value){
  return value&&value.owner===true&&typeof value.enabled==='boolean'&&value.future_only===true&&
    value.recipient==='ffg@firstlinefundinggroup.com'&&Array.isArray(value.loads)&&
    value.loads.every(row=>typeof row.load_id==='string'&&typeof row.status==='string'&&Array.isArray(row.blocking_reasons));
}
export default function InvoiceAutomation({client,openInvoice}){
  const [state,setState]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const lock=useRef(false);
  async function refresh(enabled){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const result=typeof enabled==='boolean'?
        await client.rpc('rr_company_auto_invoice_set',{p_enabled:enabled}):
        await client.rpc('rr_company_auto_invoice_status');
      if(result.error||!valid(result.data))throw Error('Could not verify automatic invoice settings. Refresh before continuing.');
      setState(result.data);
    }catch(e){setState(null);setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  return <details className={d.fold} onToggle={e=>{if(e.currentTarget.open&&!state&&!busy)void refresh();}}>
    <summary><span>Automatic invoices</span><small>{state?(state.enabled?'ON':'OFF'):'Settings'}</small></summary>
    <div className={d.settingBody}>
      <p className={d.muted}>After Finish, each load with a POD waits one hour from the last change. Adding files or editing the load restarts the hour. An open product return keeps invoicing on hold until resolved.</p>
      <small>Eligible invoices go to FirstLine on the next automatic check once document and charge checks pass. Broker Watch checks every 15 minutes while mailbox monitoring is active.</small>
      {error&&<p role="alert" className={d.warning}>{error}</p>}
      {state&&<>
        <label className={d.toggle}><input type="checkbox" checked={state.enabled} disabled={busy} onChange={e=>void refresh(e.target.checked)}/><span>Automatically send reviewed invoices to FirstLine</span></label>
        <small>Applies to deliveries completed after enabling. Missing documents, changed amounts and uncertain send results stay in review. Existing invoices are excluded.</small>
        <small>To: {state.recipient} · From: docs@nartaexpress.com · Office copy: nartaexpress@hotmail.com</small>
        {state.loads.length>0?<div className={d.panel}>{state.loads.slice(0,10).map(row=><div className={d.task} key={row.load_id}>
          <strong>Load #{row.load_number}</strong><span>{labels[row.status]||'Review invoice status'}</span>
          {row.blocking_reasons.length>0&&<small>{row.blocking_reasons.map(reason=>reasons[reason]||'Open the invoice to check its current requirements.').filter((value,index,array)=>array.indexOf(value)===index).join(' · ')}</small>}
          {openInvoice&&<button type="button" className={d.textButton} onClick={()=>openInvoice(row.load_id)}>Review invoice</button>}
        </div>)}</div>:<p className={d.muted}>No new delivery invoices are waiting for automatic submission.</p>}
        {state.loads.length>10&&<small>Showing the 10 most recent delivery invoices.</small>}
      </>}
      <button type="button" className={d.textButton} disabled={busy} onClick={()=>void refresh()}>{busy?'Checking…':'Refresh invoice automation'}</button>
    </div>
  </details>;
}

