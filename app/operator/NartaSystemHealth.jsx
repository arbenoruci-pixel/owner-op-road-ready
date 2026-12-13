'use client';
import React,{useState,useRef} from 'react';
import {healthGuidance,recoveryLabel,HEALTH_MODULES} from '../../lib/narta-ai/health-playbooks.js';

export default function NartaSystemHealth({client}){
  const [state,setState]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const lock=useRef(false);
  async function refresh(scan=false){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{
      if(scan){
        const check=await client.rpc('rr_company_health_refresh');
        if(check.error||check.data!==true)throw Error('Check unavailable or already running. Refresh status.');
      }
      const status=await client.rpc('rr_company_health_status');
      if(status.error||!status.data||!Array.isArray(status.data.issues))throw Error('Could not verify system health.');
      setState(status.data);
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  return <details onToggle={e=>{if(e.currentTarget.open&&!busy)void refresh();}} aria-label="System health and learned recoveries">
    <summary><strong>System health & learning</strong>{state?' · '+state.openCount+' needs attention':''}</summary>
    <p><small>Checks existing workflow evidence without paid AI calls. The first check starts the periodic company monitor. Recovery records never authorize a new send or change a load.</small></p>
    {error&&<p role="alert">{error}</p>}
    {state&&<>
      <p>{state.lastScan?'Last verified check: '+new Date(state.lastScan).toLocaleString('en-US',{timeZone:'America/Chicago'})+' CT':'Monitoring not started'}</p>
      {state.lastScan&&Date.now()-Date.parse(state.lastScan)>45*60000&&<p role="alert">The monitor is stale. Check the scheduled worker.</p>}
      {state.truncated&&<p role="alert">This check was bounded. Some records were not reviewed.</p>}
      <p><strong>{state.openCount} open cases · {state.verifiedRecoveries} observed recoveries</strong></p>
      {state.issues.map(item=>{const g=healthGuidance(item);return <article key={item.id}>
        <strong>{g.module}{item.loadNumber?' · #'+item.loadNumber:''}</strong>
        <p>{g.reason} — {g.action}</p>
        {g.sourceNotRechecked&&<small>Current outcome could not be rechecked. No recovery assumed.</small>}
        {g.seenBefore&&<small>Similar issue recovered {item.previousRecoveries} time(s). Reuse the verified workflow; check current evidence.</small>}
      </article>;})}
      {state.openCount>state.issues.length&&<p>Showing the latest {state.issues.length} of {state.openCount} open cases.</p>}
      {state.learned.length>0&&<details><summary>Verified recovery history</summary>
        {state.learned.map(item=><p key={item.module+'-'+item.reason+'-'+item.proof}>{HEALTH_MODULES[item.module]||item.module} · {recoveryLabel(item.proof)} · {item.recoveries} time(s)</p>)}
        <small>These are observed outcomes, not inferred causes, proof of funding or automatic execution permissions.</small>
      </details>}
    </>}
    <button type="button" disabled={busy} onClick={()=>void refresh(true)}>{busy?'Checking…':'Check now'}</button>
  </details>;
}
