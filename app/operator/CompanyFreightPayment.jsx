'use client';

import React,{useEffect,useRef,useState} from 'react';
import {databaseCents,settlementDisplay} from '../../lib/rr-lease/intake-contract.js';
import {chicagoDay,formatDay} from './financials.js';
import {payoutLabel,payWeek} from './payPresentation.js';
import {rows,usd} from './portalData.js';
import s from './freightWeek.module.css';

function parseReceipt(raw,receipt){
  const netCents=databaseCents(receipt?.payment_amount_cents,'payment_amount_cents');
  if(receipt.operator_id!==raw.operator_id||receipt.week_start!==raw.week_start||receipt.status!=='paid'||
    netCents<=0||typeof receipt.paid_at!=='string'||!Number.isFinite(Date.parse(receipt.paid_at)))throw Error();
  const paidOn=chicagoDay(new Date(receipt.paid_at));
  if(paidOn<raw.week_start||paidOn>chicagoDay())throw Error();
  return {netCents,paidOn};
}

// An issued week uses the recorded ledger. Recalculating the office estimate
// could count the same one-time items again after they have been posted.
export async function readFreightPayment(client,raw){
  const {operator_id:id,settlement_id:statement,week_start:week,status}=raw;
  try{
    if(raw.recorded_payment!=null){
      if(status!=='paid')throw Error();
      return parseReceipt(raw,raw.recorded_payment);
    }
    if(!statement)throw Error();
    const [[row],[payment]]=await Promise.all([
      rows(client.from('rr_lease_settlement_totals').select('*')
        .eq('operator_id',id).eq('settlement_id',statement).eq('week_start',week)),
      rows(client.from('rr_lease_settlements').select('id,status,paid_at,payment_reference,payment_amount_cents')
        .eq('operator_id',id).eq('id',statement)),
    ]);
    if(row?.settlement_id!==statement||row.operator_id!==id||row.week_start!==week||
      row.status!==status||payment?.id!==statement||payment.status!==status)throw Error();
    const totals=settlementDisplay(row);
    const [,label]=payoutLabel(status,totals,payment);
    if(label==='Paid')return {netCents:totals.netCents,paidOn:chicagoDay(new Date(payment.paid_at))};
    if(label==='Issued'&&payment.paid_at==null&&payment.payment_amount_cents==null&&!payment.payment_reference)
      return {netCents:totals.netCents};
    throw Error();
  }catch{
    throw Error('Could not verify the recorded statement. Tap Refresh to check payment details.');
  }
}

export function RecordedFreightWeek({raw,...props}){
  const {netCents,paidOn}=raw.recorded;
  return <>
    <div className={s.net} role="status">
      <div><b>{paidOn?'Paid amount':'Issued amount'}</b><small>{paidOn?'Recorded':'Issued'}</small></div>
      <strong>{usd(netCents)}</strong>
      <p>{raw.company_name||raw.driver_name}</p>
      {paidOn&&<b className={s.saved}>{raw.recorded_payment?'Marked paid':'Paid'} {formatDay(paidOn)}</b>}
    </div>
    {raw.status==='issued'&&netCents>0&&<CompanyFreightPayment {...props} raw={raw} netCents={netCents}/>}
  </>;
}

const paymentErrors={
  '40001':'This week changed. Check the refreshed amounts before confirming.',
  '42501':'Only the carrier owner can record payment for an eligible settlement.',
  '23505':'Payment is already recorded for this settlement. Check payment history.',
};

function PaymentConfirmation({client,raw,netCents,busy,setBusy,onRefresh,close}){
  const dialog=useRef(null),lock=useRef(false);
  const week=raw.week_start;
  useEffect(()=>{
    const node=dialog.current;
    node.showModal();
    return ()=>node.close();
  },[]);
  async function confirm(){
    if(busy||lock.current)return;
    lock.current=true;setBusy(true);
    let notice={error:'Could not confirm the payment. Check the refreshed status before trying again.'};
    try{
      const {data,error}=await client.rpc('rr_company_record_freight_payment',{
        p_operator_id:raw.operator_id,p_week:week,p_revision:raw.revision,p_source_hash:raw.source_hash,
        p_net_cents:netCents,p_confirmed:true,
      });
      if(error){
        const message=paymentErrors[error.code]||(error.code==='22023'&&error.message);
        if(message)notice={error:message};
      }else{
        const recorded=parseReceipt(raw,data);
        if(recorded.netCents===netCents)notice=recorded;
      }
    }catch{/* Read back the statement even if the connection dropped after the commit. */}
    finally{setBusy(false);onRefresh(notice);}
  }
  return <dialog ref={dialog} className={s.payment} aria-label="Mark as Paid" data-operator-update-pending="true"
    onCancel={e=>{e.preventDefault();if(!lock.current)close();}}>
    <div className={s.editor}>
      <h3>Already paid this driver in full?</h3>
      <div><b>{raw.driver_name}</b>{raw.company_name&&<p>{raw.company_name}</p>}</div>
      <div className={s.recap}><b>{payWeek(week)}</b><strong>{usd(netCents)}</strong></div>
      <p>This saves the payment status only. No money or email will be sent.</p>
      <div className={s.actions}>
        <button type="button" disabled={busy} onClick={close}>Cancel</button>
        <button type="button" className={s.markPaid} disabled={busy} onClick={confirm}>{busy?'Recording…':'Mark as Paid'}</button>
      </div>
    </div>
  </dialog>;
}

export default function CompanyFreightPayment(props){
  const [open,setOpen]=useState(false);
  return <>
    <button type="button" className={s.markPaid} disabled={props.busy}
      aria-haspopup="dialog" onClick={()=>setOpen(true)}>Paid</button>
    {open&&<PaymentConfirmation {...props} close={()=>setOpen(false)}/>}
  </>;
}
