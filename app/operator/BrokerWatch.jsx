'use client';
import React,{useEffect,useState,useRef} from 'react';
import d from './nartaDashboard.module.css';
import {CATEGORIES} from '../../lib/broker-requirements/core.js';
import {groupBrokerMemo,priorityLabel} from '../../lib/narta-ai/office-dashboard.js';

export default function BrokerWatch({client,openLoad}){
  const [state,setState]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [insights,setInsights]=useState([]),[insightError,setInsightError]=useState(false);
  const [autoDriver,setAutoDriver]=useState(null);
  const active=useRef(false),lock=useRef(false);
  async function refresh(){
    if(!active.current)return;
    const {data,error:failure}=await client.rpc('rr_company_broker_watch_status');
    if(!active.current)return;
    if(failure||!data){setError('Broker Watch status unavailable. Continue checking Outlook.');return;}
    setState(data);setError('');
    if(!data.owner){setAutoDriver(null);setInsights([]);setInsightError(false);return;}
    const auto=await client.rpc('rr_company_broker_driver_auto_status');
    if(!active.current)return;
    setAutoDriver(!auto.error&&auto.data?auto.data:null);
    if(!data.enabled){setInsights([]);setInsightError(false);return;}
    const review=await client.rpc('rr_company_broker_operational_inbox');
    if(!active.current)return;
    setInsightError(Boolean(review.error)||!Array.isArray(review.data));
    setInsights(Array.isArray(review.data)?review.data.slice(0,60):[]);
  }
  useEffect(()=>{
    active.current=true;void refresh();
    const timer=setInterval(()=>{if(document.visibilityState==='visible')void refresh();},60000);
    const visible=()=>{if(document.visibilityState==='visible')void refresh();};
    document.addEventListener('visibilitychange',visible);
    return()=>{active.current=false;clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
  },[client]);
  async function enable(value){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const {data,error:failure}=await client.rpc('rr_company_broker_watch_enable',{p_enabled:value});
      if(failure||data!==true)throw Error('Could not change Broker Watch. Check the office Outlook connection.');
      await refresh();
    }catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  async function setDriverAuthorization(value){
    if(lock.current||!state?.owner||!autoDriver)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const {data,error}=await client.rpc('rr_company_broker_driver_auto_set',{p_enabled:value});
      if(error||data!==true)throw Error('Could not update automatic driver authorization.');
      await refresh();
    }catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  const alerts=Array.isArray(state?.alerts)?state.alerts:[];
  const groups=groupBrokerMemo(insights);
  const stale=Boolean(state?.enabled&&state.checkedThrough&&Date.now()-Date.parse(state.checkedThrough)>45*60000);
  function Evidence({entry,first=false}){
    const {evidence:a,guidance:g}=entry;
    return <div className={d.evidence}>
      <div className={d.subhead}><strong>{g.title|| (Object.hasOwn(CATEGORIES,a.category)?CATEGORIES[a.category]:'Review broker request')}</strong><small data-priority={g.priority}>{priorityLabel(g.priority)}</small></div>
      <p>{g.action}</p><small>For: {g.actor==='both'?'Dispatch + driver':g.actor==='driver'?'Driver':'Dispatch'} · {a.origin==='ai'?'AI suggestion — verify':a.origin==='learned'?'Company memory':'Current email'}</small>
      <details className={d.source}><summary>Original evidence</summary><p className={d.quote}>{a.quote}</p><small>{a.sender} · {a.receivedAt?new Date(a.receivedAt).toLocaleString('en-US',{timeZone:'America/Chicago'})+' CT':'Time unavailable'}</small></details>
    </div>;
  }
  function LoadMemo({group}){
    const a=group.items[0].evidence;
    return <article className={d.task}>
      <div className={d.subhead}><small>Load #{a.loadNumber||'—'}</small><small>{group.items.length} evidence item{group.items.length===1?'':'s'}</small></div>
      <Evidence entry={group.items[0]} first/>
      {group.items.length>1&&<details className={d.fold}><summary><span>More evidence for this load</span><small>{group.items.length-1}</small></summary>{group.items.slice(1).map((item,i)=><Evidence key={i} entry={item}/>)}</details>}
      <button className={d.button} type="button" onClick={()=>openLoad(a)}>Review load</button>
    </article>;
  }
  return <section className={d.panel} aria-label="Broker Watch">
    <div className={d.subhead}><strong>Broker Watch</strong><span className={d.status} data-tone={state?.enabled&&!state.error&&!stale&&!error?'good':state?'warn':'neutral'}>{!state?'Checking':state.error||stale||error?'Check needed':state.enabled?'Enabled':'Off'}</span></div>
    {state?.lastChecked&&<small>Last successful check: {new Date(state.lastChecked).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT</small>}
    {state?.enabled&&!state.lastChecked&&<small>First successful mailbox check not yet confirmed.</small>}
    {stale&&<p className={d.warning}>Mailbox coverage is behind. Check Outlook directly.</p>}
    {state?.error&&<p className={d.warning}>Last mailbox check incomplete. Check Outlook directly.</p>}
    {error&&<p role="alert" className={d.warning}>{error}</p>}
    {state?.owner&&<div className={d.inline}><span>Automatic driver notifications</span><strong className={autoDriver?.enabled?d.good:d.muted}>{!autoDriver?'Unavailable':autoDriver.enabled?'ON':'OFF'}</strong></div>}
    {insightError&&<p className={d.warning}>Email analysis unavailable. Review the original Outlook thread.</p>}
    {groups.length>0&&<>
      <div className={d.subhead}><strong>Broker evidence</strong><small>{insights.length} items · {groups.length} load group{groups.length===1?'':'s'}</small></div>
      <LoadMemo group={groups[0]}/>
      {groups.length>1&&<details className={d.fold}><summary><span>Review other loads</span><small>{groups.length-1}</small></summary>{groups.slice(1).map((group,i)=><LoadMemo key={group.id+'-'+i} group={group}/>)}</details>}
    </>}
    {alerts.length>0&&<details className={d.fold}><summary><span>Loads with email to review</span><small>{alerts.length}</small></summary>{alerts.map(a=><button key={a.loadId} className={d.button} type="button" onClick={()=>openLoad(a)}>#{a.loadNumber} · {a.driverName||'Driver'} · {a.count} new email(s){a.senderReview?' · Verify sender':''}</button>)}</details>}
    {state?.enabled&&state.lastChecked&&!state.error&&!stale&&!error&&!alerts.length&&!insights.length&&!insightError&&<p className={d.muted}>No new matched email awaiting review. Messages without a load number still need a manual check.</p>}
    {state?.owner&&<details className={d.fold}>
      <summary><span>Broker automation settings</span><small>{state.enabled?'On':'Off'}</small></summary>
      <div className={d.settingBody}>
        <p className={d.muted}>Checks active loads every 15 minutes near appointments, otherwise every 30 minutes; about hourly without active freight. Works when MyLoad is closed. Local rules and approved memory run first.</p>
        <button className={d.button} type="button" disabled={busy||(!state.enabled&&!state.available)} onClick={()=>enable(!state.enabled)}>{busy?'Updating…':state.enabled?'Turn off Broker Watch':'Enable read-only Broker Watch'}</button>
        {state&&!state.available&&!state.enabled&&<small>Office Outlook read permission is unavailable.</small>}
        <label className={d.toggle}><input type="checkbox" checked={Boolean(autoDriver?.enabled)} disabled={busy||!autoDriver||(!state.enabled&&!autoDriver?.enabled)} onChange={e=>setDriverAuthorization(e.target.checked)}/><span>Automatically notify driver and add broker requirements</span></label>
        <small>Only new, verified requests on active assigned loads. Ambiguous instructions and financial or route changes stay with dispatch. Turn off at any time.</small>
        {!autoDriver&&<small>Automatic driver authorization unavailable.</small>}
        {autoDriver?.items?.length>0&&<details className={d.source}><summary>Recent automatic driver requirements</summary>{autoDriver.items.map(item=><p key={item.id}>#{item.loadNumber} · {item.phase} · {item.action}<br/><small>{item.status==='accepted'?'Email accepted by provider':item.status==='unknown'?'Email outcome unknown — check manually':item.status}{item.driverConfirmedAt?' · Driver reported completed':''}</small></p>)}</details>}
      </div>
    </details>}
  </section>;
}
