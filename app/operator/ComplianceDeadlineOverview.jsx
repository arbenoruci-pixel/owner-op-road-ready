'use client';
import {useEffect,useState} from 'react';
import {RULES} from './complianceCore.js';
import {formatDay} from './financials.js';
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
 useEffect(()=>{if(!open)return;let active=true;setRows(null);setError('');val(client.rpc('rr_compliance_quarter_backup',{p_operator_id:operator.id,p_id:null})).then(v=>{if(active)setRows(v||[]);}).catch(()=>{if(active)setError('Automatic source backup metadata unavailable.');});return()=>{active=false};},[open,client,operator.id]);
 return <details className={css.section} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Automatic quarterly source copies</summary>{open&&<>
 <p>Preserved cloud source records only. Missing dates remain missing. Download to your separate backup location; the database copy itself is not independent storage.</p>
 {rows===null&&!error?<p role="status">Loading…</p>:rows?.length?rows.map(r=><div className={css.evidence} key={r.id}><strong>{r.quarter_start} – {r.quarter_end}</strong><small>{r.day_count} stored days · source revision {r.source_revision} · synced {formatDay(r.source_updated_at)}</small><button disabled={!!busy} type="button" onClick={async()=>{setBusy(r.id);setError('');try{const payload=await val(client.rpc('rr_compliance_quarter_backup',{p_operator_id:operator.id,p_id:r.id}));save(payload,'Owner-logbook-quarter-'+r.quarter_start+'-r'+r.source_revision+'.json');}catch(e){setError(e.message);}finally{setBusy(null);}}}>{busy===r.id?'Checking backup…':'Download source copy'}</button></div>):<p>No automatic quarter copies recorded yet. Use the manual source backup if needed.</p>}
 {error&&<p role="alert">{error}</p>}</>}</details>;
}
