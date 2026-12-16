'use client';
import React,{useEffect,useRef,useState} from 'react';
import {ArrivalContactGroup} from './ArrivalContactField.jsx';
import CompanyDocumentViewer from './CompanyDocumentViewer.jsx';
import {rateReviewPage} from './rateReviewPage.js';
import {dispatchDraft,dispatchDrivers,sendRate,stopFromReading,terms,zones} from './companyRateDispatch.js';
import {reviewWithLayout,reviewedLayout,confirmAssignment} from './companyRateLayouts.js';
import {rateSuggestionsForForm} from './companyRateSuggestions.js';
import s from './companyRateImport.module.css';
import BrokerRequirementsReview from './BrokerRequirementsReview.jsx';
import RateMailInbox from './RateMailInbox.jsx';
import {prefillRateReview} from './rateMailReview.js';
import {mergeRequirementSteps} from '../../lib/broker-requirements/core.js';

function Field({label,name,value,area=false,...props}){
  const Control=area?'textarea':'input';
  return <label>{label}<Control name={name} defaultValue={value||''} {...props}/></label>;
}

function Stop({prefix,stop,title,children,updateContact}){
  const ref=prefix==='pickup'?'pu':prefix==='delivery'?'del':prefix+'Ref';
  return <div className={s.block}>
    <div className={s.row}><strong>{title}</strong>{children}</div>
    <div className={s.grid}>
      <Field label="Facility" name={prefix+'Place'} value={stop.place} onChange={e=>updateContact(prefix,{place:e.target.value,arrivalNotifyEmail:''})}/>
      <Field label="Reference number" name={ref} value={stop.reference} maxLength={200}/>
    </div>
    <Field label="Street, city, state and ZIP" name={prefix} value={stop.address} required maxLength={1000} onChange={e=>updateContact(prefix,{address:e.target.value,arrivalNotifyEmail:''})}/>
    <Field label="Window as printed" name={prefix+'Window'} value={stop.schedule}/>
    <div className={s.grid}>
      <Field label="Appointment, local time" name={prefix+'At'} type="datetime-local" value={stop.wall}/>
      <label>Time zone<select name={prefix+'Tz'} defaultValue={stop.zone||''}>
        <option value="">Choose if scheduled</option>
        {stop.zone&&!Object.hasOwn(zones,stop.zone)&&<option value={stop.zone}>{stop.zone}</option>}
        {Object.entries(zones).map(([id,name])=><option key={id} value={id}>{name}</option>)}
      </select></label>
    </div>
    <Field label="Stop instructions" area name={prefix+'Instructions'} value={stop.detail} maxLength={2000}/>
  </div>;
}

function PageCheck({client,ownerId,file,pages,onWorking,onApply,disabled}){
  const [page,setPage]=useState(()=>rateReviewPage(pages)),[checks,setChecks]=useState({}),[busy,setBusy]=useState(false);
  const [applied,setApplied]=useState({});
  const active=useRef(null),result=checks[page];
  const checked=result?.completed===true,lookingUp=result===undefined;
  // On open or page selection, look up saved checks without requesting AI.
  // A miss never starts a provider request or locks the dispatch form.
  useEffect(()=>{
    if(!lookingUp||!pages.length)return;
    const controller=new AbortController(),{signal}=controller;
    async function lookup(){
      let saved=null;
      try{
        const {readRatePageAI}=await import('./companyRateAI.js');
        saved=await readRatePageAI({client,ownerId,file,pageNumber:page,text:pages[page-1],signal,lookupOnly:true});
      }catch{ /* Explicit checks still require a fresh reservation. */ }
      if(!signal.aborted)setChecks(previous=>({...previous,[page]:saved}));
    }
    lookup();
    return ()=>controller.abort();
  },[client,ownerId,file,page,pages,lookingUp]);
  useEffect(()=>()=>active.current?.abort(),[]);
  async function check(){
    if(disabled||active.current||lookingUp||checked)return;
    if(result?.busy){
      setChecks(previous=>({...previous,[page]:undefined}));
      return;
    }
    const controller=new AbortController();
    active.current=controller;setBusy(true);onWorking(true);
    try{
      const {readRatePageAI}=await import('./companyRateAI.js');
      const response=await readRatePageAI({client,ownerId,file,pageNumber:page,text:pages[page-1],signal:controller.signal});
      if(!controller.signal.aborted)setChecks(previous=>({...previous,[page]:response}));
    }catch{
      if(!controller.signal.aborted)setChecks(previous=>({...previous,[page]:{message:'AI unavailable. Review this page in the original PDF.'}}));
    }finally{
      if(!controller.signal.aborted){active.current=null;setBusy(false);onWorking(false);}
    }
  }
  if(!pages.length)return null;
  return <div className={s.block}>
    <strong>Second opinion</strong>
    <p>Your office devices share saved checks automatically. You can ask AI to check up to four new pages per import. Charges may apply. Review each suggestion against the PDF.</p>
    <div className={s.row}>
      <select aria-label="Page to check" value={page} disabled={busy} onChange={e=>setPage(Number(e.target.value))}>
        {pages.map((_,i)=><option key={i} value={i+1}>Page {i+1} of {pages.length}</option>)}
      </select>
      <button type="button" disabled={disabled||busy||lookingUp||checked} onClick={check}>
        {lookingUp?'Checking history…':busy?'Checking…':checked?'Page checked':result?.busy?'Check status':'Check with AI'}
      </button>
    </div>
    <div aria-live="polite">
      {result?.message&&<p>{result.message}</p>}
      {result?.suggestions?.map(({key,label,value,quote},i)=><div className={s.evidence} key={key+i}>
        <strong>{label}{quote!==value?' · '+value:''}</strong><p>Page {page} · “{quote}”</p>
      </div>)}
      {!!result?.suggestions?.length&&<>
        <button type="button" disabled={disabled||busy} onClick={()=>{
          const count=onApply(result.suggestions,pages[page-1]);
          setApplied(previous=>({...previous,[page]:count
            ?'Filled '+count+' empty '+(count===1?'field':'fields')+'. Review the suggestions against the PDF before assigning.'
            :'No supported empty fields to fill. Existing values and your edits were kept. Review the suggestions above.'}));
        }}>Use suggestions in empty fields</button>
        {applied[page]&&<p role="status">{applied[page]}</p>}
      </>}
    </div>
    <details><summary>Text from page {page}</summary><pre>{pages[page-1]}</pre></details>
  </div>;
}

export default function CompanyRateImport({client,operators,ownerId,done,rateMailEnabled=false,compact=false,children}){
  const [file,setFile]=useState(null),[data,setData]=useState(null),[preview,setPreview]=useState(false);
  const [sourceNames,setSourceNames]=useState([]);
  const [mailFileId,setMailFileId]=useState(null);
  const [extra,setExtra]=useState([]),[driver,setDriver]=useState(''),[working,setWorking]=useState(false);
  const [contacts,setContacts]=useState({});
  const [brokerIdentity,setBrokerIdentity]=useState({number:'',email:''});
  const [brokerReview,setBrokerReview]=useState(null);
  const [receipt,setReceipt]=useState(null),[confirmed,setConfirmed]=useState(null);
  const [phase,setPhase]=useState(''),[error,setError]=useState('');
  const chooser=useRef(null),next=useRef(0),active=useRef(null),top=useRef(null);
  const formRef=useRef(null),edited=useRef(new Set());
  const drivers=dispatchDrivers(operators,ownerId);
  const pickup=data&&stopFromReading(data,'pickup'),delivery=data&&stopFromReading(data,'delivery');
  const contactStops=data&&[{...pickup,key:'pickup'},...extra,{...delivery,key:'delivery'}].map(
    ({key,kind,address,place})=>({key,kind,address,place,...contacts[key]}));
  function updateContact(key,patch){
    setContacts(previous=>({...previous,[key]:{...previous[key],...patch}}));
  }
  useEffect(()=>()=>active.current?.abort(),[]);
  function updateBrokerIdentity(number,email){
    setBrokerIdentity(previous=>previous.number===number&&previous.email===email?previous:{number,email});
    setBrokerReview(previous=>previous?.number===number&&previous?.email===email?previous:null);
  }
  function trackFormInput(e){
    if(e.target.name)edited.current.add(e.target.name);
    if(['loadNumber','brokerEmail'].includes(e.target.name)){
      const form=e.target.form;
      if(form)updateBrokerIdentity(String(form.elements.namedItem('loadNumber')?.value||'').trim(),String(form.elements.namedItem('brokerEmail')?.value||'').trim().toLowerCase());
    }
  }
  function reset(){
    active.current?.abort();active.current=null;
    edited.current.clear();
    setBrokerIdentity({number:'',email:''});setBrokerReview(null);
    setFile(null);setData(null);setSourceNames([]);setMailFileId(null);setError('');setPhase('');setWorking(false);setDriver('');
    setExtra([]);setContacts({});setPreview(false);setReceipt(null);setConfirmed(null);
  }
  function applySuggestions(suggestions,text){
    const form=formRef.current;
    if(!form||phase||!data||data.invalidDocument)return 0;
    const current=Object.fromEntries(new FormData(form));
    const patch=rateSuggestionsForForm(suggestions,text,current,{edited:edited.current,hasExtraStops:extra.length>0,allowTotal:!data.uncertainTotal});
    let count=0;
    for(const [name,value] of Object.entries(patch)){
      const field=form.elements.namedItem(name);
      if(!field||field.disabled||field.value.trim()||edited.current.has(name))continue;
      field.value=value;
      edited.current.add(name);
      if(name==='pickupPlace'||name==='deliveryPlace')updateContact(name.replace('Place',''),{place:value,arrivalNotifyEmail:''});
      count++;
    }
    updateBrokerIdentity(String(form.elements.namedItem('loadNumber')?.value||'').trim(),String(form.elements.namedItem('brokerEmail')?.value||'').trim().toLowerCase());
    return count;
  }
  function makeStop(stop){return {...stop,key:'extra'+next.current++};}
  async function open(inputs,source=null){
    if(!inputs?.length||active.current)return;
    reset();setMailFileId(source?.id??null);
    const job=new AbortController(),{signal}=job;
    active.current=job;setPhase('reading');
    try{
      const {readCompanyRateFiles}=await import('./companyRatePacket.js');
      const {file:pdf,reading:local,pages,sourceNames:names}=await readCompanyRateFiles(inputs,{signal});
      signal.throwIfAborted();setFile(pdf);setSourceNames(names);
      const reviewed=await reviewWithLayout(client,pages,local,signal);
      signal.throwIfAborted();
      const reading=prefillRateReview(reviewed,source,stopFromReading);
      setData(reading);setExtra(reading.extraStops.map(makeStop));
      updateBrokerIdentity(String(reading.loadNumber||'').trim(),String(reading.brokerEmail||'').trim().toLowerCase());
    }catch(e){
      if(!signal.aborted){setFile(null);setError(e.message||'Could not open this PDF.');}
    }finally{if(!signal.aborted){active.current=null;setPhase('');}}
  }
  async function assign(form){
    if(active.current||working||!data||data.invalidDocument||confirmed)return;
    const job=new AbortController(),{signal}=job;
    active.current=job;setError('');
    let saved=receipt;
    try{
      if(!saved){
        const values=new FormData(form);
        const draft=dispatchDraft(values,operators,ownerId,extra);
        const number=String(values.get('loadNumber')||'').trim(),email=String(values.get('brokerEmail')||'').trim().toLowerCase();
        if(!brokerReview||brokerReview.number!==number||brokerReview.email!==email)throw Error('Review the broker email requirements for this load before assigning.');
        draft.fields.steps=mergeRequirementSteps(draft.fields.steps,brokerReview.steps);
        const layout=reviewedLayout(data,values,extra);
        setPhase('assigning');
        saved={...await sendRate(client,draft,file,signal),layout};
        signal.throwIfAborted();setReceipt(saved);
      }
      setPhase('verifying');
      const result=await confirmAssignment(client,saved,signal);
      signal.throwIfAborted();
      // Assignment and original verification are authoritative. A queue filing
      // failure cannot trigger a duplicate assignment; the checksum check
      // reconciles this message the next time it is opened.
      let mailFiled=null;
      if(mailFileId){
        try{const result=await client.rpc('rr_company_rate_mail_mark_filed',{p_id:mailFileId,p_document_id:saved.documentId}).abortSignal(signal);
          mailFiled=!result.error&&result.data===true;}catch{mailFiled=false;}
      }
      signal.throwIfAborted();
      setConfirmed({...result,documentCount:sourceNames.length,mailFiled});setData(null);setFile(null);setReceipt(null);setPreview(false);setMailFileId(null);
      top.current?.scrollIntoView({block:'nearest'});
    }catch(e){
      if(!signal.aborted)setError(saved?'Assignment received. Check again to verify the load and PDF without sending twice.':e.message||'Check the driver’s loads before trying again.');
      return;
    }finally{if(!signal.aborted){active.current=null;setPhase('');}}
    done?.();
  }
  const pending=!!(file||phase);
  return <section ref={top} className={s.tool} aria-label="Rate confirmation import" data-operator-update-pending={pending?'true':undefined}>
    <input ref={chooser} hidden type="file" multiple accept=".pdf,application/pdf" aria-label="Rate confirmation PDF"
      onChange={e=>{const files=Array.from(e.target.files||[]);e.target.value='';open(files);}}/>
    {confirmed&&<div role="status" className={s.success}>Load #{confirmed.loadNumber} assigned to {confirmed.driverName}. {confirmed.documentCount>1?'PDF packet verified.':'Original PDF verified.'}
      {confirmed.learned===true&&' Company layout saved.'}
      {confirmed.learned===false&&' The layout could not be saved. No need to assign again.'}
      {confirmed.mailFiled===false&&' The email queue will reconcile the original checksum on reopening. Do not assign again.'}
    </div>}
    {!pending&&<div data-rate-actions="">
      <button type="button" className={s.launch} onClick={()=>chooser.current?.click()}
        title={compact?'Smart Reader · 12 MB total · Select TQL rate + instructions together':undefined}>
        <svg viewBox="0 0 24 24" width="23" height="23" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 16v4h16v-4M12 15V3m-5 5 5-5 5 5"/></svg>
        <span>Import rate confirmation{!compact&&<small>Smart Reader · 12 MB total · Select TQL rate + instructions together</small>}</span>
      </button>
      {children}
    </div>}
    {!pending&&rateMailEnabled&&<RateMailInbox client={client} onOpen={(original,row)=>open([original],row)}/>}
    {pending&&<div className={s.panel}>
      <div className={s.row}><strong>Smart Reader</strong>
        <button type="button" disabled={!!phase&&phase!=='reading'} onClick={reset}>{receipt?'Close':'Cancel'}</button>
      </div>
      {file&&<div className={s.row}><span>{file.name}{sourceNames.length>1&&<small>{sourceNames.length} source PDFs · All original pages included</small>}</span><button type="button" onClick={()=>setPreview(true)}>{sourceNames.length>1?'Open combined PDF':'Open original PDF'}</button></div>}
      {phase==='reading'&&<p role="status">Reading the rate confirmation on this device…</p>}
      {data?.warnings.length>0&&<div className={s.warning} role="status">{data.warnings.map((w,i)=><p key={i}>{w}</p>)}</div>}
      {data&&!data.invalidDocument&&!receipt&&<>
        {!!data.layoutFields?.length&&<p role="status">Company layout matched. MyLoad filled {data.layoutFields.length} more {data.layoutFields.length===1?'field':'fields'} from this PDF.</p>}
        {data.mailReview&&<p role="status">Choose a driver below. Check the suggested details against the original PDF first.</p>}
        <p>Compare the details with the original. Check each stop, rate and appointment before assigning.</p>
        {data.identifiedRate&&<PageCheck key={ownerId} ownerId={ownerId} client={client} file={file} pages={data.pageText} onWorking={setWorking} onApply={applySuggestions} disabled={!!phase}/>}
        <form ref={formRef} onSubmit={e=>e.preventDefault()} onInput={trackFormInput} onChange={trackFormInput}>
          <fieldset disabled={!!phase}>
            <div className={s.block}>
              <strong>Load details</strong>
              <Field name="broker" label="Broker" value={data.broker} maxLength={200} required/>
              <div className={s.grid}>
                <Field name="loadNumber" label="Load number" value={data.loadNumber} maxLength={120} required/>
                <Field name="gross" label="Total carrier rate (USD)" value={data.gross} inputMode="decimal" required/>
                <Field name="brokerEmail" label="Broker email" type="email" value={data.brokerEmail}/>
                <Field name="brokerPhone" label="Broker phone" type="tel" value={data.brokerPhone}/>
              </div>
              <ArrivalContactGroup stops={contactStops}
                onChange={(i,value)=>updateContact(contactStops[i].key,{arrivalNotifyEmail:value})}/>
            </div>
            <Stop prefix="pickup" stop={pickup} updateContact={updateContact} title="First pickup"/>
            {extra.map((stop,i)=><Stop key={stop.key} prefix={stop.key} stop={stop} updateContact={updateContact} title={'Stop '+(i+2)+(stop.chooseKind?'':' · '+(stop.kind==='pickup'?'Pickup':'Delivery'))}>
              {stop.chooseKind&&<label>Stop type<select required value={stop.kind} aria-label={'Stop '+(i+2)+' type'}
                onChange={e=>{
                  const kind=e.target.value;
                  setExtra(rows=>rows.map(row=>row.key===stop.key?{...row,kind}:row));
                  updateContact(stop.key,{arrivalNotifyEmail:''});
                }}>
                <option value="">Choose type</option><option value="pickup">Pickup</option><option value="delivery">Delivery</option>
              </select></label>}
              <button type="button" onClick={()=>setExtra(extra.filter(t=>t.key!==stop.key))}>Remove stop</button>
            </Stop>)}
            <div className={s.row}>{['pickup','delivery'].map(kind=><button type="button" key={kind} disabled={extra.length>=46}
              onClick={()=>setExtra([...extra,makeStop({kind})])}>Add {kind}</button>)}</div>
            <Stop prefix="delivery" stop={delivery} updateContact={updateContact} title="Final delivery"/>
            <div className={s.block}>
              <Field name="steps" label="Driver instructions and penalties" area value={data.steps} maxLength={2000}/>
              <Field name="reeferInstructions" label="Temperature and reefer instructions" area value={data.reeferInstructions} maxLength={2000}/>
              <details open={Object.keys(terms).some(k=>data[k])}>
                <summary>Broker requirements</summary>
                {Object.entries(terms).map(([k,label])=><div key={k}>
                  <Field name={k} label={label} area value={data[k]} maxLength={2000}/>
                  {['detention','layover','lumper'].includes(k)&&<label className={s.clause}>
                    <input type="checkbox" name={k+'Clause'} defaultChecked={!!data[k]}/>{label} clause on file
                  </label>}
                </div>)}
              </details>
            </div>
            <BrokerRequirementsReview key={brokerIdentity.number+'|'+brokerIdentity.email} client={client}
              loadNumber={brokerIdentity.number} brokerEmail={brokerIdentity.email} onReview={setBrokerReview}/>
            <label>Assign to<select name="operatorId" required value={driver} onChange={e=>setDriver(e.target.value)}>
              <option value="">Choose a driver</option>
              {drivers.map(d=><option key={d.id} value={d.id}>{[d.driver_name,d.company_name].filter(Boolean).join(' · ')}</option>)}
            </select></label>
            {!!data.layoutIndex&&!extra.length&&<p>After assignment, MyLoad remembers matching labels and positions for your company. Each new load is read from its own PDF.</p>}
            <p>{drivers.length?(sourceNames.length>1?'The selected driver will receive the load details and both documents in one PDF packet.':'The selected driver will receive the load details and original PDF.'):'No active drivers are linked to this company.'}</p>
            <button type="button" className={s.primary} disabled={!driver||working||!!phase||!brokerReview}
              onClick={e=>{const form=e.currentTarget.form;if(form.reportValidity())assign(form);}}>Assign to driver</button>
          </fieldset>
        </form>
      </>}
      {phase&&phase!=='reading'&&<p role="status">{phase==='verifying'?'Verifying the load and original PDF…':'Assigning the reviewed load…'}</p>}
      {receipt&&!phase&&<button type="button" onClick={()=>assign(null)}>Check again</button>}
    </div>}
    {error&&<p className={s.warning} role="alert">{error}</p>}
    {preview&&file&&<CompanyDocumentViewer previewOnly file={file} onClose={()=>setPreview(false)}/>}
  </section>;
}
