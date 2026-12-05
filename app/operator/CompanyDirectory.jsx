'use client';
import React,{useEffect,useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {allRows,appointment,loadFields,loadOriginal,usd} from './portalData.js';
import {Action,ReadState,docFields,rpc,useRead} from './Step3Workspace.jsx';
import {PdfDialog} from './PilotRateconReview.jsx';
import {readPod} from './PodInvoiceDrafts.jsx';
import {FiledOriginalPreview} from './PickupBol.jsx';
import {stopStillOpen} from './stopGuide.js';
import {sourceKind} from './stopPresentation.js';
import {companyLoadDraft,dispatchChanges,loadFieldsEdit,ruleFields,stopFields} from './companyLoadEdit.js';
import css from './companyDirectory.module.css';

const stopName=s=>(s.kind==='pickup'?'Pickup ':'Delivery ')+s.number;
const stateName=s=>String(s||'').replaceAll('_',' ');
const detailFields=loadFields+',updated_at,broker_rules,billing_channel,load_type';
function EditLoad({load,route,onSaved,onCancel}) {
  const client=usePortalClient(),lock=useRef(false);
  const [draft,change]=useState(()=>companyLoadDraft(load,route));
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const field=(label,value,set,options={})=><label key={label}>{label}
    {options.long?<textarea rows={3} value={value} onChange={e=>set(e.target.value)}/>:
      <input value={value} type={options.type||'text'} required={options.required} onChange={e=>set(e.target.value)}/>}</label>;
  async function save(e){
    e.preventDefault();if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const changes=dispatchChanges(load,route,draft);
      if(Object.keys(changes).length)await rpc(client,'rr_company_edit_load',{p_operator_id:load.operator_id,p_load_id:load.id,p_version:load.updated_at,p_changes:changes});
      onSaved();
    }catch(e){setError(e.message||'Could not save this load.');}
    finally{lock.current=false;setBusy(false);}
  }
  return <form className={css.editor} data-operator-update-pending="true" onSubmit={save}><h3>Edit load #{load.load_number}</h3>
    <fieldset disabled={busy}>
      {Object.entries(loadFieldsEdit).map(([k,label])=>field(label,draft[k],v=>change({...draft,[k]:v}),{required:k!=='reefer_instructions',long:k==='reefer_instructions'}))}
      <details><summary>Trip mileage</summary>
        {['loaded','empty'].map(k=><label key={k}>{k==='loaded'?'Loaded miles through all stops':'Empty miles to pickup'}
          <input type="number" inputMode="numeric" min={k==='loaded'?1:0} max="99999" step="1"
            value={draft.mileage[k]} placeholder="Auto estimate" onChange={e=>change({...draft,mileage:{...draft.mileage,[k]:e.target.value}})}/></label>)}
      </details>
      <details><summary>Broker contact and requirements</summary>
        {Object.entries(ruleFields).map(([k,label])=>field(label,draft.rules[k],v=>change({...draft,rules:{...draft.rules,[k]:v}}),{type:k==='brokerEmail'?'email':'text',long:!k.startsWith('broker')}))}
      </details>
      {route.map((stop,i)=><details key={stop.key}><summary>{stopName(stop)} · {stop.place||stop.address||'Address pending'}</summary>
        {Object.entries(stopFields).map(([k,label])=>field(label,draft.stops[i][k],v=>change({...draft,stops:draft.stops.map((row,j)=>j===i?{...row,[k]:v}:row)}),{long:k==='note'}))}
      </details>)}
      <details><summary>Driver instructions</summary>
        {load.steps.map((s,i)=>!sourceKind(s) && s?.title && !/^broker contact$/i.test(s.title) && field(s.title,draft.notes[i],v=>change({...draft,notes:draft.notes.map((old,j)=>j===i?v:old)}),{long:true}))}
        {field('Additional instructions',draft.extra,v=>change({...draft,extra:v}),{long:true})}
      </details>
      {error&&<p role="alert">{error}</p>}
      <div className={css.actions}><button type="submit" className={css.save}>{busy?'Saving…':'Save changes'}</button><button type="button" onClick={onCancel}>Cancel</button></div>
    </fieldset></form>;
}
function DocumentButton({doc,caption,officePod=false}){
  const c=usePortalClient(),[file,setFile]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const lock=useRef(false);
  async function open(){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{const original=officePod?await readPod(c,doc.id):await loadOriginal(c,doc);setFile(original);}
    catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  const close=()=>setFile(null);
  return <div><button className={css.file} disabled={busy||!doc.is_ready} onClick={open}>{busy?'Opening…':caption||doc.file_name}</button>
    {error&&<p role="alert">{error}</p>}
    {file&&(file.type==='application/pdf'?<PdfDialog keepPinchZoom heading={doc.file_name} cachedBlob={file} onClose={close}/>:
      file.type.startsWith('image/')?<FiledOriginalPreview blob={file} name={doc.file_name} close={close}/>:<FileDownload file={file} name={doc.file_name} close={close}/>)}</div>;
}
function FileDownload({file,name,close}){
  const [url,setUrl]=useState('');
  useEffect(()=>{const href=URL.createObjectURL(file);setUrl(href);return ()=>URL.revokeObjectURL(href);},[file]);
  return <div>{url&&<a href={url} download={name}>Save {name}</a>} <button onClick={close}>Close</button></div>;
}
function MovePod({pod,stop,route,load,onSaved}){
  const c=usePortalClient(),[to,setTo]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false),lock=useRef(false);
  const targets=route.filter(s=>s.kind==='delivery'&&s.key!==stop.key);
  if(!targets.length)return null;
  return <details><summary>Move POD to another delivery</summary><label>Correct delivery<select value={to} onChange={e=>setTo(e.target.value)} disabled={busy}>
    <option value="">Choose delivery</option>{targets.map(s=><option key={s.key} value={s.key}>{stopName(s)} · {s.place||s.address}</option>)}</select></label>
    <button disabled={!to||busy} onClick={async()=>{
      if(lock.current)return;lock.current=true;setBusy(true);setError('');
      try{await rpc(c,'rr_company_move_stop_pod',{p_operator_id:load.operator_id,p_load_id:load.id,p_document_id:pod.id,p_from:stop.key,p_to:to});onSaved();}
      catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
    }}>{busy?'Moving…':'Move this POD'}</button>{error&&<p role="alert">{error}</p>}</details>;
}
function LoadDetail({operator,id,refresh}){
  const c=usePortalClient(),[editing,setEditing]=useState(false),[version,setVersion]=useState(0),[notice,setNotice]=useState('');
  const state=useRead(async()=>{
    const {data:load,error}=await c.from('rr_lease_loads').select(detailFields).eq('operator_id',operator.id).eq('id',id).single();
    if(error)throw error;
    const [route,docs]=await Promise.all([rpc(c,'rr_lease_driver_route',{p_load_id:id}),
      allRows(()=>c.from('rr_lease_documents').select(docFields).eq('load_id',id).order('created_at',{ascending:false}).order('id'))]);
    return {load,route,docs};
  },[c,operator.id,id,refresh,version]);
  function saved(message){setEditing(false);setNotice(message);setVersion(v=>v+1);}
  return <ReadState state={state}>{({load,route,docs})=>editing?<EditLoad load={load} route={route} onSaved={()=>saved('Load details saved.')} onCancel={()=>setEditing(false)}/>:
    <div className={css.stack}><div className={css.title}><div><small>{operator.driver_name} · {stateName(load.status)}</small><h3>Load #{load.load_number}</h3><b>{load.broker_name}</b></div>
      <button onClick={()=>{setNotice('');setEditing(true);}}>Edit load</button></div>
      {notice&&<p role="status">{notice}</p>}
      <p>{load.gross_cents!=null&&'Gross '+usd(load.gross_cents)+' · '}{stateName(load.billing_channel)}</p>
      {Object.entries(companyLoadDraft(load,route).rules).filter(([,v])=>v).map(([k,v])=><p key={k}><b>{ruleFields[k]}</b> · {v}</p>)}
      {load.reefer_instructions&&<p><b>Temperature</b> · {load.reefer_instructions}</p>}
      <h4>Stops</h4>{route.map(stop=><article key={stop.key} className={css.card}>
        <small>{stopName(stop)} · {!stopStillOpen(stop,route,load.status)?'Complete':stop.arrivedAt?'Arrived':'Upcoming'}</small>
        <strong>{stop.place||stop.address||'Address pending'}</strong>
        {stop.place&&stop.address&&<p>{stop.address}</p>}
        {(stop.schedule||stop.at)&&<p>{stop.schedule||appointment(stop.at,stop.zone)}</p>}
        {stop.reference&&<p>Reference <b>{stop.reference}</b></p>}{stop.note&&<p>{stop.note}</p>}
        {load.load_type==='FREIGHT' && ['assigned','picked_up','delivered'].includes(load.status) && stopStillOpen(stop,route,load.status) &&
          <details><summary>Update stop status</summary><Action run={async()=>{
            const result=await rpc(c,'rr_lease_driver_stop_done',{p_load_id:load.id,p_stop_key:stop.key});
            if(result!==true)throw Error('Completion was not confirmed.');
          }} done={()=>saved('Stop marked complete.')}>Mark {stopName(stop).toLowerCase()} complete</Action></details>}
        {stop.pods?.map(p=>{const doc=docs.find(d=>d.id===p.id);return <div key={p.id}>{doc?<DocumentButton doc={doc} caption={'Open POD · '+doc.file_name}/>:<DocumentButton officePod doc={{id:p.id,file_name:p.name||'Signed POD',is_ready:true}}/>}
          <MovePod pod={p} stop={stop} route={route} load={load} onSaved={()=>saved('POD filed at the selected delivery.')}/></div>;})}
      </article>)}
      {load.steps.some(s=>s?.detail&&!sourceKind(s))&&<details><summary>Dispatch instructions</summary>{load.steps.map((s,i)=>s?.detail&&!sourceKind(s)&&<p key={i}><b>{s.title}</b> · {s.detail}</p>)}</details>}
      <h4>Load documents</h4>{docs.length?docs.map(d=><div className={css.card} key={d.id}><small>{d.kind.toUpperCase()}{d.is_current===false?' · Prior version':''}{!d.is_ready?' · Pending':''}</small><DocumentButton doc={d}/></div>):<p>No documents filed.</p>}
    </div>}</ReadState>;
}
function DriverLoads({operator,refresh,onOpen}){
  const c=usePortalClient(),[page,setPage]=useState(0);
  const size=25;
  const state=useRead(async()=>{
    const {data,error,count}=await c.from('rr_lease_loads').select('id,broker_name,load_number,status,pickup_address,delivery_address,pickup_at',{count:'exact'})
      .eq('operator_id',operator.id).order('pickup_at',{ascending:false,nullsFirst:false}).order('id').range(page*size,(page+1)*size-1);
    if(error)throw error;return {data,count};
  },[c,operator.id,refresh,page]);
  return <><h3>{operator.driver_name||operator.company_name}</h3><ReadState state={state}>{({data,count})=><>
    <small>{count} loads</small>{data.map(l=><button key={l.id} className={css.row} onClick={()=>onOpen(l.id)}><strong>#{l.load_number} · {l.broker_name}</strong>
      <span>{l.pickup_address||'Pickup pending'} → {l.delivery_address||'Delivery pending'}</span><small>{stateName(l.status)}</small></button>)}
    {!count&&<p>No loads assigned.</p>}{count>size&&<div className={css.actions}><button disabled={!page} onClick={()=>setPage(p=>p-1)}>Previous</button><button disabled={(page+1)*size>=count} onClick={()=>setPage(p=>p+1)}>Next</button></div>}
  </>}</ReadState></>;
}
export default function CompanyDirectory({operators,refresh}){
  const [driver,setDriver]=useState(null),[load,setLoad]=useState(null);
  const operator=operators.find(o=>o.id===driver);
  return <section className={css.directory} aria-label="Company driver directory">
    {operator?<><button className={css.back} onClick={()=>load?setLoad(null):setDriver(null)}>‹ {load?'Loads · '+operator.driver_name:'All drivers'}</button>
      {load?<LoadDetail key={load} operator={operator} id={load} refresh={refresh}/>:<DriverLoads key={driver} operator={operator} refresh={refresh} onOpen={setLoad}/>}</>:
      <><h3>Drivers</h3>{[...operators].sort((a,b)=>(a.driver_name||'').localeCompare(b.driver_name||'')).map(o=>
        <button className={css.row} key={o.id} onClick={()=>{setLoad(null);setDriver(o.id);}}><strong>{o.driver_name||o.company_name}</strong><small>{o.company_name}</small></button>)}</>}
  </section>;
}
