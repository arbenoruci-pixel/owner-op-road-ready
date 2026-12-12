'use client';
import {useEffect,useState} from 'react';
import {RULES,automaticQuarterTimeline} from './complianceCore.js';
import {formatDay,chicagoDay} from './financials.js';
import css from './compliance.module.css';
const label=k=>RULES.find(r=>r.key===k)?.title||(k==='asset_service'?'Scheduled maintenance':k);
const urgency=m=>m===-1?'Expired / overdue':m===0?'Due today':m===1?'Due tomorrow':'Within '+m+' days';
async function val(q){const {data,error}=await q;if(error)throw Error(error.message||'Request failed');return data;}
function save(payload,name){const url=URL.createObjectURL(new Blob([JSON.stringify(payload,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
export function ComplianceDeadlineOverview({client,operator,all=false,refresh=0}){
 const [data,setData]=useState(null),[error,setError]=useState(''),[expanded,setExpanded]=useState(false);
 useEffect(()=>{let active=true;setError('');setData(null);val(client.rpc('rr_compliance_deadlines',{p_operator_id:operator.id,p_all:all})).then(rows=>{if(active)setData(rows||[]);}).catch(()=>{if(active)setError('Deadline summary unavailable. Review the individual documents.');});return()=>{active=false};},[client,operator.id,all,refresh]);
 if(error)return <small role="alert">{error}</small>;
 if(!data)return <small role="status">Checking renewal dates…</small>;
 if(!data.length)return <small>No recorded due dates within 60 days. Missing documents still require review.</small>;
 return <details className={css.section} onToggle={e=>setExpanded(e.currentTarget.open)}><summary>Due dates · {data.length} reminders</summary>{expanded&&data.map((d,i)=><div className={css.line} key={d.operator_id+':'+d.requirement+':'+d.due_on+':'+i}><span>{all?d.driver_name+' · ':''}{label(d.requirement)}{d.subject?' · '+d.subject:''}</span><small data-status={d.milestone<=1?'expired':'expiring'}>{formatDay(d.due_on)} · {urgency(d.milestone)}</small></div>)}</details>;
}
export function AutomaticQuarterBackups({client,operator}){
 const [open,setOpen]=useState(false),[rows,setRows]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(null);
 const [refresh,setRefresh]=useState(0);
 useEffect(()=>{if(!open)return;let active=true;setRows(null);setError('');val(client.rpc('rr_compliance_quarter_backup',{p_operator_id:operator.id,p_id:null})).then(v=>{if(active)setRows(v||[]);}).catch(()=>{if(active)setError('Automatic source backup metadata unavailable.');});return()=>{active=false};},[open,client,operator.id,refresh]);
 const today=chicagoDay();
 const timeline=rows===null?[]:automaticQuarterTimeline(rows,today);
 const downloadCopy=async r=>{
  setBusy(r.id);setError('');
  try{
   const payload=await val(client.rpc('rr_compliance_quarter_backup',{p_operator_id:operator.id,p_id:r.id}));
   save(payload,'Owner-logbook-quarter-'+r.quarter_start+'-r'+r.source_revision+'.json');
  }catch(e){setError(e.message);}finally{setBusy(null);}
 };
 return <details className={css.section} onToggle={e=>setOpen(e.currentTarget.open)}><summary>My logbook · automatic quarterly archive</summary>{open&&<>
 <p>RoadReady copies saved cloud records automatically after each quarter closes. No manual ELD import is needed for this source. Records that sync later are preserved as another version.</p>
 {rows===null&&!error?<p role="status">Loading…</p>:timeline.map(q=><div className={css.evidence} key={q.start}>
  <div className={css.line}><strong>{formatDay(q.start)} – {formatDay(q.end)}</strong><small data-status={q.status==='saved'?'verified':'expiring'}>{q.status==='saved'?'Source copy saved':q.status==='partial'?'Review coverage':'No source copy'}</small></div>
  {q.latest?<><small>{q.latest.day_count} / {q.total} calendar days stored · {q.latest.marked_certified_days??'Unknown'} marked certified · {q.latest.days_with_events??'Unknown'} with saved events</small>
   <small>Cloud revision {q.latest.source_revision} · Last sync {new Date(q.latest.source_updated_at).toLocaleString('en-US',{timeZone:'America/Chicago'})}</small>
   {q.absent>0&&<details><summary>{q.absent} dates absent from this snapshot</summary><p>{q.latest.absent_days.join(', ')}</p></details>}
   <button disabled={!!busy} type="button" onClick={()=>downloadCopy(q.latest)}>{busy===q.latest.id?'Checking backup…':'Download saved source'}</button>
   {q.versions.length>1&&<details><summary>Earlier preserved versions ({q.versions.length-1})</summary>{q.versions.slice(1).map(r=><div className={css.line} key={r.id}><small>Revision {r.source_revision} · {r.day_count} days</small><button disabled={!!busy} type="button" onClick={()=>downloadCopy(r)}>Download</button></div>)}</details>}
  </>:<small>No saved snapshot for this period. Check source synchronization and scheduler status.</small>}
 </div>)}
 <button type="button" disabled={!!busy||rows===null&&!error} onClick={()=>setRefresh(n=>n+1)}>Refresh</button>
 <small>Stored calendar days and certification labels are source metadata. They do not establish legal HOS compliance. Download the original to separate backup storage; keep official requested logs available.</small>
 {error&&<p role="alert">{error}</p>}</>}</details>;
}
