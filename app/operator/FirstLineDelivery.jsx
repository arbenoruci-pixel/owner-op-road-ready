'use client';

import React,{useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {billingLabel,deliveryState} from './companyBilling.js';
import {reconciliationInfo} from './invoiceReconciliation.js';
import css from './firstLineDelivery.module.css';

export const deliveryTone=state=>state==='received'?'green':state==='failed'?'red':'amber';
const mailbox='https://outlook.live.com/mail/0/inbox';
const mobile='https://www.bankeasy.com/firstlinefunding-group/about-us/mobile-app';

function DeliveryEvidence({billing,onRefresh}){
  const client=usePortalClient(),lock=useRef(false);
  const [outcome,choose]=useState(''),[reference,note]=useState('');
  const [busy,working]=useState(false),[message,warn]=useState('');
  const ref=reference.trim();
  const valid=(outcome==='received'||(billing.firstlineDelivery==='pending'&&outcome==='failed'))&&ref.length>=8&&ref.length<=250&&/[\p{L}\p{N}]/u.test(ref);
  async function record(){
    if(lock.current||!valid||message)return;
    lock.current=true;working(true);
    try{
      const {data,error}=await client.rpc('rr_company_confirm_delivery',{
        p_load_id:billing.load_id,p_revision:billing.revision,p_outcome:outcome,p_reference:ref
      });
      if(error||data!==true)throw Error();
      try{await onRefresh();}
      catch{warn('Evidence saved. Refresh the invoice to see the latest status.');}
    }catch{warn('Could not confirm this update. Refresh the invoice before trying again.');}
    finally{working(false);}
  }
  return <details data-operator-update-pending={busy||undefined}>
    <summary>Record delivery evidence</summary>
    <div className={css.controls}>
      <label>FirstLine delivery result
        <select value={outcome} disabled={busy||Boolean(message)} onChange={e=>choose(e.target.value)}>
          <option value="">Choose evidence</option>
          <option value="received">Receipt from FirstLine</option>
          {billing.firstlineDelivery==='pending'&&<option value="failed">Undeliverable notice</option>}
        </select>
      </label>
      <label>Delivery evidence reference
        <input required minLength={8} maxLength={250} autoComplete="off" disabled={busy||Boolean(message)}
          placeholder="Message time and subject" value={reference} onChange={e=>note(e.target.value)}/>
      </label>
      <small>Match the invoice number and amount. Enter a short reference (8–250 characters). Never paste the email body.</small>
      <button type="button" disabled={busy||!valid||Boolean(message)} onClick={record}>{busy?'Saving…':'Save delivery evidence'}</button>
      {message&&<p role="alert">{message}</p>}
    </div>
  </details>;
}

export default function FirstLineDelivery({billing,state=deliveryState(billing),onRefresh,showTitle=true,resendOptions=false}){
  const info=reconciliationInfo(billing);
  const title=state==='review'?'Check invoice submission':state==='sending'?'Invoice submission in progress':
    state==='invoiced'?'Invoice on file':['pending','failed','received'].includes(state)?
      billingLabel({status:'invoiced',firstlineDelivery:state}):'Could not verify prior submissions';
  const canRecord=billing?.status==='invoiced'&&billing.canConfirmDelivery===true&&onRefresh&&
    ['pending','failed'].includes(billing.firstlineDelivery);
  return <div className={css.delivery} data-delivery={state}>
    {showTitle&&<strong data-tone={deliveryTone(state)}>{title}</strong>}
    {state==='received'?<>
      <span>FirstLine confirmed receipt. Payment is tracked separately.</span>
      {info&&<small>{info.receipt==='linked'?'Authenticated reply linked to the original submission.':'Receipt already recorded. No repeat submission needed.'}</small>}
    </>:info?.receipt==='recognized'?<>
      <span>Reply found on {new Date(info.recognizedAt).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT. Review the original submission before another copy.</span>
      <a href={mailbox} target="_blank" rel="noopener noreferrer">Verify in Outlook</a>
    </>:<>
      {state==='failed'?<>
        <span>Invoice email failed. {resendOptions?'Review the resend options for this saved invoice.':'Open the existing invoice to review resend options.'} Keep the existing invoice number and amount.</span>
        <span>Check for a later FirstLine receipt before sending another copy.</span>
        <a href={mobile} target="_blank" rel="noopener noreferrer">Open FirstLine Mobile instructions</a>
      </>:<>
        {state==='pending'&&<span>Email submission confirmed. Waiting for FirstLine's receipt.</span>}
        <span>Check the provider's submission evidence and office replies for a FirstLine receipt or an undeliverable notice.</span>
        {state==='pending'&&billing&&<span>Review the existing submission before another attempt.</span>}
      </>}
      <a href={mailbox} target="_blank" rel="noopener noreferrer">Check office email replies</a>
    </>}
    {canRecord&&<DeliveryEvidence key={[billing.load_id,billing.revision,billing.firstlineDelivery].join(':')} billing={billing} onRefresh={onRefresh}/>}
  </div>;
}
