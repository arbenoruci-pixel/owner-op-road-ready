'use client';
import React,{useEffect,useState} from 'react';
import {documentStatus} from './documentStatus.js';
import css from './companyDirectory.module.css';

const stamp=value=>new Date(value).toLocaleString('en-US',{
  month:'short',day:'numeric',year:'numeric',timeZone:'America/Chicago',hour:'numeric',minute:'2-digit'
})+' CT';

export default function DocumentStatus({client,loadId,revision}){
  const [result,setResult]=useState(null);
  const [attempt,reload]=useState(0);
  useEffect(()=>{
    let active=true;
    const controller=new AbortController();
    const delay=setTimeout(()=>controller.abort(),12000);
    async function read(){
      try{
        const query=client.rpc('rr_company_document_status',{p_load_id:loadId});
        const {data,error}=await query.abortSignal(controller.signal);
        if(error)throw error;
        const view=documentStatus(data,loadId);
        if(active)setResult({view,loadId,revision,attempt});
      }catch{
        if(active)setResult({failed:true,loadId,revision,attempt});
      }finally{clearTimeout(delay);}
    }
    void read();
    return ()=>{active=false;clearTimeout(delay);controller.abort();};
  },[client,loadId,revision,attempt]);
  const current=result?.loadId===loadId&&result.revision===revision&&result.attempt===attempt?result:null;
  const view=current?.view;
  return <details className={css.card}>
    <summary>Document status · {view?view.coverage+(view.review?' · Check records':''):current?'Unavailable':'Checking…'}</summary>
    {current?.failed&&<p role="alert">Could not check the saved documents or broker emails. Check again before sending.</p>}
    {view&&<>
      <small>Checked {stamp(view.checkedAt)} · Only records saved on the server appear here.</small>
      <h4>Current files by stop</h4>
      {view.stops.map(row=><div key={row.title}>
        <strong>{row.title}</strong>
        <p>{row.state}{row.filedAt?' · Last filed '+stamp(row.filedAt):''}</p>
        {row.action&&<p><strong>{row.action}</strong></p>}
      </div>)}
      <h4>Broker email history</h4>
      <small>Historical records can cover older files. Check Outlook for messages sent outside MyLoad.</small>
      {!view.history.length&&<p>No broker document email recorded here.</p>}
      {view.history.map((row,index)=><div key={index}>
        <strong>{row.title}</strong> <small>· {stamp(row.updatedAt)}</small>
        <p>{row.state}</p>
        {!!row.to.length&&<p>To · {row.to.join(', ')}</p>}
        {!!row.cc.length&&<p>CC · {row.cc.join(', ')}</p>}
        {row.action&&<p><strong>{row.action}</strong></p>}
      </div>)}
    </>}
    <button type="button" disabled={!current} onClick={()=>reload(n=>n+1)}>{current?'Refresh document status':'Checking records…'}</button>
  </details>;
}
