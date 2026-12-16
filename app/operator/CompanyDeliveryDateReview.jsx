'use client';

import React,{useEffect,useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {readDeadline} from './operatorRead.js';
import {chicagoDay,formatDay,moveDay,weekStart} from './financials.js';
import s from './companyDeliveryDate.module.css';

const dateOnly=value=>typeof value==='string'&&/^\d{4}-\d\d-\d\d$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;

async function review(client,load,changes){
  const {data,error}=await readDeadline((client.networkClient||client).rpc('rr_company_delivery_date_review',{
    p_operator_id:load.operator_id,p_load_id:load.id,...changes,
  }),changes?20000:10000);
  if(error)throw error;
  if(data?.operator_id!==load.operator_id||data.load_id!==load.id||
     !Array.isArray(data.final_pod_ids)||!data.version)throw Error();
  return data;
}

function errorText(error,writing){
  if(error?.code==='42501')return 'Only the carrier owner can confirm this date. Open the load from the owner account.';
  if(error?.code==='40001')return 'This load or its proof changed. Refresh and check the final POD again.';
  if(error?.code==='22023'&&error.message)return error.message;
  return writing?'Could not verify the save. Reconnect and refresh before trying again.':
    'Could not check the latest delivery records. Reconnect and refresh.';
}

function DateForm({client,load,context,docs,DocumentButton,onSaved,onRefresh}){
  const [date,setDate]=useState(dateOnly(context.suggested_date)?context.suggested_date:'');
  const [choice,choose]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const lock=useRef(false);
  const files=docs.filter(d=>d.load_id===load.id&&d.kind==='pod'&&d.is_ready&&d.is_current&&context.final_pod_ids.includes(d.id));
  const selected=files.length===1&&context.final_pod_ids.length===1?files[0]:files.find(d=>d.id===choice);
  const week=context.paid_week||context.locked_week;
  const today=chicagoDay();
  // A confirmed Monday morning delivery can belong to the prior freight week.
  // The RPC validates the actual timestamp against its locked allocation.
  const conflict=week&&dateOnly(date)&&weekStart(date)!==week&&
    !(date>='2026-12-21'&&date===moveDay(week,7)&&date===context.suggested_date);
  const guard=context.blocked_reason||(!files.length||files.length!==context.final_pod_ids.length?
    'The final delivery POD is unavailable. Check the stop documents in the full load and refresh.':'');
  const dateError=conflict?'This date belongs to another week. Check the settlement with accounting before changing weeks.':
    date>today?'The delivery date cannot be in the future.':'';
  async function save(){
    if(lock.current||guard||dateError||!selected||!dateOnly(date))return;
    lock.current=true;setBusy(true);setError('');
    try{
      const result=await review(client,load,{p_version:context.version,p_date:date,p_proof_id:selected.id});
      if(result.actual_delivery_date!==date)throw Error();
      onSaved(date);
    }catch(e){setError(errorText(e,true));}
    finally{lock.current=false;setBusy(false);}
  }
  return <div className={s.form} data-operator-update-pending={busy||undefined}>
    {context.paid_week&&<p className={s.paid}>✓ Paid week · {formatDay(context.paid_week)} – {formatDay(moveDay(context.paid_week,6))}
      {dateOnly(context.recorded_date)&&<small>Delivery date used for pay · {formatDay(context.recorded_date)}</small>}</p>}
    <strong>Check the signed POD{context.stop_number?' · Delivery '+context.stop_number:''}</strong>
    {files.length>1&&<label>Final delivery POD
      <select value={choice} disabled={busy} onChange={e=>choose(e.target.value)}>
        <option value="">Choose a file</option>
        {files.map((d,i)=><option key={d.id} value={d.id}>{i+1} · {d.file_name}</option>)}
      </select>
    </label>}
    {selected&&<DocumentButton key={selected.id} doc={selected} caption="View signed POD"/>}
    {guard?<p role="alert">{guard}</p>:<>
      {dateOnly(context.suggested_date)&&<p>{context.source==='stop'?'Stop marked complete':'POD uploaded'} on {formatDay(context.suggested_date)} (Chicago).
        {' '}Use the date on the signed POD if it differs.</p>}
      <label>Actual delivery date
        <input type="date" value={date} disabled={busy} max={today} required onChange={e=>{setDate(e.target.value);setError('');}}/>
      </label>
      <small>Only the date is saved. Payments and invoices stay unchanged. No email is sent.</small>
      {(dateError||error)&&<p role="alert">{dateError||error}</p>}
      <button type="button" className={s.save} onClick={save} disabled={busy||!selected||!dateOnly(date)||!!dateError}>
        {busy?'Saving…':'Save delivery date'}
      </button>
    </>}
    {(guard||error)&&<button type="button" disabled={busy} onClick={onRefresh}>Refresh delivery details</button>}
  </div>;
}

export default function CompanyDeliveryDateReview({load,operator,viewerId,docs,DocumentButton,onSaved,onRefresh}){
  const client=usePortalClient(),owner=viewerId===operator.carrier_user_id&&Boolean(viewerId);
  const [state,setState]=useState({}),[attempt,retry]=useState(0);
  const [saved,setSaved]=useState('');
  const confirmed=saved||load.actual_delivery_date||state.data?.actual_delivery_date||'';
  useEffect(()=>{
    if(!owner||confirmed)return;
    let current=true;
    setState({});
    review(client,load).then(data=>{if(current)setState({data});},
      e=>{if(current)setState({error:errorText(e,false)});});
    return ()=>{current=false;};
  },[client,load.id,load.operator_id,owner,confirmed,attempt]);
  function refresh(){setState({});retry(n=>n+1);onRefresh();}
  return <section className={s.review} aria-label="Delivery date review">
    {confirmed?<div role="status" className={s.paid}>
      <strong>{saved?'Delivery date saved':'Delivery date already recorded'} · {formatDay(confirmed)}</strong>
      <p>Load #{load.load_number} · Payment and invoice unchanged.</p>
    </div>:<>
      <h3>Delivery date missing</h3>
      <p>The invoice is on file. The actual delivery date is blank. A POD upload alone doesn’t confirm when the receiver signed.</p>
      {!owner?<p>The carrier owner can save the date after checking the final POD.</p>:
        state.error?<><p role="alert">{state.error}</p><button type="button" onClick={refresh}>Refresh delivery details</button></>:
        !state.data?<p role="status">Checking final delivery and payment records…</p>:
        <DateForm client={client} load={load} context={state.data} docs={docs} DocumentButton={DocumentButton}
          onRefresh={refresh} onSaved={date=>{setSaved(date);onSaved();}}/>}
    </>}
  </section>;
}
