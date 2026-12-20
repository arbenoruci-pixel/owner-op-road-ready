'use client';
import {isRetiredTestLoad} from './loadIdentity.js';
import LoadSupplements from './LoadSupplements.jsx';
import ProductReturn from './ProductReturn.jsx';
import CompanyIssueHelp from './CompanyIssueHelp.jsx';
import React,{useEffect,useMemo,useRef,useState} from 'react';
import {ArrivalContactGroup} from './ArrivalContactField.jsx';
import {usePortalClient} from './PortalSession.jsx';
import {allRows,appointment,loadFields,loadOriginal,usd} from './portalData.js';
import {Action,ReadState,docFields,rpc,useRead} from './Step3Workspace.jsx';
import CompanyDocumentViewer,{DownloadIcon,companyDocument,downloadOriginal,namedOriginal} from './CompanyDocumentViewer.jsx';
import CompanyDeliveryDateReview from './CompanyDeliveryDateReview.jsx';
import {readPod} from './PodInvoiceDrafts.jsx';
import {stopStillOpen} from './stopGuide.js';
import {sourceKind} from './stopPresentation.js';
import {companyLoadDraft,dispatchChanges,loadFieldsEdit,ruleFields,stopFields} from './companyLoadEdit.js';
import CompanyTripProgress,{InvoiceButtonLabel} from './CompanyTripProgress.jsx';
import CompanyBilling from './CompanyBilling.jsx';
import BrokerRequirementsReview from './BrokerRequirementsReview.jsx';
import BrokerMailRouting from './BrokerMailRouting.jsx';
import DocumentStatus from './DocumentStatus.jsx';
import {mergeRequirementSteps} from '../../lib/broker-requirements/core.js';
import {brokerEmail} from './stopGuide.js';
import PickupBol from './PickupBol.jsx';
import PickupWizard from './PickupWizard.jsx';
import DriverPay from './DriverPay.jsx';
import CompanyFreightWeek from './CompanyFreightWeek.jsx';
import {billingLabel,deliveryState,isBilled,readCompanyBilling} from './companyBilling.js';
import {companyTripStatus,companyTripStops} from './companyTripStatus.js';
import {companyLoadDates,readCompanyDriverLoads,sortCompanyLoads} from './companyLoadOrder.js';
import css from './companyDirectory.module.css';
import jump from './companyTarget.module.css';

const stopName=s=>(s.kind==='pickup'?'Pickup ':'Delivery ')+s.number;
const stateName=s=>String(s||'').replaceAll('_',' ');
const channelName=value=>({FIRSTLINE_FACTORED:'FirstLine factoring',AMAZON_DIRECT:'Amazon direct'}[value]||
  stateName(value).toLowerCase().replace(/\b[a-z]/g,c=>c.toUpperCase()));
const detailFields=loadFields+',updated_at,cancelled_at,broker_rules,billing_channel,load_type,pod_received_at,final_pod_id';
const kindLabel=kind=>({ratecon:'Rate con',bol:'BOL',pod:'POD',invoice:'Invoice',supporting:'Supporting'}[kind]||stateName(kind));
const driverName=o=>o.driver_name||o.company_name||'Driver';
const amount=cents=>usd(cents).replace(/\.00$/,'');
function city(address,fallback){
  const text=String(address||'').trim();
  const match=text.match(/(?:^|[,\n])\s*([^,\n]+?),\s*([A-Z]{2})(?:\s+\d{5}(?:-\d{4})?)?(?:,?\s+(?:USA?|United States))?\s*$/i);
  return match?match[1]+', '+match[2].toUpperCase():text||fallback;
}
const lane=load=>city(load.pickup_address,'Pickup pending')+' → '+city(load.delivery_address,'Delivery pending');
const shortDay=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'short',day:'numeric'});
const fullDay=new Intl.DateTimeFormat('en-US',{timeZone:'UTC',month:'short',day:'numeric',year:'numeric'});
export function LoadDates({load,trip,route}){
  const dates=companyLoadDates(load,trip,route);
  if(!dates.length)return null;
  return <span className={jump.routeDates}>{dates.map(({at,zone,dayOnly,label,day},index)=>{
    const localDay=new Date(day+'T00:00:00Z');
    const full=dayOnly?fullDay.format(localDay):appointment(at,zone);
    return <span key={label}>{index>0&&<span aria-hidden="true">→ </span>}
      <time dateTime={at} title={label+' · '+full} aria-label={label+' '+full}>{label} <b>{shortDay.format(localDay)}</b></time>
    </span>;
  })}</span>;
}
function Status({status,label}){
  return <span className={jump.status} data-status={status}>{label||stateName(status)||'Status pending'}</span>;
}
function PaperIcon({clip=false}){
  return <svg width={clip?14:20} height={clip?14:20} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {clip?<path d="m20 11-8.9 8.9a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9.1 9.1a2 2 0 0 1-2.8-2.8l8.5-8.5"/>:
      <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Zm0 0v6h6M8 13h8M8 17h5"/>}
  </svg>;
}
function EditLoad({load,route,onSaved,onCancel}) {
  const client=usePortalClient(),lock=useRef(false);
  const [draft,change]=useState(()=>companyLoadDraft(load,route));
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const field=(label,value,set,options={})=><label key={label}>{label}
    {options.long?<textarea rows={3} value={value} onChange={e=>set(e.target.value)}/>:
      <input value={value} type={options.type||'text'} required={options.required} onChange={e=>set(e.target.value)}/>}</label>;
  function setStop(i,key,value){
    change({...draft,stops:draft.stops.map((row,j)=>j!==i?row:
      {...row,[key]:value,...((key==='place'||key==='address')&&!route[i].arrivedAt&&!route[i].doneAt?{arrivalNotifyEmail:''}:{})})});
  }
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
        {Object.entries(ruleFields).map(([k,label])=><React.Fragment key={k}>
          {field(label,draft.rules[k],v=>change({...draft,rules:{...draft.rules,[k]:v}}),{type:k==='brokerEmail'?'email':'text',long:!k.startsWith('broker')})}
          {k==='brokerPhone'&&<ArrivalContactGroup stops={route.map((stop,i)=>({...stop,...draft.stops[i]}))}
            onChange={(i,v)=>setStop(i,'arrivalNotifyEmail',v)}/>}
        </React.Fragment>)}
      </details>
      {route.map((stop,i)=><details key={stop.key}><summary>{stopName(stop)} · {stop.place||stop.address||'Address pending'}</summary>
        {Object.entries(stopFields).map(([k,label])=>field(label,draft.stops[i][k],v=>setStop(i,k,v),{long:k==='note'}))}
      </details>)}
      <details><summary>Driver instructions</summary>
        {load.steps.map((s,i)=>!sourceKind(s) && s?.title && !/^broker contact$/i.test(s.title) && field(s.title,draft.notes[i],v=>change({...draft,notes:draft.notes.map((old,j)=>j===i?v:old)}),{long:true}))}
        {field('Additional instructions',draft.extra,v=>change({...draft,extra:v}),{long:true})}
      </details>
      {error&&<p role="alert">{error}</p>}
      <div className={css.actions}><button type="submit" className={css.save}>{busy?'Saving…':'Save changes'}</button><button type="button" onClick={onCancel}>Cancel</button></div>
    </fieldset></form>;
}
function DocumentButton({doc,caption,officePod=false,tile=false,invoiceAction=false}){
  const c=usePortalClient(),[file,setFile]=useState(null),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const lock=useRef(false),opener=useRef(null);
  async function open(action){
    if(lock.current)return;
    lock.current=true;setBusy(action);setError('');
    try{
      const blob=officePod?await readPod(c,doc.id):await loadOriginal(c,doc);
      if(!opener.current)return;
      const opened=await companyDocument(c,doc,namedOriginal(blob,doc.file_name));
      if(!opener.current)return;
      if(action==='download')downloadOriginal(opened.file);
      else setFile(opened);
    }catch(e){setError(e.message||'Could not retrieve the original. Try again.');}
    finally{lock.current=false;setBusy('');}
  }
  function close(){
    setFile(null);
    requestAnimationFrame(()=>opener.current?.focus({preventScroll:true}));
  }
  return <div className={tile?jump.tile:invoiceAction?jump.request:undefined}><button ref={opener} type="button" aria-haspopup="dialog"
    className={tile?jump.attachment:invoiceAction?jump.send:css.file} disabled={!!busy||!doc.is_ready} onClick={()=>open('preview')}>
    {tile?<><span data-kind={doc.kind}><PaperIcon/>{kindLabel(doc.kind)}</span>
      <span>{busy==='preview'?'Opening…':doc.file_name}</span>
      {(doc.is_current===false||!doc.is_ready)&&<small>{[doc.is_current===false&&'Prior version',!doc.is_ready&&'Pending'].filter(Boolean).join(' · ')}</small>}</>:
      busy?'Opening…':caption||doc.file_name}
  </button>
    {invoiceAction&&<p>Opens the existing invoice PDF without creating a duplicate.</p>}
    {tile&&doc.is_ready&&<button type="button" className={jump.download} disabled={!!busy}
      aria-label={'Download '+doc.file_name} onClick={()=>open('download')}>
      <DownloadIcon/>{busy==='download'?'Preparing…':'Download'}</button>}
    {error&&<p role="alert">{error}</p>}
    {file&&<CompanyDocumentViewer {...file} onClose={close}/>}</div>;
}
function FiledInvoice({files,onInvoice,failed=false}){
  if(onInvoice)return <div className={jump.request}>
    <button className={jump.send} type="button" onClick={onInvoice}><InvoiceButtonLabel>{failed?'Resend invoice to FirstLine':'Open invoice'}</InvoiceButtonLabel></button>
    <small>{failed?'Open the saved invoice and resend options.':'View the saved invoice, documents and FirstLine status.'}</small>
    {files.map(doc=><DocumentButton key={doc.id} doc={doc} caption={files.length===1?'View invoice PDF':'View '+doc.file_name}/>)}
  </div>;
  if(files.length===1)return <DocumentButton key={files[0].id} doc={files[0]} invoiceAction
    caption={<InvoiceButtonLabel>View existing invoice</InvoiceButtonLabel>}/>;
  return <div className={jump.request}>
    <details><summary className={jump.send}><InvoiceButtonLabel>View invoices</InvoiceButtonLabel></summary>
      {files.map(doc=><DocumentButton key={doc.id} doc={doc} caption={'View '+doc.file_name}/>)}
    </details>
    <p>Choose an existing invoice PDF to open.</p>
  </div>;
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
function LoadDetail({operator,viewerId,id,refresh,target,summary,onBillingChange}){
  const [savedBilling,setSavedBilling]=useState(null);
  const reviewDate=target?.issue==='delivery-reconcile';
  const c=usePortalClient(),[editing,setEditing]=useState(false),[version,setVersion]=useState(0),[notice,setNotice]=useState('');
  const state=useRead(async()=>{
    const {data:load,error}=await c.from('rr_lease_loads').select(detailFields).eq('operator_id',operator.id).eq('id',id).single();
    if(error)throw error;
    if(!load||load.id!==id||load.operator_id!==operator.id||isRetiredTestLoad(load))throw Error('This load is unavailable for the selected driver.');
    const [route,docs,billing]=await Promise.all([reviewDate?[]:rpc(c,'rr_lease_driver_route',{p_load_id:id}),
      allRows(()=>c.from('rr_lease_documents').select(docFields).eq('load_id',id).order('created_at',{ascending:false}).order('id')),
      reviewDate?null:readCompanyBilling(c,[load]).then(rows=>rows[0]||null).catch(()=>null)]);
    return {load,route,docs,billing};
  },[c,operator.id,id,refresh,version,reviewDate],{keepWhileRefreshing:true});
  const destination=useRef(null),opened=useRef(false);
  useEffect(()=>{
    if(!destination.current||opened.current)return;
    opened.current=true;
    destination.current.focus({preventScroll:true});
    destination.current.scrollIntoView({block:'start'});
  },[state.value]);
  const focus=target?.stopKey&&target.focus==='load'?'stop':target?.focus;
  const stopKey=focus==='stop'&&target.stopKey&&state.value?.route.some(s=>s.key===target.stopKey)?target.stopKey:null;
  const anchor={ref:destination,tabIndex:-1,'data-company-target':focus};
  function saved(message){setEditing(false);setNotice(message);setVersion(v=>v+1);}
  const draft=target?.drafts?.find(d=>d.load_id===id);
  const billing=savedBilling?.snapshot===state.value?savedBilling.row:state.value?.billing;
  const updateBilling=row=>{
    setSavedBilling({snapshot:state.value,row});
    onBillingChange?.(row);
  };
  const invoiceFiles=(state.value?.docs||[]).filter(d=>d.load_id===id&&d.kind==='invoice'&&d.is_current&&d.is_ready);
  const trip=state.value&&companyTripStatus(state.value.load,state.value.route,{driver:summary,docs:state.value.docs,draft});
  const showBilling=trip?.completed&&state.value.load.billing_channel==='FIRSTLINE_FACTORED';
  const billingFocus=focus==='billing'&&showBilling;
  const loadFocus=focus==='load'||(focus==='billing'&&!showBilling);
  const progressRoute=target&&state.value&&companyTripStops(state.value.load,state.value.route,{docs:state.value.docs,draft});
  const fileTools=load=>viewerId&&viewerId===operator.carrier_user_id&&operator.workspace_kind==='carrier'&&
    load.load_type==='FREIGHT'&&!load.cancelled_at&&(['delivered','closed'].includes(load.status)||
      (['assigned','picked_up'].includes(load.status)&&trip?.completed))?
    <div className={css.stack} key={'extra:'+load.id}>
      <LoadSupplements client={c} load={load} onSaved={()=>{
        c.operatorLocalFirst?.invalidate?.();
        saved('Additional files saved to this load.');
      }}/>
      {(isBilled(billing)||invoiceFiles.length>0)&&<small>Added files stay on this load. A return cannot recall a sent invoice. Contact factoring separately if needed.</small>}
      <ProductReturn client={c} load={load}/>
    </div>:null;
  const edit=<button type="button" onClick={()=>{setNotice('');setEditing(true);}}>Edit load</button>;
  if(reviewDate)return <ReadState state={state}>{({load,docs})=><div className={css.stack}>
    <header className={jump.loadHeader}>
      <h3 {...anchor}>Load #{load.load_number} · {load.broker_name}</h3>
      <p>{driverName(operator)} · {lane(load)}</p>
    </header>
    <CompanyDeliveryDateReview load={load} operator={operator} viewerId={viewerId} docs={docs} DocumentButton={DocumentButton}
      onRefresh={()=>setVersion(v=>v+1)} onSaved={()=>{setVersion(v=>v+1);c.operatorLocalFirst?.invalidate?.();}}/>
    <button type="button" onClick={target.onOpenFullLoad}>Open full load</button>
  </div>}</ReadState>;
  return <ReadState state={state}>{({load,route,docs})=>editing?<EditLoad load={load} route={route} onSaved={()=>saved('Load details saved.')} onCancel={()=>setEditing(false)}/>:
    <div className={css.stack}>
      {target?<header className={jump.loadHeader}>
        <div><h3 {...(loadFocus?anchor:{})}>Load #{load.load_number} <span>·</span> <b>{load.broker_name}</b></h3>
          {load.gross_cents!=null&&<strong title="Gross USD">{amount(load.gross_cents)}</strong>}</div>
        <p>{lane(load)}</p>
        <div><Status status={trip.key} label={trip.label}/><small>{channelName(load.billing_channel)}</small>{edit}</div>
      </header>:<div className={css.title}><div><small>{operator.driver_name} · {trip?.label||stateName(load.status)}</small><h3>Load #{load.load_number}</h3><b>{load.broker_name}</b></div>{edit}</div>}
      {loadFocus&&!version&&<CompanyIssueHelp item={target?.attention}/>}
      {target&&<CompanyTripProgress load={load} route={progressRoute} trip={trip} draft={draft} onInvoice={target.onInvoice}
        billed={isBilled(billing)} tracking={Boolean(billing)} billing={billing}
        filedInvoice={invoiceFiles.length>0&&<FiledInvoice files={invoiceFiles} failed={deliveryState(billing)==='failed'}
          onInvoice={target.onInvoice&&(()=>target.onInvoice(load.id))}/>}/>}
      {showBilling&&<div {...(billingFocus?anchor:{})}>
        {billingFocus&&!version&&!savedBilling&&<CompanyIssueHelp item={target?.attention}/>}
        <CompanyBilling load={load} billing={billing} invoiceFiled={invoiceFiles.length>0} onSaved={updateBilling}/>
      </div>}
      {notice&&<p role="status">{notice}</p>}
      {viewerId===operator.carrier_user_id&&load.load_type==='FREIGHT'&&['assigned','picked_up'].includes(load.status)&&
        <details className={css.card} open={target?.issue==='broker-email'||undefined}>
          <summary>Broker email requirements · check for new instructions</summary>
          <BrokerRequirementsReview key={load.id+':'+load.updated_at} client={c} loadNumber={load.load_number} brokerEmail={brokerEmail(load)}
            onSave={async steps=>{
              const merged=mergeRequirementSteps(load.steps,steps);
              if(JSON.stringify(merged)!==JSON.stringify(load.steps))await rpc(c,'rr_company_edit_load',{p_operator_id:load.operator_id,p_load_id:load.id,p_version:load.updated_at,p_changes:{steps:merged}});
            }}
            onSaved={({notSaved})=>saved('Broker email requirements reviewed and saved. '+
              (notSaved?'Company memory could not be updated. ':'')+
              'Check any changed appointment, pickup reference or temperature before dispatch.')}/>
        </details>}
      {viewerId===operator.carrier_user_id&&load.load_type==='FREIGHT'&&['assigned','picked_up','delivered'].includes(load.status)&&
        <details className={css.card} open={target?.issue==='broker-hold'||undefined}><summary>Broker email · Reply All</summary>
          <BrokerMailRouting key={load.id+':'+load.updated_at} client={c} loadId={load.id}/>
        </details>}
      {viewerId&&viewerId===operator.carrier_user_id&&load.load_type==='FREIGHT'&&!load.cancelled_at&&['assigned','picked_up','delivered','closed'].includes(load.status)&&
        <DocumentStatus key={load.id} client={c} loadId={load.id} revision={refresh+':'+version+':'+load.updated_at}/>}
      {target?<><h4 {...(focus==='documents'?anchor:{})}>Load documents</h4>{fileTools(load)}
        {focus==='documents'&&!version&&<CompanyIssueHelp item={target?.attention}/>}
        {docs.length?<div className={jump.attachments}>{docs.map(d=><DocumentButton key={d.id} doc={d} tile/>)}</div>:<p>No documents filed.</p>}</>:
        <p>{load.gross_cents!=null&&'Gross '+usd(load.gross_cents)+' · '}{stateName(load.billing_channel)}</p>}
      {viewerId && viewerId===operator.carrier_user_id && load.load_type==='FREIGHT' &&
        ['assigned','picked_up','delivered'].includes(load.status) &&
        route.filter(stop=>stop.kind==='pickup').map(stop=>
          (stop.terminalProgress?.handledAt || stop.doneAt) && !stop.arrivalNeedsReview ?
          <PickupWizard key={load.id+':'+stop.key} client={c} office load={load} stop={stop} label={stopName(stop)} refreshKey={refresh+':'+version}
            onChanged={()=>setVersion(v=>v+1)}/> :
          <PickupBol key={stop.key} office load={load} stop={stop} label={stopName(stop)}
            autoOpen={Boolean(stop.pickupReopened || (stop.key===stopKey && target?.issue==='missing-bol'))}
            onSaved={()=>setVersion(v=>v+1)}/>)}
      {target&&(load.reefer_instructions||Object.values(companyLoadDraft(load,route).rules).some(Boolean))&&<h4>Broker &amp; trip notes</h4>}
      {Object.entries(companyLoadDraft(load,route).rules).filter(([,v])=>v).map(([k,v])=><p key={k}><b>{ruleFields[k]}</b> · {v}</p>)}
      {load.reefer_instructions&&<p><b>Temperature</b> · {load.reefer_instructions}</p>}
      <h4 {...(focus==='stop'&&!stopKey?anchor:{})}>Stops</h4>
      {focus==='stop'&&target.stopKey&&!stopKey&&<p role="status">The selected stop is no longer on this route. Check the current stops below.</p>}
      {route.map((stop,i)=><article key={stop.key} className={css.card}
        {...(stopKey&&stop.key===stopKey?{...anchor,'aria-label':stopName(stop)+' · Load #'+load.load_number}:{})}>
        <small>{stopName(stop)} · {!stopStillOpen(progressRoute?.[i]||stop,progressRoute||route,load.status)?'Complete':trip?.completed?'Check record':stop.arrivedAt?'Arrived':'Upcoming' }</small>
        <strong>{stop.place||stop.address||'Address pending'}</strong>
        {stopKey===stop.key&&!version&&!['missing-pod','missing-bol'].includes(target?.issue)&&
          <CompanyIssueHelp item={target?.attention}/>}
        {stopKey===stop.key&&target?.issue==='missing-pod'&&(!stop.pods?.length||stop.pods.every(p=>p.rejected))&&
          <div className={jump.gap}>
            <CompanyIssueHelp item={target.attention}/>
            {target.onCoverage&&<button type="button" onClick={target.onCoverage}>Review delivery coverage</button>}
          </div>}
        {stopKey===stop.key&&target?.issue==='missing-bol'&&!trip?.completed&&!stop.bolFiles?.length&&<CompanyIssueHelp item={target.attention}/>}
        {stop.place&&stop.address&&<p>{stop.address}</p>}
        {(stop.schedule||stop.at)&&<p>{stop.schedule||appointment(stop.at,stop.zone)}</p>}
        {stop.reference&&<p>Reference <b>{stop.reference}</b></p>}{stop.note&&<p>{stop.note}</p>}
        {load.load_type==='FREIGHT' && ['assigned','picked_up','delivered'].includes(load.status) && stopStillOpen(progressRoute?.[i]||stop,progressRoute||route,load.status) &&
          <details><summary>Update stop status</summary><Action run={async()=>{
            const result=await rpc(c,'rr_lease_driver_stop_done',{p_load_id:load.id,p_stop_key:stop.key});
            if(result!==true)throw Error('Completion was not confirmed.');
          }} done={()=>saved('Stop marked complete.')}>Mark {stopName(stop).toLowerCase()} complete</Action></details>}
        {stop.pods?.map(p=>{const doc=docs.find(d=>d.id===p.id);return <div key={p.id}>{doc?<DocumentButton doc={doc} caption={'Open POD · '+doc.file_name}/>:<DocumentButton officePod doc={{id:p.id,file_name:p.name||'Signed POD',is_ready:true}}/>}
          <MovePod pod={p} stop={stop} route={route} load={load} onSaved={()=>saved('POD filed at the selected delivery.')}/></div>;})}
      </article>)}
      {load.steps.some(s=>s?.detail&&!sourceKind(s))&&<details><summary>Dispatch instructions</summary>{load.steps.map((s,i)=>s?.detail&&!sourceKind(s)&&<p key={i}><b>{s.title}</b> · {s.detail}</p>)}</details>}
      {!target&&<><h4>Load documents</h4>{fileTools(load)}{docs.length?docs.map(d=><div className={css.card} key={d.id}><small>{d.kind.toUpperCase()}{d.is_current===false?' · Prior version':''}{!d.is_ready?' · Pending':''}</small><DocumentButton doc={d}/></div>):<p>No documents filed.</p>}</>}
    </div>}</ReadState>;
}
function LoadInbox({loads,onOpen,refresh,summary}){
  const c=usePortalClient();
  const metadata=useRead(async()=>{
    if(!loads.length)return [];
    const {data,error}=await c.from('rr_lease_documents').select('id,load_id,kind,is_current,is_ready')
      .in('load_id',loads.map(l=>l.id)).eq('is_ready',true).eq('is_current',true).limit(500);
    if(error)throw error;
    return Array.isArray(data)?data:[];
  },[c,loads,refresh]);
  const billing=useRead(()=>readCompanyBilling(c,loads),[c,loads,refresh]);
  const statuses=new Map((billing.value||[]).map(row=>[row.load_id,row]));
  // A completed delivery and an internal request do not prove submission.
  const invoiced=new Map((summary?.invoicedLoads||[]).map(l=>[l.id,l]));
  return <div className={jump.mailList}>{loads.map(l=>{
    const row=statuses.get(l.id);
    const prior=invoiced.get(l.id);
    const billed=row?isBilled(row):Boolean(prior);
    const tracked=row||prior?.billing;
    const label=billingLabel(tracked)||'Invoiced';
    const delivery=deliveryState(tracked);
    const trip=summary?.tripStates?.[l.id]||companyTripStatus(l,[],{driver:summary,docs:metadata.value});
    // Keep the phone row short. The full invoice reference lives inside Billing.
    const invoiceNo=row||prior?.billing?'':String(prior?.invoice_number||'').trim().replace(/^#/,'');
    const kinds=[...new Set((metadata.value||[]).filter(d=>d.load_id===l.id&&d.is_ready&&d.is_current&&(!billed||d.kind!=='invoice')).map(d=>d.kind))];
    return <button className={jump.mail} key={l.id} type="button" onClick={()=>onOpen(l.id)}>
      <span className={jump.indicator} aria-hidden="true" data-status={trip.key}>{trip.completed?'✓':''}</span>
      <span className={jump.mailBody}>
        <span className={jump.line}><strong>Load #{l.load_number} · {l.broker_name}</strong><span aria-hidden="true" className={jump.chevron}>›</span></span>
        <span className={jump.line}><span className={jump.route}>{lane(l)}</span>{l.gross_cents!=null&&<b>{amount(l.gross_cents)}</b>}</span>
        <LoadDates load={l} trip={trip} route={summary?.routeEndpoints?.[l.id]}/>
        <span className={jump.labels}><Status status={trip.key} label={trip.label}/>
          {billed&&<Status status={delivery||label.toLowerCase()} label={label}/>}
          {billed&&invoiceNo&&<span className={jump.invoice}>#{invoiceNo}</span>}
          {kinds.length>0&&<span className={jump.files}><PaperIcon clip/>{kinds.map(kindLabel).join(' · ')}</span>}</span>
      </span>
    </button>;
  })}</div>;
}
function DriverLoads({operator,refresh,onOpen,inbox=false,summary,viewerId,payWeek}){
  const [view,setView]=useState(payWeek?'settlements':null);
  const c=usePortalClient(),[page,setPage]=useState(0);
  const size=25;
  const state=useRead(()=>readCompanyDriverLoads(c,operator.id),[c,operator.id,refresh]);
  const ordered=useMemo(()=>sortCompanyLoads(state.value||[],summary?.tripStates,summary?.routeEndpoints),[state.value,summary?.tripStates,summary?.routeEndpoints]);
  const data=useMemo(()=>ordered.slice(page*size,(page+1)*size),[ordered,page]);
  const count=ordered.length,next=(page+1)*size<count;
  const name=driverName(operator);
  const leased=operator.workspace_kind==='leased'&&Boolean(viewerId);
  // An Amazon driver may have weekly statements without any dispatched loads.
  const showPay=leased&&(view==='settlements'||(view===null&&page===0&&state.value&&count===0));
  return <>{inbox?<header className={jump.driver}>
    <div><h3>{name}</h3><small>{operator.company_name}</small></div>
    <span aria-hidden="true">{name.trim().split(/\s+/).slice(0,2).map(n=>Array.from(n)[0]).join('').toUpperCase()}</span>
  </header>:<h3>{name}</h3>}
  {leased&&<div className={jump.sections} role="group" aria-label="Driver records">
    <button type="button" aria-pressed={!showPay} onClick={()=>setView('loads')}>Loads</button>
    <button type="button" aria-pressed={showPay} onClick={()=>setView('settlements')}>Settlements</button>
  </div>}
  {showPay?<CompanyFreightWeek operator={operator} viewerId={viewerId} startingWeek={payWeek}>
    <DriverPay key={operator.id} operator={operator} viewerId={viewerId} refresh={refresh} driverPreview company/>
  </CompanyFreightWeek>:
  <ReadState state={state}>{()=> <>
    <small className={inbox?jump.count:undefined}>{count} {count===1?'load':'loads'}</small>
    {inbox?<LoadInbox loads={data} refresh={refresh} onOpen={onOpen} summary={summary}/>:data.map(l=><button key={l.id} className={css.row} onClick={()=>onOpen(l.id)}><strong>#{l.load_number} · {l.broker_name}</strong>
      <span>{l.pickup_address||'Pickup pending'} → {l.delivery_address||'Delivery pending'}</span><small>{stateName(l.status)}</small></button>)}
    {!data.length&&<p>{page?'No more loads.':'No loads assigned.'}</p>}
    {(page>0||next)&&<div className={css.actions}><button disabled={!page} onClick={()=>setPage(p=>p-1)}>Previous</button><button disabled={!next} onClick={()=>setPage(p=>p+1)}>Next</button></div>}
  </>}</ReadState>}</>;
}
function OverviewDetail({operator,viewerId,refresh,target,onExit,summary,onBillingChange}){
  const [selection,setSelection]=useState(()=>target.focus==='driver'?null:target);
  const loadId=selection?.loadId;
  const section=useRef(null);
  useEffect(()=>{
    if(!loadId||!operator){
      section.current?.focus({preventScroll:true});
      section.current?.scrollIntoView({block:'start'});
    }
  },[loadId,operator?.id]);
  return <section ref={section} tabIndex={-1} className={css.directory+' '+jump.detail} aria-label="Company driver directory">
    <nav className={jump.nav} aria-label="Company overview navigation">
      {operator&&loadId&&<button type="button" aria-label={'All loads · '+driverName(operator)} onClick={()=>setSelection(null)}>
        <span aria-hidden="true">‹</span><strong>{driverName(operator)}</strong></button>}
      <button type="button" aria-label="Back to overview" onClick={onExit}>
        {(!operator||!loadId)&&<span aria-hidden="true">‹</span>}Inbox</button>
    </nav>
    {!operator?<p role="alert">This driver is no longer available in your company.</p>:
      loadId?<LoadDetail key={loadId+':'+(selection.issue||'')} viewerId={viewerId} operator={operator} id={loadId} refresh={refresh} summary={summary} onBillingChange={onBillingChange} target={{...selection,drafts:target.drafts,onInvoice:target.onInvoice,
        onOpenFullLoad:()=>setSelection({loadId,focus:'load'})}}/>:
      <DriverLoads operator={operator} viewerId={viewerId} refresh={refresh} inbox summary={summary} payWeek={target.payWeek} onOpen={id=>setSelection({loadId:id,focus:'load'})}/>}
  </section>;
}
export default function CompanyDirectory({operators,viewerId,refresh,target,onExit,summary,onBillingChange}){
  const [driver,setDriver]=useState(null),[load,setLoad]=useState(null);
  if(target){
    const {operatorId,loadId,stopKey,focus,token}=target;
    return <OverviewDetail viewerId={viewerId} onBillingChange={onBillingChange} key={JSON.stringify([operatorId,loadId,stopKey,focus,token])} summary={summary?.find(item=>item.operatorId===operatorId)}
      operator={operators.find(o=>o.id===operatorId)} refresh={refresh} target={target} onExit={onExit}/>;
  }
  const operator=operators.find(o=>o.id===driver);
  return <section className={css.directory} aria-label="Company driver directory">
    {operator?<><button className={css.back} onClick={()=>load?setLoad(null):setDriver(null)}>‹ {load?'Loads · '+operator.driver_name:'All drivers'}</button>
      {load?<LoadDetail key={load} viewerId={viewerId} operator={operator} id={load} refresh={refresh}/>:<DriverLoads key={driver} viewerId={viewerId} operator={operator} refresh={refresh} onOpen={setLoad}/>}</>:
      <><h3>Drivers</h3>{[...operators].sort((a,b)=>(a.driver_name||'').localeCompare(b.driver_name||'')).map(o=>
        <button className={css.row} key={o.id} onClick={()=>{setLoad(null);setDriver(o.id);}}><strong>{o.driver_name||o.company_name}</strong><small>{o.company_name}</small></button>)}</>}
  </section>;
}
