'use client';
import {useState,useRef} from 'react';
import {chicagoDay} from './financials.js';
import {smartReview,aiIssueInput,LEGACY_LABELS} from './complianceSmartCore.js';
import css from './compliance.module.css';
const labels={urgent:'Priority',soon:'Due soon',review:'Review'};
const why={safety:'Safety or qualification first',deadline:'Upcoming deadline',recover_source:'Recover existing source evidence',verify_before_change:'Verify before any correction',avoid_duplicate:'Avoid duplicate requests',routine_review:'Routine review'};
export default function SmartCompliance({client,operator,data}){
 const [source,setSource]=useState(null),[actions,setActions]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[ai,setAi]=useState(null),[aiBusy,setAiBusy]=useState(false),[aiError,setAiError]=useState('');
 const lock=useRef(false),aiLock=useRef(false);
 async function run(){
  if(lock.current||aiLock.current)return;lock.current=true;setBusy(true);setError('');setAi(null);setAiError('');
  try{const {data:src,error:e}=await client.rpc('rr_compliance_smart_sources',{p_operator_id:operator.id});if(e)throw Error(e.message);
   setSource(src);setActions(smartReview(operator,data,src,chicagoDay()));
  }catch(e){setSource(null);setActions(null);setError(e.message||'Source review failed.');}finally{setBusy(false);lock.current=false;}
 }
 async function rank(){
  if(aiLock.current||lock.current||!actions?.length)return;
  aiLock.current=true;setAiBusy(true);setAiError('');
  try{
   const session=await client.auth.getSession();const token=session.data?.session?.access_token;if(!token)throw Error('Sign in again to use AI.');
   const r=await fetch('/api/compliance/advice',{method:'POST',cache:'no-store',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify({operatorId:operator.id,issues:aiIssueInput(actions)})});
   const v=await r.json();if(!r.ok||!v.ok)throw Error(v.error==='daily_limit'?'One AI review per carrier per day is allowed.':v.error==='not_configured'?'AI is not configured. Local review is available.':'AI review unavailable. Local suggestions are unchanged.');
   setAi(v.priorities);
  }catch(e){setAiError(e.message);}finally{aiLock.current=false;setAiBusy(false);}
 }
 const displayed=actions&&ai?[...actions].sort((a,b)=>ai.findIndex(x=>x.code===a.code)-ai.findIndex(x=>x.code===b.code)):actions;
 return <section className={css.section}><h3>Smart compliance · private owner review</h3>
 <p>Reconcile existing sources first. Suggestions only; this screen never changes logs or exports private findings.</p>
 <button type="button" disabled={busy||aiBusy} onClick={run}>{busy?'Checking existing records…':'Check my records'}</button>
 {error&&<p role="alert">{error}</p>}
 {displayed&&<>
  <div className={css.line}><strong>{displayed.length} actions</strong><small>Originals must be verified</small></div>
  {source?.logbook&&<small>{source.logbook.saved_days} stored days · {source.logbook.certified_days} marked certified · Cloud revision {source.logbook.revision}</small>}
  {displayed.map(a=><details className={css.item} key={a.id}><summary><span><strong>{a.title}</strong><small>{a.detail}</small></span><span className={css.status} data-status={a.priority==='urgent'?'expired':a.priority==='soon'?'expiring':'review'}>{labels[a.priority]}</span></summary><div className={css.detail}><p>{a.action}</p>{ai?.find(x=>x.code===a.code)&&<small>AI priority reason: {why[ai.find(x=>x.code===a.code).rationale]}</small>}{a.refs.length>0&&<p>{a.refs.join(' · ')}</p>}</div></details>)}
  {!!source?.legacy_wallet?.length&&<details className={css.evidence}><summary>Existing RoadReady wallet · {source.legacy_wallet.length} references</summary>{source.legacy_wallet.map(d=><div className={css.line} key={d.key}><span>{LEGACY_LABELS[d.key]||d.key}</span><small>{d.attachment?'Attachment on file':'No attachment in snapshot'}{d.expiry?' · '+d.expiry:''}</small></div>)}<small>Open the original wallet to verify, download and link needed files. No new copies were made.</small><a href="/">Open existing RoadReady documents</a></details>}
  <small>AI is optional, one provider call per carrier per day. Only fixed issue codes, priority and counts are sent. No raw documents, names, notes or log events are sent. Provider usage may be charged.</small>
  <button disabled={aiBusy||busy||!displayed.length||!!ai} type="button" onClick={rank}>{aiBusy?'AI reviewing priorities…':ai?'AI priorities applied':'Ask AI for next steps'}</button>
  {aiError&&<p role="alert">{aiError}</p>}
 </>}
 </section>;
}
