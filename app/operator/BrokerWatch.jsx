'use client';
import React,{useEffect,useState,useRef} from 'react';
import s from './brokerRequirementsReview.module.css';

export default function BrokerWatch({client,openLoad}){
  const [state,setState]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  const active=useRef(false),lock=useRef(false);
  async function refresh(){
    if(!active.current)return;
    const {data,error:failure}=await client.rpc('rr_company_broker_watch_status');
    if(!active.current)return;
    if(failure||!data){setError('Broker Watch status unavailable. Continue checking Outlook.');return;}
    setState(data);setError('');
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
  const alerts=state?.alerts||[];
  return <section className={s.review} aria-label="Broker Watch">
    <div className={s.actions}><strong>Broker Watch</strong><small>{state?.enabled?'Enabled':state?'Off':'Checking…'}</small></div>
    <p>Checks active freight loads every 15 minutes near appointments or when the appointment time is uncertain; every 30 minutes otherwise. When there is no active freight, checks for incoming rate confirmations about once an hour. Works when MyLoad is closed; no AI calls.</p>
    {state?.lastChecked&&<small>Last successful check: {new Date(state.lastChecked).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT</small>}
    {state?.enabled&&!state.lastChecked&&<small>Enabled. First successful mailbox check has not been confirmed.</small>}
    {state?.enabled&&state.checkedThrough&&Date.now()-Date.parse(state.checkedThrough)>45*60000&&<p className={s.warning}>Mailbox coverage has not caught up. Check the latest Outlook thread directly.</p>}
    {state?.error&&<p className={s.warning}>The last mailbox check was incomplete. Check Outlook directly.</p>}
    {error&&<p role="alert" className={s.warning}>{error}</p>}
    {state?.owner&&<button type="button" disabled={busy||(!state.enabled&&!state.available)} onClick={()=>enable(!state.enabled)}>
      {busy?'Updating…':state.enabled?'Turn off Broker Watch':'Enable read-only Broker Watch'}
    </button>}
    {state&&!state.available&&!state.enabled&&<small>Office Outlook read permission is unavailable.</small>}
    {alerts.length>0&&<><strong>{alerts.length} loads with email to review</strong>
      {alerts.map(a=><button key={a.loadId} type="button" onClick={()=>openLoad(a)}>
        #{a.loadNumber} · {a.driverName||'Driver'} · {a.count} new email(s){a.senderReview?' · Verify sender':''}
      </button>)}</>}
    {state?.enabled&&state.lastChecked&&!state.error&&!alerts.length&&<small>No new matched email awaiting review. Messages without a load number still need a manual check.</small>}
  </section>;
}
