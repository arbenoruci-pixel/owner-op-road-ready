'use client';
import React,{useState,useRef,useEffect} from 'react';
import d from './nartaDashboard.module.css';
import {validateAdvice} from '../../lib/narta-ai/advisor-policy.js';
import {relatedAdviceEvidence,adviceContextIdentity} from '../../lib/narta-ai/advisor-context.js';

export function SolutionDetails({solution}){
  if(!solution)return null;
  return <div className={d.solution}>
    <p><strong>Risk:</strong> {solution.risk}</p>
    <p><strong>Recommended:</strong> {solution.recommended}</p>
    <p><strong>Alternative:</strong> {solution.alternative}</p>
    <p><strong>Proof needed:</strong> {solution.proof}</p>
    {solution.draft&&<details className={d.source}><summary>Broker draft · owner approval required</summary><p className={d.quote}>{solution.draft}</p><small>Verify the facts and recipient. No email is sent here.</small></details>}
  </div>;
}
export default function NartaCaseAdvisor({client,evidence,solution,contextRows=[]}){
  const contextKey=adviceContextIdentity(evidence,relatedAdviceEvidence(evidence,contextRows));
  // Replacing this request instance clears advice, errors and its lock together.
  // The old instance's cleanup prevents its late response touching current UI.
  return <CaseAdvisorRequest key={contextKey} client={client} evidence={evidence} solution={solution} contextKey={contextKey}/>;
}
function CaseAdvisorRequest({client,evidence,solution,contextKey}){
  const [advice,setAdvice]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[cached,setCached]=useState(false);
  const lock=useRef(false),alive=useRef(false);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  async function analyze(){
    if(lock.current||advice)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const session=await client.auth.getSession();
      if(!alive.current)return;
      const token=session.data?.session?.access_token;if(session.error||!token)throw Error('Sign in as the company owner.');
      const response=await fetch('/api/narta-ai/advice',{method:'POST',cache:'no-store',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({loadId:evidence.loadId,memoId:evidence.memoId,messageId:evidence.messageId})});
      const data=await response.json();const next=validateAdvice(data?.advice);
      if(!response.ok||!next)throw Error(typeof data?.error==='string'?data.error:'AI advice unavailable. Use the local solution.');
      if(data.contextKey!==contextKey)throw Error('The case evidence changed. Refresh the memo before viewing current advice.');
      if(alive.current){setAdvice(next);setCached(data.cached===true);}
    }catch(e){if(alive.current)setError(e.message||'Could not retrieve advice.');}
    finally{lock.current=false;if(alive.current)setBusy(false);}
  }
  return <details className={d.fold}><summary><span>Recommended solution</span><small>Company playbook</small></summary>
    <SolutionDetails solution={solution}/>
    <small>Local guidance uses no AI credits. Verify whether this request is still open before acting.</small>
    <button type="button" className={d.button} onClick={analyze} disabled={busy||Boolean(advice)}>{busy?'Analyzing current evidence…':advice?'AI analysis available':'Ask AI for case-specific advice'}</button>
    <small>Saved advice is reused for unchanged evidence. New analysis uses the company budget. Suggestions only; no external email.</small>
    {error&&<p role="alert" className={d.warning}>{error}</p>}
    {advice&&<div className={d.solution}><strong>{cached?'Saved AI case analysis':'AI case analysis'} · verify before action</strong><SolutionDetails solution={advice}/></div>}
  </details>;
}
