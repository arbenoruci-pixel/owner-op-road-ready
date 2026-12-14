'use client';
import React,{useEffect,useRef,useState} from 'react';
import d from './nartaDashboard.module.css';
const stamp=v=>v&&Number.isFinite(Date.parse(v))?new Date(v).toLocaleString('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' CT':'Unavailable';
export default function NartaOfficeAlerts({client}){
 const [expanded,setExpanded]=useState(false),[data,setData]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const lock=useRef(false),alive=useRef(false);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 async function load(){
  const r=await client.rpc('rr_company_ops_office_status');
  if(r.error||!r.data||typeof r.data.enabled!=='boolean')throw Error('Office alert status unavailable.');
  if(alive.current)setData(r.data);
 }
 async function refresh(){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');
  try{await load();}catch(e){if(alive.current)setError(e.message);}finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 useEffect(()=>{if(expanded)void refresh();},[expanded,client]);
 async function change(enabled){
  if(lock.current||!data)return;
  if(enabled&&!window.confirm('Authorize internal operational alert emails to the verified Narta office mailbox only? No broker messages, driver messages, payments or load edits are authorized.'))return;
  lock.current=true;setBusy(true);setError('');
  try{
   const r=await client.rpc('rr_company_ops_office_set',{p_enabled:enabled});
   if(r.error||r.data!==true)throw Error('Office alert preference could not be verified.');
   await load();
  }catch(e){if(alive.current)setError(e.message);}finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 return <details className={d.fold} onToggle={e=>setExpanded(e.currentTarget.open)}>
  <summary><span>Internal office alerts</span><small>{data?(data.enabled?(data.mailboxAvailable?'Enabled':'Waiting for mailbox'):'Off'):'Owner authorization'}</small></summary>
  {expanded&&<section className={d.panel}>
   <small>Internal Narta office only. Urgent or routine reviews are grouped; maximum four notices per Chicago day, eight cases per notice, with at least 30 minutes between claims. Uncertain sends are not retried.</small>
   {error&&<p role="alert" className={d.warning}>{error}</p>}
   {data&&!data.mailboxAvailable&&<p role="status" className={d.warning}>Office alerts require verified Broker Watch mailbox access. The sender is currently unavailable.</p>}
   {data&&<label className={d.toggle}><input type="checkbox" checked={data.enabled} disabled={busy||(!data.enabled&&!data.mailboxAvailable)} onChange={e=>change(e.target.checked)}/><span>Enable internal operations notices</span></label>}
   {Array.isArray(data?.recent)&&data.recent.map((item,i)=><div className={d.inline} key={item.id||i}><span>{item.kind||'Notice'} · {item.caseCount??'—'} cases</span><small>{item.status||'Unknown'} · {stamp(item.claimedAt)}</small></div>)}
   <button className={d.button} type="button" disabled={busy} onClick={refresh}>{busy?'Checking…':'Refresh alert status'}</button>
  </section>}
 </details>;
}
