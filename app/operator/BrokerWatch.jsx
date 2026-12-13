'use client';
import React,{useEffect,useState,useRef} from 'react';
import s from './brokerRequirementsReview.module.css';
import {CATEGORIES} from '../../lib/broker-requirements/core.js';
import {brokerNextAction} from '../../lib/narta-ai/company-policy.js';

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
  const alerts=state?.alerts||[];
  return <section className={s.review} aria-label="Broker Watch">
    <div className={s.actions}><strong>Broker Watch</strong><small>{state?.enabled?'Enabled':state?'Off':'Checking…'}</small></div>
    <p>Checks active freight loads every 15 minutes near appointments or when the appointment time is uncertain; every 30 minutes otherwise. When there is no active freight, checks for incoming rate confirmations about once an hour. Works when MyLoad is closed. Local rules and approved company memory run first; unfamiliar evidence may use the shared daily AI limit.</p>
    {state?.lastChecked&&<small>Last successful check: {new Date(state.lastChecked).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT</small>}
    {state?.enabled&&!state.lastChecked&&<small>Enabled. First successful mailbox check has not been confirmed.</small>}
    {state?.enabled&&state.checkedThrough&&Date.now()-Date.parse(state.checkedThrough)>45*60000&&<p className={s.warning}>Mailbox coverage has not caught up. Check the latest Outlook thread directly.</p>}
    {state?.error&&<p className={s.warning}>The last mailbox check was incomplete. Check Outlook directly.</p>}
    {error&&<p role="alert" className={s.warning}>{error}</p>}
    {state?.owner&&<button type="button" disabled={busy||(!state.enabled&&!state.available)} onClick={()=>enable(!state.enabled)}>
      {busy?'Updating…':state.enabled?'Turn off Broker Watch':'Enable read-only Broker Watch'}
    </button>}
    {state&&!state.available&&!state.enabled&&<small>Office Outlook read permission is unavailable.</small>}
    {state?.owner&&<div className={s.clause}>
      <label><input type="checkbox" checked={Boolean(autoDriver?.enabled)} disabled={busy||!autoDriver||(!state.enabled&&!autoDriver?.enabled)}
        onChange={e=>setDriverAuthorization(e.target.checked)}/> <strong>Automatically notify driver and add broker requirements</strong></label>
      <small>One-time authorization: for new, verified broker requests on an active assigned load, MyLoad adds recognized driver requirements and sends the assigned driver an email. Ambiguous instructions and financial or route changes remain for dispatch review. Turn off at any time.</small>
      {!autoDriver&&<small>Automatic driver authorization is unavailable.</small>}
      {autoDriver?.items?.length>0&&<details><summary>Recent automatic driver requirements</summary>
        {autoDriver.items.map(item=><p key={item.id}>#{item.loadNumber} · {item.phase} · {item.action}<br/><small>{item.status==='accepted'?'Email accepted by provider':item.status==='unknown'?'Email outcome unknown — check manually':item.status}{item.driverConfirmedAt?' · Driver reported completed':''}</small></p>)}
      </details>}
    </div>}
    {insightError&&<p className={s.warning}>Operational email analysis is unavailable. Check the original Outlook thread.</p>}
    {insights.length>0&&<><strong>Needs attention · broker evidence ({insights.length})</strong>
      {insights.map((a,i)=><article className={s.clause} key={a.loadId+'-'+a.messageId+'-'+a.key+'-'+i}>
        <small>#{a.loadNumber} · {CATEGORIES[a.category]||'Unclassified — review'} · {a.origin==='ai'?'AI suggestion — verify':a.origin==='learned'?'Company memory':'Current email'}</small>
        <p>{a.quote}</p><small><strong>Suggested next step:</strong> {brokerNextAction(a.category,a.quote).action}</small><small>{a.sender} · {new Date(a.receivedAt).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT</small>
        <button type="button" onClick={()=>openLoad(a)}>Review load</button>
      </article>)}
    </>}
    {alerts.length>0&&<><strong>{alerts.length} loads with email to review</strong>
      {alerts.map(a=><button key={a.loadId} type="button" onClick={()=>openLoad(a)}>
        #{a.loadNumber} · {a.driverName||'Driver'} · {a.count} new email(s){a.senderReview?' · Verify sender':''}
      </button>)}</>}
    {state?.enabled&&state.lastChecked&&!state.error&&!alerts.length&&!insights.length&&!insightError&&<small>No new matched email awaiting review. Messages without a load number still need a manual check.</small>}
  </section>;
}
