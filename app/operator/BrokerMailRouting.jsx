'use client';
import React,{useEffect,useState} from 'react';
import s from './brokerRequirementsReview.module.css';

const reasons={incomplete_mailbox:'Mailbox search incomplete.',no_matching_thread:'No matching broker conversation found.',
  ambiguous_thread:'More than one possible booking conversation.',unverified_team:'The conversation includes an unverified external address.',
  mailbox_unavailable:'Outlook is temporarily unavailable.'};
export default function BrokerMailRouting({client,loadId}){
  const [state,setState]=useState(null),[error,setError]=useState('');
  useEffect(()=>{
    let active=true;
    const read=async()=>{
      try{const {data,error}=await client.rpc('rr_company_broker_mail_routes',{p_load_id:loadId});
        if(error||!data)throw Error('Could not check automatic email routing.');
        if(active){setState(data);setError('');}
      }catch(e){if(active)setError(e.message);}
    };
    void read();
    const timer=setInterval(()=>{if(document.visibilityState==='visible')void read();},60000);
    return()=>{active=false;clearInterval(timer);};
  },[client,loadId]);
  const t=state?.settings?.pod?.thread;
  const team=state?.stale?[]:[...new Set([...(t?.to||[]),...(t?.cc||[])])].filter(a=>a!==state?.brokerEmail);
  return <section className={s.review} aria-label="Automatic broker email routing">
    <header><strong>Automatic Reply All</strong><small>Pickup arrival, loaded/BOL, delivery arrival and POD. Drivers do not choose recipients.</small></header>
    {state?.brokerEmail&&<p><strong>Rate confirmation broker:</strong> {state.brokerEmail}</p>}
    {error&&<p role="alert" className={s.warning}>{error}</p>}
    {!state&&!error&&<p role="status">Checking email routing…</p>}
    {state&&!state.watchEnabled&&<p>Enable Broker Watch in Company Inbox to find and import the broker team automatically. The assigned broker remains the direct recipient.</p>}
    {state?.watchEnabled&&state.stale&&<p className={s.warning}>Broker or load number changed. The old team will not be reused.</p>}
    {state?.watchEnabled&&state.reason&&<p className={s.warning}>{reasons[state.reason]||'Review the original broker thread.'} Sending remains limited to the assigned broker until a safe match is found.</p>}
    {state?.watchEnabled&&!state.stale&&t&&<><small>Verified booking conversation: {t.subject}</small>
      <strong>Additional broker team</strong>{team.length?team.map(a=><small key={a}>{a}</small>):<small>No additional team members found.</small>}
    </>}
    {state?.watchEnabled&&!state.reason&&!t&&<small>The team will be looked up automatically before the first operational send.</small>}
    {state?.updatedAt&&<small>Last route check: {new Date(state.updatedAt).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT</small>}
    <small>Office copies continue. Factoring and settlement emails are unchanged.</small>
  </section>;
}
