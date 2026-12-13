'use client';
import React,{useState,useRef} from 'react';
import NartaSystemHealth from './NartaSystemHealth.jsx';

const setupLabels={verified:'OpenAI model access and budget gate verified. No inference used.',owner_required:'Sign in as the company owner.',unprovisioned:'Company AI setup is not provisioned.',legacy_mode:'Legacy gateway is still selected. Direct OpenAI is not configured.',disabled:'Direct OpenAI configuration is disabled.',missing_configuration:'The server API key or direct AI configuration is missing.',openai_key_missing:'OPENAI_API_KEY is absent or empty in the live server.',openai_key_format:'OPENAI_API_KEY has an invalid format in the live server. Check the saved Value, not the variable name.',control_token_missing:'ROADREADY_AI_CONTROL_TOKEN is absent or empty in the live server. Contact the administrator; no new OpenAI key is needed.',control_token_format:'ROADREADY_AI_CONTROL_TOKEN has an invalid format. Contact the administrator; no new OpenAI key is needed.',model_config_mismatch:'ROADREADY_OPENAI_MODEL differs from the approved model. Contact the administrator.',budget_gate_unverified:'The server budget gate could not be verified.',model_access_denied:'The configured OpenAI key cannot access the required model.',model_unavailable:'OpenAI model access could not be confirmed.',verification_unavailable:'Setup verification is unavailable. Try again later.'};
const dollars=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format((Number(n)||0)/1000000);
export default function NartaAIControl({client}){
  const [status,setStatus]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[budget,setBudget]=useState('50'),[setup,setSetup]=useState(null);
  const lock=useRef(false);
  async function refresh(){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');setSetup(null);
    try{
      const {data,error}=await client.rpc('rr_company_ai_control_status');
      if(error||!data||typeof data.provisioned!=='boolean')throw Error('Could not verify AI control. Existing operations remain available.');
      setStatus(data);setBudget(String(data.budgetCents/100));
    }catch(e){setStatus(null);setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  async function readSetup(){
    const {data,error}=await client.auth.getSession();
    const token=data?.session?.access_token;
    if(error||!token)return {ready:false,reason:'owner_required'};
    try{
      const response=await fetch('/api/narta-ai/setup',{cache:'no-store',redirect:'error',headers:{Authorization:'Bearer '+token}});
      const result=await response.json();
      if(typeof result?.ready==='boolean'&&Object.hasOwn(setupLabels,result.reason))
        return {ready:response.ok&&result.ready===true&&result.reason==='verified',reason:result.reason};
    }catch{}
    return {ready:false,reason:'verification_unavailable'};
  }
  async function checkSetup(){
    if(lock.current||!status?.provisioned)return;
    lock.current=true;setBusy(true);setError('');setSetup(null);
    try{setSetup(await readSetup());}
    catch{setSetup({ready:false,reason:'verification_unavailable'});}
    finally{lock.current=false;setBusy(false);}
  }
  async function save(enabled){
    const cents=Math.round(Number(budget)*100);
    if(lock.current||!status?.provisioned||!Number.isSafeInteger(cents)||cents<100||cents>5000||enabled&&!status.enabled&&!setup?.ready)return;
    lock.current=true;setBusy(true);setError('');
    try{
      if(enabled&&!status.enabled){const nextSetup=await readSetup();setSetup(nextSetup);if(!nextSetup.ready)throw Error('Direct AI was not enabled. Verify the connection first.');}
      const {data,error}=await client.rpc('rr_company_ai_control_set',{p_enabled:enabled,p_budget_cents:cents});
      if(error||data!==true)throw Error('AI settings were not confirmed. Refresh before trying again.');
      const next=await client.rpc('rr_company_ai_control_status');
      if(next.error||!next.data)throw Error('Settings saved, but verification unavailable. Refresh status.');
      setStatus(next.data);setBudget(String(next.data.budgetCents/100));
    }catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  const total=(status?.estimatedUsedMicros||0)+(status?.heldMicros||0);
  const grantCents=status?.confirmedGrantCents??0,totalBudgetCents=status?.totalBudgetCents??status?.budgetCents??0;
  const remaining=Math.max(0,totalBudgetCents*10000-total);
  return <details onToggle={e=>{if(e.currentTarget.open&&!busy)void refresh();}} aria-label="Narta AI Control">
    <summary><strong>Narta AI · Control & Learning</strong></summary>
    {busy&&!status&&<p role="status">Checking verified AI settings…</p>}
    {error&&<p role="alert">{error}</p>}
    {status&&<>
      <p><strong>{!status.provisioned?'Setup required':status.enabled?'Direct AI budget enabled':'Direct AI budget paused'}</strong></p>
      <p><small>Promotional credits are used first by OpenAI. The confirmed grant below is a cycle-specific snapshot, not a live organization balance. The extra allowance is capped at $50. No automatic recharge is performed by RoadReady.</small></p>
      <dl><dt>Confirmed promotional grant for this cycle</dt><dd>{dollars(grantCents*10000)}</dd><dt>Extra allowance</dt><dd>{dollars((status.budgetCents||0)*10000)}</dd><dt>Total application budget</dt><dd>{dollars(totalBudgetCents*10000)}</dd><dt>Verified usage estimate</dt><dd>{dollars(status.estimatedUsedMicros)}</dd><dt>Reserved / unresolved</dt><dd>{dollars(status.heldMicros)}</dd><dt>Remaining estimated application budget</dt><dd>{dollars(remaining)}</dd><dt>Requests reserved</dt><dd>{status.calls}</dd><dt>Daily usage and reservations</dt><dd>{dollars(status.dailyMicros)} / $5</dd></dl>
      {status.cycleStart&&<p>Budget cycle: {status.cycleStart} to {status.cycleEnd} (Chicago)</p>}
      <label>Extra allowance (USD, maximum $50)<input type="number" min="1" max="50" step="1" value={budget} disabled={busy||!status.provisioned} onChange={e=>setBudget(e.target.value)}/></label>
      <button type="button" disabled={busy||!status.provisioned} onClick={()=>save(status.enabled)}>Save budget</button>
      <button type="button" disabled={busy||!status.provisioned} onClick={checkSetup}>Verify OpenAI connection</button>
      {setup&&<p role="status">{setupLabels[setup.reason]}</p>}
      {status.enabled?<button type="button" disabled={busy} onClick={()=>{setBudget(String(status.budgetCents/100));void pauseDirect();}}>Pause direct AI</button>:<button type="button" disabled={busy||!status.provisioned||!setup?.ready} onClick={()=>save(true)}>Enable direct AI</button>}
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
