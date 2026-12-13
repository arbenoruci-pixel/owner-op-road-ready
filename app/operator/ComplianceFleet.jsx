'use client';
import {useEffect,useRef,useState} from 'react';
import {allRows} from './portalData.js';
import {chicagoDay,formatDay} from './financials.js';
import {fleetItems,eventItems,eventAttention,activeAssets,serviceAttention,expirySeverity,currentVehicleLinks} from './complianceFleetCore.js';
import css from './compliance.module.css';
import {existingUcrReceipts} from './complianceCore.js';

async function write(q){const {data,error}=await q;if(error)throw Error(error.message||'Save failed.');return data;}
const title=a=>[a.kind==='truck'?'Truck':'Trailer',a.unit_number||a.serial_number,a.make].filter(Boolean).join(' · ');
const field=(f,k)=>String(f.get(k)||'').trim();
const int=(f,k)=>{const s=field(f,k);return /^\d+$/.test(s)?Number(s):null;};
const yes=(f,k)=>f.get(k)==='yes'?true:f.get(k)==='no'?false:null;
function FormSave({children,label,onSave,onDone}){
 const lock=useRef(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 return <form className={css.detail} onSubmit={async e=>{e.preventDefault();if(lock.current)return;const form=e.currentTarget,f=new FormData(form);lock.current=true;setBusy(true);setError('');try{await onSave(f);form.reset();onDone();}catch(err){setError(err.message);}finally{lock.current=false;setBusy(false);}}}>
 <fieldset disabled={busy} className={css.fleetFields}>{children}<button type="submit">{busy?'Saving…':label}</button></fieldset>{error&&<p role="alert">{error}</p>}</form>;
}
function AddAsset({client,operator,refresh}){
 const [owned,setOwned]=useState(''),[opened,setOpened]=useState(false);
 return <details className={css.evidence} onToggle={e=>setOpened(e.currentTarget.open)}><summary>Add truck or trailer</summary>{opened&&<FormSave label="Save equipment" onDone={()=>{setOwned('');refresh();}} onSave={f=>write(client.from('rr_compliance_assets').insert({operator_id:operator.id,kind:field(f,'kind'),serial_number:field(f,'serial').toUpperCase(),unit_number:field(f,'unit'),make:field(f,'make'),model_year:int(f,'year'),owned:yes(f,'owned'),furnished_by:owned==='no'?field(f,'furnished'):'',control_start:field(f,'start')}))}>
 <label>Type<select name="kind" required defaultValue=""><option value="" disabled>Choose</option><option value="truck">Truck</option><option value="trailer">Trailer</option></select></label>
 <label>VIN / serial number<input name="serial" required maxLength={50}/></label><label>Unit number, if marked<input name="unit" maxLength={80}/></label><label>Make<input name="make" maxLength={100} required/></label><label>Model year<input name="year" type="number" min={1900} max={2100} required/></label>
 <label>Owned by carrier?<select name="owned" value={owned} onChange={e=>setOwned(e.target.value)} required><option value="" disabled>Choose</option><option value="yes">Yes</option><option value="no">No</option></select></label>
 {owned==='no'&&<label>Person/company furnishing equipment<input name="furnished" maxLength={200} required/></label>}
 <label>Actual date carrier took control<input name="start" type="date" max={chicagoDay()} required/></label>
 <small>Use the actual registration/lease information. Do not estimate a control date.</small>
 </FormSave>}</details>;
}
function AssetServices({client,operator,asset,records,refresh}){
 const [open,setOpen]=useState(false),[mode,setMode]=useState('performed'),[sources,setSources]=useState(null),[sourceError,setSourceError]=useState(''),[selected,setSelected]=useState('');
 const today=chicagoDay(),pending=serviceAttention(records,today),chosen=sources?.find(s=>s.id===selected);
 async function readSources(){
  setSourceError('');
  try{
   const {data:ops,error}=await client.from('rr_lease_operators').select('id,driver_name').eq('carrier_user_id',operator.carrier_user_id);
   if(error)throw Error(error.message);
   if(!ops?.length){setSources([]);return;}
   const ids=ops.map(o=>o.id);
   const rows=await allRows(()=>client.from('rr_driver_tool_records').select('id,operator_id,record_date,unit,description,kind').in('operator_id',ids).eq('kind','maintenance').order('record_date',{ascending:false}).order('id'));
   setSources(rows.map(r=>({...r,driver_name:ops.find(o=>o.id===r.operator_id)?.driver_name||''})));
  }catch(e){setSourceError(e.message);}
 }
 return <details className={css.evidence} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Maintenance · {pending.length} scheduled</summary>{open&&<>
 <p>Keep the nature, dates, due dates and completed maintenance. Link an existing MyTruck record rather than uploading another receipt.</p>
 {pending.map(r=><div className={css.line} key={r.id}><span>{r.nature}</span><small data-status={['expired','today','urgent'].includes(r.status)?'expired':'expiring'}>{formatDay(r.due_on)} · {r.status}</small></div>)}
 {!pending.length&&<p>No pending schedules recorded. Confirm the required maintenance program.</p>}
 <details><summary>Recorded service history ({records.filter(r=>r.record_kind==='performed').length})</summary>{records.filter(r=>r.record_kind==='performed').map(r=><p key={r.id}>{formatDay(r.record_date)} · {r.nature}{r.source_record_id?' · Linked MyTruck original':''}</p>)}</details>
 <label>Record type<select value={mode} onChange={e=>{setMode(e.target.value);setSelected('');}}><option value="performed">Maintenance performed</option><option value="schedule">Maintenance due</option></select></label>
 {mode==='performed'&&<><button type="button" onClick={readSources}>Find existing MyTruck record</button>{sources&&<label>Existing source<select value={selected} onChange={e=>setSelected(e.target.value)}><option value="">Enter a service record</option>{sources.filter(s=>!records.some(r=>r.source_record_id===s.id)).map(s=><option key={s.id} value={s.id}>{s.record_date} · {s.unit||'Unit unconfirmed'} · {s.description} · {s.driver_name}</option>)}</select></label>}{sourceError&&<p role="alert">{sourceError}</p>}</>}
 <FormSave key={mode+':'+selected} label="Save maintenance record" onDone={()=>{setSelected('');refresh();}} onSave={f=>{
   if(chosen&&f.get('confirmed')!=='on')throw Error('Confirm this original applies to the selected vehicle.');
   const rec={operator_id:operator.id,asset_id:asset.id,record_kind:mode,record_date:chosen?.record_date||field(f,'date'),nature:chosen?.description||field(f,'nature'),due_on:mode==='schedule'?field(f,'due'):null,completes_schedule_id:mode==='performed'?field(f,'completes')||null:null,source_record_id:mode==='performed'?chosen?.id||null:null};
   return write(client.from('rr_compliance_asset_services').insert(rec));
 }}>
 {chosen?<><p>{chosen.record_date} · {chosen.description} · Unit: {chosen.unit||'Unconfirmed'}</p><label><input type="checkbox" name="confirmed" required/> I verified this maintenance applies to {title(asset)}.</label></>:<><label>Record date<input type="date" name="date" max={today} required defaultValue={mode==='schedule'?today:''}/></label><label>Nature of inspection, repair or maintenance<input name="nature" maxLength={1000} required/></label></>}
 {mode==='schedule'?<label>Due date<input type="date" name="due" required/></label>:<label>Completes scheduled service, if applicable<select name="completes" defaultValue=""><option value="">None</option>{pending.map(r=><option key={r.id} value={r.id}>{r.nature} · {r.due_on}</option>)}</select></label>}
 </FormSave></>}</details>;
}
function AssetCard({client,operator,asset,release,records,data,renderItem,refresh}){
 const [open,setOpen]=useState(false),items=fleetItems('asset',data.entries,chicagoDay(),[],asset.id);
 const due=serviceAttention(records,chicagoDay()).filter(x=>['expired','today','urgent','soon','upcoming'].includes(x.status));
 const attention=items.filter(r=>r.status!=='verified'||r.pending||r.incomplete||['today','urgent','soon','upcoming','expired'].includes(expirySeverity(r.due,chicagoDay()))).length;
 return <details className={css.item} onToggle={e=>setOpen(e.currentTarget.open)}><summary><span><strong>{title(asset)}</strong><small>{asset.model_year} · {release?'Released '+formatDay(release.control_end):attention+' document actions · '+due.length+' maintenance reminders'}</small></span><span className={css.status} data-status={release?'verified':attention||due.length?'review':'verified'}>{release?'Archived':attention||due.length?'Review':'On file'}</span></summary>
 {open&&<div className={css.detail}><p>VIN / serial: {asset.serial_number} · Control from {formatDay(asset.control_start)}{asset.owned?'':' · Furnished by '+asset.furnished_by}</p>
 {items.map(item=>renderItem(item,asset.id))}
 <AssetServices client={client} operator={operator} asset={asset} records={records} refresh={refresh}/>
 {!release&&<details><summary>Equipment left carrier control</summary><FormSave label="Archive equipment" onDone={refresh} onSave={f=>write(client.from('rr_compliance_asset_releases').insert({operator_id:operator.id,asset_id:asset.id,control_end:field(f,'end')}))}><label>Actual last control date<input type="date" name="end" min={asset.control_start} max={chicagoDay()} required/></label><small>History and originals remain available. This does not delete any record.</small></FormSave></details>}
 </div>}</details>;
}
function AddEvent({client,operator,assets,drivers,refresh}){
 const [open,setOpen]=useState(false),[kind,setKind]=useState(''),[asset,setAsset]=useState('');
 return <details className={css.evidence} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Record actual inspection, defect or accident</summary>{open&&<FormSave key={kind} label="Save event" onDone={()=>{setKind('');setAsset('');refresh();}} onSave={f=>{
  const k=field(f,'kind');
  return write(client.from('rr_compliance_fleet_events').insert({operator_id:operator.id,kind:k,event_date:field(f,'date'),asset_id:field(f,'asset')||null,second_asset_id:field(f,'asset2')||null,driver_name:field(f,'driver'),reference:field(f,'reference'),city:field(f,'city'),state:field(f,'state'),injuries:k==='accident'?int(f,'injuries'):null,fatalities:k==='accident'?int(f,'fatalities'):null,hazmat_released:k==='accident'?yes(f,'hazmat'):null,reports_required:k==='accident'?yes(f,'reports'):null,return_requested:k==='roadside'?yes(f,'return'):null,safety_defect:k!=='accident'&&yes(f,'safety')===true,description:field(f,'description')}));
 }}>
 <label>Event type<select name="kind" required value={kind} onChange={e=>{setKind(e.target.value);setAsset('');}}><option value="" disabled>Choose</option><option value="roadside">DOT roadside inspection</option><option value="dvir">Defect DVIR (when required)</option><option value="accident">DOT-recordable accident</option></select></label>
 {kind&&<><label>Actual event date<input name="date" type="date" required max={chicagoDay()}/></label>
 <label>Driver name<input name="driver" list="rr-compliance-driver-names" maxLength={200} required/></label><datalist id="rr-compliance-driver-names">{drivers.map(d=><option key={d.id} value={d.driver_name}/>)}</datalist>
 <label>Vehicle<select name="asset" value={asset} required={kind==='dvir'} onChange={e=>setAsset(e.target.value)}><option value="">Not yet linked</option>{assets.map(a=><option key={a.id} value={a.id}>{title(a)}</option>)}</select></label>
 {asset&&<label>Second vehicle, if applicable<select name="asset2"><option value="">None</option>{assets.filter(a=>a.id!==asset).map(a=><option key={a.id} value={a.id}>{title(a)}</option>)}</select></label>}
 {kind==='accident'?<><label>City / nearest town<input name="city" required maxLength={150}/></label><label>State<input name="state" required maxLength={30}/></label><label>Injuries<input name="injuries" required type="number" min={0} step={1}/></label><label>Fatalities<input name="fatalities" required type="number" min={0} step={1}/></label><label>Hazmat released (other than fuel from vehicle tanks)?<select name="hazmat" required defaultValue=""><option value="" disabled>Choose</option><option value="yes">Yes</option><option value="no">No</option></select></label><label>Government or insurer accident reports required?<select name="reports" required defaultValue=""><option value="" disabled>Choose after checking</option><option value="yes">Yes</option><option value="no">No</option></select></label></>:<>
 {kind==='roadside'&&<><label>Inspection report number<input name="reference" maxLength={200} required/></label><label>Issuing state requests returned form?<select name="return" required defaultValue=""><option value="" disabled>Choose from report</option><option value="yes">Yes</option><option value="no">No</option></select></label></>}
 <label>Safety-affecting defect or OOS?<select name="safety" required defaultValue=""><option value="" disabled>Choose</option><option value="yes">Yes</option><option value="no">No</option></select></label>
 <label>{kind==='dvir'?'Reported defect':'Report details, if needed'}<textarea name="description" maxLength={2000} required={kind==='dvir'} rows={3}/></label></>}
 <small>Record facts from the original report. Reportable accidents use the applicable §390.5 definition. Required repairs must be handled before operation.</small></>}
 </FormSave>}</details>;
}
function EventCard({event,entries,assets,renderItem}){
 const items=eventItems(event,entries,chicagoDay()),a=eventAttention(event,items,chicagoDay());
 const label={roadside:'Roadside inspection',dvir:'Defect DVIR',accident:'Accident register'}[event.kind];
 return <details className={css.item}><summary><span><strong>{label} · {formatDay(event.event_date)}</strong><small>{event.driver_name}{event.reference?' · '+event.reference:''}</small></span><span className={css.status} data-status={a.safetyReview||a.overdue?'expired':a.outstanding?'review':'verified'}>{a.safetyReview?'Safety review':a.overdue?'Overdue':a.outstanding?'Needs review':'Recorded'}</span></summary>
 <div className={css.detail}>{a.deadline&&<p>Certification due {formatDay(a.deadline)}. {event.return_requested?'Return required by issuing state.':'Return not indicated by recorded request status.'}{a.late?' Historical late certification remains on record.':''}</p>}
 {a.safetyReview&&<p role="alert">Do not operate affected equipment until the legally required corrective action is completed and verified.</p>}
 {event.kind==='accident'&&<p>{event.city}, {event.state} · Injuries {event.injuries} · Fatalities {event.fatalities} · Hazmat release: {event.hazmat_released?'Yes':'No'}</p>}
 {[event.asset_id,event.second_asset_id].filter(Boolean).map(id=><p key={id}>{assets.find(a=>a.id===id)?title(assets.find(a=>a.id===id)):'Vehicle reference '+id}</p>)}{event.description&&<p>{event.description}</p>}
 {items.map(item=>renderItem(item,event.id))}<small>Keep original reports and required certifications. The recorded status is not an authorization to drive.</small></div></details>;
}

function VehicleHistory({client,operator,assets,drivers}){
 const [open,setOpen]=useState(false),[rows,setRows]=useState(null),[error,setError]=useState(''),[rev,setRev]=useState(0),[correction,setCorrection]=useState('');
 const current=currentVehicleLinks(rows||[]);
 const previous=rows?.find(r=>r.id===correction);
 const label=r=>[drivers.find(d=>d.id===r.driver_operator_id)?.driver_name||'Driver reference '+r.driver_operator_id,assets.find(a=>a.id===r.asset_id)?title(assets.find(a=>a.id===r.asset_id)):'Unit reference '+r.asset_id,r.start_on+' – '+r.end_on].join(' · ');
 useEffect(()=>{if(!open)return;let active=true;setRows(null);setError('');allRows(()=>client.from('rr_compliance_vehicle_links').select('id,driver_operator_id,asset_id,start_on,end_on,evidence_reference,supersedes_id,created_at').eq('operator_id',operator.id).order('start_on',{ascending:false}).order('id')).then(v=>{if(active)setRows(v||[]);}).catch(e=>{if(active)setError(e.message||'Vehicle history unavailable.');});return()=>{active=false;};},[open,client,operator.id,rev]);
 return <details className={css.evidence} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Driver &amp; vehicle history</summary>{open&&<>
  <p>Optional office links to existing log, BOL, dispatch or lease records. Use confirmed dates and units only. Shared or overlapping assignments are possible. No driver task is created.</p>
  {error?<p role="alert">{error} <button type="button" onClick={()=>setRev(v=>v+1)}>Retry</button></p>:rows===null?<small role="status">Loading…</small>:<>
  {current.length?current.map(r=><div className={css.evidence} key={r.id}><strong>{label(r)}</strong><small>Source: {r.evidence_reference}</small><button type="button" onClick={()=>setCorrection(r.id)}>Record correction</button></div>):<p>No confirmed vehicle links recorded.</p>}
  {rows.length>current.length&&<details><summary>Previous preserved versions ({rows.length-current.length})</summary>{rows.filter(r=>!current.some(x=>x.id===r.id)).map(r=><p key={r.id}>{label(r)} · {r.evidence_reference}</p>)}</details>}
  {assets.length&&drivers.length?<><h3>{previous?'Correct existing link':'Link existing records'}</h3>{previous&&<><small>{label(previous)}</small><button type="button" onClick={()=>setCorrection('')}>Cancel correction</button></>}
  <FormSave key={correction||'new'} label={previous?'Save corrected version':'Save link'} onDone={()=>{setCorrection('');setRev(v=>v+1);}} onSave={f=>write(client.from('rr_compliance_vehicle_links').insert({operator_id:operator.id,driver_operator_id:field(f,'driver'),asset_id:field(f,'asset'),start_on:field(f,'start'),end_on:field(f,'end'),evidence_reference:field(f,'reference'),supersedes_id:correction||null}))}>
   <label>Driver<select name="driver" required defaultValue={previous?.driver_operator_id||''}><option value="" disabled>Choose driver</option>{drivers.map(d=><option key={d.id} value={d.id}>{d.driver_name}{d.company_archived_at?' · Archived':''}</option>)}</select></label>
   <label>Truck or trailer<select name="asset" required defaultValue={previous?.asset_id||''}><option value="" disabled>Choose vehicle</option>{assets.map(a=><option key={a.id} value={a.id}>{title(a)}</option>)}</select></label>
   <label>Confirmed from<input type="date" name="start" required max={chicagoDay()} defaultValue={previous?.start_on||''}/></label>
   <label>Confirmed through<input type="date" name="end" required max={chicagoDay()} defaultValue={previous?.end_on||''}/></label>
   <label>Existing source reference<input name="reference" required maxLength={1000} defaultValue={previous?.evidence_reference||''} placeholder="Load number, BOL or log date"/></label>
   <label><input name="confirmed" type="checkbox" required/> I checked the original source for this vehicle and date range.</label>
  </FormSave></>:<small>Register the actual equipment before linking it.</small>}
  </>}
 </>}</details>;
}

export default function ComplianceFleet({client,operator,data,drivers=[],renderItem,refresh:reloadParent}){
 const [open,setOpen]=useState(false),[dataFleet,setDataFleet]=useState(null),[rev,setRev]=useState(0),[error,setError]=useState('');
 const refresh=()=>setRev(n=>n+1);
 useEffect(()=>{if(!open)return;let active=true;setError('');
 const read=(table,order)=>allRows(()=>client.from(table).select('*').eq('operator_id',operator.id).order(order,{ascending:false}).order('id'));
 Promise.all([read('rr_compliance_assets','control_start'),read('rr_compliance_asset_releases','control_end'),read('rr_compliance_asset_services','record_date'),read('rr_compliance_fleet_events','event_date')]).then(([assets,releases,services,events])=>{if(active)setDataFleet({assets,releases,services,events});}).catch(e=>{if(active){setDataFleet(null);setError(e.message||'Fleet records unavailable');}});return()=>{active=false;};},[open,client,operator.id,rev]);
 const company=fleetItems('company',data.entries,chicagoDay(),data.conditions);
 return <details className={css.section} onToggle={e=>setOpen(e.currentTarget.open)}><summary>Company, trucks &amp; trailers</summary>{open&&<>
 <h3>Company documents</h3>{company.map(item=>renderItem(item,'company'))}
 <small>One copy for the carrier. Activate UCR/IFTA only where applicable in Conditional legal requirements.</small>
 {!data.conditions.includes('company_ucr')&&existingUcrReceipts(data.wallet,operator.id).length>0&&<p>Existing UCR receipt found. Confirm applicability above and link this original in Company documents. No repeat upload or payment is required for the same receipt.</p>}
 {error?<p role="alert">{error} <button onClick={refresh}>Retry</button></p>:!dataFleet?<p role="status">Loading fleet records…</p>:<>
 <h3>Equipment</h3><AddAsset client={client} operator={operator} refresh={refresh}/>
 {dataFleet.assets.length===0&&<p>Equipment inventory has not been registered. Confirm all trucks and trailers under carrier control.</p>}
 {activeAssets(dataFleet.assets,dataFleet.releases,chicagoDay()).map(a=><AssetCard key={a.id} client={client} operator={operator} asset={a} records={dataFleet.services.filter(r=>r.asset_id===a.id)} data={data} renderItem={renderItem} refresh={refresh}/>)}
 {dataFleet.releases.length>0&&<details><summary>Released equipment ({dataFleet.releases.length})</summary>{dataFleet.assets.filter(a=>dataFleet.releases.some(r=>r.asset_id===a.id)).map(a=><AssetCard key={a.id} client={client} operator={operator} asset={a} release={dataFleet.releases.find(r=>r.asset_id===a.id)} records={dataFleet.services.filter(r=>r.asset_id===a.id)} data={data} renderItem={renderItem} refresh={refresh}/>)}</details>}
 <VehicleHistory client={client} operator={operator} assets={dataFleet.assets} drivers={drivers}/>
 <h3>Accidents &amp; inspection reports</h3><AddEvent client={client} operator={operator} assets={dataFleet.assets} drivers={drivers} refresh={refresh}/>
 {dataFleet.events.length?dataFleet.events.map(e=><EventCard key={e.id} event={e} entries={data.entries} assets={dataFleet.assets} renderItem={renderItem}/>):<p>No events recorded here. Confirm historical reports before audit.</p>}
 </>}</>}</details>;
}
