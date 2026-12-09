'use client';

import {useEffect,useRef,useState} from 'react';
import {flushSync} from 'react-dom';
import {driverSharedDocuments} from './portalData.js';
import {brokerEmail,stopArrivalTime} from './stopGuide.js';
import {loadArrivalPodFiles} from './arrivalPods.js';
import {confirmedPodMessage,podUploadMessage,sendReservedPod} from './podUpload.js';
import {trackPodUpload} from './operatorUpdate.js';
import {prepareWizardFiles} from './pickupBol.js';
import {reviewMailRequest} from './stopDocumentReview.js';
import {deliveryDraft,rememberDelivery} from './deliveryWizard.js';
import {FiledOriginalPreview} from './PickupBol.jsx';
import {FileGallery,FileSources} from './WizardDocuments.jsx';
import StopWizardSteps from './StopWizardSteps.jsx';
import ui from './pickupWizard.module.css';
import filesUI from './pickupWizardFiles.module.css';

const fields='id,load_id,kind,file_name,mime_type,byte_size,sha256,chunk_count,storage_backend,storage_path,is_ready,operator_visible';
const waiting=status=>['checking','unknown','review','preparing','sending'].includes(status);
const messages={
  checking:'Checking the broker email and saved POD…',
  ready:'The reviewed files are ready to send.',
  accepted:'Email submitted to the broker.',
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

export default function DeliveryWizard({client,requestApi,load,stop,label,onChanged,onReceipt,detentionCheckIn}){
  const [immediate,setImmediate]=useState({});
  const progress={...immediate.terminalProgress,...Object.fromEntries(Object.entries(stop.terminalProgress||{}).filter(([,value])=>value))};
  const done=!!(stop.doneAt || immediate.doneAt);
  const [summary,setSummary]=useState(!!stop.doneAt);
  const [step,setStep]=useState(stop.doneAt?4:stop.terminalProgress?.handledAt?2:1);
  const originals=(stop.pods||[]).filter(doc=>doc.original===true && !doc.rejected);
  const sourceIds=JSON.stringify(originals.map(doc=>doc.id).sort());
  const [docs,setDocs]=useState([]);
  const [fileState,setFileState]=useState(originals.length?'loading':'ready');
  const draftKey='rr:delivery:'+load.id+':'+stop.key;
  const [draft]=useState(()=>deliveryDraft(draftKey));
  const [excluded,setExcluded]=useState(()=>new Set(draft.excluded));
  const [reviewedIds,setReviewedIds]=useState(draft.reviewed);
  const [knownAccepted,setKnownAccepted]=useState(()=>new Set());
  const manuallySent=stop.terminalProgress?.manuallySentAt ? stop.terminalProgress?.manuallySentDocumentId : null;
  const [status,setStatus]=useState('checking');
  const [revision,setRevision]=useState(0);
  const [busy,setBusy]=useState('');
  const [uploading,setUploading]=useState('');
  const [failed,setFailed]=useState([]);
  const [error,setError]=useState('');
  const [Scanner,setScanner]=useState(null);
  const [launchScan,setLaunchScan]=useState(false);
  const [preview,setPreview]=useState(null);
  const [confirm,setConfirm]=useState('');
  const root=useRef(null),picker=useRef(null),alive=useRef(true),lock=useRef(false),running=useRef(false),queue=useRef([]),scan=useRef(null),statusVersion=useRef(0);
  const chosen=docs.filter(doc=>reviewedIds?reviewedIds.includes(doc.id):!excluded.has(doc.id));
  const selected=reviewedIds ? reviewedIds.map(id=>docs.find(doc=>doc.id===id)).filter(Boolean) : chosen.filter(doc=>!knownAccepted.has(doc.id) && doc.id!==manuallySent);
  const filesKey=JSON.stringify(docs.map(doc=>doc.id));
  const excludedKey=JSON.stringify([...excluded]);
  const reviewedKey=JSON.stringify(reviewedIds);
  const selectionMissing=!!reviewedIds && reviewedIds.length!==selected.length;
  const outsideReview=reviewedIds?docs.filter(doc=>!reviewedIds.includes(doc.id) && !excluded.has(doc.id)):[];
  const tooLarge=selected.length>16 || selected.reduce((bytes,doc)=>bytes+Number(doc.byte_size||0),0)>3*1024*1024;
  const recipient=brokerEmail(load);
  const mailFiles=selected.map(doc=>({id:doc.id,name:doc.file_name,stopKey:stop.key}));
  const blocked=!!(busy || uploading || failed.length || Scanner || preview);
  const accepted=status==='accepted';
  const acknowledged=accepted || status==='manual';
  const mailLocked=!!reviewedIds || ['unknown','review','preparing','sending','accepted','manual'].includes(status);
  const needsClearance=!!stop.terminalRules?.awaitBrokerOk && !progress.brokerOkAt && !done;
  const canSend=!!recipient && ['ready','retry'].includes(status) && selected.length>0 && !tooLarge;
  const refresh=()=>setRevision(value=>value+1);

  useEffect(()=>{alive.current=true;return()=>{alive.current=false;queue.current=[];++statusVersion.current;};},[]);
  useEffect(()=>{
    if(!launchScan || step!==2 || busy || Scanner || lock.current || process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER==='false')return;
    setLaunchScan(false);
    void openScanner();
  },[launchScan,step,busy,Scanner]);
  useEffect(()=>{rememberDelivery(draftKey,excluded,reviewedIds);},[draftKey,excludedKey,reviewedKey]);
  useEffect(()=>{
    const ids=JSON.parse(sourceIds);
    if(!ids.length){setFileState('ready');return;}
    let current=true;setFileState('loading');
    driverSharedDocuments(client,fields).eq('load_id',load.id).eq('kind','pod').in('id',ids).then(({data,error:failure})=>{
      if(!current)return;
      if(failure || !Array.isArray(data) || ids.some(id=>!data.some(doc=>doc.id===id && doc.is_ready && doc.operator_visible))){setFileState('error');return;}
      setDocs(previous=>{
        const known=new Map(previous.map(doc=>[doc.id,doc]));
        for(const doc of data)known.set(doc.id,{...known.get(doc.id),...doc,attachment_kind:'pod'});
        return [...known.values()];
      });
      setFileState('ready');
    }).catch(()=>{if(current)setFileState('error');});
    return()=>{current=false;};
  },[client,load.id,sourceIds,revision]);
  useEffect(()=>{
    if(lock.current)return;
    const version=++statusVersion.current;
    if(fileState!=='ready')return;
    if(!docs.length){setStatus('missing');return;}
    if(!recipient){setStatus('unavailable');return;}
    if(selectionMissing){setStatus('stale');return;}
    setStatus('checking');
    (async()=>{
      const {data,error:failure}=await client.rpc('rr_driver_stop_mail_receipts',{p_load_id:load.id});
      if(failure || !Array.isArray(data))throw Error();
      const sent=new Set(data.filter(row=>row.stopKey===stop.key && row.kind==='pod' && row.status==='accepted').map(row=>row.documentId));
      if(!alive.current || version!==statusVersion.current)return;
      setKnownAccepted(sent);
      const pending=reviewedIds ? selected : chosen.filter(doc=>!sent.has(doc.id) && doc.id!==manuallySent);
      const result=pending.length ? await reviewMailRequest({client,loadId:load.id,stop,recipient,files:pending.map(doc=>({id:doc.id,stopKey:stop.key})),statusOnly:true}) : chosen.length?(chosen.every(doc=>sent.has(doc.id))?'accepted':'manual'):'missing';
      if(alive.current && version===statusVersion.current)setStatus(result);
    })().catch(()=>{if(alive.current && version===statusVersion.current)setStatus('unknown');});
    return()=>{++statusVersion.current;};
  },[client,load.id,stop.key,recipient,filesKey,excludedKey,reviewedKey,fileState,revision,manuallySent]);

  function go(next){
    if(blocked)return;
    setError('');setConfirm('');setSummary(false);setStep(next);
    requestAnimationFrame(()=>{root.current?.focus({preventScroll:true});root.current?.scrollIntoView({block:'start',behavior:'instant'});});
  }
  async function act(message,run){
    if(lock.current || blocked)return;
    lock.current=true;setBusy(message);setError('');
    try{await run();}
    catch(cause){if(alive.current)setError(cause?.message || 'Could not confirm this step. Try again.');}
    finally{lock.current=false;if(alive.current)setBusy('');}
  }
  async function record(action){
    const {data,error:failure}=await client.rpc('rr_driver_terminal_step',{p_load_id:load.id,p_stop_key:stop.key,p_action:action});
    const expected=action==='check_in'?'checkedInAt':action==='handled'?'handledAt':action==='broker_ok'?'brokerOkAt':null;
    if(failure || data?.key!==stop.key || (expected && !data.terminalProgress?.[expected]) || (action==='complete' && !data.doneAt))
      throw Error(failure?.message || 'Could not confirm this step. Your saved files are still on the load.');
    if(alive.current)setImmediate(data);
    return data;
  }
  async function finish(emailAccepted=accepted){
    if(!done)await record('complete');
    if(!alive.current)return;
    setSummary(true);setConfirm('');setStep(4);
    onReceipt?.(emailAccepted?'POD saved · Broker email submitted':'POD saved');
    onChanged?.();
  }
  async function sendAndFinish(){
    if(!chosen.length || selectionMissing || fileState!=='ready' || (!acknowledged && !canSend))return;
    await act(acknowledged?'Finishing delivery…':'Submitting email…',async()=>{
      ++statusVersion.current;
      let result=status;
      if(!acknowledged){
        const ids=selected.map(doc=>doc.id);
        if(!rememberDelivery(draftKey,excluded,ids))throw Error('This browser could not save the email retry details. Keep these files saved and ask dispatch to send them.');
        setReviewedIds(ids);
        result=await reviewMailRequest({client,loadId:load.id,stop,recipient,files:mailFiles,statusOnly:false});
        if(!alive.current)return;
        setStatus(result);
      }
      if(['accepted','manual'].includes(result) && !needsClearance)await finish(result==='accepted');
    });
  }
  async function save(row){
    const original=row.file;
    const result=await trackPodUpload(sendReservedPod(row,async requestId=>{
      const {uploadId}=await requestApi(client,'pod/create-upload',{
        requestId,loadId:load.id,fileName:original.name,mimeType:original.type,byteSize:original.size,
      });
      return requestApi(client,'pod/commit-upload',original,{
        'Content-Type':original.type,'X-Upload-Id':uploadId,'X-Stop-Key':stop.key,
      });
    }));
    confirmedPodMessage(result,load.id);
    if(result.stopKey!==stop.key || result.orphan || !['PENDING','APPROVED','ALREADY_FILED'].includes(result.review_status))throw Error('operator_request_failed');
    if(!alive.current)return;
    const doc={id:result.documentId,load_id:load.id,kind:'pod',attachment_kind:'pod',file_name:original.name,mime_type:original.type,byte_size:original.size,file:original,is_ready:true,operator_visible:true};
    setDocs(previous=>[...previous.filter(item=>item.id!==doc.id),doc]);
    setExcluded(previous=>{const next=new Set(previous);next.delete(doc.id);return next;});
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
            const files=await prepareWizardFiles(row.file);
            if(!alive.current)return;
            queue.current.unshift(...files.map((file,index)=>({file,id:index?crypto.randomUUID():row.id,ready:true})));
            continue;
          }
          setUploading('Saving '+row.file.name+'…');
          await save(row);
        }catch(cause){if(alive.current)setFailed(previous=>[...previous,{...row,error:row.ready?podUploadMessage(cause):cause.message || 'Could not prepare this file.'}]);}
      }
    }finally{running.current=false;if(alive.current)setUploading('');}
  }
  function choose(files){
    if(busy || Scanner || preview || mailLocked || !files.length)return;
    setError('');
    queue.current.push(...files.map(file=>({file,id:crypto.randomUUID()})));
    void drain();
  }
  function resolve(row,retry){
    setFailed(previous=>previous.filter(item=>item.id!==row.id));
    if(retry){queue.current.push(row);void drain();}
  }
  async function openScanner(){
    if(blocked || lock.current || mailLocked)return;
    lock.current=true;setBusy('Opening scanner…');setError('');
    try{
      const {default:component}=await import('roadready-pod-scanner');
      if(!component)throw Error();
      if(alive.current)setScanner(()=>component);
    }catch{if(alive.current)setError('Scanner unavailable. Take a photo or import a file.');}
    finally{lock.current=false;if(alive.current)setBusy('');}
  }
  async function saveScan(file,keepScanning){
    if(running.current)throw Error('Wait for the current file to finish saving.');
    running.current=true;setUploading('Saving signed POD…');
    if(scan.current?.file!==file)scan.current={file,id:crypto.randomUUID(),ready:true};
    try{
      await save(scan.current);
      scan.current=null;
      if(alive.current && !keepScanning)setScanner(null);
    }catch(cause){throw Error(podUploadMessage(cause));}
    finally{running.current=false;if(alive.current)setUploading('');}
  }
  async function openPreview(doc){
    await act('Opening original…',async()=>{
      const file=doc.file || (await loadArrivalPodFiles(client,load.id,[{id:doc.id,stopKey:stop.key}]))[0];
      if(alive.current)setPreview({blob:file,name:doc.file_name});
    });
  }
  const primary=(text,run,disabled=false)=><button type="button" className={ui.primary} data-primary-stop-action="" disabled={blocked || disabled} onClick={run}>{busy || text}</button>;
  const back=<button type="button" className={ui.back} disabled={blocked} onClick={()=>confirm?setConfirm(''):go(step-1)}>Back</button>;
  const gallery=<FileGallery kind="pod" docs={docs} client={client} excluded={excluded} disabled={!!(busy || Scanner || preview)} uploading={!!uploading}
    onPreview={openPreview} onToggle={step===2 && !waiting(status) && !mailLocked ? id=>setExcluded(previous=>{const next=new Set(previous);if(!next.delete(id))next.add(id);return next;}):null}/>;
  const checkStatus=<button type="button" disabled={blocked} onClick={refresh}>Check email status</button>;
  const review=<>
    <dl className={ui.routing}><dt>Load</dt><dd>#{load.load_number}</dd><dt>Stop</dt><dd>{label} · {stop.place || stop.address}</dd><dt>To</dt><dd>{recipient || 'Broker email missing · Ask dispatch'}</dd></dl>
    <strong>{chosen.length} saved POD {chosen.length===1?'file':'files'} selected</strong>
    <div className={ui.reviewRows}>{chosen.map(doc=><div key={doc.id}><button type="button" disabled={blocked} onClick={()=>openPreview(doc)}>{doc.file_name}{knownAccepted.has(doc.id)?' · Email already submitted':doc.id===manuallySent?' · Marked sent by driver':''}</button></div>)}</div>
    {selectionMissing && <small className={ui.hint}>A file from the original email review is unavailable. Ask dispatch to check that exact submission.</small>}
    {outsideReview.length>0 && <small className={ui.hint}>{outsideReview.length} saved files are outside the original email selection. Ask dispatch to review these extra files.</small>}
    {tooLarge && <small className={ui.hint}>Broker email supports up to 16 files and 3 MiB total. These originals stay saved; ask dispatch to send the complete set.</small>}
    <small role="status">{messages[status] || 'Check email status before finishing.'}</small>
    {waiting(status) && status!=='checking' && checkStatus}
  </>;

  return <section id={'rr-delivery-pod-'+load.id+'-'+stop.key} className={ui.wizard} data-delivery-wizard={step}
    data-operator-update-pending={blocked || !!confirm || undefined} aria-label={label+' paperwork'} ref={root} tabIndex={-1}>
    {summary ? <>
      <strong className={ui.done}>✓ Delivery complete</strong>
      <small>{docs.length} POD files saved</small>
      <small role="status">{messages[status]}</small>
      {fileState==='ready' && (!docs.length || !acknowledged || outsideReview.length>0) && <strong className={ui.hint}>Files / email incomplete</strong>}
      <button type="button" className={ui.secondary} onClick={()=>go(2)}>Review delivery files &amp; email</button>
    </> : <>
      <StopWizardSteps label={label} step={step} blocked={blocked} onStep={go}/>
      {step===1 && <>
        <h4>{!progress.checkedInAt?'Check in':progress.handledAt?'Unloading done':'Unloading in progress'}</h4>
        {stop.arrivedAt && <small>✓ Arrival saved · {stopArrivalTime(stop.arrivedAt,stop.zone)}</small>}
        {progress.checkedInAt && <small>✓ Checked in · {stopArrivalTime(detentionCheckIn || progress.checkedInAt,stop.zone)}</small>}
        {progress.handledAt ? <>
          <small>✓ Unloaded · {stopArrivalTime(progress.handledAt,stop.zone)}</small>
          {primary('Continue to files',()=>go(2))}
        </> : <>
          <p>{progress.checkedInAt?'Confirm when the trailer is unloaded. Collect the signed POD before continuing.':'Confirm check-in with the receiving office.'}</p>
          {primary(progress.checkedInAt?'Unloading done':'Confirm check-in',()=>act('Saving…',async()=>{
            await record(progress.checkedInAt?'handled':'check_in');
            if(progress.checkedInAt && alive.current){setStep(2);setLaunchScan(true);}
            onChanged?.();
          }))}
        </>}
      </>}
      {step===2 && <>
        <h4>Add signed POD</h4>
        <p>Scan or add every signed POD page. Photos and PDFs are saved to this delivery. Email is sent in step 4.</p>
        <div className={filesUI.files}>
          <FileSources category="pod" picker={picker} choose={choose} scan={openScanner} disabled={!!(busy || Scanner || preview || mailLocked)} uploading={!!uploading}/>
          {uploading && <small role="status">{uploading}</small>}
          {failed.map(row=><div className={filesUI.failed} key={row.id}>
            <small role="alert">{row.file.name} · {row.error}</small>
            <button type="button" disabled={!!(busy || uploading || Scanner || preview)} aria-label={'Retry '+row.file.name} onClick={()=>resolve(row,true)}>Retry</button>
            <button type="button" disabled={!!(busy || uploading || Scanner || preview)} aria-label={'Remove '+row.file.name} onClick={()=>resolve(row,false)}>Remove</button>
          </div>)}
          {gallery}
        </div>
        {mailLocked && <small className={ui.hint}>These files belong to an existing email submission. Keep this selection while checking its status.</small>}
        {!chosen.length && !uploading && <small className={ui.hint}>Signed POD missing. Add at least one complete, readable original.</small>}
        <div className={ui.actions}>{back}{primary('Review delivery',()=>go(3),!chosen.length || fileState!=='ready')}</div>
      </>}
      {step===3 && <>
        <h4>Review delivery</h4><p>Check every signed page and the broker address. This step does not send email.</p>
        {review}
        <div className={ui.actions}>{back}{primary('Continue to finish',()=>go(4),!chosen.length || fileState!=='ready')}</div>
      </>}
      {step===4 && <>
        <h4>Finish delivery</h4>
        {review}
        {acknowledged && needsClearance ? <>
          <p>Wait for the broker’s clearance before leaving.</p>
          {confirm==='clearance' ? <div className={ui.actions}>{back}{primary('Yes, broker approved',()=>act('Finishing delivery…',async()=>{await record('broker_ok');await finish();}))}</div>
            : primary('Broker gave OK',()=>setConfirm('clearance'))}
        </> : <div className={ui.actions}>{back}{primary(acknowledged?'Finish delivery':'Finish & send to broker',sendAndFinish,(!acknowledged && !canSend) || fileState!=='ready')}</div>}
        {!accepted && status==='retry' && <small>Your files are saved. Retrying submits the email without uploading the files again.</small>}
      </>}
    </>}
    {fileState==='error' && <div className={ui.warn} role="alert">Could not verify the saved POD files.<button type="button" disabled={blocked} onClick={refresh}>Retry loading files</button></div>}
    {error && <div className={ui.warn} role="alert">{error}</div>}
    {preview && <FiledOriginalPreview {...preview} close={()=>setPreview(null)}/>}
    {Scanner && <Scanner purpose="pod" continuousBol loadLabel={load.load_number+' · '+label} onUpload={saveScan}
      onCancel={()=>{if(!running.current){scan.current=null;setScanner(null);}}}
      onChooseFile={()=>{if(!running.current){scan.current=null;flushSync(()=>setScanner(null));picker.current?.click();}}}/>}
  </section>;
}
