'use client';
import {useState,useRef} from 'react';
import {chicagoDay} from './financials.js';
import {smartReview,aiIssueInput,LEGACY_LABELS,LEARNING_VERSION,learnedPlan,learnedOrder,validateAiPlan} from './complianceSmartCore.js';
import css from './compliance.module.css';
const labels={urgent:'Priority',soon:'Due soon',review:'Review'};
const why={safety:'Safety or qualification first',deadline:'Upcoming deadline',recover_source:'Recover existing source evidence',verify_before_change:'Verify before any correction',avoid_duplicate:'Avoid duplicate requests',routine_review:'Routine review'};
export default function SmartCompliance({client,operator,data}){
 const [source,setSource]=useState(null),[actions,setActions]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[ai,setAi]=useState(null),[aiBusy,setAiBusy]=useState(false),[aiError,setAiError]=useState('');
 const [learned,setLearned]=useState(false),[reused,setReused]=useState(false),[learningBusy,setLearningBusy]=useState(false);
 const lock=useRef(false),aiLock=useRef(false),learningLock=useRef(false);
 async function lookup(issues,action='lookup',plan=null){const {data:v,error:e}=await client.rpc('rr_compliance_learning',{p_operator_id:operator.id,p_version:LEARNING_VERSION,p_issues:issues,p_action:action,p_plan:plan});if(e)throw Error(e.message);return v;}
 async function remember(action){if(learningLock.current||!actions?.length||!ai||busy||aiBusy)return;learningLock.current=true;setLearningBusy(true);setAiError('');try{const issues=aiIssueInput(actions),v=await lookup(issues,action,action==='approve'?validateAiPlan({priorities:ai},issues):null);if(action==='approve'){const saved=learnedPlan(v,issues);if(!saved)throw Error('Approval was not confirmed.');setAi(saved);setLearned(true);}else{setAi(null);setLearned(false);setReused(false);}}catch(e){setAiError(e.message||'Could not save the learning review.');}finally{learningLock.current=false;setLearningBusy(false);}}
 async function run(){
  if(lock.current||aiLock.current||learningLock.current)return;lock.current=true;setBusy(true);setError('');setAi(null);setLearned(false);setReused(false);setAiError('');
  try{const {data:src,error:e}=await client.rpc('rr_compliance_smart_sources',{p_operator_id:operator.id});if(e)throw Error(e.message);
   const next=smartReview(operator,data,src,chicagoDay());setSource(src);setActions(next);
   if(next.length){try{const issues=aiIssueInput(next);if(issues.length){const cached=learnedPlan(await lookup(issues),issues);if(cached){setAi(cached);setLearned(true);setReused(true);}}}catch{setAiError('Approved advice memory unavailable. Local review is still available.');}}
  }catch(e){setSource(null);setActions(null);setError(e.message||'Source review failed.');}finally{setBusy(false);lock.current=false;}
 }
 async function rank(){
  if(aiLock.current||lock.current||learningLock.current||!actions?.length)return;
  aiLock.current=true;setAiBusy(true);setAiError('');
  try{
   const session=await client.auth.getSession();const token=session.data?.session?.access_token;if(!token)throw Error('Sign in again to use AI.');
   const r=await fetch('/api/compliance/advice',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({operatorId:operator.id,issues:aiIssueInput(actions)})});
   const v=await r.json();if(!r.ok||!v.ok)throw Error(v.error==='daily_limit'?'One AI review per carrier per day is allowed.':v.error==='not_configured'?'AI is not configured. Local review is available.':'AI review unavailable. Local suggestions are unchanged.');
   setAi(validateAiPlan(v,aiIssueInput(actions)));setLearned(v.reused===true);setReused(v.reused===true);
  }catch(e){setAiError(e.message);}finally{aiLock.current=false;setAiBusy(false);}
 }
 const displayed=actions?learnedOrder(actions,ai):null;
 return <section className={css.section}><h3>Smart compliance · private owner review</h3>
 <p>Reconcile existing sources first. Suggestions only; this screen never changes logs or exports private findings.</p>
 <button type="button" disabled={busy||aiBusy||learningBusy} onClick={run}>{busy?'Checking existing records…':'Check my records'}</button>
 {error&&<p role="alert">{error}</p>}
 {displayed&&<>
  <div className={css.line}><strong>{displayed.length} actions</strong><small>Originals must be verified</small></div>
  {source?.logbook&&<small>{source.logbook.saved_days} stored days · {source.logbook.certified_days} marked certified · Cloud revision {source.logbook.revision}</small>}
  {displayed.map(a=><details className={css.item} key={a.id}><summary><span><strong>{a.title}</strong><small>{a.detail}</small></span><span className={css.status} data-status={a.priority==='urgent'?'expired':a.priority==='soon'?'expiring':'review'}>{labels[a.priority]}</span></summary><div className={css.detail}><p>{a.action}</p>{ai?.find(x=>x.code===a.code)&&<small>AI priority reason: {why[ai.find(x=>x.code===a.code).rationale]}</small>}{a.refs.length>0&&<p>{a.refs.join(' · ')}</p>}</div></details>)}
  {!!source?.legacy_wallet?.length&&<details className={css.evidence}><summary>Existing RoadReady wallet · {source.legacy_wallet.length} references</summary>{source.legacy_wallet.map(d=><div className={css.line} key={d.key}><span>{LEGACY_LABELS[d.key]||d.key}</span><small>{d.attachment?'Attachment on file':'No attachment in snapshot'}{d.expiry?' · '+d.expiry:''}</small></div>)}<small>Open the original wallet to verify, download and link needed files. No new copies were made.</small><a href="/">Open existing RoadReady documents</a></details>}
  {!!source?.ucr_candidates?.length&&<details className={css.evidence}><summary>UCR receipt sources</summary>{source.ucr_candidates.map(d=><div className={css.line} key={d.id}><span>{d.file_name}</span><small>{d.is_ready?'Original on file · review required':'Original upload pending'}{d.expires_on?' · '+d.expires_on:''}</small></div>)}</details>}
  {learned&&<p role="status">{reused?'Approved advice reused from memory. No AI provider call was made for this review.':'Advice approved and saved for future matching reviews.'} Fresh source checks still apply.</p>}
  <small>AI is optional, one provider call per carrier per day. Only fixed issue codes, priority and counts are sent. No raw documents, names, notes or log events are sent. Provider usage may be charged.</small>
  <button disabled={aiBusy||busy||learningBusy||!displayed.length||!!ai} type="button" onClick={rank}>{aiBusy?'AI reviewing priorities…':ai?'Priorities available':'Ask AI for next steps'}</button>
  {ai&&<button type="button" disabled={learningBusy||busy||aiBusy} onClick={()=>remember(learned?'revoke':'approve')}>{learningBusy?'Saving…':learned?'Stop reusing this advice':'Approve and remember this advice'}</button>}
  <small>Memory applies only to matching issue codes, urgency and counts for 90 days and the current rule version. Findings and official records are never suppressed or changed.</small>
  {aiError&&<p role="alert">{aiError}</p>}
 </>}
 </section>;
}
