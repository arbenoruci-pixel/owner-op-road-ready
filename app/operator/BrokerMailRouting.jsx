'use client';
import React,{useEffect,useState} from 'react';
import {brokerRoutingSummary} from './brokerRoutingSummary.js';
import s from './brokerRequirementsReview.module.css';

const reasons={incomplete_mailbox:'Mailbox search incomplete.',no_matching_thread:'No matching broker conversation found.',
  ambiguous_thread:'More than one possible booking conversation.',unverified_team:'The conversation includes an unverified external address.',
  mailbox_unavailable:'Outlook is temporarily unavailable.'};
export default function BrokerMailRouting({client,loadId}){
  const [snapshot,setSnapshot]=useState(null);
  const current=snapshot?.loadId===loadId&&snapshot?.client===client?snapshot:null;
  const state=current?.data,error=current?.error;
  useEffect(()=>{
    let active=true;
    const read=async()=>{
      try{const {data,error}=await client.rpc('rr_company_broker_mail_routes',{p_load_id:loadId});
        if(error||!data)throw Error('Could not check automatic email routing.');
        if(active)setSnapshot({client,loadId,data});
      }catch(e){if(active)setSnapshot({client,loadId,error:e.message});}
    };
    void read();
    const timer=setInterval(()=>{if(document.visibilityState==='visible')void read();},60000);
    return()=>{active=false;clearInterval(timer);};
  },[client,loadId]);
  const route=brokerRoutingSummary(state);
  return <section className={s.review} aria-label="Automatic broker email routing">
    <header><strong>Automatic Reply All</strong><small>Pickup arrival, loaded/BOL, delivery arrival and POD. Drivers do not choose recipients.</small></header>
    {state?.brokerEmail&&<p><strong>Rate confirmation broker:</strong> {state.brokerEmail}</p>}
    {error&&<p role="alert" className={s.warning}>{error}</p>}
    {!state&&!error&&<p role="status">Checking email routing…</p>}
    {state&&!state.watchEnabled&&<p>Enable Broker Watch in Company Inbox to find and import the broker team automatically. The assigned broker remains the direct recipient.</p>}
    {state?.watchEnabled&&state.stale&&<p className={s.warning}>Broker or load number changed. The old team will not be reused.</p>}
    {state?.watchEnabled&&!state.stale&&state.reason&&<p className={s.warning}>{reasons[state.reason]||'Review the original broker thread.'} {route?.note}</p>}
    {route&&<>
      {route.mode==='thread'&&<small>Verified booking conversation: {route.subject}</small>}
      <strong>Saved broker recipients</strong>
      <small>To: {route.to.join(', ')}</small>
      {route.cc.length>0&&<small>Cc: {route.cc.join(', ')}</small>}
    </>}
    {state?.watchEnabled&&!state.stale&&!route&&<small>{state.brokerEmail?'No verified broker route is saved yet.':'Check the broker email on the rate confirmation.'}</small>}
    {state?.updatedAt&&<small>Last route check: {new Date(state.updatedAt).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT</small>}
    <small>Office copies continue. Factoring and settlement emails are unchanged.</small>
  </section>;
}
