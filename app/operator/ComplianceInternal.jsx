'use client';
import {useEffect,useRef,useState} from 'react';
import {chicagoDay,formatDay,moveDay} from './financials.js';
import {closedQuarter} from './complianceCore.js';
import {findingLabels,scanSnapshot,observationRows,validRange} from './complianceCoverage.js';
import {allRows} from './portalData.js';
import css from './compliance.module.css';
async function value(q){const {data,error}=await q;if(error)throw Error(error.message||'Request failed');return data;}
function Finding({client,f,onSaved}){
 const [outcome,setOutcome]=useState('explained'),[note,setNote]=useState(''),[evidence,setEvidence]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const history=[...(f.rr_compliance_finding_reviews||[])].sort((a,b)=>b.reviewed_at.localeCompare(a.reviewed_at)||b.id.localeCompare(a.id));
 const latest=history[0];
 return <details className={css.evidence}><summary><span>{formatDay(f.record_day)} · {findingLabels[f.code]||f.code}</span><small>{latest?.outcome||'open'}</small></summary>
 <small>Cloud revision {f.source_revision} · {new Date(f.observed_at).toLocaleDateString()}</small>
 {history.length>0&&<details><summary>Review history ({history.length})</summary>{history.map(h=><p key={h.id}>{h.outcome} · {h.explanation}{h.evidence_reference?' · Evidence: '+h.evidence_reference:''}</p>)}</details>}
 <label>Review outcome<select value={outcome} onChange={e=>setOutcome(e.target.value)}><option value="explained">Explained</option><option value="corrected">Corrected in source</option><option value="confirmed_violation">Confirmed violation</option><option value="open">Keep open</option></select></label>
 <label>Explanation<input value={note} maxLength={2000} onChange={e=>setNote(e.target.value)}/></label>
 {outcome==='corrected'&&<label>Evidence / correction reference<input value={evidence} maxLength={1000} onChange={e=>setEvidence(e.target.value)}/></label>}
 <button type="button" disabled={busy||!note.trim()||(outcome==='corrected'&&!evidence.trim())} onClick={async()=>{setBusy(true);setError('');try{await value(client.from('rr_compliance_finding_reviews').insert({finding_id:f.id,outcome,explanation:note,evidence_reference:evidence}));setNote('');setEvidence('');onSaved();}catch(e){setError(e.message);}finally{setBusy(false);}}}>Save review</button>
 {error&&<p role="alert">{error}</p>}</details>;
}
export default function ComplianceInternal({client,operator}){
 const today=chicagoDay(),q=closedQuarter(today);
 const [open,setOpen]=useState(false),[start,setStart]=useState(moveDay(today,-30)),[end,setEnd]=useState(moveDay(today,-1)),[scan,setScan]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[history,setHistory]=useState(null),[page,setPage]=useState(0),[revision,setRevision]=useState(0);
 const lock=useRef(false);
 useEffect(()=>{if(!open)return;let active=true;setHistory(null);value(client.from('rr_compliance_findings').select('id,record_day,source_revision,code,observed_at,rr_compliance_finding_reviews(id,outcome,explanation,evidence_reference,reviewed_at)').eq('operator_id',operator.id).order('observed_at',{ascending:false}).order('id').range(page*30,page*30+29)).then(d=>{if(active)setHistory(d||[]);}).catch(()=>{if(active)setError('Could not read internal history.');});return()=>{active=false};},[client,operator.id,open,page,revision]);
 async function run(){
  if(lock.current||!validRange(start,end,today))return;lock.current=true;setBusy(true);setError('');setScan(null);
  try{
   const snapshot=await value(client.rpc('rr_compliance_log_snapshot',{p_operator_id:operator.id,p_start:start,p_end:end}));
   const output=scanSnapshot(snapshot,start,end,today);
   if(output.available){
    const records=observationRows(operator.id,output.findings);
    for(let i=0;i<records.length;i+=100)await value(client.from('rr_compliance_findings').upsert(records.slice(i,i+100),{onConflict:'operator_id,source,source_revision,record_day,code',ignoreDuplicates:true}));
   }
   setScan(output);setPage(0);setRevision(n=>n+1);
  }catch(e){setError(e.message+' Any saved observations remain in history; retry is safe.');}finally{lock.current=false;setBusy(false);}
 }
 if(operator.workspace_kind!=='carrier')return <p>External ELD coverage requires original provider records. No automated provider check is connected.</p>;
 return <details className={css.section} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Internal logbook checks</summary>{open&&<>
 <p>Read-only review of saved cloud events. Gaps, overlaps and certification flags are possible discrepancies, not confirmed violations. The source may be stale or use legitimate carryover. Never fill gaps automatically.</p>
 <div className={css.actions}><button type="button" onClick={()=>{setStart(q.start);setEnd(q.end);setScan(null);}}>Last closed quarter</button><button type="button" onClick={()=>{setStart(moveDay(today,-30));setEnd(moveDay(today,-1));setScan(null);}}>Last 30 days</button></div>
 <label>From<input type="date" value={start} onChange={e=>{setStart(e.target.value);setScan(null);}}/></label><label>Through<input type="date" max={moveDay(today,-1)} value={end} onChange={e=>{setEnd(e.target.value);setScan(null);}}/></label>
 <button type="button" disabled={busy||!validRange(start,end,today)} onClick={run}>{busy?'Checking…':'Check saved records'}</button>
 {scan&&(scan.available?<p>{scan.checked} stored days · {scan.findings.length} observations · Cloud revision {scan.revision}, synced {new Date(scan.updated_at).toLocaleString('en-US',{timeZone:'America/Chicago'})}. Observations are saved below. A zero count does not establish HOS compliance.</p>:<p>No source snapshot available.</p>)}
 <h3>Private review history</h3>{history===null?<p>Loading…</p>:history.length?history.map(f=><Finding key={f.id} client={client} f={f} onSaved={()=>setRevision(n=>n+1)}/>):<p>No saved observations on this page.</p>}
 <div className={css.actions}><button type="button" disabled={!page||busy} onClick={()=>setPage(n=>n-1)}>Previous</button><button type="button" disabled={history?.length!==30||busy} onClick={()=>setPage(n=>n+1)}>Next</button></div>
 {error&&<p role="alert">{error}</p>}</>}</details>;
}
