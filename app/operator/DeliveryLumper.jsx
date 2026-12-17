'use client';
import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {deliveryLumperReady,readDeliveryLumpers,saveDeliveryLumper} from './deliveryLumper.js';
import {documentQueueScope,verifyDocumentQueueScope,stopDocumentStore} from './pendingStopDocuments.js';
import {workflowFor} from './operatorWorkflowDocuments.js';
import {queueNoLumper,queueBrokerPaid,lumperAnswerCommand,lumperConnectionLost} from './operatorNoLumper.js';
import {readDeadline} from './operatorRead.js';
import {preparePickupFiles} from './pickupBol.js';
import {decimal} from './invoiceWizard.js';
import {requestText,readLumperRate} from './lumperRate.js';
import ui from './pickupWizard.module.css';
import css from './invoiceWizard.module.css';

const emptySnapshot=()=>null,noop=()=>()=>{};
const pendingAnswer=command=>({payer:command.kind==='lumper_broker'?'broker':'none',pendingSync:true});
const canSaveOffline=form=>form.payer==='none'||form.payer==='broker';
// Keep any image already captured on a previous release until its own receipt exists.
const retainImage=(form,report)=>form?.file&&report?.payer==='broker'&&!report.document_id;
const empty=()=>({hasLumper:'',payer:'',amount:'',file:null});
export function useDeliveryLumper(client,load,stop,done,mailStatus){
  const [form,setForm]=useState(empty),[saved,setSaved]=useState(null),[status,setStatus]=useState('loading');
  const [preparing,setPreparing]=useState(false),[problem,setProblem]=useState(''),[retry,reload]=useState(0);
  const savedRef=useRef(null),scopeRef=useRef(null),active=useRef(true);
  const mailAccepted=mailStatus==='accepted';
  const [requestRevision,refreshRequest]=useState(0);
  const [requestStatus,setRequestStatus]=useState('pending'),[savingEarly,setSavingEarly]=useState(false);
  const earlyLock=useRef(false);
  const queue=workflowFor(client);
  useSyncExternalStore(queue?.subscribe||noop,queue?.snapshot||emptySnapshot,emptySnapshot);
  const queued=lumperAnswerCommand(queue,load,stop);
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
    savedRef.current=null;scopeRef.current=null;setRequestStatus('pending');setSaved(null);setStatus('loading');setProblem('');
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
      if(report&&!retainImage(local,report))await stopDocumentStore.removeDraft(scope).catch(()=>{});
    })().catch(e=>{if(live){setStatus('error');setProblem(e.message||'Could not check lumper. Retry.');}});
    return ()=>{live=false;active.current=false;};
  },[client,load.id,stop.key,stop.workflowRouteVersion,stop.workflowDriverVersion,retry]);
  // Saving or reopening a receipt must never send a separate reimbursement email.
  // Read the server's receipt again when the Finish packet is acknowledged.
  useEffect(()=>{
    if(saved?.payer!=='carrier'||saved.load_id!==load.id||saved.stop_key!==stop.key)return;
    let live=true;
    readLumperRate(client,load.id).then(state=>{
      if(!live)return;
      const request=state.requests.find(r=>r.stop_key===stop.key);
      setRequestStatus(request?.status||'missing');
    }).catch(()=>{if(live)setRequestStatus('unavailable');});
    return ()=>{live=false;};
  },[client,load.id,stop.key,saved,done,mailAccepted,requestRevision]);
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
  async function persist(){
    const existing=lumperAnswerCommand(queue,load,stop);
    if(existing){
      if(['blocked','review'].includes(existing.state))throw Error(existing.lastError||'Ask dispatch to verify the lumper answer.');
      return existing.result||pendingAnswer(existing);
    }
    if(savedRef.current)return savedRef.current;
    if(done)return null; // Historical, already completed deliveries remain untouched.
    if((status!=='ready'&&!(offline&&canSaveOffline(form)))||!deliveryLumperReady(form)||preparing)throw Error('Complete the lumper question before finishing delivery.');
    if(scopeRef.current){
      await verifyDocumentQueueScope(client,scopeRef.current);
      // Save the complete recovery copy first; a failed network request is retryable.
      await stopDocumentStore.saveDraft(scopeRef.current,form);
    }
    // A queued answer follows the original POD and precedes any mail and Finish.
    // Keep the original scan on the phone until the server acknowledges it.
    if(queue&&scopeRef.current&&form.payer==='broker'){
      const command=await queueBrokerPaid(queue,load,stop,form);
      if(!form.file)await stopDocumentStore.removeDraft(scopeRef.current).catch(()=>{});
      return command.result||pendingAnswer(command);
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
    if(scopeRef.current&&!retainImage(form,report))await stopDocumentStore.removeDraft(scopeRef.current).catch(()=>{});
    return report;
  }
  async function saveEarly(){
    if(earlyLock.current||form.payer!=='carrier'||!deliveryLumperReady(form)||preparing||savedRef.current)return;
    earlyLock.current=true;setSavingEarly(true);setProblem('');
    try{await persist();}catch(e){if(active.current)setProblem(e.message||'Could not save the receipt. Retry.');}
    finally{earlyLock.current=false;if(active.current)setSavingEarly(false);}
  }
  const displayed=queued?.result||saved||(localOnly?pendingAnswer(queued):null);
  return {form,saved:displayed,status,preparing:preparing||savingEarly,problem,done,held,ready:!held&&(done||Boolean(displayed)||
    ((status==='ready'||(offline&&canSaveOffline(form)))&&!preparing&&!savingEarly&&deliveryLumperReady(form))),saveEarly,
    dirty:!displayed&&!done&&Boolean(form.hasLumper),update,select,persist,requestStatus,refreshRequest:()=>refreshRequest(n=>n+1),retry:()=>reload(n=>n+1)};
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
  if(saved?.pendingSync)return <small role="status">{saved.payer==='broker'?'Broker paid':'No lumper'} · Saved on this phone · Waiting for sync</small>;
  if(saved)return <div className={ui.simpleStop}><strong>✓ Lumper · {saved.payer==='none'?'No lumper':saved.payer==='broker'?'Broker paid':'We paid'}</strong>
    {saved.document_id&&<small>${decimal(saved.amount_cents)} · Receipt saved for invoice</small>}
    {saved.payer==='carrier'&&<><small>{requestText[model.requestStatus]||'Revised rate request pending'}</small>
      {model.requestStatus!=='accepted'&&<button type="button" disabled={disabled} onClick={model.refreshRequest}>Refresh request status</button>}</>}</div>;
  const locked=disabled||preparing||!['ready','offline'].includes(status);
  const pick=e=>{const file=e.currentTarget.files?.[0];e.currentTarget.value='';void select(file);};
  return <section className={css.wrap+' '+ui.stopLumper} aria-label="Delivery lumper">
    <h4>Any lumper fee?</h4>
    {status==='loading'&&<small role="status">Checking delivery report…</small>}
    {status==='offline'&&<small role="status">Offline · No lumper and Broker paid can sync later. Reconnect to file a receipt for We paid.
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
      {form.payer==='broker'&&<small>Broker paid · No amount or receipt needed.</small>}
      {form.payer==='carrier'&&<>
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
      <small>Finish includes this receipt and the revised RateCon request with the POD. Saving here only stores the receipt.</small>
      <button type="button" className={css.primary} disabled={locked||status==='offline'||!deliveryLumperReady(form)} onClick={model.saveEarly}>Save receipt</button>
      </>}
    </>}
    {problem&&<small role="alert" data-tone="amber">{problem}</small>}
    {!model.ready&&status==='ready'&&<small data-tone="amber">Complete this question before Finish.</small>}
  </section>;
}
