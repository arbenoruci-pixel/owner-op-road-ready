'use client';

import StopBrokerTeam from './StopBrokerTeam.jsx';
import HandlingActions from './HandlingActions.jsx';
import driverUI from './driverActions.module.css';

import React,{useCallback,useEffect,useRef,useState} from 'react';
import {pickupOffice,pickupPacketMessage} from '../../supabase/functions/rr-pickup-packet/message.js';
import {pickupDraft,pickupFiles,pickupKinds,pickupMailStatus,pickupReceiptCoverage,pickupReceiptSelection,
  reconcilePickupMail,recordManualPickup,rememberPickup,selectedPacket,submitPickup} from './pickupWizard.js';
import {stopArrivalTime} from './stopGuide.js';
import {confirmOfficeBol} from './manualPickup.js';
import {loadOriginal} from './portalData.js';
import {FiledOriginalPreview} from './PickupBol.jsx';
import PickupWizardFiles from './PickupWizardFiles.jsx';
import PickupThumbnail from './PickupThumbnail.jsx';
import {arrivalTemperatureHint,isArrivalPhoto,needsArrivalTemperaturePhoto} from './arrivalTemperature.js';
import {photoMailState} from './reeferPhotoMail.js';
import {requestWithDeadline} from './operatorRequestDeadline.js';
import PickupBolNotice from './PickupBolNotice.jsx';
import {pendingStopFinish} from './stopFinish.js';
import StopFinishStatus,{useStopFinish} from './StopFinishStatus.jsx';
import StopWizardSteps from './StopWizardSteps.jsx';
import StopWorkflowStatus from './StopWorkflowStatus.jsx';
import StopDocumentCheck from './StopDocumentCheck.jsx';
import {deriveStopWorkflow} from './stopWorkflow.js';
import {readStopDocumentRecovery} from './pendingStopDocuments.js';
import {workflowFor,localStopDocuments,mergeStopDocuments,queueStopMail,queuedStopMail,changeLocalDocumentCategory,localPickupMailContext} from './operatorWorkflowDocuments.js';
import ui from './pickupWizard.module.css';

const waiting=state=>['preparing','sending','review','unknown'].includes(state);
const manualMail=mail=>['manual','office_manual'].includes(mail?.source);
const sentLabel=source=>({manual:'BOL marked sent manually',office_manual:'BOLs marked sent by dispatch','demo-office':'Test accepted for sending'})[source] || 'Email accepted for sending';

// The upload starts delivery on the server. This view only reads receipts.
function ReeferPhotoList({client,loadId,stopKey,photos,blocked,onPreview,reload}) {
  const scope=JSON.stringify([loadId,stopKey,photos.map(({id,serverId,localId,sha256,pendingSync,localOnly})=>
    ({id,serverId,localId,sha256,pendingSync,localOnly}))]);
  const [last,setLast]=useState(null);
  const [revision,setRevision]=useState(0);
  const rows=last?.scope===scope && last.client===client ? last.rows : undefined;
  useEffect(()=>{
    const items=JSON.parse(scope)[2];
    const pending=items.filter(doc=>photoMailState(doc).state==='local');
    // A local ID is never evidence of submission. Re-read the saved files
    // when this stop's upload obtains a server ID, even with the screen open.
    const queue=pending.length && workflowFor(client);
    const seen=new Set();
    function checkUploads(){
      const commands=queue?.forStop?.(loadId,stopKey)||[];
      for(const op of commands)if(op.kind==='document' && op.state==='confirmed' &&
        !seen.has(op.requestId) && pending.some(doc=>doc.id===op.requestId)){
        seen.add(op.requestId);reload();
      }
    }
    const unsubscribe=queue?.subscribe?.(checkUploads);
    if(queue)checkUploads();
    if(pending.length===items.length)return unsubscribe;
    let closed=false,reading=false,timer,count=0;
    const cancel=new AbortController();
    async function read(){
      if(closed||reading||document.visibilityState==='hidden')return;
      clearTimeout(timer);
      reading=true;
      try{
        if(navigator.onLine===false)throw Error();
        const {data,error}=await requestWithDeadline(signal=>{
          const query=(client.networkClient||client).rpc('rr_reefer_photo_status',{p_load_id:loadId,p_stop_key:stopKey});
          return query.abortSignal?.(signal) || query;
        },{timeoutMs:10000,signal:cancel.signal});
        if(closed)return;
        if(error||!Array.isArray(data))throw Error();
        setLast({scope,client,rows:data});
        const waiting=items.some(doc=>['queued','sending'].includes(photoMailState(doc,data).state));
        if(waiting&&count<20)timer=setTimeout(read,count++<5?3500:12000);
      }catch{
        if(!closed)setLast({scope,client,rows:null});
      }finally{reading=false;}
    }
    const resume=()=>{count=0;void read();};
    void read();
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('online',resume);
    return ()=>{closed=true;cancel.abort();clearTimeout(timer);unsubscribe?.();
      document.removeEventListener('visibilitychange',resume);window.removeEventListener('online',resume);};
  },[scope,client,loadId,stopKey,revision,reload]);
  return <>
    <div className={ui.reeferPhotos} aria-live="polite">
      {photos.map((doc,index)=>{
        const {label,state,recipient}=photoMailState(doc,rows);
        return <button type="button" key={doc.id} disabled={blocked} onClick={()=>onPreview(doc)}
          aria-label={'View temperature photo '+(index+1)+' · '+label+(recipient?' · '+recipient:'')}>
          <PickupThumbnail client={client} doc={doc} file={doc.file}/>
          <span>Photo {index+1}<small data-mail={state}>{label}</small>
            {recipient&&<small>{recipient}</small>}</span>
        </button>;
      })}
    </div>
    <button className={ui.reeferRefresh} type="button" disabled={blocked}
      onClick={()=>{reload();setRevision(n=>n+1);}}>Refresh email status</button>
  </>;
}

function Receipt({mail,zone}) {
  return <div role="status" className={ui.receipt}>
    <strong>✓ {sentLabel(mail.source)}</strong>
    {mail.recipient && <span>{mail.recipient}</span>}
    {['app','outlook'].includes(mail.source) && mail.cc && <span>CC · {mail.cc}</span>}
    <small>{[mail.sentAt && stopArrivalTime(mail.sentAt,zone),mail.count>0 && mail.count+(mail.count===1?' file':' files'),
      mail.parts>1 && mail.parts+' emails', ['app','outlook'].includes(mail.source) && 'Office copied'].filter(Boolean).join(' · ')}</small>
    <small>{manualMail(mail)?'Manual confirmation saved. Broker receipt is unconfirmed.':'Broker receipt is unconfirmed.'}</small>
  </div>;
}

function Routing({mail,parts,demo,testMail}) {
  const part=(mail.sentParts||0)+1;
  const msg=pickupPacketMessage(mail.loadNumber,mail.awaitBrokerOk,part,parts);
  if (testMail) return <>
    <dl className={ui.routing}><dt>To</dt><dd>{pickupOffice}</dd></dl>
    <details className={ui.message}><summary>Preview email{parts>1 && ' '+part+' of '+parts} · Narta only</summary>
      <strong>[TEST] {msg.subject}</strong><p>MyLoad practice only. This is a test of Pickup 1. No action is required. Any attachments are for practice only.{'\n\n'}{msg.body}</p>
    </details>
  </>;
  return <>
    <dl className={ui.routing}>
      <dt>From</dt><dd>{demo?'Demo office':'Narta Express'}<small>{demo?'demo@example.test':pickupOffice}</small></dd>
      <dt>To</dt><dd>{mail.recipient}</dd>
      <dt>CC</dt><dd>{mail.cc}</dd>
    </dl>
    <details className={ui.message}><summary>Preview email{parts>1 && ' '+part+' of '+parts} · {demo?'Simulation only':'Office copy included'}</summary>
      <strong>{msg.subject}</strong><p>{msg.body}</p>
    </details>
  </>;
}

export default function PickupWizard({client,load,stop,label,office=false,onChanged,onReceipt,onPoSubmit,transportFile,onFilePicked,detentionCheckIn,demoSamples,refreshKey=0}) {
  const demo=client?.demoPickup===true;
  const compact=!office;
  const driver=compact&&!demo;
  const testMail=demo && client.testMail===true;
  const progress=stop.terminalProgress || {};
  const key='rr:pickup:'+load.id+':'+stop.key+':'+(office?'office':'driver');
  const [initial]=useState(()=>demo?{step:2,exclude:[]}:pickupDraft(key));
  const [immediate,setImmediate]=useState({});
  const checkedIn=progress.checkedInAt || immediate.terminalProgress?.checkedInAt;
  const handled=progress.handledAt || immediate.terminalProgress?.handledAt;
  const cleared=progress.brokerOkAt || immediate.terminalProgress?.brokerOkAt;
  const completion=useStopFinish(office||stop.pickupReopened?null:workflowFor(client),load,stop);
  const done=!completion.waiting && !!(stop.doneAt || immediate.doneAt || completion.confirmed);
  const reopened=Boolean(stop.pickupReopened);
  const [step,setStep]=useState(()=>done && !reopened ? 4 : reopened ? 2 : handled ? (compact&&initial.step===3?2:initial.step) : 1);
  const [summary,setSummary]=useState(done && !reopened || completion.waiting);
  const [allDocs,setDocs]=useState([]);
  // Pre-check-in evidence stays with this stop, outside the loading packet.
  const docs=allDocs.filter(doc=>!isArrivalPhoto(doc));
  const arrivalPhotos=allDocs.filter(isArrivalPhoto);
  const requestTemperature=compact && !demo && !!stop.arrivedAt && !done && !reopened &&
    !handled && needsArrivalTemperaturePhoto(load,stop);
  const [excluded,setExcluded]=useState(()=>new Set(initial.exclude));
  const [fileState,setFileState]=useState('loading');
  const [mail,setMail]=useState({status:'checking'});
  const [refresh,setRefresh]=useState(0);
  const [busy,setBusy]=useState('');
  const [uploading,setUploading]=useState(false);
  const [checkingDocument,setCheckingDocument]=useState(false);
  const [pendingFiles,setPendingFiles]=useState(0);
  const [reviewStamp,setReviewStamp]=useState(initial.reviewKey||'');
  const [recoveryChecked,setRecoveryChecked]=useState(demo);
  const [recoveryError,setRecoveryError]=useState('');
  const [recoveryRevision,setRecoveryRevision]=useState(0);
  const [launchScan,setLaunchScan]=useState(false);
  const [confirm,setConfirm]=useState('');
  const [preview,setPreview]=useState(null);
  const [error,setError]=useState('');
  const [skip,setSkip]=useState(false);
  const [manualId,setManualId]=useState('');
  const root=useRef(null),lock=useRef(false),mounted=useRef(true),check=useRef(0),fileChanges=useRef(0);
  const blocked=!!(busy || uploading || checkingDocument || preview || !recoveryChecked);
  const refreshBlocked=useRef(false),pendingRefresh=useRef(false),parentRefresh=useRef(refreshKey);
  refreshBlocked.current=blocked || !!confirm;
  const interacting=useRef(false);
  const sent=mail.status==='accepted';
  const queued=mail.status==='queued';
  const partial=!sent && mail.sentParts>0;
  const frozen=partial || queued ? (mail.documentIds || []) : null;
  const packet=selectedPacket(docs,excluded,frozen,demo||sent||queued||partial);
  const {complete:covered,uncovered:unsentExtras}=pickupReceiptCoverage(packet.files,mail);
  const missingRequired=manualMail(mail)?unsentExtras.filter(doc=>doc.kind==='bol'):unsentExtras;
  const receiptComplete=covered && packet.hasBol && !packet.issue;
  const receiptSelection=sent && !receiptComplete ? pickupReceiptSelection(docs,mail) : null;
  const manualSelection=manualId && packet.files.some(doc=>doc.id===manualId && doc.kind==='bol')
    ? pickupReceiptSelection(docs,{status:'accepted',source:'manual',documentIds:[manualId]}) : null;
  const required=!!stop.terminalRules?.sendDocument;
  const approval=!!(stop.terminalRules?.awaitBrokerOk || mail.awaitBrokerOk) && !cleared && !done;
  const canFinish=!office || reopened;
  const officeCompletion=office && !demo && !done && !reopened;
  const officeReady=officeCompletion && checkedIn && handled && sent && receiptComplete && packet.hasBol && fileState==='ready' && !approval && recoveryChecked && !recoveryError && !pendingFiles;
  const showRelease=approval && !office && (receiptComplete || skip);
  const canSend=['ready','retry'].includes(mail.status) && mail.recipient && mail.cc;
  const showReceipt=sent && step===4;
  const checking=mail.status==='checking';
  const stale=waiting(mail.status);
  // Waiting for a gallery refresh must not hold a fully saved local packet.
  // The verified recipient is still required and the queue checks the exact
  // document IDs, assignment and clearance again before sending.
  const localPacketReady=driver && step===2 && !done && !reopened && !!handled &&
    fileState==='loading' && !!workflowFor(client) && canSend && !partial && packet.hasBol &&
    mail.loadNumber===load.load_number && packet.files.every(doc=>
      doc.localId && doc.workflowRequestId===doc.localId && doc.load_id===load.id && doc.stopKey===stop.key &&
      doc.is_ready===true && doc.file instanceof Blob && doc.file.size>0 && /^[a-f0-9]{64}$/i.test(doc.sha256)) &&
    (stop.bolFiles||[]).every(f=>docs.some(doc=>doc.id===f.id||doc.serverId===f.id));
  const filesReady=fileState==='ready'||localPacketReady;
  const packetReviewKey=JSON.stringify([load.id,stop.key,packet.files.map(doc=>[doc.id,doc.sha256||'',doc.attachment_kind]),mail.recipient||'',mail.cc||'']);
  const reviewed=receiptComplete || partial || reviewStamp===packetReviewKey;
  const workflow=deriveStopWorkflow({kind:'pickup',office,checkedIn,handled,done,fileState:filesReady?'ready':fileState,fileCount:packet.files.length,
    hasRequiredFile:packet.hasBol,pendingFiles,mailStatus:sent&&manualMail(mail)?'manual':mail.status,
    reviewed,needsClearance:approval,unsentExtras:missingRequired.length,busy,step,emailWaived:skip});
  const pendingChanged=useCallback(value=>setPendingFiles((value?.count||0)+(value?.scannerPages>0?1:0)),[]);
  useEffect(()=>{
    if(demo){setRecoveryChecked(true);return;}
    let current=true;setRecoveryChecked(false);setRecoveryError('');
    readStopDocumentRecovery(client,load,stop,'pickup').then(saved=>{
      if(!current)return;
      setPendingFiles(saved.pendingFiles+(saved.scannerPages>0?1:0));
      if(saved.hasPending){
        setSummary(false);setStep(saved.arrivalPhotosOnly&&requestTemperature?1:2);setReviewStamp('');
        setPendingFiles(saved.pendingFiles+(saved.scannerPages>0?1:0));
        // Recovery may run under a collapsed load or stop. Keep the saved scan
        // available through Resume; only the driver's action opens its modal.
      }
      setRecoveryChecked(true);
    }).catch(()=>{if(current){setRecoveryChecked(true);setRecoveryError('Could not check this phone for unfinished pickup documents. Retry recovery before finishing.');}});
    return()=>{current=false;};
  },[client,load.id,stop.key,demo,recoveryRevision]);
  const reload=useCallback(()=>{
    // Returning from the camera or receiving a dispatch update must not replace
    // an open scan, upload, preview or confirmation. Refresh once it is safe.
    if (refreshBlocked.current || lock.current || document.visibilityState==='hidden') {
      pendingRefresh.current=true;
      return;
    }
    pendingRefresh.current=false;
    setRefresh(n=>n+1);
  },[]);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;++check.current;};},[]);
  useEffect(()=>{
    if (parentRefresh.current===refreshKey) return;
    parentRefresh.current=refreshKey;
    reload();
  },[refreshKey,reload]);
  useEffect(()=>{
    if (!blocked && !confirm && pendingRefresh.current) reload();
  },[blocked,confirm,reload]);
  useEffect(()=>{
    if (demo) return;
    const resume=()=>{if (document.visibilityState!=='hidden') reload();};
    document.addEventListener('visibilitychange',resume);
    window.addEventListener('online',resume);
    return ()=>{
      document.removeEventListener('visibilitychange',resume);
      window.removeEventListener('online',resume);
    };
  },[demo,reload]);
  useEffect(()=>{
    const version=++check.current;
    if (refreshBlocked.current || lock.current) {pendingRefresh.current=true;return;}
    const fileVersion=fileChanges.current;
    setFileState('loading');
    if (handled || done) setMail(previous=>previous.status==='accepted'?previous:{status:'checking'});
    // Use one revision for both reads so a late file list cannot restore an old
    // selection while the driver is saving or sending a newer packet.
    const local=localStopDocuments(client,load,stop,'pickup').catch(()=>[]);
    const address=handled || done ? pickupMailStatus(client,load.id,stop.key) : Promise.resolve(null);
    // A reviewed local BOL can be used as soon as the scoped recipient
    // becomes available. Never guess an address or release a held send.
    if(driver&&handled&&!done&&!reopened&&workflowFor(client)){
      // File selection may change while the camera is open. Resolve the
      // address independently, never an earlier revision of the selection.
      void address.then(result=>{
        if(!mounted.current||version!==check.current||lock.current)return;
        const server=localPickupMailContext(client,result,{handled:true});
        if(!server?.recipient||!server.cc||!['ready','retry'].includes(server.status)||server.sentParts||
           queuedStopMail(client,load.id,stop.key,'pickup'))return;
        setMail(prev=>reconcilePickupMail(prev,null,server));
      }).catch(()=>{});
    }
    Promise.all([
      Promise.resolve().then(()=>client.rpc('rr_pickup_attachments',{p_load_id:load.id,p_stop_key:stop.key})).catch(()=>({error:true})),
      address,local,
    ]).then(([files,result,localFiles])=>{
      if (!mounted.current || version!==check.current) return;
      if (refreshBlocked.current || lock.current) {pendingRefresh.current=true;return;}
      if (fileChanges.current!==fileVersion) {reload();return;}
      if ((files?.error || !Array.isArray(files?.data)) && !localFiles.length) setFileState('error');
      else {
        setDocs(prev=>pickupFiles(load.id,mergeStopDocuments(prev,[...(Array.isArray(files?.data)?files.data:[]),...localFiles])));
        setFileState('ready');
      }
      const savedMail=queuedStopMail(client,load.id,stop.key,'pickup');
      if (savedMail || result) {
        // A failed check cannot erase an acknowledged send. A fresh accepted
        // receipt can include paperwork that dispatch submitted afterwards.
        const server=localPickupMailContext(client,result,{handled:!!handled});
        const latest=reconcilePickupMail(null,savedMail,server);
        setMail(prev=>reconcilePickupMail(prev,savedMail,server));
        if ((latest?.sentParts>0 || latest?.status==='queued') && !done && !interacting.current && !reopened) setStep(4);
      }
    });
    return ()=>{++check.current;};
  },[client,load.id,stop.key,handled,done,refresh,reload]);
  useEffect(()=>{
    if (demo) return;
    if (summary) rememberPickup(key,null,excluded);
    else if (step>1) rememberPickup(key,step,excluded,reviewStamp);
  },[key,step,summary,excluded,demo,reviewStamp]);
  useEffect(()=>{
    if(completion.waiting&&!pendingFiles&&!recoveryError){setSummary(true);setStep(4);}
  },[completion.waiting,pendingFiles,recoveryError]);
  function go(n,scan=false) {
    if (blocked) return;
    if(n===4&&step===3)setReviewStamp(packetReviewKey);
    setLaunchScan(scan);
    interacting.current=true;setError('');setConfirm('');setSkip(false);setSummary(false);setStep(n);
    requestAnimationFrame(()=>{
      if (!root.current) return;
      root.current.focus({preventScroll:true});
      root.current.scrollIntoView({block:'start',behavior:'instant'});
    });
  }
  function confirmLoaded(scan){
    if(!driver||blocked||!checkedIn||handled||done||reopened)return;
    return act('Saving loading time…',async()=>{
      const saved=await record('handled');
      if(!saved.terminalProgress?.handledAt)throw Error('Refresh to verify the loading time.');
      if(mounted.current){go(2,scan);onChanged?.();}
    });
  }
  function toggle(id) {
    setExcluded(prev=>{const next=new Set(prev); if (next.has(id)) next.delete(id);else next.add(id);return next;});
  }
  function savedFile(doc,{recovering=false}={}) {
    ++fileChanges.current;
    setDocs(prev=>pickupFiles(load.id,mergeStopDocuments(prev,[doc])));
    // Re-adding a removed file can return the existing document ID.
    if (recovering || sent || queued || partial || stale) return;
    setExcluded(prev=>{
      if (!prev.has(doc.id)) return prev;
      const next=new Set(prev);
      next.delete(doc.id);
      return next;
    });
  }
  async function changeCategory(doc,kind){
    if (kind===doc.attachment_kind || sent || queued || partial || stale || checking) return;
    await act('Saving file type…',async()=>{
      if(doc.localId && workflowFor(client)) {
        savedFile(await changeLocalDocumentCategory(client,load,stop,doc,kind));return;
      }
      const {data,error:failure}=await client.rpc('rr_pickup_attachment_reclassify',{
        p_load_id:load.id,p_stop_key:stop.key,p_document_id:doc.id,p_kind:kind,p_expected_kind:doc.attachment_kind,
      });
      if (failure || data?.id!==doc.id || data?.load_id!==load.id || data?.attachment_kind!==kind){
        reload();
        throw Error(failure?.message || 'Could not confirm the file type. Refresh the files and try again.');
      }
      savedFile(data);
    });
  }
  async function act(name,run,finishingScan=false) {
    if (lock.current || busy || checkingDocument || preview || (uploading && !finishingScan)) return;
    lock.current=true;setBusy(name);setError('');
    try { await run(); }
    catch (e) { if (mounted.current) setError(e.message || 'Refresh the pickup and try again.'); }
    finally { lock.current=false; if (mounted.current) setBusy(''); }
  }
  async function verifyRecoveredDocuments(){
    if(demo)return;
    const saved=await readStopDocumentRecovery(client,load,stop,'pickup');
    if(saved.hasPending){
      if(mounted.current){setSummary(false);setStep(2);setReviewStamp('');setPendingFiles(saved.pendingFiles+(saved.scannerPages>0?1:0));}
      throw Error('Unfinished documents are saved on this phone. Resume or review them in Files before finishing.');
    }
  }
  async function record(action,officeConfirmed=false,dependencies=[]) {
    if(action==='complete'&&(!recoveryChecked||recoveryError||pendingFiles))throw Error('Recover or review the unfinished documents before finishing this pickup.');
    if(action==='complete')await verifyRecoveredDocuments();
    if (office && !(action==='complete' && officeConfirmed && confirm==='office-complete' && officeReady)) {
      throw Error('Confirm the driver has completed this pickup first.');
    }
    const durableWorkflow=workflowFor(client);
    const document=action.startsWith('sent:')?docs.find(doc=>doc.id===action.slice(5)):null;
    const {data,error}=durableWorkflow && !office ? {data:await durableWorkflow.record(load.id,stop.key,action,{
      dependencies,basis:{...stop,...immediate,terminalProgress:{...progress,...immediate.terminalProgress}},
      payload:{...((action==='broker_ok'||action.startsWith('sent:'))&&{confirmed:true}),
        ...(document?.workflowRequestId&&{documentRequestId:document.workflowRequestId})},
    })} : await client.rpc('rr_driver_terminal_step',{p_load_id:load.id,p_stop_key:stop.key,p_action:action});
    if (error || data?.key!==stop.key || (action==='complete' && !data.doneAt && (office || !pendingStopFinish(durableWorkflow,load.id,stop,data)))) {
      throw Error(error?.message || 'Could not verify this step. Refresh the pickup.');
    }
    if (mounted.current) {setImmediate(data);setConfirm('');}
    return data;
  }
  async function finish(receipt) {
    if (['accepted','queued'].includes(receipt?.status) && (packet.issue || !packet.hasBol || !pickupReceiptCoverage(packet.files,receipt).complete)) {
      throw Error('Ask dispatch to check the selected files outside the pickup email receipt.');
    }
    if(!recoveryChecked||recoveryError||pendingFiles)throw Error('Recover or review the unfinished documents before finishing this pickup.');
    await verifyRecoveredDocuments();
    if(!demo && packet.hasBol && (reopened || !receipt || receipt.source==='manual'))onPoSubmit?.();
    if (reopened) {
      const durableWorkflow=workflowFor(client);
      if(durableWorkflow&&!office)await durableWorkflow.record(load.id,stop.key,'pickup_close',{basis:{...stop,...immediate}});
      else {
        const {data,error}=await client.rpc('rr_pickup_loading',{p_load_id:load.id,p_stop_key:stop.key,p_open:false});
        if (error || data!==true) throw Error('Files saved. Refresh to finish this pickup.');
      }
    } else if (!done && !office) {
      const queuedId=receipt?.status==='queued'?receipt.requestId:null;
      if(receipt?.status==='queued'&&!queuedId)throw Error('BOL saved. Check the email status before finishing.');
      await record('complete',false,queuedId?[queuedId]:[]);
    }
    if (!mounted.current) return;
    setConfirm('');setSummary(true);setStep(4);
    if (!demo) rememberPickup(key,null,excluded);
    if (receipt?.status==='accepted') onReceipt?.(sentLabel(receipt.source));
    onChanged?.();
  }
  async function send(fromDocuments=false) {
    const direct=fromDocuments===true;
    if (!canSend || packet.issue || !filesReady || sent || queued || recoveryError || pendingFiles ||
      (direct?(!compact||step!==2||(!handled&&!done)):step!==4||!reviewed)) return;
    await act(workflowFor(client)&&!office?'Saving pickup…':'Sending…',async()=>{
      if(!recoveryChecked)throw Error('Check saved paperwork before sending.');
      await verifyRecoveredDocuments();
      if(direct){
        // Finish is the driver's approval of the visible files and assigned recipient.
        // Save the exact review before queueing the existing immutable mail request.
        setReviewStamp(packetReviewKey);
        if(!driver)setStep(4);
        if(!demo)rememberPickup(key,4,excluded,packetReviewKey);
      }
      ++check.current;
      pendingRefresh.current=true;
      if(!demo && packet.hasBol)onPoSubmit?.();
      const result=workflowFor(client)&&!office ? await queueStopMail(client,{load,stop,purpose:'pickup',review:mail,files:packet.files,
        finishBasis:!done&&!reopened&&!approval&&canFinish&&packet.hasBol&&handled
          ?{...stop,...immediate,terminalProgress:{...progress,...immediate.terminalProgress}}:null}) : await submitPickup(client,load.id,stop.key,mail,packet.files,(part,parts)=>{
        if (mounted.current && parts>1) setBusy('Sending '+part+' of '+parts+'…');
      },{refresh:true});
      if (!mounted.current) return;
      setMail(result);
      if(result.finishRequestId){
        setConfirm('');setSummary(true);setStep(4);
        if(!demo)rememberPickup(key,null,excluded);
        onChanged?.();return;
      }
      if(driver&&direct)setStep(4);
      if (['accepted','queued'].includes(result.status) && !approval && canFinish) await finish(result);
    });
  }
  async function finishDocuments(){
    if(blocked || !compact || !filesReady || !packet.hasBol ||
        (!handled&&!done) || recoveryError || pendingFiles)return;
    if(receiptComplete && !approval && canFinish){
      await act('Finishing…',()=>finish(mail));return;
    }
    if(canSend && !sent && !queued && !packet.issue && !(driver&&partial)){
      await send(true);return;
    }
    // Exceptions retain their original workflow and safe reconciliation.
    // Do not resend a previous or uncertain packet.
    setReviewStamp(packetReviewKey);
    go(4);
  }
  function nextOrFinish(receipt) {
    if (approval) { setSkip(!receipt);setConfirm(''); }
    else return finish(receipt);
  }
  function previewFile(doc) {
    void act('Opening…',async()=>{
      const blob=doc.file || await loadOriginal(client,doc);
      if (mounted.current) setPreview({blob,name:doc.file_name});
    });
  }
  const primary=(text,click,disabled=false)=><button type="button" className={ui.primary} data-primary-stop-action=""
    disabled={blocked||disabled} onClick={click}>{busy || text}</button>;
  const back=(n=driver&&step===4?2:step-1)=><button type="button" className={ui.back} disabled={blocked} onClick={()=>confirm?setConfirm(''):go(n)}>Back</button>;
  const retry=<button type="button" disabled={blocked} onClick={reload}>Check send status</button>;
  const warning=<div className={ui.warn} role="status">
    {mail.status==='review' || mail.status==='unknown' ? (testMail ? 'Check Narta’s inbox. This test email may have been sent.' :
      'Check the email status with dispatch before trying again.') :
      mail.status==='unavailable' ? mail.reason || 'Ask dispatch to verify the broker and driver.' : 'Checking email submission…'}
    {retry}
  </div>;
  const time=checkedIn && (detentionCheckIn || checkedIn);
  const arrivalNotice=stop.brokerArrivalNotice;
  const driverAction=receiptComplete ? (approval?'Confirm broker clearance':'Finish pickup') :
    checking&&packet.hasBol ? 'Checking recipient…' :
    packet.hasBol&&(!canSend||partial||packet.issue) ? 'Review pickup email' :
    approval ? 'Send for broker approval' : 'Finish & send';
  const brokerTeam=!demo&&!summary&&<StopBrokerTeam client={client} loadId={load.id} stop={stop} event={step===1?'arrival':'finish'}/>;
  const arrivalDetails=<>
    {stop.arrivedAt && <small className={compact?ui.confirmed:undefined}>✓ Arrival saved · {stopArrivalTime(stop.arrivedAt,stop.zone)}</small>}
    {arrivalNotice==='submitted'&&compact&&<small className={ui.confirmed}>✓ Broker arrival email submitted</small>}
    {arrivalNotice==='queued'&&compact&&<small>Broker arrival email queued</small>}
  </>;
  const canAddTemperature=requestTemperature && step===1 && !summary && !completion.waiting;
  const temperatureHint=canAddTemperature && arrivalTemperatureHint(load,stop);
  const temperatureCard=(canAddTemperature || arrivalPhotos.length>0) && (
    <section className={ui.reefer} aria-label="Reefer temperature photo">
      <div className={ui.reeferTitle}>
        <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
          <path d="M9 14V5a3 3 0 1 1 6 0v9a5 5 0 1 1-6 0ZM12 9v9m6-13h3m-3 4h2"/><circle cx="12" cy="18" r="1.3"/>
        </svg>
        <strong>Reefer temperature</strong>
        {canAddTemperature&&<small>Before pickup</small>}
      </div>
      {temperatureHint&&<small className={ui.reeferLimit}>{temperatureHint}</small>}
      {canAddTemperature&&<>
        <small>Photograph the display with the setpoint and box temperature.</small>
        <small>MyLoad automatically emails each photo to the assigned broker after it syncs.</small>
        {recoveryChecked&&<PickupWizardFiles key="temperature" client={client} kind="temperature"
          load={load} stop={stop} docs={arrivalPhotos} compact onSaved={savedFile} onBusy={setUploading}
          onPendingChange={pendingChanged} disabled={!!busy||!!preview||!!checkingDocument}/>}
      </>}
      {arrivalPhotos.length>0&&<ReeferPhotoList client={client} loadId={load.id} stopKey={stop.key}
        photos={arrivalPhotos} blocked={blocked} onPreview={previewFile} reload={reload}/>}
    </section>
  );
  const reviewFiles=<section className={ui.review} aria-label="Email attachments">
    <strong>{packet.files.length} selected · {packet.bytes<100000?Math.ceil(packet.bytes/1000)+' KB':(packet.bytes/1000000).toFixed(2)+' MB'}</strong>
    {partial ? <small className={ui.hint} role="status">{mail.sentParts} of {mail.parts} emails submitted. Only the remaining parts will go out.</small>
      : packet.parts>1 && <small className={ui.multipart}>Existing selection · {packet.parts} emails</small>}
    <div className={ui.reviewRows}>{(partial?packet.files:docs).map(doc=><div key={doc.id}>
      <input type="checkbox" checked={partial || !excluded.has(doc.id)} disabled={blocked || stale || partial || sent || queued || step===4}
        aria-label={'Include '+doc.file_name} onChange={()=>toggle(doc.id)}/>
      <button type="button" disabled={blocked} onClick={()=>previewFile(doc)}><b>{compact&&doc.kind==='supporting'?'Photo':pickupKinds[doc.attachment_kind]}</b>{doc.file_name}</button>
    </div>)}</div>
    {packet.duplicates>0 && <small>Identical copies are sent once.</small>}
    {packet.issue && <small className={ui.hint}>{packet.issue}</small>}
    {!packet.hasBol && <small className={ui.hint}>Already uploaded your BOL? Go to Files and set that file’s Type to BOL.</small>}
    {unsentExtras.length>0 && <small className={ui.hint} role="status">{unsentExtras.length} selected {unsentExtras.length===1?'file is':'files are'} outside the previous email receipt. The earlier email is unchanged. Ask dispatch to review these extra files.</small>}
  </section>;
  return <section id={'rr-pickup-bol-'+load.id+'-'+stop.key} data-pickup-wizard={step} data-simple-stop={compact||undefined}
    onClickCapture={()=>{interacting.current=true;}} onChangeCapture={()=>{interacting.current=true;}}
    data-operator-update-pending={blocked || !!confirm || undefined} className={driver?ui.wizard+' '+driverUI.panel:ui.wizard} data-driver-paperwork={driver||undefined} ref={root} tabIndex={-1} aria-label={label+' paperwork'}>
    {driver&&filesReady&&<PickupBolNotice client={client} loadId={load.id} stopKey={stop.key} docs={docs} excluded={excluded} done={done}/>}
    {!recoveryChecked&&<small role="status">Checking this phone for unfinished documents…</small>}
    {recoveryError&&<div className={ui.warn} role="alert">{recoveryError}<button type="button" onClick={()=>setRecoveryRevision(n=>n+1)}>Retry document recovery</button></div>}
    {summary ? <>
      {temperatureCard}
      {completion.waiting?<StopFinishStatus label="Pickup" finish={completion} disabled={blocked} refresh={reload}/>:
        done?<strong className={ui.done}>✓ Pickup complete</strong>:<strong className={ui.hint}>Pickup saved · Completion pending</strong>}
      {!completion.waiting && fileState==='ready' && (!packet.hasBol || (!sent&&!queued) || missingRequired.length>0) && <strong className={ui.hint}>Files / email incomplete</strong>}
      {driver&&completion.waiting ? null : driver&&sent ? <details className={ui.message}><summary>{sentLabel(mail.source)}</summary><Receipt mail={mail} zone={stop.zone}/></details> :
        sent ? <Receipt mail={mail} zone={stop.zone}/> : queued ? <small role="status">Pickup and reviewed files saved. Email submission will update automatically.</small> : stale ? warning :
        <small>{checking?'Checking email…':docs.length ? docs.length+' files saved · Email not submitted' : 'No pickup files confirmed'}</small>}
      {!packet.hasBol && fileState==='ready' && <small>No file is labeled BOL. Review the saved files and correct the file type.</small>}
      {unsentExtras.length>0 && <small>{unsentExtras.length} saved files are outside the previous email receipt.</small>}
      <button type="button" className={ui.secondary} onClick={()=>go(2)}>Review pickup files &amp; email</button>
    </> : <>
      {(!driver||step>2)&&<StopWizardSteps number={stop.number} label={compact?'Pickup':label} step={step} blocked={blocked} onStep={go} completedSteps={workflow.completedSteps}
        compact={compact} place={stop.place||stop.address} loadNumber={load.load_number}/>}
      {!compact&&<StopWorkflowStatus workflow={workflow}/>}
      {!driver&&brokerTeam}
      {step===1 && <>
        {!driver&&arrivalDetails}
        {arrivalNotice==='review'&&compact&&<small className={ui.hint}>Arrival email needs office review</small>}
        {time && !driver && <small className={compact?ui.confirmed:undefined}>✓ Checked in · {stopArrivalTime(time,stop.zone)}</small>}
        {temperatureCard}
        {driver&&checkedIn&&!handled&&!done&&!reopened ? <>
          <div className={driverUI.phase}>
            <h4>Loading</h4>
            <small className={driverUI.time}>✓ Checked in <span>{stopArrivalTime(time,stop.zone)}</span></small>
          </div>
          <HandlingActions pickup blocked={blocked} busy={busy} onHandled={confirmLoaded} hasDocument={packet.hasBol}/>
        </> : <div className={compact?ui.simpleStop:undefined}>
        <h4>{!checkedIn?'Check in':handled?'Loading done':'Loading in progress'}</h4>
        {handled ? <>
          <p>Loaded · {stopArrivalTime(handled,stop.zone)}</p>
          {primary('Continue to files',()=>go(2))}
        </> : office ? <>
          <p>Waiting for the driver to confirm loading.</p>
          {primary('Add pickup files',()=>go(2))}
        </> : !checkedIn ? <>
          {!compact&&<p>Confirm check-in with the shipping office before loading.</p>}
          {primary('Confirm check-in',()=>act('Saving…',async()=>{
            const saved=await record('check_in');
            if (!saved.terminalProgress?.checkedInAt) throw Error('Refresh to verify the check-in time.');
            onChanged?.();
          }))}
        </> : <>
          {!compact&&<p>Tap when the freight is on the trailer.</p>}
          {primary('Loading done',()=>act('Saving…',async()=>{
            const saved=await record('handled');
            if (!saved.terminalProgress?.handledAt) throw Error('Refresh to verify the loading time.');
            if (mounted.current) {go(2,!compact&&!demo);onChanged?.();}
          }))}
        </>}
        </div>}
      </>}
      {step===2 && <>
        {driver&&handled&&!reopened&&!done&&<>
          <small className={driverUI.time}>✓ Loaded <span>{stopArrivalTime(handled,stop.zone)}</span></small>
          {!packet.hasBol&&!uploading&&!pendingFiles&&fileState==='ready'&&
            <strong>{docs.some(doc=>doc.kind==='bol')?'Select a BOL':'Waiting for BOL'}</strong>}
        </>}
        {!compact&&<><h4>Add pickup files</h4><p>Add your BOL, then cargo and seal photos. Every file must show as saved before review. Email is sent in step 4.</p></>}
        {reopened && <small>Adding paperwork · Original pickup times saved</small>}
        {fileState==='error' && <div role="alert" className={ui.warn}>Could not load saved files.<button type="button" onClick={reload}>Retry</button></div>}
        <PickupWizardFiles client={client} demoSamples={demo?demoSamples:undefined} kind="all" load={load} stop={stop} office={office} docs={docs}
          launchScan={launchScan} compact={compact}
          onSaved={savedFile} onBusy={setUploading} onPendingChange={pendingChanged}
          transportFile={transportFile} onFilePicked={onFilePicked} disabled={!!busy||(!compact&&queued)} readOnly={compact&&(queued||completion.waiting)}
          onCategoryChange={!demo && !completion.waiting && !sent && !queued && !partial && !stale && !checking ? changeCategory : null}
          excluded={sent?new Set():excluded} onToggle={completion.waiting||sent||queued||partial||stale||(checking && !!handled)?null:toggle}/>
        {!driver&&temperatureCard}
        {(!driver||!handled||reopened||done)&&!packet.hasBol && fileState==='ready' && <small role="status" className={ui.hint}>{compact?'Add a BOL to finish.':'BOL missing. Add it above, or change an uploaded file’s Type to BOL. Cargo and seal photos do not count as a BOL.'}</small>}
        {partial && <small>Sending has started. Only the files from your original review will go out.</small>}
        {driver ? <>
          {packet.issue&&packet.hasBol&&<small className={ui.hint}>{packet.issue}</small>}
          {completion.waiting?<StopFinishStatus label="Pickup" finish={completion} disabled={blocked} refresh={reload}/>:<>
            {packet.hasBol && !receiptComplete && canSend && !partial && !packet.issue &&
              <small className={ui.simpleNote}>{packet.files.length} {packet.files.length===1?'file':'files'} · Email to {mail.recipient} + office copy</small>}
            {receiptComplete&&<small className={ui.simpleNote}>{queued?'Email queued':sentLabel(mail.source)}</small>}
            {(!handled&&!done||packet.hasBol)&&<div className={ui.actions+' '+driverUI.finish}>{!handled&&!done
              ? primary(checkedIn?'Return to loading':'Return to check-in',()=>go(1))
              : primary(driverAction,finishDocuments,!filesReady||!packet.hasBol||checking||!!recoveryError||pendingFiles>0)}</div>}
          </>}
        </> : compact ? <>
          <small className={ui.simpleNote}>
            <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round"><rect x="2" y="5" width="20" height="14" rx="3"/><path d="m3 7 9 6 9-6"/></svg>
            <span>{mail.recipient?'To: '+mail.recipient:'Broker email: checking or unavailable'}</span></small>
          {packet.parts>1&&<small>{packet.files.length} selected files · {packet.parts} emails</small>}
          {packet.issue&&packet.hasBol&&<small className={ui.hint}>{packet.issue}</small>}
          {completion.waiting?<StopFinishStatus label="Pickup" finish={completion} disabled={blocked} refresh={reload}/>:
            <div className={ui.actions}>{primary('Finish',finishDocuments,fileState!=='ready'||!packet.hasBol||(!handled&&!done)||!!recoveryError||pendingFiles>0)}</div>}
        </> : <div className={ui.actions}>{back()}
          {primary('Review pickup',()=>go(3),fileState!=='ready' || (!handled && !done) || !!recoveryError || pendingFiles>0)}
        </div>}
        {office && !handled && !done && <small>Send opens after the driver confirms loading.</small>}
      </>}
      {step===3 && <>
        <h4>Review pickup</h4>
        <p>Check the BOL, photos and broker address. This step does not send email.</p>
        {canSend ? <Routing mail={mail} parts={packet.parts} demo={demo} testMail={testMail}/> : sent ? <Receipt mail={mail} zone={stop.zone}/> : queued ? <small role="status">Reviewed email saved. Submission will update automatically.</small> : checking ? <small role="status">Checking broker details…</small> : warning}
        {fileState==='ready' ? reviewFiles : <small role="status">Checking saved files…</small>}
        {!demo&&fileState==='ready'&&<StopDocumentCheck client={client} load={load} stop={stop} docs={packet.files} kind="bol"
          disabled={!!busy||uploading||!!preview||!recoveryChecked} onBusy={office?setCheckingDocument:undefined}/>}
        <div className={ui.actions}>{back()}{primary('Continue to finish',()=>go(4),fileState!=='ready' || !packet.hasBol)}</div>
      </>}
      {step===4 && <>
        {showReceipt && <details className={ui.message}><summary>Email submission details</summary><Receipt mail={mail} zone={stop.zone}/></details>}
        {showRelease ? <>
          <h4>Wait for broker clearance</h4>
          {confirm==='release' ? <>
            <p>Did the broker clear you to leave {stop.place || 'this pickup'}?</p>
            <div className={ui.actions}>{back()}{primary('Yes, broker approved',()=>act('Saving…',async()=>{
              await record('broker_ok');await finish(mail);
            }))}</div>
          </> : <>
            <p>Wait for approval before leaving.</p>
            {primary('Broker gave OK',()=>setConfirm('release'))}
          </>}
        </> : queued ? <>
          <h4>Pickup saved</h4>
          <p>Your reviewed files and email request are saved. Submission will update automatically.</p>
          {canFinish && receiptComplete && (!done || reopened) && primary('Finish pickup',()=>act('Saving…',()=>finish(mail)),fileState!=='ready'||!!recoveryError||pendingFiles>0)}
          <button type="button" disabled={blocked} onClick={()=>go(2)}>Review pickup files &amp; email</button>
        </> : sent ? <>
          {officeCompletion && (confirm==='office-complete' ? <>
            <h4>Confirm pickup for driver</h4>
            <p>Has the driver completed the pickup at {stop.place || 'this shipper'}? Confirm to mark the pickup complete and continue to delivery.</p>
            <div className={ui.actions}>{back()}{primary('Yes, finish pickup',()=>act('Saving…',async()=>{
              await record('complete',true);await finish(mail);
            }),!officeReady)}</div>
          </> : <>
            <small>Office confirmation · Confirm after the driver has completed this pickup.</small>
            {approval && <small>Waiting for the driver's broker-clearance confirmation.</small>}
            {fileState==='ready' && !packet.hasBol && <small>Review the saved BOL before confirming this pickup.</small>}
            {primary('Confirm pickup for driver',()=>setConfirm('office-complete'),!officeReady)}
          </>)}
          {(unsentExtras.length>0 || receiptSelection) && <div className={ui.warn} role="status">
            {unsentExtras.length>0 ? <>The receipt leaves {unsentExtras.length} selected {unsentExtras.length===1?'file':'files'} unconfirmed. Check with dispatch if the broker needs them.</>
              : 'Include a BOL from the existing receipt to finish.'}
            {receiptSelection && (!done || reopened) && <>
              <small>All files stay on the load. No additional email will go out.</small>
              <button type="button" disabled={blocked || fileState!=='ready'} onClick={()=>setExcluded(receiptSelection)}>
                Use only the files on the receipt
              </button>
            </>}
          </div>}
          {canFinish && receiptComplete && (!done || reopened) && primary('Finish pickup',()=>act('Saving…',()=>finish(mail)),fileState!=='ready'||!!recoveryError||pendingFiles>0)}
          <button type="button" disabled={blocked} onClick={()=>go(2)}>Review pickup files &amp; email</button>
        </> : confirm==='skip' ? <>
          <h4>Finish without email?</h4><p>Files stay on this load. No email will be sent.</p>
          <div className={ui.actions}>{back()}{primary(approval?'Continue':'Finish pickup',()=>act('Saving…',()=>nextOrFinish()))}</div>
        </> : <>
          <h4>{compact?'Pickup email':'Finish pickup'}</h4>
          <p>{compact?'Your saved documents are safe. Check the email status or retry below.':'Finish with these reviewed files. Your progress is saved immediately and the email submission updates automatically.'}</p>
          {busy && mail.status==='sending' ? <small role="status">{busy}</small> : checking ? <small role="status">Checking addresses…</small> : canSend ?
            <dl className={ui.routing}><dt>To</dt><dd>{testMail?pickupOffice:mail.recipient}</dd>{!testMail&&<><dt>CC</dt><dd>{mail.cc}<small>Office copy included</small></dd></>}</dl> : warning}
          {fileState==='error' ? <button type="button" onClick={reload}>Retry loading files</button> :
            fileState==='loading' ? <small>Checking files…</small> :
            <div className={ui.review}><strong>{packet.files.length} reviewed {packet.files.length===1?'document':'documents'} · {packet.parts} {packet.parts===1?'email':'emails'}</strong>
              {packet.issue&&<small className={ui.hint}>{packet.issue}</small>}
              {partial&&<small>{mail.sentParts} of {mail.parts} emails accepted. The remaining parts use your original review.</small>}
              <button type="button" disabled={blocked} onClick={()=>go(compact?2:3)}>{compact?'View saved documents':'Review selected files'}</button></div>}
          {mail.status==='retry' && <small role="alert">{mail.reason || (partial?'Ready to resume.':'Email was not sent. Review the files and retry.')}</small>}
          {!reviewed&&fileState==='ready'&&packet.hasBol&&<div className={ui.warn} role="status">Review the current documents and recipient before sending.
            <button type="button" disabled={blocked} onClick={()=>go(compact?2:3)}>{compact?'Check saved documents':'Review documents & broker'}</button></div>}
          {demo && <small className={ui.hint}>{testMail?'[TEST] Only Narta receives this email and the selected files.':'Practice only. No email will be sent.'}</small>}
          <div className={ui.actions}>{back()}{canSend && primary(compact?'Finish':partial?'Send remaining & finish':testMail?'Send test to Narta':office?'Send reviewed files':'Send documents & finish pickup',()=>send(),!!packet.issue || fileState!=='ready' || !reviewed)}</div>
          {officeCompletion && checkedIn && handled && canSend && !partial && packet.hasBol &&
            <button type="button" className={ui.secondary} disabled={blocked || fileState!=='ready' || !!recoveryError || pendingFiles>0}
              onClick={()=>act('Checking BOL…',async()=>{
                await verifyRecoveredDocuments();
                if(await confirmOfficeBol(client,{loadId:load.id,stopKey:stop.key,loadNumber:load.load_number,
                  recipient:mail.recipient},message=>window.confirm(message))){
                  setMail({status:'checking'});reload();onChanged?.();
                }
              })}>I sent the BOL</button>}
          {canFinish && packet.hasBol && !partial && !required && !stale && !checking && (!done || reopened) &&
            <button type="button" className={ui.link} disabled={blocked} onClick={()=>setConfirm('skip')}>Finish without email</button>}
          {!demo && !done && !office && !partial && !stale && !checking && packet.hasBol && <details className={ui.message}>
            <summary>Already emailed outside MyLoad?</summary>
            <label>Which BOL did you send?
              <select value={manualId} onChange={e=>setManualId(e.target.value)} disabled={blocked}>
                <option value="">Choose BOL</option>
                {packet.files.filter(d=>d.kind==='bol').map(d=><option key={d.id} value={d.id}>{d.file_name}</option>)}
              </select>
            </label>
            {manualSelection && packet.files.length>1 && <>
              <small>This confirmation covers one BOL. Other files stay on this load without being emailed.</small>
              <button type="button" disabled={blocked || fileState!=='ready'} onClick={()=>setExcluded(manualSelection)}>
                Select only this BOL
              </button>
            </>}
            <button type="button" disabled={blocked || fileState!=='ready' || !manualSelection || packet.files.length!==1 || !!recoveryError || pendingFiles>0}
              onClick={()=>act('Saving…',async()=>{
                await verifyRecoveredDocuments();
                const external=await recordManualPickup(packet.files,manualId,record);
                setMail(external);await nextOrFinish(external);
              })}>I sent this document</button>
          </details>}
        </>}
      </>}
    </>}
    {!demo && (compact ? <details className={ui.message}><summary>More details</summary>
      {brokerTeam}
      {step===1&&arrivalDetails}
      {step===2&&!summary&&temperatureCard}
      <button type="button" className={ui.link} disabled={blocked || !!confirm || fileState==='loading'} onClick={reload}>
        {fileState==='loading'?'Checking files & email…':'Refresh files & email'}
      </button>
      {step===2&&filesReady&&<StopDocumentCheck client={client} load={load} stop={stop} docs={packet.files} kind="bol"
        disabled={!!busy||uploading||!!preview||!recoveryChecked}/>}
    </details> : <button type="button" className={ui.link} disabled={blocked || !!confirm || fileState==='loading'} onClick={reload}>
      {fileState==='loading'?'Checking files & email…':'Refresh files & email'}
    </button>)}
    {error && <div className={ui.warn} role="alert">{error}</div>}
    {preview && <FiledOriginalPreview {...preview} close={()=>setPreview(null)}/>}
  </section>;
}
