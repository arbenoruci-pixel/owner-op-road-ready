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
    <header><strong>Automatic Reply All</strong><small>Arrivals, BOL and POD use the verified broker thread. Otherwise MyLoad holds the email and alerts the owner.</small></header>
    {state?.brokerEmail&&<p><strong>Rate confirmation broker:</strong> {state.brokerEmail}</p>}
    {error&&<p role="alert" className={s.warning}>{error}</p>}
    {!state&&!error&&<p role="status">Checking email routing…</p>}
    {state&&!route&&<p className={s.warning} role="status">Reply All pending. {!state.watchEnabled?'Enable Broker Watch in Company Inbox.':
      !state.brokerEmail?'Check the broker email on the rate confirmation.':state.stale?'Broker or load number changed.':
      reasons[state.reason]||'No verified broker thread is saved.'}</p>}
    {route&&<>
      <small>Verified booking conversation: {route.subject}</small>
      <strong>Saved broker recipients</strong>
      <small>To: {route.to.join(', ')}</small>
      {route.cc.length>0&&<small>Cc: {route.cc.join(', ')}</small>}
    </>}
    {state?.updatedAt&&<small>Last route check: {new Date(state.updatedAt).toLocaleString('en-US',{timeZone:'America/Chicago'})} CT</small>}
  </section>;
}
