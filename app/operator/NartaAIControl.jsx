'use client';
import React,{useEffect,useState,useRef} from 'react';
import d from './nartaDashboard.module.css';
import NartaSystemHealth from './NartaSystemHealth.jsx';
import NartaDailyReview from './NartaDailyReview.jsx';
import NartaAutonomousOperations from './NartaAutonomousOperations.jsx';
import InvoiceAutomation from './InvoiceAutomation.jsx';
import {formatAiUsageMicros} from '../../lib/narta-ai/office-dashboard.js';

const setupLabels={verified:'OpenAI model access and budget gate verified. No inference used.',owner_required:'Sign in as the company owner.',unprovisioned:'Company AI setup is not provisioned.',legacy_mode:'Legacy gateway is still selected. Direct OpenAI is not configured.',disabled:'Direct OpenAI configuration is disabled.',missing_configuration:'The server API key or direct AI configuration is missing.',openai_key_missing:'OPENAI_API_KEY is absent or empty in the live server.',openai_key_format:'OPENAI_API_KEY has an invalid format in the live server. Check the saved Value, not the variable name.',control_token_missing:'ROADREADY_AI_CONTROL_TOKEN is absent or empty in the live server. Contact the administrator; no new OpenAI key is needed.',control_token_format:'ROADREADY_AI_CONTROL_TOKEN has an invalid format. Contact the administrator; no new OpenAI key is needed.',model_config_mismatch:'ROADREADY_OPENAI_MODEL differs from the approved model. Contact the administrator.',budget_gate_unverified:'The server budget gate could not be verified.',model_access_denied:'The configured OpenAI key cannot access the required model.',model_unavailable:'OpenAI model access could not be confirmed.',verification_unavailable:'Setup verification is unavailable. Try again later.'};
const dollars=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format((Number(n)||0)/1000000);
export default function NartaAIControl({client,children,openOpsLoad,openInvoice}){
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
  useEffect(()=>{void refresh();},[client]);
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
  const dailyLimit=Number.isSafeInteger(status?.dailyLimitMicros)&&status.dailyLimitMicros>0?status.dailyLimitMicros:null;
  const hold=status?.callHoldMicros;
  return <details className={d.dashboard} aria-label="Narta AI Control">
    <summary className={d.collapsedHeader}>
      <span className={d.aiIcon} aria-hidden="true">AI</span>
      <span className={d.aiTitle}><strong>Narta AI</strong><small>Operations adviser · Dispatch memo</small></span>
      <span className={d.status} data-tone={error?'warn':status?.enabled?'good':status?'warn':'neutral'}>{error?'Check status':status?.enabled?'Enabled':status?'Paused':'Checking'}</span>
    </summary>
    <div className={d.dashboardBody}>
    {busy&&!status&&<p role="status" className={d.muted}>Checking AI status…</p>}
    {error&&<p role="alert" className={d.warning}>{error}</p>}
    <section className={d.memo} aria-label="Dispatch memo">
      <div className={d.subhead}><h3>Dispatch Memo</h3><small>Review before action</small></div>
      {children}
    </section>
    <NartaDailyReview client={client}/>
    <NartaAutonomousOperations client={client} openLoad={openOpsLoad}/>
    <InvoiceAutomation client={client} openInvoice={openInvoice}/>
    <details className={d.fold}><summary><span>System health &amp; learning</span><small>Open checks</small></summary><NartaSystemHealth client={client}/></details>
    {status&&<details className={d.fold}>
      <summary><span>AI budget</span><small>{dollars(remaining)} estimated remaining</small></summary>
      <div className={d.budget}>
        <div className={d.budgetHero}><span>Remaining estimated budget</span><strong>{dollars(remaining)}</strong><small>{dollars(totalBudgetCents*10000)} total for this cycle</small></div>
        <div className={d.metrics}>
          <div><span>Confirmed free credits</span><strong className={d.good}>{dollars(grantCents*10000)}</strong></div>
          <div><span>Extra allowance</span><strong>{dollars(status.budgetCents*10000)}</strong></div>
          <div><span>Usage estimate</span><strong>{formatAiUsageMicros(status.estimatedUsedMicros)}</strong></div>
          <div><span>Reserved / unresolved</span><strong>{formatAiUsageMicros(status.heldMicros)}</strong></div>
        </div>
        <div className={d.daily}><span>Today · Chicago</span><strong>{formatAiUsageMicros(status.dailyMicros)}{dailyLimit&&' / '+dollars(dailyLimit)}</strong></div>
        {dailyLimit&&<progress className={d.progress} aria-label="Daily AI budget usage and reservations" max={dailyLimit} value={Math.max(0,Math.min(dailyLimit,Number(status.dailyMicros)||0))}/>}
        {Number.isSafeInteger(hold)&&hold>0&&<small>Shared across the company. Each call reserves {dollars(hold)} until usage is confirmed. Two-pass reads reserve {dollars(hold*2)}.</small>}
        {status.cycleEnd&&<small>Cycle ends {status.cycleEnd} · Chicago</small>}
        <button className={d.textButton} type="button" disabled={busy} onClick={refresh}>{busy?'Checking…':'Refresh verified status'}</button>
      </div>
    </details>}
    {status&&<>
      <details className={d.fold}>
        <summary><span>Company learning</span><small>{status.rateLayouts} rate layouts</small></summary>
        <div className={d.metrics}><div><span>Verified rate layouts</span><strong>{status.rateLayouts}</strong></div><div><span>Broker patterns</span><strong>{status.brokerPatterns}</strong></div><div><span>Completed rate page checks</span><strong>{status.completedRateChecks}</strong></div></div>
        <p className={d.muted}>Counts reflect saved records. Approving or correcting unfamiliar clauses in the load’s broker requirements review and saving the review teaches a reusable category. AI suggestions alone do not count as verified learning. Current shipment values and completion always need current evidence.</p>
      </details>
      <details className={d.fold}>
        <summary><span>AI settings</span><small>{status.enabled?'Enabled':'Setup / enable'}</small></summary>
        <div className={d.settingBody}>
          <p className={d.muted}>Free credits are a confirmed cycle snapshot, not a live OpenAI balance. The extra allowance is capped at $50. RoadReady does not recharge automatically.</p>
          <label className={d.field}>Extra allowance (USD, maximum $50)<input type="number" min="1" max="50" step="1" value={budget} disabled={busy||!status.provisioned} onChange={e=>setBudget(e.target.value)}/></label>
          <div className={d.buttons}><button className={d.button} type="button" disabled={busy||!status.provisioned} onClick={()=>save(status.enabled)}>Save budget</button>
          <button className={d.button} type="button" disabled={busy||!status.provisioned} onClick={checkSetup}>Verify OpenAI connection</button></div>
          {setup&&<p className={setup.ready?d.good:d.warning} role="status">{setupLabels[setup.reason]}</p>}
          {status.enabled?<button className={d.button} type="button" disabled={busy} onClick={()=>{setBudget(String(status.budgetCents/100));void pauseDirect();}}>Pause direct AI</button>:<button className={d.primary} type="button" disabled={busy||!status.provisioned||!setup?.ready} onClick={()=>save(true)}>Enable direct AI</button>}
          <small>Requests reserved: {status.calls} · Billing cycle: {status.cycleStart||'—'} to {status.cycleEnd||'—'}</small>
        </div>
      </details>
    </>}
    {!status&&<button className={d.button} type="button" disabled={busy} onClick={refresh}>Refresh verified status</button>}
    </div>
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
