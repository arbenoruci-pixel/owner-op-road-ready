'use client';
import React,{useEffect,useState,useRef} from 'react';
import {isProviderOnly} from './invoiceReconciliation.js';
import d from './nartaDashboard.module.css';
import {SolutionDetails} from './NartaCaseAdvisor.jsx';
import {recoverySolution} from '../../lib/narta-ai/advisor-policy.js';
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
  useEffect(()=>{void refresh();},[client]);
  const stale=Boolean(state?.lastScan&&Date.now()-Date.parse(state.lastScan)>45*60000);
  const all=state?.issues||[];
  const informational=x=>isProviderOnly(x)||(x.module==='invoice_delivery'&&x.settledReceipt===true&&x.sourceNotRechecked===false);
  const issues=all.filter(x=>!informational(x)),receipts=all.filter(informational);
  const actionCount=Math.max(0,(state?.openCount||0)-receipts.length);
  function Issue({item}){
    const g=healthGuidance(item);
    return <article className={d.task}>
      <small>{item.loadNumber?'Load #'+item.loadNumber:'Company workflow'}</small>
      <strong>{g.module} · {g.reason}</strong>
      <p>{g.action}</p>
      <details className={d.fold}><summary>Recommended solution</summary><SolutionDetails solution={recoverySolution(item)}/></details>
      {g.sourceNotRechecked&&<small>Current outcome could not be rechecked.</small>}
      {g.seenBefore&&<small>Similar issue recovered {item.previousRecoveries} time(s). Verify current evidence.</small>}
    </article>;
  }
  return <section className={d.panel} aria-label="System health and learned recoveries">
    <div className={d.subhead}><strong>System health &amp; learning</strong><span className={d.status} data-tone={error||stale||state?.truncated||actionCount?'warn':state?.lastScan?'good':'neutral'}>{error?'Unavailable':stale?'Stale':state?actionCount+' to review':'Checking'}</span></div>
    {error&&<p role="alert" className={d.warning}>{error}</p>}
    {state&&<>
      <small>{state.lastScan?'Last verified check: '+new Date(state.lastScan).toLocaleString('en-US',{timeZone:'America/Chicago'})+' CT':'Monitoring not started'}</small>
      {stale&&<p role="alert" className={d.warning}>Monitor is stale. Check the scheduled worker.</p>}
      {state.truncated&&<p role="alert" className={d.warning}>This check was bounded; some records were not reviewed.</p>}
      {issues.length>0&&<Issue item={issues[0]}/>}
      {issues.length>1&&<details className={d.fold}><summary><span>Other open cases</span><small>{issues.length-1}</small></summary>{issues.slice(1).map(item=><Issue key={item.id} item={item}/>)}</details>}
      {actionCount>issues.length&&<small>Showing {issues.length} of {actionCount} checks for review.</small>}
      {receipts.length>0&&<details className={d.fold}>
        <summary>Receipts already recorded · {receipts.length}</summary>
        {receipts.map(x=><p key={x.id}>Load #{x.loadNumber} · FirstLine receipt on file.  {x.settledReceipt?'Payment recorded. Earlier mail status kept for history.':'Provider confirmation is still pending.'} No resend needed.</p>)}
      </details>}
      {!state.openCount&&!stale&&!state.truncated&&state.lastScan&&<p className={d.muted}>No open cases in the last verified check.</p>}
      <details className={d.fold}><summary><span>Verified recovery history</span><small>{state.verifiedRecoveries} observed</small></summary>
        {(state.learned||[]).map(item=><p key={item.module+'-'+item.reason+'-'+item.proof}>{HEALTH_MODULES[item.module]||item.module} · {recoveryLabel(item.proof)} · {item.recoveries} time(s)</p>)}
        <small>Observed recovery evidence does not authorize a new send or prove funding.</small>
      </details>
    </>}
    <button className={d.button} type="button" disabled={busy} onClick={()=>void refresh(true)}>{busy?'Checking…':'Check now'}</button>
  </section>;
}
