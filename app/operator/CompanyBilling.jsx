'use client';
import React,{useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {usd} from './portalData.js';
import {billingLabel,deliveryState,readBillingIds} from './companyBilling.js';
import {reconciliationInfo,reconciliationLabel} from './invoiceReconciliation.js';
import FirstLineDelivery from './FirstLineDelivery.jsx';
import css from './companyBilling.module.css';

const labels={none:'Not invoiced',invoiced:'Invoiced',paid:'Paid'};
const invoiceFormat=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const dateFormat=new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'America/Chicago'});
function day(value){
  return value&&Number.isFinite(Date.parse(value))?dateFormat.format(new Date(value)):'';
}

export default function CompanyBilling({load,billing,onSaved,invoiceFiled=false}){
  if(!billing||billing.load_id!==load.id||!Object.hasOwn(labels,billing.status)||
    !Number.isSafeInteger(billing.revision)||billing.revision<0){
    return <p className={css.unavailable}>Billing status unavailable. Refresh to check again.</p>;
  }
  // A refreshed record invalidates any unfinished confirmation.
  return <BillingCard key={[load.id,billing.revision,billing.status,billing.source,billing.can_edit,billing.firstlineDelivery,billing.canConfirmDelivery,billing.reconciliation?.recognizedAt].join(':')}
    load={load} billing={billing} onSaved={onSaved} invoiceFiled={invoiceFiled}/>;
}

function BillingCard({load,billing,onSaved,invoiceFiled}){
  const client=usePortalClient(),lock=useRef(false);
  const {status,invoice_number:number,revision}=billing;
  const suggested=number||(load.load_number?'NEX-'+load.load_number:'');
  const [invoice,setInvoice]=useState(()=>invoiceFormat.test(suggested)?suggested:'');
  const [mode,setMode]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const editable=billing.can_edit===true;
  const info=reconciliationInfo(billing);
  const delivery=deliveryState(billing);
  async function refreshDelivery(){
    const [fresh]=await readBillingIds(client,[load.id]);
    if(!fresh)throw Error();
    onSaved(fresh);
  }
  const correction=mode==='undo';
  const target=correction?(status==='paid'?'invoiced':'none'):(status==='none'?'invoiced':'paid');
  const enteringNumber=status==='none'&&mode==='advance';
  const invalid=enteringNumber&&Boolean(invoice.trim())&&!invoiceFormat.test(invoice.trim());
  const date=day(status==='paid'?billing.paid_at:billing.invoiced_at);
  const canCorrect=editable&&status!=='none'&&billing.source==='manual';
  const action=status==='none'?'Mark invoiced':'Mark paid';
  const confirm=correction?'Confirm correction':status==='none'?'Confirm invoiced':'Confirm paid';
  const question=correction?(status==='paid'?'Change Paid back to Invoiced?':'Remove the invoice status from this load?'):
    status==='none'?'Did you submit this invoice to FirstLine?':'Did your company receive payment from FirstLine?';
  async function save(){
    if(lock.current||!editable||invalid||error||!(correction?canCorrect:mode==='advance'&&status!=='paid'))return;
    lock.current=true;setBusy(true);
    try{
      const {data,error:problem}=await client.rpc('rr_company_mark_billing',{
        p_load_id:load.id,p_status:target,p_revision:revision,
        p_invoice_number:target==='none'?null:enteringNumber?invoice.trim()||null:number||null,
      });
      if(problem)throw problem;
      if(data?.load_id!==load.id||data.status!==target||!Number.isSafeInteger(data.revision)||data.revision<=revision){
        throw Error('Unconfirmed update');
      }
      onSaved(data);
    }catch(e){
      setError(e?.code==='40001'||/stale|changed|refresh|revision/i.test(e?.message||'')?
        'Billing changed. Refresh this load to see the latest status.':
        'Could not confirm the update. Refresh this load before trying again.');
    }finally{lock.current=false;setBusy(false);}
  }
  return <section className={css.card} aria-label="Billing" data-operator-update-pending={(mode&&!error)||busy?'true':undefined}>
    <div className={css.heading}>
      <h4>Billing</h4>
      <span className={css.badge} data-status={delivery||status} role="status">{invoiceFiled&&status==='none'?'Check submission':billingLabel(billing)||labels[status]}</span>
    </div>
    <div className={css.summary}>
      <strong>{usd(info?.cents??billing.invoice_total_cents??load.gross_cents)}</strong>
      {number&&<span>#{number.replace(/^#/,'')}</span>}
      {date&&<span>{date}</span>}
    </div>
    {info?.payment&&<small>{reconciliationLabel({...info,receipt:''})}</small>}
    {delivery&&!mode&&<FirstLineDelivery billing={billing} showTitle={false} onRefresh={refreshDelivery}/>}
    {invoiceFiled&&status==='none'&&!mode&&<small>Invoice PDF on file. Check Hotmail Sent Items before marking it invoiced.</small>}
    {error?<p role="alert">{error}</p>:!mode?<div className={css.actions}>
      {editable&&status!=='paid'&&<button className={css.main} type="button" onClick={()=>setMode('advance')}>{action}</button>}
      {canCorrect&&<button type="button" onClick={()=>setMode('correct')}>Correct status</button>}
    </div>:mode==='correct'?<div className={css.actions}>
      <button type="button" className={css.undo} onClick={()=>setMode('undo')}>{status==='paid'?'Undo payment':'Undo invoice'}</button>
      <button type="button" onClick={()=>setMode('')}>Cancel</button>
    </div>:<div className={css.confirm}>
      <strong>{question}</strong>
      {enteringNumber&&<p>This records submission. A FirstLine receipt confirms delivery.</p>}
      {enteringNumber&&<label>Invoice number
        <input value={invoice} placeholder="Optional" disabled={busy} maxLength={64} autoCorrect="off"
          spellCheck={false} aria-invalid={invalid} onChange={e=>setInvoice(e.target.value)}/>
      </label>}
      {invalid&&<p role="alert">Start with a letter or digit. Use only letters, digits, dots, underscores or hyphens.</p>}
      <p>This only updates the status. It won’t send email, move money or change driver pay.</p>
      <div className={css.actions}>
        <button type="button" disabled={busy||invalid} className={correction?css.undo:css.main} onClick={save}>{busy?'Saving…':confirm}</button>
        <button type="button" disabled={busy} onClick={()=>setMode('')}>Cancel</button>
      </div>
    </div>}
  </section>;
}
