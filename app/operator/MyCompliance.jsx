'use client';
import {useEffect,useState,useRef} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {loadOriginal} from './portalData.js';
import {chicagoDay,formatDay} from './financials.js';
import {RULES,checklist,yearDue,closedQuarter,validDay,dayShift,parseArchiveGaps,validServiceHistory,existingUcrReceipts,ucrReceiptYear} from './complianceCore.js';
import css from './compliance.module.css';
import ComplianceInternal from './ComplianceInternal.jsx';
import SmartCompliance from './SmartCompliance.jsx';
import ComplianceAuditExport from './ComplianceAuditExport.jsx';
import ComplianceFleet from './ComplianceFleet.jsx';
import {expirySeverity} from './complianceFleetCore.js';
import {ComplianceDeadlineOverview,AutomaticQuarterBackups} from './ComplianceDeadlineOverview.jsx';
const bucket='rr-compliance-private';
const normal=['application/pdf','image/jpeg','image/png','image/webp'];
const archives=[...normal,'application/zip','text/csv','text/plain','application/octet-stream'];
const labels={missing:'Missing',review:'Needs review',pending:'Office review',incomplete:'Upload incomplete',expired:'Expired',expiring:'Expires soon',verified:'Verified'};
async function result(p){const {data,error}=await p;if(error)throw Error(error.message||'Request failed');return data;}
async function checksum(blob){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',await blob.arrayBuffer())),v=>v.toString(16).padStart(2,'0')).join('');}
function download(blob,name){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);}
async function original(c,entry,wallet){
 let blob;
 if(entry.wallet_document_id){const d=wallet.find(x=>x.id===entry.wallet_document_id);if(!d)throw Error('Linked original unavailable');blob=await loadOriginal(c,{...d,storage_backend:'database'},'rr_lease_wallet_download_chunk');}
 else blob=await result(c.storage.from(bucket).download(entry.object_path));
 if(blob.size!==entry.byte_size||await checksum(blob)!==entry.sha256)throw Error('Original integrity check failed');
 return blob;
}
async function submit(c,operator,rule,entries,file,walletDoc){
 const mime=walletDoc?.mime_type||file?.type||(rule.key==='hos_archive'?'application/octet-stream':'');
 const size=walletDoc?.byte_size||file?.size||0;
 if(!size||size>32*1024*1024||!(rule.key==='owner_snapshot'?['application/json']:rule.key==='hos_archive'?archives:normal).includes(mime))throw Error('Choose a supported original, up to 32 MB.');
 const hash=walletDoc?.sha256||await checksum(file);const existing=entries.find(x=>x.requirement===rule.key&&(x.asset_id||null)===(rule.assetId||null)&&(x.event_id||null)===(rule.eventId||null)&&x.sha256===hash);
 if(existing?.uploaded)return {id:existing.id,requirement:rule.key,sha256:hash,asset_id:rule.assetId||null,event_id:rule.eventId||null,uploaded:true};
 let id=existing?.id;
 if(!id){id=crypto.randomUUID();await result(c.from('rr_compliance_evidence').insert({id,operator_id:operator.id,requirement:rule.key,file_name:walletDoc?.file_name||file.name,mime_type:mime,byte_size:size,sha256:hash,wallet_document_id:walletDoc?.id||null,wallet_operator_id:walletDoc?.operator_id||null,asset_id:rule.assetId||null,event_id:rule.eventId||null}));}
 if(!walletDoc)await result(c.storage.from(bucket).upload(operator.id+'/'+id,file,{contentType:mime,upsert:false}));
 return {id,requirement:rule.key,sha256:hash,asset_id:rule.assetId||null,event_id:rule.eventId||null,uploaded:true};
}
function Upload({c,operator,rule,entries,wallet,office,refresh}){
 const input=useRef(null),lock=useRef(false);const [busy,setBusy]=useState(false),[error,setError]=useState(''),[linked,setLinked]=useState('');
 const candidates=office?(rule.key==='company_ucr'?existingUcrReceipts(wallet,operator.id).filter(d=>d.is_current):wallet.filter(d=>rule.wallet?.includes(d.category)&&d.is_current&&(rule.scope||d.operator_id===operator.id))):[];
 const picked=candidates.find(d=>d.id===linked);
 const isArchive=rule.key==='hos_archive';
 const [progress,setProgress]=useState('');
 async function run(file,doc){if(lock.current)return;lock.current=true;setBusy(true);setError('');try{
  const files=doc?[null]:Array.isArray(file)?file:[file];
  const known=[...entries];let done=0;
  for(const next of files){setProgress('Saving '+(done+1)+' of '+files.length+'…');const saved=await submit(c,operator,rule,known,next,doc);known.push(saved);done++;}
  refresh();
 }catch(e){setError(e.message+' Earlier successfully saved originals remain on file. Refresh before retrying.');}finally{lock.current=false;setBusy(false);setProgress('');if(input.current)input.current.value='';}}
 return <div className={css.actions}>
 <label className={css.button}>{busy?(progress||'Saving…'):isArchive?'Import log files':'Upload original'}<input ref={input} disabled={busy} type="file" multiple={isArchive} accept={isArchive?'.pdf,.zip,.csv,.txt,.eld,.dat':'application/pdf,image/jpeg,image/png,image/webp'} onChange={e=>{const files=Array.from(e.target.files||[]);if(files.length)run(isArchive?files:files[0],null);}}/></label>
 {candidates.length>0&&<div className={css.linkRow}><select aria-label="Existing original" value={linked} onChange={e=>setLinked(e.target.value)}><option value="">Use existing document…</option>{candidates.map(d=><option key={d.id} value={d.id}>{d.title}{rule.key==='company_ucr'?' · '+ucrReceiptYear(d,operator.id):''}</option>)}</select><button type="button" disabled={!picked||busy} onClick={()=>run(null,picked)}>Link</button></div>}
 {error&&<p role="alert">{error} <button type="button" onClick={refresh}>Refresh</button></p>}
 </div>;
}
function OfficeReview({c,item,entry,wallet,refresh}){
 const receipt=item.key==='company_ucr'?wallet.find(w=>w.id===entry.wallet_document_id&&ucrReceiptYear(w,entry.wallet_operator_id||w.operator_id)!==null):null;
 const [opened,setOpened]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[date,setDate]=useState(entry.document_on||(validDay(receipt?.issued_on)?receipt.issued_on:'')),[due,setDue]=useState(entry.due_on||(validDay(receipt?.expires_on)?receipt.expires_on:'')),[start,setStart]=useState(entry.coverage_start||''),[end,setEnd]=useState(entry.coverage_end||''),[note,setNote]=useState(''),[checked,setChecked]=useState(entry.coverage_checked===true),[gapText,setGapText]=useState((entry.coverage_gaps||[]).join(', '));
 const lock=useRef(false),dueRequired=['expiry','ongoing'].includes(item.period);
 async function run(fn){if(lock.current)return;lock.current=true;setBusy(true);setError('');try{await fn();}catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}}
 function review(decision){return run(async()=>{if(decision==='verified'&&(!opened||!date||date>chicagoDay()||(dueRequired&&!due)||(item.period==='archive'&&(!start||!end||start>end||!checked||end>chicagoDay()))))throw Error('Open and inspect the original, then confirm the actual dates.');const archiveVerified=item.period==='archive'&&decision==='verified';const gaps=archiveVerified?parseArchiveGaps(gapText,start,end):[];await result(c.from('rr_compliance_reviews').insert({evidence_id:entry.id,decision,document_on:date||null,due_on:item.period==='annual'?yearDue(date):due||null,coverage_start:item.period==='archive'?start||null:null,coverage_end:item.period==='archive'?end||null:null,coverage_checked:archiveVerified,coverage_gaps:gaps,note}));refresh();});}
 return <details className={css.evidence}><summary>{entry.file_name||'Original'} · {entry.uploaded?(entry.decision||'awaiting review'):'incomplete'}</summary>
 {entry.uploaded&&<button type="button" disabled={busy} onClick={()=>run(async()=>{const file=await original(c,entry,wallet);download(file,entry.file_name);setOpened(true);})}>Open original &amp; check integrity</button>}
 {receipt&&<small>Registration year {ucrReceiptYear(receipt,receipt.operator_id)}. Dates prefilled from the source metadata; verify against the actual receipt before saving.</small>}
 <label>Document / query date<input type="date" value={date} max={chicagoDay()} onChange={e=>setDate(e.target.value)}/></label>
 {item.period==='annual'&&date&&<small>Next due {yearDue(date)}</small>}
 {['expiry','ongoing','contract'].includes(item.period)&&<label>{item.period==='ongoing'?'Next verification date':'Expiry / end date'}<input type="date" value={due} onChange={e=>setDue(e.target.value)}/></label>}
 {item.period==='archive'&&<><label>Actual coverage starts<input type="date" value={start} onChange={e=>{setStart(e.target.value);setChecked(false);}}/></label><label>Actual coverage ends<input type="date" max={chicagoDay()} value={end} onChange={e=>{setEnd(e.target.value);setChecked(false);}}/></label><label>Missing dates, if any (YYYY-MM-DD)<textarea value={gapText} onChange={e=>{setGapText(e.target.value);setChecked(false);}} rows={2}/></label><label><input type="checkbox" checked={checked} onChange={e=>setChecked(e.target.checked)}/> I checked the original daily records for this range, and entered all dates not covered by this original. This is not an HOS clearance.</label></>}
 <label>Internal note (optional)<input maxLength={2000} value={note} onChange={e=>setNote(e.target.value)}/></label>{entry.note&&<small>Previous review: {entry.note}</small>}
 <div className={css.actions}><button type="button" disabled={busy||!entry.uploaded||!opened} onClick={()=>review('verified')}>Verify</button><button type="button" disabled={busy} onClick={()=>review('rejected')}>Needs correction</button></div>
 {error&&<p role="alert">{error}</p>}</details>;
}
function Item({c,operator,item,data,office,refresh}){
 const [expanded,setExpanded]=useState(false),[error,setError]=useState('');
 return <details className={css.item} onToggle={e=>setExpanded(e.currentTarget.open)}><summary><span><strong>{item.title}</strong><small>{item.due?'Due '+formatDay(item.due):item.actor==='office'?'Office responsibility':'Driver responsibility'}</small></span><span className={css.status} data-status={item.status}>{item.archive&&item.status==='verified'?'Coverage recorded':item.status==='verified'&&expirySeverity(item.due,chicagoDay())==='upcoming'?'Due within 60 days':labels[item.status]}</span></summary>
 {expanded&&<div className={css.detail}><p>{item.hint}</p><small>{item.cfr}</small>
 {item.archive&&<><h3>Quarterly archive</h3>{item.quarters.map(q=><div className={css.line} key={q.start}><span>{formatDay(q.start)} – {formatDay(q.end)}</span><small>{q.missing?q.missing+' dates to check':q.unknown?'Confirm service dates':'Coverage recorded'}{q.outside?' · '+q.outside+' outside service':''}</small></div>)}{item.quarters.some(q=>q.unknown>0)&&<p>Service dates have not been confirmed for every day. Unknown dates are not treated as exempt.</p>}{item.quarters.some(q=>q.missing_days.length>0)&&<details><summary>Dates without recorded coverage</summary>{item.quarters.filter(q=>q.missing_days.length).map(q=><p key={q.start}>{q.missing_days.join(', ')}</p>)}</details>}<p>Import the original exports once per closed quarter. Check the actual dates, daily logs, certifications, edit history and applicable unidentified driving records. Coverage metadata alone does not establish compliance. For an incomplete quarter or a driver who started later, review actual dates of employment. Keep the current records and separate backup available at all times.</p></>}
 {item.pending&&item.current&&<small>Renewal awaiting review; earlier verified record retained.</small>}
 {office?item.entries.map(e=><OfficeReview key={e.id} c={c} item={item} entry={e} wallet={data.wallet} refresh={refresh}/>):
 item.entries.filter(e=>e.file_name&&e.uploaded&&!e.wallet_document_id).map(e=><button key={e.id} type="button" onClick={async()=>{setError('');try{download(await original(c,e,data.wallet),e.file_name);}catch(e){setError(e.message);}}}>Open submitted original</button>)}
 {(office||item.actor==='driver')&&<Upload c={c} operator={operator} rule={item} entries={item.entries} wallet={data.wallet} office={office} refresh={refresh}/>}
 {!office&&item.actor==='office'&&<small>The office supplies and verifies this document.</small>}
 {error&&<p role="alert">{error}</p>}</div>}</details>;
}
function Sources({operator,sources}){
 const s=sources||{},log=s.owner_logbook,stale=log&&Date.now()-Date.parse(log.updated_at)>86400000;
 return <section className={css.section}><h3>Existing records</h3><p>Last six months · reference only. Counts do not certify completeness.</p>
 <div className={css.line}><span>MyLoad records</span><strong>{s.loads??'Unavailable'}</strong></div><div className={css.line}><span>Load originals</span><strong>{s.load_originals??'Unavailable'}</strong></div><div className={css.line}><span>Maintenance records</span><strong>{s.maintenance??'Unavailable'}</strong></div>
 {operator.workspace_kind==='carrier'?<><div className={css.line}><span>Owner logbook source</span><strong>{log?(stale?'Sync needs review':'Linked · read-only'):'Unavailable'}</strong></div>{log&&<p>Revision {log.revision} · {log.day_records} primary day records · Last sync {new Date(log.updated_at).toLocaleString('en-US',{timeZone:'America/Chicago'})}. Verify coverage, signatures and backup in the original logbook.</p>}<a href="/">Open existing logbook / backup</a></>:<p>External ELD: manual quarterly import by the office. No provider API or daily sync required. Retrieve records earlier if needed for audit or when a driver leaves or changes provider.</p>}
 </section>;
}

function OwnerSnapshotArchive({c,operator,data,refresh}){
 const q=closedQuarter(chicagoDay());
 const [open,setOpen]=useState(false),[start,setStart]=useState(q.start),[end,setEnd]=useState(q.end),[busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const rule=RULES.find(r=>r.key==='owner_snapshot');
 const entries=data.entries.filter(e=>e.requirement===rule.key);
 const allowed=validDay(start)&&validDay(end)&&start<=end&&end<chicagoDay()&&end<=dayShift(start,92);
 const lock=useRef(false);
 async function save(){
  if(lock.current||!allowed)return;lock.current=true;setBusy(true);setError('');setMessage('');
  try{
   const payload=await result(c.rpc('rr_compliance_owner_archive',{p_operator_id:operator.id,p_start:start,p_end:end}));
   if(!payload||payload.format!=='road_ready_owner_logbook_source_archive_v1'||!payload.stored_day_count)throw Error('No saved days found for this period.');
   const name='Owner-logbook-source-'+start+'-'+end+'-r'+payload.source_revision+'.json';
   const file=new File([JSON.stringify(payload,null,2)],name,{type:'application/json'});
   await submit(c,operator,rule,entries,file,null);
   refresh();
  }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
 }
 return <details className={css.section} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Optional manual source copies · {entries.filter(e=>e.uploaded).length}</summary>{open&&<>
 <p>Save a read-only copy of actual cloud day records. This may be stale or incomplete. It does not replace your independent device backup or official logs. No events or signatures are edited.</p>
 <label>From<input type="date" value={start} disabled={busy} onChange={e=>setStart(e.target.value)}/></label><label>Through<input type="date" value={end} disabled={busy} onChange={e=>setEnd(e.target.value)}/></label>
 <button type="button" disabled={busy||!allowed} onClick={save}>{busy?'Saving source backup…':'Save source backup'}</button>
 {entries.length>0&&entries.map(e=><div key={e.id} className={css.evidence}><span>{e.file_name} · {e.uploaded?'Saved':'Upload incomplete'}</span>{e.uploaded&&<button type="button" disabled={busy} onClick={async()=>{setError('');try{download(await original(c,e,data.wallet),e.file_name);}catch(e){setError(e.message);}}}>Download original JSON</button>}</div>)}
 {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}</>}</details>;
}


function DriverServiceHistory({c,operator,data,refresh}){
 const latest=data.service_history;
 const q=closedQuarter(chicagoDay()),prior=closedQuarter(q.start);
 const [opened,setOpened]=useState(false),[from,setFrom]=useState(latest?.reviewed_from||prior.start),[through,setThrough]=useState(latest?.reviewed_through||q.end),[periods,setPeriods]=useState(latest?.periods||[{start_on:'',end_on:''}]),[basis,setBasis]=useState(latest?.evidence_reference||''),[confirmed,setConfirmed]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const lock=useRef(false);
 function edit(i,key,value){setPeriods(prev=>prev.map((p,j)=>j===i?{...p,[key]:value}:p));setConfirmed(false);}
 async function save(){
  if(lock.current)return;
  const history={reviewed_from:from,reviewed_through:through,periods:[...periods].sort((a,b)=>a.start_on.localeCompare(b.start_on))};
  if(!validServiceHistory(history)||through>chicagoDay()||!basis.trim()||!confirmed){setError('Confirm the reviewed dates and actual service periods from existing evidence.');return;}
  lock.current=true;setBusy(true);setError('');
  try{await result(c.from('rr_compliance_service_history').insert({...history,operator_id:operator.id,evidence_reference:basis.trim()}));refresh();}catch(e){setError(e.message);}finally{setBusy(false);lock.current=false;}
 }
 return <details className={css.section} onToggle={e=>setOpened(e.currentTarget.open)}><summary>Driver service dates · {latest?'On file':'Confirm dates'}</summary>{opened&&<>
 <p>Office only. Use existing driver or lease records to confirm the periods with this carrier. Dates outside the reviewed range remain unknown. This is not a logbook edit.</p>
 <label>History reviewed from<input type="date" value={from} onChange={e=>{setFrom(e.target.value);setConfirmed(false);}}/></label>
 <label>Reviewed through<input type="date" value={through} max={chicagoDay()} onChange={e=>{setThrough(e.target.value);setConfirmed(false);}}/></label>
 {periods.map((p,i)=><div key={i} className={css.evidence}><label>Actual service start<input type="date" value={p.start_on} onChange={e=>edit(i,'start_on',e.target.value)}/></label><label>Actual service through<input type="date" value={p.end_on} onChange={e=>edit(i,'end_on',e.target.value)}/></label><button type="button" onClick={()=>{setPeriods(prev=>prev.filter((_,j)=>j!==i));setConfirmed(false);}}>Remove from this review</button></div>)}
 <button type="button" onClick={()=>{setPeriods(prev=>[...prev,{start_on:'',end_on:''}]);setConfirmed(false);}}>Add service period</button>
 <label>Existing evidence reference<input value={basis} maxLength={1000} onChange={e=>{setBasis(e.target.value);setConfirmed(false);}} placeholder="Signed lease / driver file / employment record"/></label>
 <label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/> I confirmed all actual service periods inside this reviewed window. {periods.length===0?'No service in this window.':''}</label>
 <button type="button" disabled={busy||!confirmed} onClick={save}>{busy?'Saving…':'Save service dates'}</button>
 {error&&<p role="alert">{error}</p>}</>}</details>;
}

function Conditional({c,operator,data,refresh}){
 const [key,setKey]=useState(''),[required,setRequired]=useState(true),[reason,setReason]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 return <details className={css.section}><summary>Conditional legal requirements</summary><p>Review applicability before use. Activate only when legally required.</p><select aria-label="Requirement" value={key} onChange={e=>setKey(e.target.value)}><option value="">Choose…</option>{RULES.filter(r=>r.conditional&&(!r.scope||operator.workspace_kind==='carrier')).map(r=><option key={r.key} value={r.key}>{r.title} {data.conditions.includes(r.key)?'(active)':''}</option>)}</select><label><input type="checkbox" checked={required} onChange={e=>setRequired(e.target.checked)}/> {RULES.find(r=>r.key===key)?.scope==='company'?'Applies to this carrier':'Applies to this driver'}</label><label>Reason<input value={reason} onChange={e=>setReason(e.target.value)} maxLength={1000}/></label><button type="button" disabled={!key||!reason.trim()||busy} onClick={async()=>{setBusy(true);setError('');try{await result(c.from('rr_compliance_applicability').insert({operator_id:operator.id,requirement:key,required,reason}));setReason('');refresh();}catch(e){setError(e.message);}finally{setBusy(false);}}}>Save applicability</button>{error&&<p role="alert">{error}</p>}</details>;
}
export default function MyCompliance({operator,office=false,refreshToken=0,drivers=[]}){
 const client=usePortalClient(),c=client.networkClient||client;const [data,setData]=useState(null),[error,setError]=useState(''),[revision,setRevision]=useState(0);const refresh=()=>setRevision(n=>n+1);
 useEffect(()=>{let active=true;setData(null);setError('');result(c.rpc('rr_compliance_summary',{p_operator_id:operator.id})).then(d=>{if(active)setData(d);}).catch(()=>{if(active)setError('Compliance records are unavailable. Check connection or ask the office.');});return()=>{active=false};},[c,operator.id,revision,refreshToken]);
 if(error)return <section className={css.screen}><h2>My Compliance</h2><p role="alert">{error}</p><button type="button" onClick={refresh}>Retry</button></section>;
 if(!data)return <section className={css.screen}><h2>My Compliance</h2><p role="status">Loading…</p></section>;
 const isOffice=office&&data.office;const items=checklist(operator,data.entries,chicagoDay(),data.conditions,data.service_history);
 const base=items.filter(r=>!r.operational),needs=r=>r.status!=='verified'||r.pending||r.incomplete||expirySeverity(r.due,chicagoDay())==='upcoming',attention=base.filter(needs),current=base.filter(r=>!needs(r));
 return <section className={css.screen}><header><h2>{isOffice?'Compliance Control':'My Compliance'}</h2><p>{operator.driver_name} · {attention.length} items need attention</p></header>
 {isOffice&&<SmartCompliance client={c} operator={operator} data={data}/>}<ComplianceDeadlineOverview client={c} operator={operator} refresh={revision}/><section className={css.section}><h3>Needs attention</h3>{attention.length?attention.map(item=><Item key={item.key} c={c} operator={operator} item={item} data={data} office={isOffice} refresh={refresh}/>):<p>No outstanding baseline document actions. This is not a legal clearance.</p>}</section>
 <details className={css.section}><summary>Verified documents · {current.length}</summary>{current.map(item=><Item key={item.key} c={c} operator={operator} item={item} data={data} office={isOffice} refresh={refresh}/>)}</details>
 {isOffice&&<><Conditional c={c} operator={operator} data={data} refresh={refresh}/><Sources operator={operator} sources={data.sources}/><DriverServiceHistory c={c} operator={operator} data={data} refresh={refresh}/>{operator.workspace_kind==='carrier'&&<ComplianceFleet client={c} operator={operator} data={data} drivers={drivers} renderItem={(item,scope)=><Item key={scope+':'+item.key} c={c} operator={operator} item={item} data={data} office refresh={refresh}/>} refresh={refresh}/>}<ComplianceInternal client={c} operator={operator}/>{operator.workspace_kind==='carrier'&&<><AutomaticQuarterBackups client={c} operator={operator}/><OwnerSnapshotArchive c={c} operator={operator} data={data} refresh={refresh}/></>}{items.filter(x=>x.operational&&x.key!=='owner_snapshot').map(item=><Item key={item.key} c={c} operator={operator} item={item.key==='hos_archive'?{...item,title:operator.workspace_kind==='carrier'?'Official log exports (when needed)':'Quarterly ELD Log Import'}:item} data={data} office refresh={refresh}/>)}<ComplianceAuditExport client={c} operator={operator} data={data}/></>}
 <small>Interstate CDL property-carrier baseline. Office must verify exceptions, official sources, company and equipment requirements.</small></section>;
}
export function DriverComplianceEntry(props){const [opened,setOpened]=useState(false);return <details className={css.section} onToggle={e=>setOpened(e.currentTarget.open)}><summary>My Compliance</summary>{opened&&<MyCompliance {...props}/>}</details>;}
export function ComplianceControl({operators,ownerId,viewerId,refresh}){
 const client=usePortalClient();const c=client.networkClient||client;const [id,setId]=useState(''),[opened,setOpened]=useState(false),[archive,setArchive]=useState([]),[archiveError,setArchiveError]=useState('');
 const authorized=!viewerId||viewerId===ownerId;
 useEffect(()=>{if(!opened||!authorized)return;let active=true;setArchiveError('');result(c.from('rr_lease_operators').select('id,driver_name,carrier_user_id,workspace_kind,company_archived_at').eq('carrier_user_id',ownerId).not('company_archived_at','is',null).order('driver_name')).then(rows=>{if(active)setArchive(rows||[]);}).catch(()=>{if(active)setArchiveError('Archived driver directory unavailable.');});return()=>{active=false};},[opened,authorized,c,ownerId,refresh]);
 if(!authorized)return null;
 const eligible=operators.filter(o=>o.carrier_user_id===ownerId&&!o.company_archived_at);
 const archived=[...new Map([...operators.filter(o=>o.carrier_user_id===ownerId&&o.company_archived_at),...archive.filter(o=>o.carrier_user_id===ownerId&&o.company_archived_at)].map(o=>[o.id,o])).values()];
 const directory=[...eligible,...archived],chosen=directory.find(o=>o.id===id)||eligible[0]||archived[0];
 return <section className={css.screen}><button type="button" onClick={()=>setOpened(v=>!v)} aria-expanded={opened}>{opened?'Close compliance':'DOT Compliance'}</button>{opened&&chosen&&<>{eligible.find(o=>o.workspace_kind==='carrier')&&<ComplianceDeadlineOverview client={c} operator={eligible.find(o=>o.workspace_kind==='carrier')} all refresh={refresh}/>}<label>Driver<select aria-label="Compliance driver" value={chosen.id} onChange={e=>setId(e.target.value)}>{directory.map(o=><option key={o.id} value={o.id}>{o.driver_name}{o.company_archived_at?' · Archived':''}</option>)}</select></label>{archiveError&&<small role="alert">{archiveError}</small>}<MyCompliance key={chosen.id} operator={chosen} office refreshToken={refresh} drivers={directory}/></>}</section>;
}
