'use client';
import React,{useState,useRef} from 'react';
import NartaSystemHealth from './NartaSystemHealth.jsx';

const dollars=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format((Number(n)||0)/1000000);
export default function NartaAIControl({client}){
  const [status,setStatus]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[budget,setBudget]=useState('50');
  const lock=useRef(false);
  async function refresh(){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{
      const {data,error}=await client.rpc('rr_company_ai_control_status');
      if(error||!data||typeof data.provisioned!=='boolean')throw Error('Could not verify AI control. Existing operations remain available.');
      setStatus(data);setBudget(String(data.budgetCents/100));
    }catch(e){setStatus(null);setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  async function save(enabled){
    const cents=Math.round(Number(budget)*100);
    if(lock.current||!status?.provisioned||!Number.isSafeInteger(cents)||cents<100||cents>5000)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const {data,error}=await client.rpc('rr_company_ai_control_set',{p_enabled:enabled,p_budget_cents:cents});
      if(error||data!==true)throw Error('AI settings were not confirmed. Refresh before trying again.');
      const next=await client.rpc('rr_company_ai_control_status');
      if(next.error||!next.data)throw Error('Settings saved, but verification unavailable. Refresh status.');
      setStatus(next.data);setBudget(String(next.data.budgetCents/100));
    }catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  const total=(status?.estimatedUsedMicros||0)+(status?.heldMicros||0),remaining=Math.max(0,(status?.budgetCents||0)*10000-total);
  return <details onToggle={e=>{if(e.currentTarget.open&&!busy)void refresh();}} aria-label="Narta AI Control">
    <summary><strong>Narta AI · Control & Learning</strong></summary>
    {busy&&!status&&<p role="status">Checking verified AI settings…</p>}
    {error&&<p role="alert">{error}</p>}
    {status&&<>
      <p><strong>{!status.provisioned?'Setup required':status.enabled?'Direct AI budget enabled':'Direct AI budget paused'}</strong></p>
      <p><small>This panel controls the new direct OpenAI path. Legacy gateway configuration and actual OpenAI credit balance are separate. No automatic reload.</small></p>
      <dl><dt>Verified usage estimate</dt><dd>{dollars(status.estimatedUsedMicros)}</dd><dt>Reserved / unresolved</dt><dd>{dollars(status.heldMicros)}</dd><dt>Remaining application budget</dt><dd>{dollars(remaining)}</dd><dt>Requests reserved</dt><dd>{status.calls}</dd><dt>Daily usage and reservations</dt><dd>{dollars(status.dailyMicros)} / $5</dd></dl>
      {status.cycleStart&&<p>Budget cycle: {status.cycleStart} to {status.cycleEnd} (Chicago)</p>}
      <label>Cycle budget (USD, maximum $50)<input type="number" min="1" max="50" step="1" value={budget} disabled={busy||!status.provisioned} onChange={e=>setBudget(e.target.value)}/></label>
      <button type="button" disabled={busy||!status.provisioned} onClick={()=>save(status.enabled)}>Save budget</button>
      {status.enabled?<button type="button" disabled={busy} onClick={()=>{setBudget(String(status.budgetCents/100));void pauseDirect();}}>Pause direct AI</button>:<button type="button" disabled={busy||!status.provisioned} onClick={()=>save(true)}>Enable direct AI</button>}
      <p><strong>Company learning</strong></p>
      <dl><dt>Verified rate layouts</dt><dd>{status.rateLayouts}</dd><dt>Broker patterns</dt><dd>{status.brokerPatterns}</dd><dt>Completed rate page checks</dt><dd>{status.completedRateChecks}</dd></dl>
      <p><strong>Broker Watch</strong> · {status.brokerWatch?.hasError?'Needs attention':status.brokerWatch?.lastSuccess?'Last successful mailbox check: '+new Date(status.brokerWatch.lastSuccess).toLocaleString('en-US',{timeZone:'America/Chicago'})+' CT':'No successful check verified'}</p>
      <p><small>Learning counts use existing company records. They do not claim that AI has completed an action or that a provider has delivered an email.</small></p>
    </>}
    <button type="button" disabled={busy} onClick={refresh}>Refresh verified status</button>
    <NartaSystemHealth client={client}/>
  </details>;
  async function pauseDirect(){
    if(lock.current||!status?.provisioned)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const {data,error}=await client.rpc('rr_company_ai_control_set',{p_enabled:false,p_budget_cents:status.budgetCents});
      if(error||data!==true)throw Error('Pause was not confirmed. Check settings.');
      setStatus(old=>({...old,enabled:false}));
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
}
