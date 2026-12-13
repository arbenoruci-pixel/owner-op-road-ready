'use client';
import React,{useEffect,useState,useRef} from 'react';
import {threadKey} from '../../supabase/functions/_shared/broker-thread.js';
import s from './brokerRequirementsReview.module.css';

const events=[['pickup_arrival','Arrival at pickup'],['pickup_documents','Loaded · BOL and pickup photos'],
  ['delivery_arrival','Arrival at delivery'],['pod','Delivered · POD']];
const defaults=()=>Object.fromEntries(events.map(([key])=>[key,'broker']));
const recipients=t=>[...(t?.to||[]),...(t?.cc||[])].join(', ');
export default function BrokerMailRouting({client,loadId}){
  const [stored,setStored]=useState(null),[candidates,setCandidates]=useState([]),[choices,setChoices]=useState(defaults);
  const [busy,setBusy]=useState(''),[notice,setNotice]=useState(''),[scanned,setScanned]=useState(false);
  const [approved,setApproved]=useState(false);
  const active=useRef(false),lock=useRef(false);
  async function read(){
    const {data,error}=await client.rpc('rr_company_broker_mail_routes',{p_load_id:loadId});
    if(error||!data)throw Error('Could not read saved email routing.');
    if(active.current){setStored(data);setChoices(Object.fromEntries(events.map(([e])=>[e,data.settings?.[e]?.mode==='thread'?'saved:'+e:'broker'])));setApproved(false);}
    return data;
  }
  useEffect(()=>{
    active.current=true;setStored(null);setCandidates([]);setChoices(defaults());setScanned(false);setNotice('');
    read().catch(e=>{if(active.current)setNotice(e.message);});
    return()=>{active.current=false;};
  },[client,loadId]);
  async function invoke(action,extra={}){
    const {data,error}=await client.functions.invoke('rr-broker-watch',{body:{action,loadId,...extra},timeout:55000});
    if(error||!data||data.error)throw Error(data?.error||'Email routing unavailable. Enable Broker Watch or check the Outlook thread.');
    return data;
  }
  async function scan(){
    if(lock.current)return;lock.current=true;setBusy('Finding conversations…');setNotice('');
    try{
      const result=await invoke('thread-options');
      if(active.current){setCandidates(result.candidates||[]);setScanned(true);setApproved(false);
        setNotice(result.incomplete?'Search is incomplete. Verify the original thread before selecting.':result.candidates?.length?'Select an original message and review its recipients.':'No matching broker thread found. Broker-only remains available.');}
    }catch(e){if(active.current)setNotice(e.message);}
    finally{lock.current=false;if(active.current)setBusy('');}
  }
  async function save(){
    if(lock.current||!stored||!approved)return;
    lock.current=true;setBusy('Saving…');setNotice('');
    try{
      const next={};
      for(const [event] of events){
        const choice=choices[event];
        if(choice==='broker'){next[event]={mode:'broker'};continue;}
        const t=choice?.startsWith('saved:')?stored.settings?.[event]?.thread:candidates.find(x=>x.key===choice);
        if(!t)throw Error('Refresh conversations and select an original email for every Reply All event.');
        next[event]={mode:'thread',messageId:t.messageId,key:await threadKey(t)};
      }
      await invoke('thread-save',{expected:stored.revision,choices:next});
      await read();
      if(active.current)setNotice('Email routing saved. New send jobs use these choices. Existing submitted or multipart jobs keep their original routing.');
    }catch(e){if(active.current)setNotice(e.message);}
    finally{lock.current=false;if(active.current)setBusy('');}
  }
  const selected=Object.values(choices).some(v=>v!=='broker');
  return <section className={s.review} aria-label="Broker email routing">
    <header><strong>Email routing</strong><small>Choose separately for each operational email. Office and factoring email workflows stay separate.</small></header>
    {stored?.stale&&<p className={s.warning}>Assigned broker or load number changed. Review the route before the next send.</p>}
    {stored?.brokerEmail&&<small>Assigned broker: {stored.brokerEmail}</small>}
    <button type="button" onClick={scan} disabled={!stored||!!busy}>{busy==='Finding conversations…'?busy:'Find original broker conversations'}</button>
    {scanned&&candidates.length>0&&<details open><summary>Review conversations and recipients</summary>
      {candidates.map(t=><article key={t.key} className={s.source}><strong>{t.subject}</strong><small>{t.receivedAt}</small>
        <p>To: {t.to.join(', ')}</p><p>CC: {t.cc.join(', ')||'—'}</p>
        {t.webLink&&<a href={t.webLink} target="_blank" rel="noreferrer noopener">Open original email</a>}
        <button type="button" disabled={!!busy} onClick={()=>{setChoices(Object.fromEntries(events.map(([e])=>[e,t.key])));setApproved(false);}}>Use this Reply All for all four events</button>
      </article>)}
    </details>}
    {events.map(([event,label])=>{
      const choice=choices[event],saved=stored?.settings?.[event]?.thread;
      const t=choice?.startsWith('saved:')?saved:candidates.find(x=>x.key===choice);
      return <label key={event}>{label}
        <select value={choice||'broker'} onChange={e=>{setChoices(old=>({...old,[event]:e.target.value}));setApproved(false);}} disabled={!stored||!!busy}>
          <option value="broker">Broker only</option>
          {saved&&<option value={'saved:'+event}>Saved Reply All · {saved.subject}</option>}
          {candidates.map(t=><option key={t.key} value={t.key}>Reply All · {t.subject} · {t.sender} · {t.receivedAt}</option>)}
        </select>
        {t&&<small>{recipients(t)}</small>}
      </label>;
    })}
    {selected&&<small>Review every listed address. New recipients are never added automatically. Outlook threading depends on the receiving mail system.</small>}
    <label className={s.confirm}><input type="checkbox" checked={approved} disabled={!stored||!!busy} onChange={e=>setApproved(e.target.checked)}/><span>I checked the current load and approved these recipients.</span></label>
    <button type="button" className={s.primary} onClick={save} disabled={!stored||!!busy||!approved}>{busy==='Saving…'?busy:'Save routing'}</button>
    {notice&&<p role="status">{notice}</p>}
  </section>;
}
