'use client';
import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {deliveryLumperReady,readDeliveryLumpers,saveDeliveryLumper} from './deliveryLumper.js';
import {documentQueueScope,verifyDocumentQueueScope,stopDocumentStore} from './pendingStopDocuments.js';
import {workflowFor} from './operatorWorkflowDocuments.js';
import {queueNoLumper,noLumperCommand,lumperConnectionLost} from './operatorNoLumper.js';
import {readDeadline} from './operatorRead.js';
import {preparePickupFiles} from './pickupBol.js';
import {decimal} from './invoiceWizard.js';
import {requestLumperRate,requestText,readLumperRate} from './lumperRate.js';
import ui from './pickupWizard.module.css';
import css from './invoiceWizard.module.css';

const emptySnapshot=()=>null,noop=()=>()=>{};
const empty=()=>({hasLumper:'',payer:'',amount:'',file:null});
export function useDeliveryLumper(client,load,stop,done){
  const [form,setForm]=useState(empty),[saved,setSaved]=useState(null),[status,setStatus]=useState('loading');
  const [preparing,setPreparing]=useState(false),[problem,setProblem]=useState(''),[retry,reload]=useState(0);
  const savedRef=useRef(null),scopeRef=useRef(null),active=useRef(true),requestRef=useRef(null);
  const [requestStatus,setRequestStatus]=useState('pending'),[savingEarly,setSavingEarly]=useState(false);
  const earlyLock=useRef(false);
  const queue=workflowFor(client);
  useSyncExternalStore(queue?.subscribe||noop,queue?.snapshot||emptySnapshot,emptySnapshot);
  const queued=noLumperCommand(queue,load,stop);
  const held=queued&&['review','blocked'].includes(queued.state);
  const localOnly=queued&&queued.state!=='confirmed';
  const offline=status==='offline';
  useEffect(()=>{
    if(!offline)return;
    const reconnect=()=>reload(n=>n+1);
    window.addEventListener('online',reconnect);
    return()=>window.removeEventListener('online',reconnect);
  },[offline]);
  useEffect(()=>{
    active.current=true;let live=true;
    savedRef.current=null;scopeRef.current=null;requestRef.current=null;setRequestStatus('pending');setSaved(null);setStatus('loading');setProblem('');
    (async()=>{
      const scope=await documentQueueScope(client,load,stop,'lumper');
      const local=await stopDocumentStore.readDraft(scope);
      await verifyDocumentQueueScope(client,scope);
      if(!live)return;
      scopeRef.current=scope;
      if(local&&['','yes','no'].includes(local.hasLumper))setForm(local);
      if(queue&&!done&&navigator.onLine===false){setStatus('offline');return;}
      let reports;
      try{reports=await readDeadline(readDeliveryLumpers(client,load.id));}
      catch(e){
        if(!live)return;
        if(queue&&!done&&lumperConnectionLost(e)){setStatus('offline');return;}
        throw e;
      }
      if(!live)return;
      const report=reports.find(r=>r.stop_key===stop.key)||null;
      savedRef.current=report;setSaved(report);setStatus('ready');
      if(report)await stopDocumentStore.removeDraft(scope).catch(()=>{});
      if(report?.payer==='carrier'){
        try{
          const state=await readLumperRate(client,load.id);
          if(!live)return;
          const request=state.requests.find(r=>r.stop_key===stop.key);
          setRequestStatus(request?.status||'pending');
          if(!done&&['pending','retry'].includes(request?.status||'pending'))void sendRateRequest(report);
        }catch{if(live)setRequestStatus('unavailable');}
      }
    })().catch(e=>{if(live){setStatus('error');setProblem(e.message||'Could not check lumper. Retry.');}});
    return ()=>{live=false;active.current=false;};
  },[client,load.id,stop.key,stop.workflowRouteVersion,stop.workflowDriverVersion,retry]);
  function update(changes){
    setProblem('');
    setForm(previous=>({...previous,...changes}));
  }
  useEffect(()=>{
    if(!scopeRef.current||saved||!form.hasLumper)return;
    stopDocumentStore.saveDraft(scopeRef.current,form).catch(()=>{if(active.current)setProblem('Could not keep a recovery copy. Keep this screen open and save the receipt.');});
  },[form,saved]);
  async function select(file){
    if(!file||preparing)return;
    setPreparing(true);setProblem('');
    try{
      const parts=await preparePickupFiles(file);
      if(parts.length!==1)throw Error('Choose a single receipt PDF or a clear receipt photo.');
      if(active.current)update({file:parts[0]});
    }catch(e){if(active.current)setProblem(e.message||'Could not open the receipt.');}
    finally{if(active.current)setPreparing(false);}
  }
  async function sendRateRequest(report){
    if(report?.payer!=='carrier')return;
    if(requestRef.current)return requestRef.current;
    setRequestStatus('sending');
    const pending=requestLumperRate(client,load.id,stop.key).then(result=>{
      if(active.current)setRequestStatus(result);
      return result;
    });
    requestRef.current=pending;
    return pending;
  }
  async function persist(){
    const existing=noLumperCommand(queue,load,stop);
    if(existing){
      if(['blocked','review'].includes(existing.state))throw Error(existing.lastError||'Ask dispatch to verify the lumper answer.');
      return existing.result||{payer:'none',pendingSync:true};
    }
    if(savedRef.current){await sendRateRequest(savedRef.current);return savedRef.current;}
    if(done)return null; // Historical, already completed deliveries remain untouched.
    if((status!=='ready'&&!(offline&&form.payer==='none'))||!deliveryLumperReady(form)||preparing)throw Error('Complete the lumper question before finishing delivery.');
    if(scopeRef.current){
      await verifyDocumentQueueScope(client,scopeRef.current);
      // Save the complete recovery copy first; a failed network request is retryable.
      await stopDocumentStore.saveDraft(scopeRef.current,form);
    }
    const canQueue=queue&&scopeRef.current&&form.hasLumper==='no'&&form.payer==='none';
    let report;
    if(!canQueue||(!offline&&navigator.onLine!==false)){
      try{report=await saveDeliveryLumper(client,load.id,stop.key,form);}
      catch(e){if(!canQueue||!lumperConnectionLost(e))throw e;}
    }
    if(!report){
      await verifyDocumentQueueScope(client,scopeRef.current);
      await queueNoLumper(queue,load,stop,form);
      // The durable command now owns this specific zero-cost answer.
      await stopDocumentStore.removeDraft(scopeRef.current).catch(()=>{});
      return {payer:'none',pendingSync:true};
    }
    savedRef.current=report;
    if(active.current)setSaved(report);
    if(scopeRef.current)await stopDocumentStore.removeDraft(scopeRef.current).catch(()=>{});
    await sendRateRequest(report);
    return report;
  }
  async function saveEarly(){
    if(earlyLock.current||form.payer!=='carrier'||!deliveryLumperReady(form)||preparing||savedRef.current)return;
    earlyLock.current=true;setSavingEarly(true);setProblem('');
    try{await persist();}catch(e){if(active.current)setProblem(e.message||'Could not save the receipt. Retry.');}
    finally{earlyLock.current=false;if(active.current)setSavingEarly(false);}
  }
  const displayed=queued?.result||saved||(localOnly?{payer:'none',pendingSync:true}:null);
  return {form,saved:displayed,status,preparing:preparing||savingEarly,problem,done,held,ready:!held&&(done||Boolean(displayed)||
    ((status==='ready'||(offline&&form.payer==='none'))&&!preparing&&!savingEarly&&deliveryLumperReady(form))),saveEarly,
    dirty:!displayed&&!done&&Boolean(form.hasLumper),update,select,persist,requestStatus,retryRequest:()=>{requestRef.current=null;void sendRateRequest(savedRef.current);},retry:()=>reload(n=>n+1)};
}
export default function DeliveryLumper({model,disabled=false}){
  const camera=useRef(null),picker=useRef(null);
  const {form,saved,status,done,preparing,problem,update,select,retry}=model;
  const [preview,setPreview]=useState('');
  useEffect(()=>{
    if(!form.file||form.file.type==='application/pdf'){setPreview('');return;}
    const url=URL.createObjectURL(form.file);setPreview(url);return ()=>URL.revokeObjectURL(url);
  },[form.file]);
  if(done&&!saved)return null;
  if(model.held)return <small role="alert">Lumper answer needs review. Open Saved steps for details.</small>;
  if(saved?.pendingSync)return <small role="status">No lumper · Saved on this phone · Waiting for sync</small>;
  if(saved)return <div className={ui.simpleStop}><strong>✓ Lumper · {saved.payer==='none'?'No lumper':saved.payer==='broker'?'Broker paid':'We paid'}</strong>
    {saved.payer!=='none'&&<small>${decimal(saved.amount_cents)} · Receipt saved for invoice</small>}
    {saved.payer==='carrier'&&<><small>{requestText[model.requestStatus]||'Revised rate request pending'}</small>
      {['pending','retry','unavailable','needs_contact'].includes(model.requestStatus)&&<button type="button" disabled={disabled} onClick={model.retryRequest}>Check / request revised RateCon</button>}</>}</div>;
  const locked=disabled||preparing||!['ready','offline'].includes(status);
  const pick=e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';void select(file);};
  return <section className={css.wrap+' '+ui.stopLumper} aria-label="Delivery lumper">
    <h4>Any lumper fee?</h4>
    {status==='loading'&&<small role="status">Checking delivery report…</small>}
    {status==='offline'&&<small role="status">Offline · No lumper can be saved on this phone. Reconnect to confirm paid receipts.
      <button type="button" disabled={disabled} onClick={retry}>Check connection</button></small>}
    {status==='error'&&<button type="button" disabled={disabled} onClick={retry}>Retry checking lumper</button>}
    <div className={css.choices}>
      <button type="button" disabled={locked} aria-pressed={form.hasLumper==='no'} onClick={()=>update({hasLumper:'no',payer:'none',amount:'',file:null})}>No</button>
      <button type="button" disabled={locked} aria-pressed={form.hasLumper==='yes'} onClick={()=>update({hasLumper:'yes',payer:form.payer==='none'?'':form.payer})}>Yes</button>
    </div>
    {form.hasLumper==='yes'&&<>
      <b>Who paid?</b><div className={css.choices}>
        <button type="button" disabled={locked} aria-pressed={form.payer==='broker'} onClick={()=>update({payer:'broker'})}>Broker paid</button>
        <button type="button" disabled={locked} aria-pressed={form.payer==='carrier'} onClick={()=>update({payer:'carrier'})}>We paid</button>
      </div>
      <label>Receipt amount ($)<input inputMode="decimal" disabled={locked} value={form.amount} placeholder="0.00" onChange={e=>update({amount:e.target.value})}/></label>
      <b>Lumper receipt · Required</b>
      <div className={css.choices}>
        <button type="button" disabled={locked} onClick={()=>camera.current?.click()}>Take photo</button>
        <button type="button" disabled={locked} onClick={()=>picker.current?.click()}>Import file</button>
      </div>
      <input type="file" hidden ref={camera} accept="image/*" capture="environment" onChange={pick}/>
      <input type="file" hidden ref={picker} accept="application/pdf,image/*" onChange={pick}/>
      {preparing&&<small role="status">Preparing receipt…</small>}
      {form.file&&<div className={css.receipt}><b>{form.file.name}</b>{preview&&<img src={preview} alt="Selected lumper receipt" style={{maxWidth:'100%',maxHeight:200,objectFit:'contain'}}/>}
        <button type="button" disabled={locked} onClick={()=>update({file:null})}>Remove receipt</button></div>}
      <small>{form.payer==='broker'?'Receipt for records only · No reimbursement.':form.payer==='carrier'?'The broker will receive the request with this receipt as soon as you save it. Finish also saves it automatically.':'Choose who paid and attach the receipt.'}</small>
      {form.payer==='carrier'&&<button type="button" className={css.primary} disabled={locked||status==='offline'||!deliveryLumperReady(form)} onClick={model.saveEarly}>Save receipt &amp; request revised RateCon</button>}
    </>}
    {problem&&<small role="alert" data-tone="amber">{problem}</small>}
    {!model.ready&&status==='ready'&&<small data-tone="amber">Complete this question before Finish.</small>}
  </section>;
}
