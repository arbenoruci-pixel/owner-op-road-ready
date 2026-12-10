'use client';

import {CompletedFileDownload} from './CompletedDownloads.jsx';
import React,{useEffect,useRef,useState} from 'react';

// Outlook's Mail.Send grant cannot read the mailbox. Dispatch records the NDR
// for the exact submission it reviewed. Checking status never sends mail.
export default function PodDeliveryOutcomes({client,loadId,stopKey,onChanged,revision=0,driverPreview=true}){
  const [rows,setRows]=useState([]),[error,setError]=useState(''),[confirm,setConfirm]=useState('');
  const [busy,setBusy]=useState(false),[refresh,setRefresh]=useState(0);
  const lock=useRef(false),version=useRef(0);
  useEffect(()=>{
    const tick=++version.current;
    setError('');setConfirm('');setRows([]);
    async function read(){
      try{
        const {data,error}=await client.rpc('rr_pod_delivery_outcomes',{p_load_id:loadId,p_stop_key:stopKey});
        if(error||!Array.isArray(data))throw Error();
        if(version.current===tick)setRows(data);
      }catch{if(version.current===tick)setError('Could not verify delivery reports.');}
    }
    void read();return()=>{++version.current;};
  },[client,loadId,stopKey,refresh,revision]);
  async function record(row,action){
    if(lock.current)return;
    const tick=version.current;
    lock.current=true;setBusy(true);setError('');
    try{
      const {data,error}=await client.rpc('rr_pod_delivery_outcomes',{p_load_id:loadId,p_stop_key:stopKey,p_attempt:row.id,p_action:action});
      if(error||!Array.isArray(data))throw Error();
      if(version.current===tick){setRows(data);setConfirm('');onChanged?.();}
    }catch{if(version.current===tick)setError('Could not verify this change. Refresh the delivery report.');}
    finally{lock.current=false;setBusy(false);}
  }
  if(!rows.length&&!error)return null;
  return <section aria-label="POD email delivery reports">
    {rows.map(row=>{
      const bounced=!!row.returnedAt&&!row.brokerReceivedAt;
      const action=bounced?'received':'returned';
      return <div key={row.id}>
        <strong>{row.brokerReceivedAt?'Broker receipt confirmed by dispatch':bounced?'POD email returned':'Outlook accepted the POD for sending'}</strong>
        <p>{row.recipient} · {new Date(row.submittedAt).toLocaleString()} · {row.documentIds.length} {row.documentIds.length===1?'file':'files'}</p>
        {bounced&&<p role="alert">Delivery failed. The POD is saved. Check the return notice in Hotmail and confirm the broker’s approved paperwork channel before sending again.</p>}
        {bounced&&row.documentIds.map(id=><CompletedFileDownload key={id} client={client} loadId={loadId}
          file={{id,kind:'pod',original:true}} driverPreview={driverPreview}/>)}
        {row.canReport&&!row.brokerReceivedAt&&(
          confirm===row.id?<div>
            <p>{bounced?'Has the broker confirmed receipt of all the POD files in this submission?':'Does the Hotmail return notice match this load, recipient and submission time?'}</p>
            <button type="button" disabled={busy} onClick={()=>record(row,action)}>{bounced?'Yes, broker confirmed receipt':'Yes, record returned email'}</button>
            <button type="button" disabled={busy} onClick={()=>setConfirm('')}>Cancel</button>
          </div>:<button type="button" disabled={busy} onClick={()=>setConfirm(row.id)}>{bounced?'Record broker confirmation':'Report a returned email'}</button>
        )}
      </div>;
    })}
    {error&&<p role="alert">{error} <button type="button" disabled={busy} onClick={()=>setRefresh(n=>n+1)}>Refresh report</button></p>}
  </section>;
}
