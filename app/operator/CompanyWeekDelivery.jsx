'use client';
import React,{useEffect,useRef,useState} from 'react';
import {formatDay} from './financials.js';
import {usd} from './portalData.js';
import s from './freightWeek.module.css';

async function delivery(client,raw){
  const {data:v,error}=await client.rpc('rr_company_week_delivery',{p_operator_id:raw.operator_id,p_week:raw.week_start});
  if(error||!v||v.operator_id!==raw.operator_id||v.week_start!==raw.week_start)throw Error();
  if(v.revision!==raw.revision||v.source_hash!==raw.source_hash)return {status:'stale'};
  if(!v.email||!v.driver_id||!v.driver_name||v.driver_name!==raw.driver_name)return {status:'unavailable'};
  return v;
}

export default function CompanyWeekDelivery({raw,m,client,active,busy,setBusy,preview}){
  const [info,set]=useState(null),[confirm,ask]=useState(false),[sending,progress]=useState(false);
  const lock=useRef(false);
  useEffect(()=>{
    let live=true;
    delivery(client,raw).then(v=>{if(live)set(v);}).catch(()=>{if(live)set({status:'unknown'});});
    return ()=>{live=false;};
  },[client,raw]);
  if(!info)return <p role="status">Checking driver delivery…</p>;
  const {status,email,driver_name:driver,driver_id:driverId}=info;
  const retry=status==='retry',previous=info.sent_revision&&info.sent_revision<raw.revision;
  const inApp=info.document_id&&info.sent_revision===raw.revision;
  const disabled=busy||sending;
  async function send(){
    if(disabled||lock.current||!confirm)return;
    lock.current=true;setBusy(true);progress(true);
    let outcome;
    try{
      const {data,error}=await client.functions.invoke('rr-settlement-send',{body:{
        operatorId:raw.operator_id,week:raw.week_start,revision:raw.revision,sourceHash:raw.source_hash,
        driverId,email,netCents:m.netCents,
      }});
      if(!error)outcome=data?.status;
    }catch{/* Read back both channels before offering another attempt. */}
    try{
      const fresh=await delivery(client,raw);
      if(fresh.status==='ready'&&outcome!=='accepted')set({status:outcome==='denied'?'unavailable':'unknown'});
      else set(fresh.status==='ready'?{status:'review'}:fresh);
    }catch{set({status:'unknown'});}
    finally{ask(false);progress(false);setBusy(false);lock.current=false;}
  }
  if(status==='unavailable')return <p role="alert">Check the linked driver account and verified email before sending.</p>;
  if(status==='stale')return <p role="alert">This week changed. Refresh the settlement before sending.</p>;
  if(status==='unknown')return <p role="alert">Could not confirm delivery. Tap Refresh to check the app and email status.</p>;
  if(!['ready','retry','accepted','review','sending'].includes(status))return <p role="alert">Refresh to check delivery.</p>;
  return <section aria-label="Driver delivery" className={s.delivery}>
    {inApp&&<div role="status" className={s.results}>
      <b>✓ In app</b>
      {status==='accepted'?<b>✓ Email accepted</b>:<span>{retry?'Email failed':status==='sending'?'Email pending':'Check email'}</span>}
    </div>}
    {status==='accepted'&&<p>{email} · {new Date(info.accepted_at).toLocaleString('en-US',{timeZone:'America/Chicago',
      month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})} CT</p>}
    {status==='sending'&&<p role="status">Sending to {driver}. Refresh to check the result.</p>}
    {status==='review'&&<p role="alert">Check Sent Items in Narta Outlook before sending again. Email delivery is uncertain.</p>}
    {(status==='ready'||retry)&&<>
      {previous&&<p>An older draft is in Pay. This update will replace it and email the revised PDF.</p>}
      {retry&&<p>The PDF is already in Pay. Retry only the email.</p>}
      {!confirm?<button type="button" className={s.send} disabled={disabled} onClick={()=>ask(true)}>
        {retry?'Retry email':'Send to driver'}</button>:<>
        <h4>{driver}</h4><p>{email}</p>
        <div className={s.recap}><b>{formatDay(m.weekStart)} – {formatDay(m.weekEnd)}</b><strong>{usd(m.netCents)}</strong></div>
        <p>{retry?'Email the saved PDF again.':'Share the draft PDF in MyLoad Pay and attach it to an email from Narta.'} No payment will be made.</p>
        {active&&<p className={s.openWeek}>Week still open. The amount may change.</p>}
        {!retry&&<button type="button" className={s.link} onClick={preview} disabled={disabled}>View driver PDF</button>}
        <button type="button" className={s.send} disabled={disabled} onClick={send}>
          {sending?'Sending…':retry?'Retry email only':'Send to app & email'}</button>
        <button type="button" disabled={disabled} onClick={()=>ask(false)}>Cancel</button>
      </>}
    </>}
  </section>;
}
