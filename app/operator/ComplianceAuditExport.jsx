'use client';
import {useEffect,useRef,useState} from 'react';
import {RULES} from './complianceCore.js';
import {chicagoDay,moveDay} from './financials.js';
import {auditRange} from './compliancePacketCore.js';
import css from './compliance.module.css';
const sourceOptions=[['freight','MyLoad BOL / POD / dispatch'],['receipts','Fuel and expense receipts'],['settlements','Settlement records'],['maintenance','Maintenance'],['road','Existing road / equipment documents'],['eld_reference','ELD wallet files'],['invoices','Freight invoices'],['vehicle_history','Confirmed driver / vehicle links (if requested)']];
const fleetOptions=[['equipment','Vehicle identity, inspections and maintenance register'],['accident_register','Accident register and required reports'],['roadside_register','Roadside inspection records'],['dvir_register','Defect DVIR and certifications']];
function save(file,name){const url=URL.createObjectURL(file);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
export default function ComplianceAuditExport({client,operator,data}){
 const today=chicagoDay();
 const [open,setOpen]=useState(false),[start,setStart]=useState(moveDay(today,-30)),[end,setEnd]=useState(today),[chosen,setChosen]=useState([]),[plan,setPlan]=useState(null),[busy,setBusy]=useState(false),[progress,setProgress]=useState(''),[error,setError]=useState('');
 const cancel=useRef(null),lock=useRef(false);
 useEffect(()=>()=>cancel.current?.abort(),[]);
 function invalidate(){setPlan(null);setError('');}
 function toggle(k){setChosen(a=>a.includes(k)?a.filter(v=>v!==k):[...a,k]);invalidate();}
 async function run(work){if(lock.current)return;lock.current=true;setBusy(true);setError('');setProgress('');const ctrl=new AbortController();cancel.current=ctrl;try{await work(ctrl.signal);}catch(e){setError(e.name==='AbortError'?'Export cancelled. No original was changed.':e.message);}finally{cancel.current=null;setBusy(false);lock.current=false;setProgress('');}}
 return <details className={css.section} onToggle={e=>setOpen(e.currentTarget.open)}><summary>DOT audit · requested records</summary>{open&&<>
 <p>Select only the requested categories and dates. Originals and historical versions are preserved. Official logs and other records outside MyLoad still need to be included when required.</p>
 <label>From<input type="date" disabled={busy} value={start} onChange={e=>{setStart(e.target.value);invalidate();}}/></label><label>Through<input type="date" disabled={busy} max={today} value={end} onChange={e=>{setEnd(e.target.value);invalidate();}}/></label>
 <div className={css.checks}>{[...RULES.filter(r=>(!r.ownerOnly||operator.workspace_kind==='carrier')&&(!r.leased||operator.workspace_kind==='leased')).map(r=>[r.key,r.title]),...sourceOptions,...(operator.workspace_kind==='carrier'?fleetOptions:[])].map(([k,title])=><label key={k}><input type="checkbox" disabled={busy} checked={chosen.includes(k)} onChange={()=>toggle(k)}/>{title}</label>)}</div>
 <button type="button" disabled={busy||!chosen.length||!auditRange(start,end,today)} onClick={()=>run(async signal=>{setPlan(null);setProgress('Reading selected source metadata…');const mod=await import('./compliancePacket.js');const next=await mod.prepareAuditPacket({client,operator,data,start,end,chosen,today});signal.throwIfAborted();setPlan(next);})}>Prepare selected records</button>
 {plan&&<div className={css.detail}><p>{plan.manifest.length} original files · {plan.parts.length} ZIP parts · {plan.manifest.filter(x=>x.date_scope==='unconfirmed').length} with unconfirmed date scope.</p>
 <small>Review the index before disclosure. No file is downloaded until you choose a part.</small>
 {plan.manifest.length===0&&<p>No available original files in the selected categories. This does not establish completeness.</p>}
 {plan.parts.map(part=><button type="button" disabled={busy} key={part.number} onClick={()=>run(async signal=>{const mod=await import('./compliancePacket.js');const file=await mod.buildAuditPart(client,plan,part.number,signal,(i,n)=>setProgress('Checking original '+i+' of '+n+'…'));signal.throwIfAborted();save(file,file.name);})}>Download ZIP {part.number} / {plan.parts.length} · {(part.bytes/1048576).toFixed(1)} MB</button>)}
 {plan.oversize.map(item=><button key={item.source+':'+item.id} type="button" disabled={busy} onClick={()=>run(async signal=>{const mod=await import('./compliancePacket.js');save(await mod.packetOriginal(client,item,signal),item.file_name);})}>Download separately: {item.file_name}</button>)}
 <details><summary>Document index</summary>{plan.manifest.map(f=><p key={f.path}>{f.file_name} · {f.categories.join(', ')}{f.date_scope==='unconfirmed'?' · Confirm date scope':''}</p>)}</details>
 <small>{plan.limitations.join(' ')}</small></div>}
 {busy&&<div><p role="status">{progress||'Preparing…'}</p><button type="button" onClick={()=>cancel.current?.abort()}>Cancel</button></div>}
 {error&&<p role="alert">{error}</p>}</>}</details>;
}
