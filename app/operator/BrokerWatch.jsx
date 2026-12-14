'use client';
import React,{useEffect,useState,useRef,useImperativeHandle} from 'react';
import d from './nartaDashboard.module.css';
import BrokerMemoInbox from './BrokerMemoInbox.jsx';
import NartaOperationsWatch from './NartaOperationsWatch.jsx';
import {memoArchiveSelection} from '../../lib/narta-ai/office-dashboard.js';

export default function BrokerWatch({client,openLoad,onActions,archiveRef}){
  const [state,setState]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const [insights,setInsights]=useState([]),[insightError,setInsightError]=useState(false);
  const [proactive,setProactive]=useState(null);
  const [autoDriver,setAutoDriver]=useState(null),[memoLoading,setMemoLoading]=useState(true),[archiveNotice,setArchiveNotice]=useState('');
  const active=useRef(false),lock=useRef(false),refreshVersion=useRef(0);
  async function refresh(){
    if(!active.current)return;
    const version=++refreshVersion.current;
    const current=()=>active.current&&version===refreshVersion.current;
    const {data,error:failure}=await client.rpc('rr_company_broker_watch_status');
    if(!current())return;
    if(failure||!data){onActions?.(null);setError('Broker Watch status unavailable. Continue checking Outlook.');setInsightError(true);setMemoLoading(false);return;}
    setState(data);setError('');
    if(!data.owner){onActions?.([]);setProactive(null);setAutoDriver(null);setInsights([]);setInsightError(false);setMemoLoading(false);return;}
    const [auto,operations]=await Promise.all([client.rpc('rr_company_broker_driver_auto_status'),client.rpc('rr_company_proactive_status')]);
    if(!current())return;
    setAutoDriver(!auto.error&&auto.data?auto.data:null);
    setProactive(!operations.error&&operations.data?operations.data:null);
    // Keep reviewed history accessible when monitoring is paused.
    const review=await client.rpc('rr_company_broker_memo_inbox');
    if(!current())return;
    setInsightError(Boolean(review.error)||!Array.isArray(review.data));
    onActions?.(!review.error&&Array.isArray(review.data)?review.data:null);
    if(!review.error&&Array.isArray(review.data))setInsights(review.data);
    setMemoLoading(false);
  }
  useEffect(()=>{
    active.current=true;void refresh();
    const timer=setInterval(()=>{if(document.visibilityState==='visible')void refresh();},60000);
    const visible=()=>{if(document.visibilityState==='visible')void refresh();};
    document.addEventListener('visibilitychange',visible);
    return()=>{active.current=false;++refreshVersion.current;clearInterval(timer);document.removeEventListener('visibilitychange',visible);};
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
  async function setNameReply(value){
    if(lock.current||!state?.owner||!proactive)return;
    lock.current=true;setBusy(true);setError('');
    try{const {data,error}=await client.rpc('rr_company_broker_name_reply_set',{p_enabled:value});if(error||data!==true)throw Error('Could not change the narrow broker name-reply authorization.');await refresh();}
    catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  const alerts=Array.isArray(state?.alerts)?state.alerts:[];
  const stale=Boolean(state?.enabled&&state.checkedThrough&&Date.now()-Date.parse(state.checkedThrough)>45*60000);
  // Both inboxes share the owner gate, in-flight lock and authoritative refresh.
  useImperativeHandle(archiveRef,()=>archive);
  async function archive(items,value){
    if(lock.current||!state?.owner||!items.length)return false;
    lock.current=true;setBusy(true);setArchiveNotice('');setError('');
    try{
      const {data,error}=await client.rpc('rr_company_broker_memo_archive',{p_items:memoArchiveSelection(items),p_archived:value});
      if(error||data!==true)throw Error('Warning changed or could not be saved. Refresh and review the current message.');
      setArchiveNotice(value?'Archived. Original messages and requirements are unchanged.':'Warning restored.');
      await refresh();
      return true;
    }catch(e){await refresh().catch(()=>{});setError(e.message);return false;}
    finally{lock.current=false;setBusy(false);}
  }
  return <section className={d.panel} aria-label="Broker Watch">
    <div className={d.subhead}><strong>Broker Watch</strong><span className={d.status} data-tone={state?.enabled&&!state.error&&!stale&&!error?'good':state?'warn':'neutral'}>{!state?'Checking':state.error||stale||error?'Check needed':state.enabled?'Enabled':'Off'}</span></div>
    {state?.lastChecked&&<small>Last successful check: {new Date(state.lastChecked).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT</small>}
    {state?.enabled&&!state.lastChecked&&<small>First successful mailbox check not yet confirmed.</small>}
    {stale&&<p className={d.warning}>Mailbox coverage is behind. Check Outlook directly.</p>}
    {state?.error&&<p className={d.warning}>Last mailbox check incomplete. Check Outlook directly.</p>}
    {error&&<p role="alert" className={d.warning}>{error}</p>}
    {state?.owner&&<div className={d.inline}><span>Automatic driver notifications</span><strong className={autoDriver?.enabled?d.good:d.muted}>{!autoDriver?'Unavailable':autoDriver.enabled?'ON':'OFF'}</strong></div>}
    {state?.owner&&<NartaOperationsWatch status={proactive} busy={busy} onNameReply={setNameReply}/>}
    {archiveNotice&&<p role="status" className={d.memoNotice}>{archiveNotice}</p>}
    {state?.owner&&<BrokerMemoInbox client={client} items={insights} error={insightError} loading={memoLoading} busy={busy} onArchive={archive} openLoad={openLoad}/>}
    {alerts.length>0&&<details className={d.fold}><summary><span>Mailbox review details</span><small>{alerts.length} loads</small></summary>
      <small className={d.muted}>Raw unmatched review counts can include archived memo evidence. These are not new tasks.</small>
      {alerts.map(a=><button key={a.loadId} className={d.button} type="button" onClick={()=>openLoad(a)}>#{a.loadNumber} · {a.driverName||'Driver'} · {a.count} email(s){a.senderReview?' · Verify sender':''}</button>)}</details>}
    {state?.owner&&<details className={d.fold}>
      <summary><span>Broker automation settings</span><small>{state.enabled?'On':'Off'}</small></summary>
      <div className={d.settingBody}>
        <p className={d.muted}>Checks active loads every 15 minutes near appointments, otherwise every 30 minutes; about hourly without active freight. Works when MyLoad is closed. Local rules and approved memory run first.</p>
        <button className={d.button} type="button" disabled={busy||(!state.enabled&&!state.available)} onClick={()=>enable(!state.enabled)}>{busy?'Updating…':state.enabled?'Turn off Broker Watch':'Enable read-only Broker Watch'}</button>
        {state&&!state.available&&!state.enabled&&<small>Office Outlook read permission is unavailable.</small>}
        <label className={d.toggle}><input type="checkbox" checked={Boolean(autoDriver?.enabled)} disabled={busy||!autoDriver||(!state.enabled&&!autoDriver?.enabled)} onChange={e=>setDriverAuthorization(e.target.checked)}/><span>Automatically notify driver and add broker requirements</span></label>
        <small>Internal authority: new, verified requests on active assigned loads can automatically create a driver task and send an internal email. Ambiguous instructions and financial, safety or route changes stay with dispatch. AI-originated broker drafts require owner approval; the internal driver setting never authorizes broker email. The separate narrow driver-name reply is controlled above. Turn off at any time.</small>
        {!autoDriver&&<small>Automatic driver authorization unavailable.</small>}
        {autoDriver?.items?.length>0&&<details className={d.source}><summary>Recent automatic driver requirements</summary>{autoDriver.items.map(item=><p key={item.id}>#{item.loadNumber} · {item.phase} · {item.action}<br/><small>{item.status==='accepted'?'Email accepted by provider':item.status==='unknown'?'Email outcome unknown — check manually':item.status}{item.driverConfirmedAt?' · Driver reported completed':''}</small></p>)}</details>}
      </div>
    </details>}
  </section>;
}
