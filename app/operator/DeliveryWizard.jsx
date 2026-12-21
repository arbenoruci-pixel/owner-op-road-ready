'use client';
import ProductReturn from './ProductReturn.jsx';

import StopBrokerTeam from './StopBrokerTeam.jsx';
import HandlingActions from './HandlingActions.jsx';
import driverUI from './driverActions.module.css';

import {useCallback,useEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import {driverSharedDocuments} from './portalData.js';
import {brokerEmail,stopArrivalTime} from './stopGuide.js';
import {loadArrivalPodFiles} from './arrivalPods.js';
import {confirmedAssignedPod,podUploadMessage,uploadAssignedPod} from './podUpload.js';
import {trackPodUpload} from './operatorUpdate.js';
import {prepareWizardFiles} from './pickupBol.js';
import {reviewMailRequest} from './stopDocumentReview.js';
import {deliveryDraft,deliveryPacketVersion,savedDeliveryVersion,rememberDelivery,deliveryReviewKey,deliveryPacket,deliveryPacketStatus,submitDeliveryPacket,oneTapDeliverySelection,deliveryFileStatus,deliveryMailForSelection} from './deliveryWizard.js';
import {documentQueueScope,verifyDocumentQueueScope,stopDocumentStore,stopDocumentRecovery,readStopDocumentRecovery,stopDocumentLocallyReady} from './pendingStopDocuments.js';
import {workflowFor,queueStopDocument,localStopDocuments,mergeStopDocuments,activeDeliveryFiles,verifyDeliveryOriginals,queueStopMail,queuedStopMail} from './operatorWorkflowDocuments.js';
import {scannerLaunchVisible} from './scannerLaunchVisibility.js';
import {FiledOriginalPreview} from './PickupBol.jsx';
import {DocumentCard,FileGallery,FileSources} from './WizardDocuments.jsx';
import PodDeliveryOutcomes from './PodDeliveryOutcomes.jsx';
import {deliveryProgress} from './operatorWorkflowArrivals.js';
import {pendingStopFinish} from './stopFinish.js';
import StopFinishStatus,{useStopFinish} from './StopFinishStatus.jsx';
import StopWizardSteps from './StopWizardSteps.jsx';
import StopDocumentCheck from './StopDocumentCheck.jsx';
import DeliveryLumper,{useDeliveryLumper} from './DeliveryLumper.jsx';
import {deriveStopWorkflow} from './stopWorkflow.js';
import ui from './pickupWizard.module.css';
import filesUI from './pickupWizardFiles.module.css';

const fields='id,load_id,kind,file_name,mime_type,byte_size,sha256,chunk_count,storage_backend,storage_path,is_ready,is_current,operator_visible';
const waiting=status=>['checking','unknown','review','preparing','sending'].includes(status);
const messages={
  checking:'Checking the broker email and saved POD…',
  ready:'The reviewed files are ready to send.',
  accepted:'Email submitted. Broker receipt is unconfirmed.',
  queued:'Delivery and reviewed files saved. Email submission will update automatically.',
  manual:'POD marked sent by the driver. Email provider submission is not verified.',
  retry:'Email was not submitted. Your POD is saved. Retry the email below.',
  unknown:'Email status is unknown. Check its status before sending another copy.',
  review:'Email submission needs review. Check with dispatch before sending another copy.',
  preparing:'The email is being prepared.',sending:'The email is being submitted.',
  stale:'The broker or saved files changed. Check the files and refresh the status.',
  unavailable:'Broker email is unavailable. Ask dispatch to check this delivery.',
  attachment_limit:'These files exceed the email limit. Ask dispatch to send the saved originals.',
  missing:'Add the signed POD before finishing.',
};

export default function DeliveryWizard({client,requestApi,load,stop,label,onChanged,onReceipt,detentionCheckIn,refreshKey=0}){
  const [receipt,setImmediate]=useState(null);
  const {scopeKey,progress,held:visitHeld,doneAt:localDone}=deliveryProgress(workflowFor(client),load.id,stop,receipt);
  const completion=useStopFinish(workflowFor(client),load,stop);
  const done=!completion.waiting && !!(stop.doneAt || localDone || completion.confirmed);
  const [status,setStatus]=useState('checking');
  const lumper=useDeliveryLumper(client,load,stop,done,status);
  const [summary,setSummary]=useState(done || completion.waiting);
  const localDriver=!!workflowFor(client);
  const originals=(stop.pods||[]).filter(doc=>doc.original===true && !doc.rejected && doc.is_current!==false);
  // Existing paperwork and restored scans remain reachable after a restart.
  // A fresh check-in leads to unloading. A camera result never timestamps it.
  const [step,setStep]=useState(done?4:(progress.handledAt||(localDriver&&progress.checkedInAt&&originals.length))?2:1);
  const sourceIds=JSON.stringify(originals.filter(doc=>!doc.pendingSync).map(doc=>doc.serverId||doc.id).sort());
  const routePods=JSON.stringify((stop.pods||[]).map(({id,serverId,original,rejected,is_current})=>({id,serverId,original,rejected,is_current})));
  const [docs,setDocs]=useState([]);
  const [fileState,setFileState]=useState(originals.length?'loading':'ready');
  const draftKey='rr:delivery:'+load.id+':'+stop.key;
  const [draft]=useState(()=>deliveryDraft(draftKey));
  const [excluded,setExcluded]=useState(()=>new Set(draft.excluded));
  const [reviewedIds,setReviewedIds]=useState(draft.reviewed);
  const [packetVersion,setPacketVersion]=useState(draft.reviewed?savedDeliveryVersion(draft.packetVersion):deliveryPacketVersion);
  const [reviewSignature,setReviewSignature]=useState(draft.reviewKey||'');
  const recipient=brokerEmail(load);
  const [acceptedMail,setAcceptedMail]=useState(null);
  const knownAccepted=acceptedMail && acceptedMail.recipient===recipient ? acceptedMail.ids : new Set();
  const manuallySent=stop.terminalProgress?.manuallySentAt ? stop.terminalProgress?.manuallySentDocumentId : null;
  const [revision,setRevision]=useState(0);
  const [busy,setBusy]=useState('');
  const [uploading,setUploading]=useState('');
  const [staging,setStaging]=useState(0);
  const [failed,setFailed]=useState([]);
  const [retained,setRetained]=useState([]);
  const [scope,setScope]=useState(null);
  const [restoring,setRestoring]=useState(true);
  const [scanDraftCount,setScanDraftCount]=useState(0);
  const [localWarning,setLocalWarning]=useState('');
  const [mailProgress,setMailProgress]=useState({sentParts:0,parts:0});
  const [error,setError]=useState('');
  const [Scanner,setScanner]=useState(null);
  const [launchScan,setLaunchScan]=useState(false);
  const [preview,setPreview]=useState(null);
  const [confirm,setConfirm]=useState('');
  const [skipConfirmed,setEmailWaived]=useState(false);
  const emailWaived=skipConfirmed&&!stop.terminalRules?.sendDocument;
  const root=useRef(null),picker=useRef(null),alive=useRef(true),lock=useRef(false),running=useRef(false),queue=useRef([]),scan=useRef(null),statusVersion=useRef(0);
  const refreshBlocked=useRef(false),pendingRefresh=useRef(false),parentRefresh=useRef(refreshKey),changed=useRef(onChanged);
  changed.current=onChanged;
  const oneTap=oneTapDeliverySelection(docs,excluded,knownAccepted,manuallySent);
  const savedForSelection=()=>deliveryMailForSelection(queuedStopMail(client,load.id,stop.key,'delivery'),recipient,oneTap);
  const chosen=reviewedIds?docs.filter(doc=>reviewedIds.includes(doc.id)):oneTap.chosen;
  const selected=reviewedIds ? reviewedIds.map(id=>docs.find(doc=>doc.id===id)).filter(Boolean) : oneTap.pending;
  const filesKey=JSON.stringify(docs.map(doc=>[doc.id,doc.serverId,doc.pendingSync]));
  const excludedKey=JSON.stringify([...excluded]);
  const reviewedKey=JSON.stringify(reviewedIds);
  const selectionMissing=!!reviewedIds && reviewedIds.length!==selected.length;
  const outsideReview=reviewedIds?oneTap.pending.filter(doc=>!reviewedIds.includes(doc.id)):[];
  const packet=deliveryPacket(selected,packetVersion);
  // Only the exact existing direct-send selection may resume a legacy split.
  const selectionVersion=pending=>!workflowFor(client)&&reviewedIds?.length===pending.length&&
    reviewedIds.every((id,i)=>id===pending[i].id)?packetVersion:deliveryPacketVersion;
  const oneTapPacket=deliveryPacket(oneTap.pending,selectionVersion(oneTap.pending));
  const tooLarge=!!packet.issue;
  const reviewKey=deliveryReviewKey(recipient,selected.length?selected:chosen);
  const captureBusy=!!(busy || uploading || staging || Scanner || preview || restoring);
  const blocked=!!(captureBusy || failed.length || lumper.preparing);
  const canAnswer=!(busy||Scanner||preview||completion.waiting);
  const accepted=status==='accepted';
  const queued=status==='queued';
  const acknowledged=accepted || status==='manual';
  const mailSaved=acknowledged || queued;
  const mailLocked=completion.waiting || !!reviewedIds || ['unknown','review','preparing','sending','accepted','manual','queued'].includes(status);
  const needsClearance=!!stop.terminalRules?.awaitBrokerOk && !progress.brokerOkAt && !done;
  const confirmUnloaded=localDriver&&!done&&!visitHeld&&!!progress.checkedInAt&&!progress.handledAt;
  refreshBlocked.current=!!(busy || uploading || staging || Scanner || preview || restoring || confirm || lumper.preparing);
  const refresh=useCallback((notifyParent=true)=>{
    if(refreshBlocked.current || lock.current || (typeof document!=='undefined' && document.visibilityState==='hidden')){
      pendingRefresh.current=true;return;
    }
    pendingRefresh.current=false;
    setRevision(value=>value+1);
    if(notifyParent)changed.current?.();
  },[]);

  useEffect(()=>{alive.current=true;return()=>{alive.current=false;queue.current=[];++statusVersion.current;};},[]);
  useEffect(()=>{
    let current=true;setRestoring(true);setScope(null);
    (async()=>{
      const savedScope=await documentQueueScope(client,load,stop,'delivery');
      if(current)setScope(savedScope);
      const [rows,scannerDraft]=await Promise.all([stopDocumentStore.list(savedScope),stopDocumentStore.readDraft(savedScope)]);
      await verifyDocumentQueueScope(client,savedScope);
      if(!current)return;
      const pendingScan=stopDocumentRecovery(rows,scannerDraft).scannerPages;
      const scanIds=new Set((scannerDraft?.uploadBatch?.parts||[]).map(part=>part.id));
      const uploads=rows.filter(row=>!scanIds.has(row.id)&&!stopDocumentLocallyReady(row));
      setScope(savedScope);
      setScanDraftCount(pendingScan);
      setRetained(uploads.filter(row=>row.deferred));
      const unfinished=uploads.filter(row=>!row.deferred);
      if(workflowFor(client) && !stop.doneAt){queue.current.push(...unfinished);setFailed([]);}
      else setFailed(unfinished.map(row=>({...row,error:'Saved on this phone. Resume this page to save it to the load.'})));
      if(pendingScan || uploads.some(row=>!row.deferred)){setStep(2);setSummary(false);}
    })().catch(cause=>{if(current)setLocalWarning(cause.message || 'Could not recover the pages saved on this phone. Keep this screen open.');})
      .finally(()=>{if(current)setRestoring(false);});
    return()=>{current=false;};
  },[client,load.id,stop.key]);
  useEffect(()=>{if(scope&&!restoring&&queue.current.length)void drain();},[scope,restoring]);
  useEffect(()=>{
    if(parentRefresh.current===refreshKey)return;
    parentRefresh.current=refreshKey;refresh(false);
  },[refreshKey,refresh]);
  useEffect(()=>{
    const resume=()=>{if(document.visibilityState!=='hidden')refresh();};
    document.addEventListener('visibilitychange',resume);window.addEventListener('online',resume);
    return()=>{document.removeEventListener('visibilitychange',resume);window.removeEventListener('online',resume);};
  },[refresh]);
  useEffect(()=>{if(pendingRefresh.current && !refreshBlocked.current && !lock.current)refresh();},[busy,uploading,staging,Scanner,preview,restoring,confirm,refresh]);
  useEffect(()=>{
    if(!launchScan || step!==2 || busy || Scanner || lock.current || process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER==='false')return;
    setLaunchScan(false);
    void openScanner();
  },[launchScan,step,busy,Scanner]);
  useEffect(()=>{rememberDelivery(draftKey,excluded,reviewedIds,reviewSignature,packetVersion);},[draftKey,excludedKey,reviewedKey,reviewSignature,packetVersion]);
  useEffect(()=>{
    const ids=JSON.parse(sourceIds);
    let current=true;setFileState('loading');
    const local=localStopDocuments(client,load,stop,'delivery');
    const pods=JSON.parse(routePods);
    const available=files=>ids.every(id=>files.some(doc=>doc.id===id||doc.serverId===id));
    let localReady=false;
    void local.then(files=>{
      if(!current||!files.length||!available(files))return;
      const originals=activeDeliveryFiles(pods,files);
      if(!available(originals)||!originals.length)return;
      localReady=true;
      setDocs(previous=>mergeStopDocuments([],activeDeliveryFiles(pods,[...previous,...originals])));
      setFileState('ready');
    }).catch(()=>{});
    Promise.all([
      ids.length?driverSharedDocuments(client,fields).eq('load_id',load.id).eq('kind','pod').in('id',ids):Promise.resolve({data:[]}),
      local,
    ]).then(([{data,error:failure},localFiles])=>{
      if(!current)return;
      const remote=Array.isArray(data)?data:[];
      const availableLocally=id=>localFiles.some(doc=>doc.id===id||doc.serverId===id);
      if(((failure || !Array.isArray(data)) && ids.some(id=>!availableLocally(id))) ||
        ids.some(id=>!availableLocally(id)&&!remote.some(doc=>doc.id===id&&doc.is_ready&&doc.operator_visible))){setFileState('error');return;}
      const refreshed=[...remote.map(doc=>({...doc,attachment_kind:'pod'})),...localFiles];
      setDocs(previous=>mergeStopDocuments([],activeDeliveryFiles(pods,[...previous,...refreshed])));
      setFileState('ready');
    }).catch(()=>{if(current&&!localReady)setFileState('error');});
    return()=>{current=false;};
  },[client,load.id,stop.key,sourceIds,routePods,revision]);
  useEffect(()=>{
    if(lock.current)return;
    const version=++statusVersion.current;
    if(fileState!=='ready')return;
    if(!docs.length){setStatus('missing');return;}
    if(!recipient){setStatus('unavailable');return;}
    function applyReceipt(savedMail,prior){
      if(!alive.current || version!==statusVersion.current)return;
      setStatus(savedMail.status);setMailProgress(savedMail);
      if(Array.isArray(savedMail.documentIds)&&JSON.stringify(savedMail.documentIds)!==JSON.stringify(reviewedIds))setReviewedIds(savedMail.documentIds);
      // Preserve independently verified receipts when a later packet is queued.
      if(savedMail.status==='accepted')setAcceptedMail({recipient,ids:new Set([...prior,...savedMail.documentIds,...(savedMail.serverDocumentIds||[])])});
      else if(savedMail.status==='queued')setAcceptedMail({recipient,ids:prior});
    }
    async function recordedIds(){
      const {data,error:failure}=await client.rpc('rr_driver_stop_mail_receipts',{p_load_id:load.id});
      if(failure || !Array.isArray(data))throw Error();
      return new Set(data.filter(row=>row.stopKey===stop.key && row.kind==='pod' && row.status==='accepted' && row.documentId)
        .map(row=>row.documentId));
    }
    const savedMail=savedForSelection();
    if(savedMail){
      // A previous, separate submission may cover extra pages after reopening.
      // Check the exact stop receipts once, without initiating another send.
      if(savedMail.checkPrior && navigator.onLine!==false){
        setStatus('checking');
        void recordedIds().then(sent=>{
          const current=queuedStopMail(client,load.id,stop.key,'delivery');
          const result=deliveryMailForSelection(current,recipient,oneTapDeliverySelection(docs,excluded,sent,manuallySent));
          applyReceipt(result||savedMail,sent);
        }).catch(()=>applyReceipt(savedMail,knownAccepted));
        return()=>{++statusVersion.current;};
      }
      applyReceipt(savedMail,knownAccepted);
      return;
    }
    if(selectionMissing){setStatus('stale');return;}
    // The immutable send intent reconciles existing receipts before replay.
    // Reviewing locally saved originals does not require a network roundtrip.
    if(workflowFor(client) && (navigator.onLine===false || selected.some(doc=>doc.pendingSync))) {
      setStatus('ready');setMailProgress({sentParts:0,parts:packet.groups.length});return;
    }
    setStatus('checking');
    (async()=>{
      const sent=await recordedIds();
      if(!alive.current || version!==statusVersion.current)return;
      setAcceptedMail({recipient,ids:sent});
      const refreshed=oneTapDeliverySelection(docs,excluded,sent,manuallySent);
      const pending=reviewedIds ? selected : refreshed.pending;
      const result=pending.length ? await deliveryPacketStatus(pending,(group,statusOnly)=>reviewMailRequest({client,loadId:load.id,stop,recipient,files:group.map(doc=>({id:doc.serverId||doc.id,stopKey:stop.key})),statusOnly}),reviewedIds?packetVersion:deliveryPacketVersion) : {status:refreshed.status,sentParts:0,parts:0};
      if(alive.current && version===statusVersion.current){
        if(result.status==='accepted'){
          const confirmed=new Set([...sent,...pending.map(doc=>doc.serverId||doc.id)]);
          setAcceptedMail({recipient,ids:confirmed});
          if(oneTapDeliverySelection(docs,excluded,confirmed,manuallySent).pending.length){
            setStatus('ready');setMailProgress({sentParts:0,parts:0});return;
          }
        }
        setStatus(result.status);setMailProgress(result);
      }
    })().catch(()=>{if(alive.current && version===statusVersion.current)setStatus(workflowFor(client)?'ready':'unknown');});
    return()=>{++statusVersion.current;};
  },[client,load.id,stop.key,recipient,filesKey,excludedKey,reviewedKey,fileState,revision,manuallySent,packetVersion]);

  useEffect(()=>{
    if(completion.waiting&&!scanDraftCount&&!failed.length){setSummary(true);setStep(4);}
  },[completion.waiting,scanDraftCount,failed.length]);
  function go(next){
    if(blocked || (next>2 && scanDraftCount))return;
    if(next===4 && step===3)setReviewSignature(reviewKey);
    setError('');setConfirm('');setSummary(false);setStep(next);
    requestAnimationFrame(()=>{root.current?.focus({preventScroll:true});root.current?.scrollIntoView({block:'start',behavior:'instant'});});
  }
  function confirmUnload(scan){
    if(blocked||!progress.checkedInAt||progress.handledAt||visitHeld||done)return;
    return act('Saving unloading time…',async()=>{
      await record('handled');
      if(alive.current){go(2);setLaunchScan(scan);onChanged?.();}
    });
  }
  async function act(message,run){
    if(lock.current || blocked)return;
    lock.current=true;setBusy(message);setError('');
    try{await run();}
    catch(cause){if(alive.current)setError(cause?.message || 'Could not confirm this step. Try again.');}
    finally{lock.current=false;if(alive.current)setBusy('');}
  }
  async function record(action,dependencies=[]){
    const durableWorkflow=workflowFor(client);
    if(durableWorkflow&&(action==='handled'||action==='check_in')&&
       deliveryProgress(durableWorkflow,load.id,stop,receipt).held)
      throw Error('Check-in needs review. Open Saved steps or contact dispatch.');
    const {data,error:failure}=durableWorkflow ? {data:await durableWorkflow.record(load.id,stop.key,action,{
      basis:{...stop,terminalProgress:progress},payload:action==='broker_ok'?{confirmed:true}:{},dependencies,
    })} : await client.rpc('rr_driver_terminal_step',{p_load_id:load.id,p_stop_key:stop.key,p_action:action});
    const expected=action==='check_in'?'checkedInAt':action==='handled'?'handledAt':action==='broker_ok'?'brokerOkAt':null;
    if(failure || data?.key!==stop.key || (expected && !data.terminalProgress?.[expected]) || (action==='complete' && !data.doneAt && !pendingStopFinish(durableWorkflow,load.id,stop,data)))
      throw Error(failure?.message || 'Could not confirm this step. Your saved files are still on the load.');
    if(alive.current)setImmediate({scopeKey,data});
    return data;
  }
  async function finish(emailAccepted=accepted,needsOfficeFollowup=false,mailRequestId=null){
    await verifyRecoveryComplete();
    await lumper.persist();
    const pendingMail=queuedStopMail(client,load.id,stop.key,'delivery');
    const dependency=mailRequestId||(!needsOfficeFollowup&&pendingMail?.status==='queued'?pendingMail.requestId:null);
    const saved=!done && await record('complete',dependency?[dependency]:[]);
    if(!alive.current)return;
    setSummary(true);setConfirm('');setStep(4);
    // The parent keeps receipts after the wizard closes. Pending state belongs
    // only to the live status above, so it disappears as soon as sync finishes.
    if(!saved || !pendingStopFinish(workflowFor(client),load.id,stop,saved)){
      if(needsOfficeFollowup)onReceipt?.('Delivery complete · Broker email needs office review');
      else if(emailAccepted)onReceipt?.('POD saved · Broker email submitted');
      else onReceipt?.('POD saved');
    }
    onChanged?.();
  }
  // One driver action reconciles the existing email, queues only unsubmitted
  // originals and completes the stop. An old local review fingerprint cannot
  // strand a newly filed POD on the final step.
  async function sendAndFinish(withUnload=false){
    const packetNow=oneTapDeliverySelection(docs,excluded,knownAccepted,manuallySent);
    const unload=withUnload===true&&confirmUnloaded;
    if((visitHeld&&!done) || (!progress.handledAt&&!done&&!unload) || !packetNow.chosen.length || scanDraftCount || fileState!=='ready' || !recipient || deliveryPacket(packetNow.pending,selectionVersion(packetNow.pending)).issue || !lumper.ready)return;
    if(emailWaived){await act('Finishing delivery…',()=>finish(false));return;}
    await act(workflowFor(client)?'Saving delivery…':'Sending POD & finishing delivery…',async()=>{
      await verifyRecoveryComplete();
      const existing=savedForSelection();
      if(existing?.status==='review')throw Error(existing.reason||'Ask dispatch to check the previous POD email and broker address before finishing.');
      // Only the explicit Unloaded button records handling, never file capture.
      const handling=unload?await record('handled'):null;
      const finishProgress=handling?{...progress,...handling.terminalProgress}:progress;
      await lumper.persist();
      setStep(4);
      ++statusVersion.current;
      let result='accepted',mailRequestId=existing?.requestId||null;
      if(existing){
        result=existing.status;
        setMailProgress(existing);
        setStatus(result);
      }else if(!packetNow.pending.length){
        result=packetNow.status;
        setStatus(result);
      }else{
        const pending=packetNow.pending,ids=pending.map(doc=>doc.id);
        const signature=deliveryReviewKey(recipient,pending);
        const version=selectionVersion(pending);
        // Direct transport needs its retry key before sending. A local
        // selection stays editable until the outbox actually commits.
        if(!localDriver){
          if(!rememberDelivery(draftKey,excluded,ids,signature,version))
            throw Error('The email retry details could not be saved on this phone. Your POD remains safely filed.');
          setReviewedIds(ids);setReviewSignature(signature);setPacketVersion(version);
          await verifyDeliveryOriginals(client.networkClient||client,load.id,stop.key,
            pending.map(doc=>({id:doc.serverId||doc.id,sha256:doc.sha256})),{isCurrent:()=>alive.current});
        }
        const receipt=workflowFor(client)
          ? await queueStopMail(client,{load,stop,purpose:'delivery',recipient,files:pending,
              finishBasis:!done&&!needsClearance?{...stop,terminalProgress:finishProgress}:null})
          : await submitDeliveryPacket(pending,(group,statusOnly)=>reviewMailRequest({
              client,loadId:load.id,stop,recipient,allowOfficeHold:!done&&!needsClearance&&version===deliveryPacketVersion,
              files:group.map(doc=>({id:doc.serverId||doc.id,stopKey:stop.key})),statusOnly,
            }), (part,parts)=>{if(alive.current)setBusy(parts>1?'Submitting email '+part+' of '+parts+'…':'Submitting email…');},version);
        if(workflowFor(client)&&deliveryMailForSelection(receipt,recipient,packetNow)?.status==='review')
          throw Error('The saved POD email changed. Ask dispatch to review the submission before finishing.');
        result=receipt.status;mailRequestId=receipt.requestId||null;
        if(result==='office_hold'&&!localDriver&&!done&&!needsClearance){
          if(alive.current){setMailProgress(receipt);setStatus('review');}
          await finish(false,true);
          return;
        }
        if(!alive.current)return;
        if(localDriver){setReviewedIds(ids);setReviewSignature(signature);setPacketVersion(version);}
        if(result==='accepted')setAcceptedMail({recipient,ids:new Set([...knownAccepted,...pending.flatMap(d=>[d.id,d.serverId].filter(Boolean))])});
        setMailProgress(receipt);setStatus(result);
        if(receipt.finishRequestId){
          setSummary(true);setConfirm('');setStep(4);onChanged?.();return;
        }
      }
      if(!alive.current)return;
      if(['accepted','manual','queued'].includes(result)){
        if(result==='queued'&&!mailRequestId)throw Error('POD saved. Confirm the queued email before finishing.');
        if(!needsClearance)await finish(result==='accepted',false,result==='queued'?mailRequestId:null);
        else setStep(4);
      }else{
        throw Error('POD is saved. The broker email needs office review before this stop can be completed. No duplicate email was sent.');
      }
    });
  }
  async function approveAndFinish(){
    await verifyRecoveryComplete();
    await lumper.persist();
    // The queue can enter review while the clearance prompt is open.
    // Re-read it before recording either driver action.
    const saved=savedForSelection();
    if(!emailWaived && (saved ? !['accepted','queued'].includes(saved.status)
      : queued || mailProgress.requestId || oneTap.pending.length)){
      setStatus('review');setConfirm('');
      throw Error(saved?.reason||'Check the POD files and broker email with dispatch before confirming clearance.');
    }
    await record('broker_ok');
    await finish(!emailWaived && (saved?saved.status==='accepted':accepted),emailWaived,
      !emailWaived && saved?.status==='queued'?saved.requestId:null);
  }
  async function finishDocuments(){
    if(blocked || (visitHeld&&!done) || (!progress.handledAt&&!done&&!confirmUnloaded) || scanDraftCount ||
       fileState!=='ready' || !oneTap.chosen.length || !lumper.ready)return;
    if((needsClearance && (mailSaved||emailWaived)) || !recipient || oneTapPacket.issue){
      if(confirmUnloaded)await act('Saving unloading…',async()=>{
        await record('handled');
        if(alive.current)setStep(4);
      });
      else go(4);
      return;
    }
    await sendAndFinish(confirmUnloaded);
  }
  async function verifyRecoveryComplete(){
    if(uploaded.length)throw Error('Reconnect to verify the uploaded POD before finishing.');
    const recovery=await readStopDocumentRecovery(client,load,stop,'delivery');
    if(!recovery.hasPending)return;
    const [rows,draft]=await Promise.all([stopDocumentStore.list(recovery.scope),stopDocumentStore.readDraft(recovery.scope)]);
    const scanIds=new Set((draft?.uploadBatch?.parts||[]).map(part=>part.id));
    if(alive.current){
      setScanDraftCount(recovery.scannerPages);setSummary(false);setStep(2);
      setFailed(rows.filter(row=>!row.deferred && !scanIds.has(row.id) && !stopDocumentLocallyReady(row)).map(row=>({...row,error:'Saved on this phone. Resume this page to save it to the load.'})));
    }
    throw Error('Unfinished pages are saved on this phone. Resume them or explicitly continue with the complete saved POD before finishing.');
  }
  async function save(row){
    if(!scope)throw Error('Sign in and reopen this stop before saving the POD.');
    await verifyDocumentQueueScope(client,scope);
    if(!row.durable)Object.assign(row,await stopDocumentStore.put(scope,row));
    if(workflowFor(client)) {
      const document=await queueStopDocument(client,scope,{...row,ready:true});
      if(alive.current){
        setDocs(previous=>mergeStopDocuments(previous,[document]));
        setExcluded(previous=>{const next=new Set(previous);next.delete(document.id);return next;});
      }
      return document;
    }
    row.onRequestIdChanged=async(next,previous)=>{
      await row.persistScannerRequest?.(next,previous);
      await stopDocumentStore.replace(scope,previous,[{...row,id:next}]);
    };
    const original=row.file;
    const result=await trackPodUpload(uploadAssignedPod(requestApi,client,row,load.id,stop.key));
    confirmedAssignedPod(result,load.id,stop.key);
    const doc={id:result.documentId,load_id:load.id,kind:'pod',attachment_kind:'pod',file_name:original.name,mime_type:original.type,byte_size:original.size,file:original,is_ready:true,operator_visible:true};
    try{await stopDocumentStore.remove(scope,row.id);}catch{
      if(alive.current)setLocalWarning('The POD is saved to the load. Its recovery copy remains on this phone until it can be cleared.');
    }
    if(alive.current){
      setDocs(previous=>[...previous.filter(item=>item.id!==doc.id),doc]);
      setExcluded(previous=>{const next=new Set(previous);next.delete(doc.id);return next;});
    }
    return doc;
  }
  async function drain(){
    if(running.current)return;
    running.current=true;
    try{
      while(alive.current && queue.current.length){
        const row=queue.current.shift();
        try{
          if(!row.ready){
            setUploading('Preparing '+row.file.name+'…');
            if(!scope)throw Error('Sign in and reopen this stop before saving the POD.');
            if(!row.durable)Object.assign(row,await stopDocumentStore.put(scope,row));
            const files=await prepareWizardFiles(row.file);
            const prepared=await stopDocumentStore.replace(scope,row.id,files.map((file,index)=>({file,id:index?crypto.randomUUID():row.id,category:'pod',ready:true,
              ...(index===0&&file!==row.file&&{originalFile:row.originalFile||row.file})})));
            if(!alive.current)return;
            queue.current.unshift(...prepared);
            continue;
          }
          setUploading((workflowFor(client)?'Saving ':'Uploading ')+row.file.name+' · '+(queue.current.length+1)+' remaining…');
          await save(row);
        }catch(cause){if(alive.current)setFailed(previous=>[...previous.filter(item=>item.id!==row.id),{...row,error:/phone|storage|account|Sign in|recovery/i.test(cause.message)?cause.message:row.ready?podUploadMessage(cause):cause.message || 'Could not prepare this file.'}]);}
      }
    }finally{running.current=false;if(alive.current)setUploading('');}
  }
  async function choose(files){
    if(busy || Scanner || preview || mailLocked || restoring || !files.length)return;
    setError('');setStaging(value=>value+1);
    try{
      for(const file of files){
        let row={file,id:crypto.randomUUID(),category:'pod'};
        try{
          if(!scope)throw Error('Sign in and reopen this stop before saving the POD.');
          await verifyDocumentQueueScope(client,scope);
          row=await stopDocumentStore.put(scope,row);
          if(alive.current)queue.current.push(row);
        }catch(cause){if(alive.current)setFailed(previous=>[...previous,{...row,error:cause.message,durable:false}]);}
      }
    }finally{if(alive.current){setStaging(value=>value-1);void drain();}}
  }
  async function resolve(row,retry){
    if(busy || uploading || staging || Scanner || preview)return;
    setStaging(value=>value+1);setError('');
    try{
      if(!scope)throw Error('Sign in and reopen this stop before resuming the POD.');
      await verifyDocumentQueueScope(client,scope);
      if(retry){
        const pending=await stopDocumentStore.put(scope,{...row,deferred:false});
        if(alive.current)queue.current.push(pending);
      }else await stopDocumentStore.remove(scope,row.id);
      if(alive.current)setFailed(previous=>previous.filter(item=>item.id!==row.id));
    }catch(cause){if(alive.current)setError(cause.message);}
    finally{if(alive.current){setStaging(value=>value-1);if(retry)void drain();}}
  }
  async function continueWithSavedFiles(){
    if(busy || uploading || staging || Scanner || preview || !chosen.length || fileState!=='ready' || !scope)return;
    setStaging(value=>value+1);setError('');
    try{
      await verifyDocumentQueueScope(client,scope);
      const copies=[];
      for(const row of failed)copies.push(await stopDocumentStore.put(scope,{...row,deferred:true}));
      if(alive.current){setRetained(previous=>[...previous,...copies]);setFailed([]);}
    }catch(cause){if(alive.current)setError(cause.message);}
    finally{if(alive.current)setStaging(value=>value-1);}
  }
  async function resumeSavedFiles(){
    if(blocked || mailLocked || !scope)return;
    setStaging(value=>value+1);setError('');
    try{
      await verifyDocumentQueueScope(client,scope);
      for(const row of retained){
        const pending=await stopDocumentStore.put(scope,{...row,deferred:false});
        if(alive.current){queue.current.push(pending);setRetained(previous=>previous.filter(item=>item.id!==row.id));}
      }
    }catch(cause){if(alive.current)setError(cause.message);}
    finally{if(alive.current){setStaging(value=>value-1);void drain();}}
  }
  async function openScanner(){
    if(captureBusy || lock.current || (mailLocked && !scanDraftCount) || !scannerLaunchVisible(root.current))return;
    lock.current=true;setBusy('Opening scanner…');setError('');
    try{
      const {default:component}=await import('roadready-pod-scanner');
      if(!component)throw Error();
      if(alive.current && scannerLaunchVisible(root.current))setScanner(()=>component);
    }catch{if(alive.current)setError('Scanner unavailable. Take a photo or import a file.');}
    finally{lock.current=false;if(alive.current)setBusy('');}
  }
  async function saveScan(file,keepScanning,options={}){
    if(running.current)throw Error('Wait for the current file to finish saving.');
    running.current=true;setUploading('Saving signed POD…');
    if(scan.current?.file!==file)scan.current={file,id:options.requestId || crypto.randomUUID(),category:'pod',ready:true};
    scan.current.persistScannerRequest=options.onRequestIdChanged;
    try{
      await save(scan.current);
      if(!options.scannerManagedClose)scan.current=null;
      if(alive.current && !keepScanning && !options.scannerManagedClose)setScanner(null);
    }catch(cause){throw Error(/phone|storage|account|Sign in|recovery/i.test(cause.message)?cause.message:podUploadMessage(cause));}
    finally{running.current=false;if(alive.current)setUploading('');}
  }
  async function closeScanner(){
    if(running.current)return;
    scan.current=null;
    if(scope){
      try{
        const draft=await stopDocumentStore.readDraft(scope);
        if(alive.current)setScanDraftCount(stopDocumentRecovery([],draft).scannerPages);
      }catch{if(alive.current)setLocalWarning('Could not verify the unfinished scan. Reopen the scanner before finishing.');}
    }
    if(alive.current)setScanner(null);
  }
  async function openPreview(doc){
    await act('Opening original…',async()=>{
      const file=doc.file || (await loadArrivalPodFiles(client,load.id,[{id:doc.id,stopKey:stop.key}]))[0];
      if(alive.current)setPreview({blob:file,name:doc.file_name});
    });
  }
  const primary=(text,run,disabled=false)=><button type="button" className={ui.primary} data-primary-stop-action="" disabled={blocked || disabled} onClick={run}>{busy || text}</button>;
  const back=<button type="button" className={ui.back} disabled={blocked} onClick={()=>confirm?setConfirm(''):go(step-1)}>Back</button>;
  const gallery=<FileGallery compact kind="pod" docs={docs} client={client} excluded={excluded} disabled={!!(busy || Scanner || preview)} uploading={!!uploading}
    onPreview={openPreview} onToggle={step===2 && !waiting(status) && !mailLocked ? id=>setExcluded(previous=>{const next=new Set(previous);if(!next.delete(id))next.add(id);return next;}):null}/>;
  const checkStatus=<button type="button" disabled={blocked} onClick={refresh}>Check email status</button>;
  const filesBusy=captureBusy;
  const uploaded=stop.awaitingPodRoute||[];
  const awaitingPod=!!progress.handledAt&&!done&&!docs.length&&!uploaded.length&&!mailLocked&&!scanDraftCount&&
    !failed.length&&!staging&&!uploading&&fileState==='ready';
  const launchAvailable=awaitingPod&&process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER!=='false';
  const noSend=mailSaved||emailWaived;
  const finishText=confirmUnloaded ?
    (!recipient||oneTapPacket.issue||needsClearance&&noSend?'Unloaded · Continue':
      needsClearance?'Unloaded · Send for approval':noSend?'Unloaded & finish':'Unloaded · Finish & send') :
    !recipient||oneTapPacket.issue?'Review delivery':needsClearance?(noSend?'Confirm broker clearance':'Send for broker approval'):
    noSend?'Finish delivery':'Finish & send';
  const finishHeld=!!uploaded.length||(!done&&(visitHeld||!progress.handledAt));
  const workflow=deriveStopWorkflow({kind:'delivery',office:false,checkedIn:progress.checkedInAt,handled:progress.handledAt,
    done,fileState,fileCount:chosen.length,hasRequiredFile:chosen.some(doc=>doc.kind==='pod' && doc.is_ready),
    pendingFiles:failed.length+queue.current.length+(uploading?1:0)+staging+scanDraftCount,mailStatus:status,
    reviewed:mailSaved || reviewSignature===reviewKey,needsClearance,unsentExtras:outsideReview.length,busy:busy || uploading,step,emailWaived});
  const review=<>
    <dl className={ui.routing}><dt>Load</dt><dd>#{load.load_number}</dd><dt>Stop</dt><dd>{label} · {stop.place || stop.address}</dd><dt>To</dt><dd>{recipient || 'Broker email missing · Ask dispatch'}</dd></dl>
    <strong>{chosen.length} saved POD {chosen.length===1?'file':'files'} selected</strong>
    <div className={ui.reviewRows}>{chosen.map(doc=>{
      const evidence=deliveryFileStatus(doc,knownAccepted,manuallySent);
      return <div key={doc.id}><button type="button" disabled={blocked} onClick={()=>openPreview(doc)}>{doc.file_name}{evidence==='accepted'?' · Email already submitted':evidence==='manual'?' · Marked sent by driver':doc.pendingSync?' · Waiting for upload':''}</button></div>;
    })}</div>
    {selectionMissing && <small className={ui.hint}>A file from the original email review is unavailable. Ask dispatch to check that exact submission.</small>}
    {outsideReview.length>0 && <small className={ui.hint}>{outsideReview.length} saved files are outside the original email selection. Ask dispatch to review these extra files.</small>}
    {tooLarge && <small className={ui.hint}>{packet.issue}</small>}
    {packet.groups.length>1 && <small className={ui.multipart}>The saved documents are grouped into {packet.groups.length} emails. One action submits each group once.</small>}
    {mailProgress.sentParts>0 && mailProgress.sentParts<mailProgress.parts && <small role="status">{mailProgress.sentParts} of {mailProgress.parts} emails accepted. Continue with the remaining groups.</small>}
    <small role="status">{messages[status] || 'Check email status before finishing.'}</small>
    {waiting(status) && status!=='checking' && checkStatus}
  </>;

  return <section id={'rr-delivery-pod-'+load.id+'-'+stop.key} className={ui.wizard+' '+driverUI.panel} data-driver-paperwork="" data-delivery-wizard={step} data-simple-stop="true"
    data-operator-update-pending={blocked || !!confirm || lumper.dirty || undefined} aria-label={label+' paperwork'} ref={root} tabIndex={-1}>
    {uploaded.length>0&&<div className={filesUI.files} role="status">
      <strong>POD uploaded · Waiting for the updated stop</strong>
      <small>Keep the original. Reconnect to verify the delivery files before finishing. No need to scan again.</small>
      {uploaded.map(item=><button key={item.id} type="button" disabled={blocked}
        onClick={()=>act('Opening original…',async()=>{
          const files=await localStopDocuments(client,load,stop,'delivery');
          const doc=files.find(file=>file.id===item.id&&file.serverId===item.serverId);
          if(!doc?.file)throw Error('Reconnect to view the uploaded original.');
          if(alive.current)setPreview({blob:doc.file,name:doc.file_name});
        })}>Preview {item.name}</button>)}
    </div>}
    {summary ? <>
      {completion.waiting?<StopFinishStatus label="Delivery" finish={completion} disabled={blocked} refresh={refresh}/>:
        <strong className={!done||queued?ui.hint:ui.done}>{queued?'Delivery saved · Email pending':!done?'Delivery saved · Completion pending':'✓ Delivery complete'}</strong>}
      <small>{docs.length+uploaded.length} POD files saved</small>
      {lumper.saved&&<DeliveryLumper model={lumper} disabled/>}
      {!completion.waiting&&<small role="status">{messages[status]}</small>}
      {!completion.waiting && fileState==='ready' && (!docs.length || !mailSaved || outsideReview.length>0) && <strong className={ui.hint}>Files / email incomplete</strong>}
      <button type="button" className={ui.secondary} onClick={()=>go(2)}>Review delivery files &amp; email</button>
    </> : <>
      {step>2&&<StopWizardSteps number={stop.number} label="Delivery" step={step} blocked={blocked} onStep={go} completedSteps={workflow.completedSteps}
        compact place={stop.place||stop.address} loadNumber={load.load_number}/>}
      {error && <div className={ui.warn} role="alert">{error}</div>}
      {step===4&&!(localDriver&&busy)&&<StopBrokerTeam client={client} loadId={load.id} stop={stop} event="finish"/>}
      {visitHeld&&!done&&<small role="alert">Check-in needs review. Open Saved steps or contact dispatch.</small>}
      {step===1 && <>
        {stop.brokerArrivalNotice==='review'&&<small className={ui.hint}>Arrival email needs office review</small>}
        {progress.handledAt ? <>
          <small className={driverUI.time}>✓ Unloaded <span>{stopArrivalTime(progress.handledAt,stop.zone)}</span></small>
          {primary('Continue to files',()=>go(2))}
        </> : progress.checkedInAt ? <>
          <div className={driverUI.phase}>
            <h4>Unloading</h4>
            <small className={driverUI.time}>✓ Checked in <span>{stopArrivalTime(detentionCheckIn || progress.checkedInAt,stop.zone)}</span></small>
          </div>
          <HandlingActions blocked={blocked||visitHeld} busy={busy} onHandled={confirmUnload}
            hasDocument={!!docs.length||mailLocked||!!scanDraftCount}/>
        </> : <>
          <h4>Check in</h4>
          {primary('Confirm check-in',()=>act('Saving…',async()=>{
            await record('check_in');
            onChanged?.();
          }),visitHeld)}
        </>}
      </>}
      {step===2 && <>
        {progress.handledAt&&!done&&<small className={driverUI.time}>✓ Unloaded <span>{stopArrivalTime(progress.handledAt,stop.zone)}</span></small>}
        {awaitingPod&&<div className={driverUI.awaiting}>
          <strong>Waiting for signed POD</strong>
          <small>Unload time saved. Add the signed pages when ready.</small>
        </div>}
        {launchAvailable&&<div className={driverUI.scan}>{primary('Scan signed POD',openScanner)}</div>}
        <div className={filesUI.files}>
          <DocumentCard category="pod" required>
            <FileSources category="pod" picker={picker} choose={choose} scan={launchAvailable?null:openScanner} disabled={!!(busy || Scanner || preview || restoring || mailLocked)} uploading={!!uploading} compact/>
            {gallery}
          </DocumentCard>
          {restoring && <small role="status">Checking pages saved on this phone…</small>}
          {staging>0 && <small role="status">Saving a recovery copy on this phone…</small>}
          {uploading && <small role="status">{uploading}</small>}
          {scanDraftCount>0 && <div className={filesUI.files} role="status">
            <strong>{scanDraftCount} scanned {scanDraftCount===1?'page is':'pages are'} saved on this phone</strong>
            <small>Resume this scan to upload it, or remove it explicitly in the scanner before finishing.</small>
            <button type="button" disabled={filesBusy} onClick={openScanner}>Resume scanned POD</button>
          </div>}
          {failed.length>0 && <div className={filesUI.files} role="group" aria-label="Unsaved delivery files">
            <strong>{failed.length} {failed.length===1?'page needs':'pages need'} attention</strong>
            <small>{failed.filter(row=>row.durable).length} saved on this phone · {chosen.length} saved to this delivery</small>
            <small>Retry the unfinished pages. Continue with saved files only when the saved POD contains every required signed page; pending copies stay on this phone.</small>
            <button type="button" disabled={filesBusy || !chosen.length || fileState!=='ready' || !scope} onClick={continueWithSavedFiles}>Continue with saved files</button>
          </div>}
          {failed.map(row=><div className={filesUI.failed} key={row.id}>
            <small role="alert">{row.file.name} · {row.error}</small>
            <button type="button" disabled={filesBusy || mailLocked} aria-label={'Retry '+row.file.name} onClick={()=>resolve(row,true)}>Retry</button>
            <button type="button" disabled={filesBusy} aria-label={'Remove '+row.file.name} onClick={()=>resolve(row,false)}>Remove</button>
          </div>)}
          {retained.length>0 && <div className={filesUI.files} role="status">
            <small>{retained.length} pending {retained.length===1?'file is':'files are'} kept on this phone and excluded from this email.</small>
            <button type="button" disabled={blocked || mailLocked} onClick={resumeSavedFiles}>Resume saved pages</button>
          </div>}
        </div>
        {mailLocked && <small className={ui.hint}>These files belong to an existing email submission. Keep this selection while checking its status.</small>}
        {!awaitingPod && !uploaded.length && !chosen.length && !uploading && <small className={ui.hint}>Add a signed POD to finish.</small>}
        {localDriver&&!progress.checkedInAt&&!progress.handledAt&&!done&&!visitHeld&&
          <button type="button" className={ui.secondary} disabled={blocked} onClick={()=>go(1)}>Check in to finish</button>}
        {(oneTap.chosen.length>0||lumper.dirty||lumper.saved||lumper.held)&&<DeliveryLumper model={lumper} disabled={!canAnswer}/>}
        <ProductReturn client={client} load={load} stop={stop}/>
        {oneTap.chosen.length>0&&<small className={ui.simpleNote}>
          {mailSaved?messages[status]:recipient?oneTap.chosen.length+' POD '+(oneTap.chosen.length===1?'file':'files')+
            ((lumper.saved||lumper.form).payer==='carrier'?' + receipt':'')+' · '+recipient+' + office copy':'Broker email missing · Check with dispatch'}
        </small>}
        {oneTapPacket.groups.length>1&&<small>{oneTap.chosen.length} selected files · {oneTapPacket.groups.length} emails</small>}
        {oneTapPacket.issue&&<small className={ui.hint}>{oneTapPacket.issue}</small>}
        {completion.waiting?<StopFinishStatus label="Delivery" finish={completion} disabled={blocked} refresh={refresh}/>:
          oneTap.chosen.length>0&&lumper.ready&&<div className={ui.actions+' '+driverUI.finish}>{primary(finishText,
            finishDocuments,!!uploaded.length||(visitHeld&&!done)||!!scanDraftCount||!oneTap.chosen.length||fileState!=='ready'||(!progress.handledAt&&!done&&!confirmUnloaded)||!lumper.ready)}</div>}
      </>}
      {step===3 && <>
        <h4>Review delivery</h4><p>Check every signed page and the broker address. This step does not send email.</p>
        {review}
        <StopDocumentCheck client={client} load={load} stop={stop} docs={chosen} kind="pod"
          disabled={!!(busy || uploading || staging || Scanner || preview || restoring)}/>
        <div className={ui.actions}>{back}{primary('Continue to finish',()=>go(4),!!scanDraftCount || !chosen.length || fileState!=='ready')}</div>
      </>}
      {step===4 && localDriver && busy && <small role="status">{busy}</small>}
      {step===4 && !(localDriver&&busy) && <>
        <h4>Delivery email</h4>
        <DeliveryLumper model={lumper} disabled={!canAnswer}/>
        <ProductReturn client={client} load={load} stop={stop}/>
        <strong>{oneTap.chosen.length} saved POD {oneTap.chosen.length===1?'file':'files'} · {recipient || 'Broker email missing'}</strong>
        {needsClearance && (mailSaved || emailWaived) ? <>
          <p>Broker clearance is required before leaving this stop.</p>
          {confirm==='clearance' ? <div className={ui.actions}>
            {primary('Yes, broker approved',()=>act('Finishing delivery…',approveAndFinish),finishHeld || !!scanDraftCount || fileState!=='ready' || !oneTap.chosen.length || !lumper.ready)}
            </div>
            : primary('Broker gave OK',()=>setConfirm('clearance'))}
        </> : confirm==='skip' ? <>
          <p>Finish without sending another email? The signed POD remains saved for dispatch.</p>
          {primary('Yes, finish without email',()=>act('Finishing delivery…',async()=>{
            await verifyRecoveryComplete();await lumper.persist();setEmailWaived(true);setConfirm('');
            if(!needsClearance)await finish(false,true);
          }),finishHeld || !!scanDraftCount || fileState!=='ready' || !oneTap.chosen.length || !lumper.ready)}
        </> : primary(noSend?'Finish delivery':needsClearance?'Send for broker approval':'Finish & send',sendAndFinish,
          finishHeld || !!scanDraftCount || fileState!=='ready' || !oneTap.chosen.length || !recipient || !!oneTapPacket.issue || !lumper.ready)}
        <details className={filesUI.files}>
          <summary>Details or fix a problem</summary>
          <small role="status">{emailWaived?'Finish without email confirmed.':messages[status] || 'The POD is saved.'}</small>
          {oneTapPacket.issue && <small role="alert">{oneTapPacket.issue}</small>}
          {!recipient && <small role="alert">Ask dispatch to confirm the broker email.</small>}
          {mailProgress.sentParts>0 && mailProgress.sentParts<mailProgress.parts && <small>{mailProgress.sentParts} of {mailProgress.parts} emails accepted.</small>}
          <button type="button" disabled={blocked} onClick={()=>go(2)}>View saved documents</button>
          {waiting(status) && status!=='checking' && checkStatus}
          <button type="button" disabled={filesBusy} onClick={refresh}>Refresh files &amp; email</button>
          {!done && !mailSaved && !emailWaived && !stop.terminalRules?.sendDocument &&
            <button type="button" className={ui.link} disabled={blocked || !oneTap.chosen.length} onClick={()=>setConfirm('skip')}>Finish without email</button>}
        </details>
      </>}
    </>}
    {(summary || step===4) && <PodDeliveryOutcomes key={load.id+stop.key} client={client} loadId={load.id} stopKey={stop.key} revision={status} onChanged={refresh}/>}
    {(summary || step!==4) && <details className={ui.message}><summary>More details</summary>
      <StopBrokerTeam client={client} loadId={load.id} stop={stop} event={step===1?'arrival':'finish'}/>
      {stop.arrivedAt&&<small>Arrival · {stopArrivalTime(stop.arrivedAt,stop.zone)}</small>}
      {stop.brokerArrivalNotice==='submitted'&&<small>Broker arrival email submitted</small>}
      {stop.brokerArrivalNotice==='queued'&&<small>Broker arrival email queued</small>}
      <button type="button" className={ui.link} disabled={filesBusy || !!confirm || fileState==='loading'} onClick={refresh}>
        {fileState==='loading'?'Checking files & email…':'Refresh files & email'}
      </button>
      {step===2&&!summary&&fileState==='ready'&&<StopDocumentCheck client={client} load={load} stop={stop} docs={chosen} kind="pod"
        disabled={filesBusy}/>}
    </details>}
    {fileState==='error' && <div className={ui.warn} role="alert">Could not verify the saved POD files.<button type="button" disabled={blocked} onClick={refresh}>Retry loading files</button></div>}
    {localWarning && <div className={ui.warn} role="alert">{localWarning}</div>}
    {summary && error && <div className={ui.warn} role="alert">{error}</div>}
    {preview && <FiledOriginalPreview {...preview} close={()=>setPreview(null)}/>}
    {Scanner && <Scanner purpose="pod" continuousBol draftScope={scope} loadLabel={load.load_number+' · '+label} onUpload={saveScan}
      onCancel={closeScanner}
      onChooseFile={()=>{if(!running.current){scan.current=null;flushSync(()=>setScanner(null));picker.current?.click();}}}/>}
  </section>;
}
