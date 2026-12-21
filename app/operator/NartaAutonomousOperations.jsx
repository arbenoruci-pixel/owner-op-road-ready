'use client';
import React,{useEffect,useRef,useState} from 'react';
import d from './nartaDashboard.module.css';
import NartaIntakeLearning,{FirstLineReplyCheck} from './NartaIntakeLearning.jsx';
import NartaOfficeAlerts from './NartaOfficeAlerts.jsx';
import {operationsQueue,caseAge,caseOwner,byLoad,extraDisplay,stopHint} from '../../lib/narta-ai/operations-queue.js';
import {preventiveReview} from '../../lib/narta-ai/preventive-review.js';
import {operationsPlaybook,operationsMoney,operationsCaseKey,validOperationsStatus,billingStage,usableCents} from '../../lib/narta-ai/operations-playbooks.js';
const dollars=c=>usableCents(c)===null?'Unknown':new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(c/100);
const stamp=v=>v&&Number.isFinite(Date.parse(v))?new Date(v).toLocaleString('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' CT':'Unavailable';
function Case({item,openLoad,client,data}){
 const age=caseAge(item.first_seen,data.observedAt),stop=stopHint(item,data.loads);
 const g=operationsPlaybook(item.rule_code);
 return <article className={d.task}>
  <div className={d.subhead}><strong>{item.label}</strong><small data-priority={item.priority===1?'urgent':'review'}>{caseOwner(item.rule_code)}</small></div>
  {stop&&<strong>{stop}</strong>}
  <small>{age?'Open '+age+' · Last seen '+stamp(item.last_seen):'New in current check'}{item.deadline?' · Review time '+stamp(item.deadline):''}</small>
  <p>{g.action}</p>
  {item.rule_code==='factor_receipt_pending'&&item.load_id&&item.operator_id&&item.source_key&&
   <FirstLineReplyCheck client={client} item={item}/>}
  <details className={d.source}><summary>Risk, alternative &amp; evidence</summary><p><strong>Risk:</strong> {g.risk}</p><p><strong>Alternative:</strong> {g.alternative}</p><p><strong>Required proof:</strong> {g.proof}</p></details>
  {typeof openLoad==='function'&&<button type="button" className={d.button} onClick={()=>openLoad({loadId:item.load_id,operatorId:item.operator_id,stopKey:item.stop_key})}>Review load</button>}
 </article>;
}
function ReviewGroups({groups,data,client,openLoad,prior=false}){
 return groups.map((group,index)=><details className={d.fold} key={group.key} open={!prior&&index===0}>
  <summary><span>#{group.number||'—'}{group.driver?' · '+group.driver:''}</span><small>{prior?'History':group.items.length+(group.items.length===1?' review':' reviews')}</small></summary>
  {prior?<article className={d.task}>
    <strong>{[...new Set(group.items.map(item=>item.paidPaperwork?'Paid · pickup BOL not linked':item.label||item.rule_code.replaceAll('_',' ')))].join(' · ')}</strong>
    {[...new Set(group.items.map(item=>[stopHint(item,data.loads),'Last seen '+stamp(item.last_seen),caseOwner(item.rule_code)].filter(Boolean).join(' · ')))].map(line=><small key={line}>{line}</small>)}
   </article>:group.items.map(item=>
    <Case key={operationsCaseKey(item)} item={item} data={data} openLoad={openLoad} client={client}/>)}
  {prior&&typeof openLoad==='function'&&<button type="button" className={d.button} onClick={()=>openLoad({loadId:group.items[0].load_id,operatorId:group.items[0].operator_id})}>Review load history</button>}
 </details>);
}
function Reviews({data,openLoad,client,queue}){
 const {current,prior}=queue;
 const partialHistory=(data.priorCases?.length||0)<data.staleOpenCases;
 const props={data,openLoad,client};
 return <>
  {current.length?<><strong>Priority reviews by load</strong>
   <ReviewGroups groups={current} {...props}/>
  </>:<small>No action found in the current results.</small>}
  {(prior.length>0||partialHistory)&&<details className={d.fold}>
   <summary><span>History</span><small>Previous checks and paid paperwork</small></summary>
   <small>Earlier findings and unlinked pickup scans on paid deliveries are kept for reference.</small>
   {partialHistory&&<p className={d.warning}>Only the most recent available cases are listed.</p>}
   <ReviewGroups groups={prior} prior {...props}/>
  </details>}
 </>;
}
function ExtraCharges({data,openLoad}){
 const groups=byLoad(data.extras?.items);
 if(!data.extras)return null;
 return <details className={d.fold}>
  <summary><span>Extra charges &amp; revised rates</span><small>{groups.length} {groups.length===1?'load':'loads'}</small></summary>
  <small>Billing review · Current documents, recorded notices, office entries and recent cancellations. A request or credit alone cannot prove payment.</small>
  {data.extras.limited&&<p className={d.warning}>Limited coverage. Check individual loads for other evidence.</p>}
  {!groups.length&&<small>No matching evidence found in the checked loads.</small>}
  {groups.map(group=><article key={group.key} className={d.task}>
   <strong>#{group.number||'—'}</strong>
   {group.items.map((item,i)=>{
    const display=extraDisplay(item),stop=stopHint(item,data.loads);
    return <div key={i}>
     <div className={d.inline}><strong>{display.kind}{display.showAmount?' · '+dollars(item.amount_cents):''}</strong><span>{display.stage}</span></div>
     <small>{stop?stop+' · ':''}{stamp(item.observed_at)}</small>
     <p>{display.action}</p>
    </div>;
   })}
   {typeof openLoad==='function'&&<button type="button" className={d.button} onClick={()=>openLoad({loadId:group.items[0].load_id,operatorId:group.items[0].operator_id})}>Review load</button>}
  </article>)}
 </details>;
}
function HeadsUp({data,openLoad}){
 const rows=preventiveReview(data).filter(row=>row.code!=='active_billed'||
  !data.issues.some(x=>x.load_id===row.loadId&&x.operator_id===row.operatorId&&x.rule_code===row.code));
 return <details className={d.fold}>
  <summary><span>Heads up</span><small>{rows.length} {rows.length===1?'item':'items'}</small></summary>
  <small>Based on {data.loads.length} of {data.loadsChecked} loads as of {stamp(data.observedAt)}.</small>
  {rows.map(x=><article className={d.task} key={x.key}>
   <strong>#{x.loadNumber||'—'} · {x.label}</strong>
   <small>{x.driverName||'Assigned driver'}{x.deadline?' · '+stamp(x.deadline):''}</small>
   <p>{x.action}</p>
   {typeof openLoad==='function'&&<button type="button" className={d.button} onClick={()=>openLoad({loadId:x.loadId,operatorId:x.operatorId,stopKey:x.stopKey})}>Review load</button>}
  </article>)}
 </details>;
}
function Twin({load,openLoad}){
 const b=load.billing||{},stops=Array.isArray(load.stops)?load.stops:[];
 return <article className={d.task}>
  <div className={d.subhead}><strong>#{load.number} · {load.broker||'Broker'}</strong><small>{load.status==='picked_up'?'In transit':load.status}</small></div>
  <small>{load.driver||'Driver'} · {dollars(load.grossCents)} recorded gross</small>
  <div className={d.inline}><span>RateCon / POD / invoice files</span><strong>{load.docs?.ratecon??'—'} / {load.docs?.pod??'—'} / {load.docs?.invoice??'—'}</strong></div>
  <div className={d.inline}><span>Billing</span><strong>{billingStage(b.state)}</strong></div>
  {b.acknowledgedAt&&<small>FirstLine acknowledgment: {stamp(b.acknowledgedAt)}</small>}
  {b.providerDelivered&&!b.acknowledgedAt&&<small>Provider delivery recorded; FirstLine acknowledgment remains separate.</small>}
  {load.lumperCents>0&&<small>Carrier-paid lumper: {dollars(load.lumperCents)} · {load.lumperApproved?'Current approval verified':'Review revised rate'}</small>}
  <details className={d.source}><summary><span>Stop evidence</span><small>{stops.length}{load.routeTruncated?'+':''}</small></summary>
   {stops.map(s=><div className={d.task} key={s.key}><strong>{s.kind} · {s.site||'Site'}</strong>
    <small>Appointment: {stamp(s.appointment)}</small><small>Check-in: {stamp(s.checkedInAt)} · Handled: {stamp(s.handledAt)}</small>
    <small>Completed: {stamp(s.doneAt)} · {s.kind==='pickup'?'BOL':'POD'}: {(s.kind==='pickup'?s.bolLinked:s.podLinked)?'Stop-linked':'Unverified'}</small>
    {s.clearanceRequired&&<small>Broker clearance: {stamp(s.clearanceAt)}</small>}
   </div>)}
   <small>Missing stop-linked evidence may exist in an original, offline upload or legacy folder; review before requesting another copy.</small>
  </details>
  {typeof openLoad==='function'&&<button type="button" className={d.button} onClick={()=>openLoad({loadId:load.id,operatorId:load.operatorId})}>Open load</button>}
 </article>;
}
export default function NartaAutonomousOperations({client,openLoad}){
 const [expanded,setExpanded]=useState(false),[data,setData]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const lock=useRef(false),alive=useRef(false);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 async function refresh(scan=false){
  if(lock.current)return;lock.current=true;setBusy(true);setError('');
  try{
   if(scan){const result=await client.rpc('rr_company_ops_refresh');if(result.error||result.data!==true)throw Error('Shadow scan unavailable or already running.');}
   const result=await client.rpc('rr_company_ops_status');if(result.error||!validOperationsStatus(result.data))throw Error('Operations snapshot unavailable. Existing workflows are unchanged.');
   if(alive.current)setData(result.data);
  }catch(e){if(alive.current)setError(e.message||'Could not verify operations.');}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 useEffect(()=>{
  if(!expanded)return;void refresh();
  const interval=setInterval(()=>{if(document.visibilityState==='visible')void refresh();},120000);
  return()=>clearInterval(interval);
 },[expanded,client]);
 async function decide(rule,decision){
  if(lock.current||!data||!['approved_shadow','rejected'].includes(decision))return;
  if(decision==='approved_shadow'&&!(Number(rule.verifiedRecoveries)>0))return;
  if(!window.confirm(decision==='approved_shadow'?'Approve this versioned advisory rule in Shadow Mode? No email, financial or workflow permission is granted.':'Reject this versioned rule for promotion? Existing evidence remains available.'))return;
  lock.current=true;setBusy(true);setError('');
  try{
   const result=await client.rpc('rr_company_ops_review',{p_code:rule.code,p_version:rule.version,p_decision:decision});
   if(result.error||result.data!==true)throw Error('Rule review could not be verified.');
   const next=await client.rpc('rr_company_ops_status');if(next.error||!validOperationsStatus(next.data))throw Error('Review recorded; refresh snapshot.');
   if(alive.current)setData(next.data);
  }catch(e){if(alive.current)setError(e.message);}
  finally{lock.current=false;if(alive.current)setBusy(false);}
 }
 const queue=operationsQueue(data),count=queue.current.length;
 const money=operationsMoney(data?.issues),insights=data?.insights||{},learning=data?.learning||{};
 const stale=!data?.lastScan||Date.now()-Date.parse(data.lastScan)>45*60000;
 const partial=error||stale||data?.coverageTruncated||data?.issuesTruncated||data?.scanTruncated;
 return <details className={d.fold} onToggle={e=>setExpanded(e.currentTarget.open)}>
  <summary><span>Autonomous Operations</span><small>{data?partial?'Partial review':count+(count===1?' load to review':' loads to review'):'Shadow Mode'}</small></summary>
  {expanded&&<section className={d.panel} aria-label="Narta autonomous operations">
   <div className={d.subhead}><strong>Digital Twin</strong><span className={d.status} data-tone="neutral">SHADOW</span></div>
   <small>Evidence-based review. No new email, financial or driver-workflow action is authorized here. Local rules use no AI credits.</small>
   {error&&<p role="alert" className={d.warning}>{error}</p>}
   {busy&&!data&&<p role="status" className={d.muted}>Checking current load evidence…</p>}
   {data&&<>
    <div className={d.metrics}><div><span>Loads checked</span><strong>{data.loadsChecked}</strong></div><div><span>Loads to review</span><strong>{count}{data.issuesTruncated?'+':''}</strong></div><div><span>Verified rules</span><strong>{data.rules.length}</strong></div></div>
    <small>Snapshot: {stamp(data.observedAt)} · Last stored scan: {stamp(data.lastScan)}</small>
    {(stale||data.coverageTruncated||data.issuesTruncated||data.scanTruncated)&&<p className={d.warning}>Coverage or scan freshness is limited. Do not assume that unlisted work is complete.</p>}
    <HeadsUp data={data} openLoad={openLoad}/>
    <Reviews data={data} openLoad={openLoad} client={client} queue={queue}/>
    <ExtraCharges data={data} openLoad={openLoad}/>
    <details className={d.fold}><summary>Money &amp; invoice review</summary>
     <div className={d.metrics}><div><span>Unsubmitted freight · {money.invoice_not_submitted.count} loads</span><strong>{dollars(money.invoice_not_submitted.cents)}</strong></div>
      <div><span>Carrier-paid lumper · {money.lumper_unapproved.count} loads</span><strong>{dollars(money.lumper_unapproved.cents)}</strong></div>
      <div><span>Driver payout overdue · {money.payment_deadline.count} loads</span><strong>{money.payment_deadline.count?'Review settlement balance':'No overdue loads'}</strong></div>
     </div>
     <small>Driver payout reviews use the linked weekly settlement; a per-load payable amount is not inferred. Recorded freight and lumper amounts are for displayed reviews, not verified losses. Categories can overlap and must not be added together. {Object.values(money).some(x=>x.unknown)?'Some amounts are unavailable.':''}</small>
    </details>
    <details className={d.fold}><summary><span>Load digital twins</span><small>{data.loads.length}</small></summary>{data.loads.map(l=><Twin key={l.id} load={l} openLoad={openLoad}/>)}<small>First {data.loads.length} active/recent loads of {data.loadsChecked} checked.</small></details>
    <details className={d.fold}><summary><span>Evolution Engine</span><small>{learning.rateLayouts??'—'} layouts learned</small></summary>
     <p className={d.muted}>Discover → observe → replay → verify recovery → review the versioned rule. Approval is advisory only. New execution permissions require a separate tested release.</p>
     <div className={d.metrics}><div><span>Broker patterns</span><strong>{learning.brokerPatterns??'—'}</strong></div><div><span>System recoveries</span><strong>{learning.systemRecoveries??'—'}</strong></div><div><span>Pending RateCon PDFs</span><strong>{learning.pendingRatePDFs??'—'}</strong></div></div>
     {data.rules.map(rule=><article className={d.task} key={rule.code+':'+rule.version}>
      <div className={d.subhead}><strong>{rule.label}</strong><small>{rule.decision==='approved_shadow'?'Approved shadow':rule.decision==='rejected'?'Rejected':Number(rule.verifiedRecoveries)>0?'Ready for review':'Learning'}</small></div>
      <small>{rule.version} · {rule.observedCases} observed · {rule.verifiedRecoveries} verified recoveries</small>
      {Number(rule.verifiedRecoveries)>0&&rule.decision!=='approved_shadow'&&<button type="button" className={d.button} disabled={busy} onClick={()=>decide(rule,'approved_shadow')}>Approve advisory rule</button>}
      {rule.decision!=='rejected'&&<button type="button" className={d.textButton} disabled={busy} onClick={()=>decide(rule,'rejected')}>Reject promotion</button>}
     </article>)}
    </details>
    <NartaIntakeLearning client={client} openLoad={openLoad}/>
    <NartaOfficeAlerts client={client}/>
    <details className={d.fold}><summary>Operations replay &amp; performance</summary>
     <div className={d.metrics}><div><span>Completed stop samples</span><strong>{insights.completedStopSamples??'—'}</strong></div><div><span>Historical finish-reminder opportunities</span><strong>{insights.finishReminderOpportunities??'—'}</strong></div><div><span>Check-in after scheduled time</span><strong>{insights.appointmentAfterScheduledSamples??'—'}</strong></div></div>
     <small>Observed timestamps, not proof that a reminder would have prevented a loss. No HOS-based ETA is calculated here.</small>
     <strong>Warehouse dwell · actual samples</strong>
     {(insights.warehouseDwell||[]).map(x=><div className={d.inline} key={JSON.stringify([x.site,x.kind])}><span>{x.site} · {x.kind}</span><strong>{x.minutes} min · n={x.n}</strong></div>)}
     <strong>Broker factoring cycle · verified samples</strong>
     {(insights.brokerFunding||[]).map(x=><div className={d.inline} key={x.broker}><span>{x.broker}</span><strong>{x.days} days · n={x.n}</strong></div>)}
     <small>Elapsed submission-to-verified-funding time; not a broker payment-speed rating. Small samples are descriptive.</small>
     <strong>Recent shadow transitions</strong>
     {data.history.map(h=><div className={d.inline} key={JSON.stringify([h.case_id,h.episode,h.transition])}><span>#{h.loadNumber} · {h.rule_code.replaceAll('_',' ')}</span><small>{h.transition} · {stamp(h.observed_at)}</small></div>)}
    </details>
   </>}
   <button type="button" className={d.button} disabled={busy} onClick={()=>refresh(true)}>{busy?'Checking…':'Run shadow scan'}</button>
  </section>}
 </details>;
}
