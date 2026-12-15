'use client';
import React,{useEffect,useState} from 'react';
import {formatAiUsageMicros} from '../../lib/narta-ai/office-dashboard.js';
import {reviewActions,validDailyReview} from '../../lib/narta-ai/daily-review.js';
import d from './nartaDashboard.module.css';

const stamp=x=>new Date(x).toLocaleString('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'})+' CT';

function Report({report}){
  const s=report.snapshot;
  const actions=reviewActions(report);
  return <section className={d.panel}>
    <strong>{report.day} · Chicago</strong>
    <div className={d.metrics}>
      <div><span>AI calls with recorded usage</span><strong>{report.accountedCalls}</strong></div>
      <div><span>Estimated AI cost</span><strong>{formatAiUsageMicros(report.estimatedMicros)}</strong></div>
      <div><span>New alerts</span><strong>{report.opened}</strong></div>
      <div><span>Verified alert recoveries</span><strong>{report.recovered}</strong></div>
      <div><span>Driver tasks added</span><strong>{report.tasksAdded}</strong></div>
      <div><span>Confirmed by driver</span><strong>{report.tasksConfirmed}</strong></div>
    </div>
    <small>System recoveries {report.systemRecoveries} · Broker patterns reviewed {report.patternsReviewed} · FirstLine receipts recorded {report.receiptsApplied}</small>
    <small>Daily totals include automation and staff actions. Estimated cost covers AI calls with recorded usage.</small>
    {report.frequent.length>0&&<article className={d.task}>
      <strong>Repeated alerts</strong>
      {report.frequent.map(x=><span key={x.label}>{x.label} · {x.count}</span>)}
      <small>Review the affected loads before updating a recurring rule.</small>
    </article>}
    <strong>Queues at {stamp(report.capturedAt)}</strong>
    {s.scanAt&&<small>Latest operations scan at {stamp(s.scanAt)} · {s.loads} loads · {s.checks} checks</small>}
    {actions.map(x=><div className={d.task} key={x}>{x}</div>)}
    {!actions.length&&<small>No outstanding failures in these queues.</small>}
  </section>;
}

function OpenReview({client}){
  const [version,setVersion]=useState(0);
  const [result,setResult]=useState(null);
  useEffect(()=>{
    let active=true;
    (async()=>{
      try{
        const {data,error}=await client.rpc('rr_company_daily_review');
        if(error||!validDailyReview(data))throw Error();
        if(active)setResult({client,version,data});
      }catch{
        if(active)setResult({client,version,data:null});
      }
    })();
    return ()=>{active=false;};
  },[client,version]);
  const ready=result?.client===client&&result?.version===version;
  const data=ready&&result?.data;
  return <div className={d.panel}>
    {!ready&&<span role="status">Loading daily review…</span>}
    {ready&&!data&&<p role="alert" className={d.warning}>Daily review unavailable. Please refresh to verify the latest numbers.</p>}
    {data&&<>
      <Report report={data.today}/>
      {data.yesterday?<details className={d.fold}>
        <summary><span>Yesterday’s archived review</span><small>{data.yesterday.day}</small></summary>
        <Report report={data.yesterday}/>
      </details>:<small>Yesterday’s report is unavailable. The archive runs after midnight Chicago time.</small>}
    </>}
    <button className={d.button} type="button" disabled={!ready} onClick={()=>setVersion(v=>v+1)}>Refresh daily review</button>
  </div>;
}

export default function NartaDailyReview({client}){
  const [open,setOpen]=useState(false);
  return <details className={d.fold} onToggle={e=>{if(e.target===e.currentTarget)setOpen(e.currentTarget.open);}}>
    <summary><span>Daily review</span><small>Activity &amp; follow-up</small></summary>
    {open&&<OpenReview client={client}/>}
  </details>;
}
