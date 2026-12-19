'use client';

import React, {useEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {FiledOriginalPreview} from './PickupBol.jsx';
import {fileLabels as names, DocumentCard, PickupActions, FileSources, FileGallery} from './WizardDocuments.jsx';
import {usePortalClient} from './PortalSession.jsx';
import {loadOriginal} from './portalData.js';
import {filePickupAttachment, prepareWizardFiles} from './pickupBol.js';
import {documentQueueScope,verifyDocumentQueueScope,stopDocumentStore,stopDocumentRecovery,stopDocumentLocallyReady} from './pendingStopDocuments.js';
import {workflowFor,queueStopDocument,localStopDocuments} from './operatorWorkflowDocuments.js';
import {scannerLaunchVisible} from './scannerLaunchVisibility.js';
import {arrivalPhotoName,tagArrivalPhoto} from './arrivalTemperature.js';
import ui from './pickupWizardFiles.module.css';

const scannerUnavailable='Scanner unavailable. Try again or import your BOL.';

export default function PickupWizardFiles({client:providedClient,load, stop, kind, docs, onSaved, onBusy, excluded, onToggle,
  onCategoryChange,transportFile, onFilePicked, disabled=false, readOnly=false, demoSamples, launchScan=false,onPendingChange,compact=false}) {
  const portalClient = usePortalClient();
  const client = providedClient || portalClient;
  const [progress,setProgress] = useState(null);
  const [failed,setFailed] = useState([]);
  const [photosToSave,setPhotosToSave]=useState(0);
  const recent = useRef(new Map());
  const [error,setError] = useState('');
  const [Scanner,setScanner] = useState(null);
  const [preview,setPreview] = useState(null);
  const [opening,setOpening] = useState(false);
  const [restoring,setRestoring] = useState(true),[persisting,setPersisting]=useState(0);
  const [retained,setRetained]=useState([]),[localCount,setLocalCount]=useState(0),[unfinishedCount,setUnfinishedCount]=useState(0),[draftScope,setDraftScope]=useState(null);
  const [scannerPages,setScannerPages]=useState(0),[discardScan,setDiscardScan]=useState(false);
  const [recoveryUnknown,setRecoveryUnknown]=useState(false);
  const launched=useRef(false);
  const mounted = useRef(true), running = useRef(false), queue = useRef([]), scan = useRef(null);
  const scopePromise=useRef(null),generation=useRef(0),failedRef=useRef(failed),retainedRef=useRef(retained);
  const pendingChangeRef=useRef(onPendingChange);pendingChangeRef.current=onPendingChange;
  failedRef.current=failed;retainedRef.current=retained;
  const root = useRef(null), bol = useRef(null), cargo = useRef(null), seal = useRef(null);
  const temperature=kind==='temperature';
  // A photo request is optional. Only active work or an unpersisted attempt
  // should prevent navigation away from the arrival card.
  const pending = temperature ? !!(progress||persisting||failed.some(row=>!row.durable)) :
    !!(progress || failed.length || opening || Scanner || preview || restoring || persisting || scannerPages || recoveryUnknown);
  const previewBlocked = !!(disabled || opening || Scanner || preview || restoring);
  const blocked = previewBlocked || readOnly;
  const relevant = (docs || []).filter(doc=>kind==='all' || (kind==='bol' ? doc.kind==='bol' : ['cargo','seal'].includes(doc.attachment_kind)));
  const savedFiles = relevant.filter(doc=>doc.id && doc.load_id===load.id && doc.is_ready===true && !excluded?.has(doc.id));
  const grouped=compact&&kind==='all';
  const fileLabel=category=>temperature?'Temperature photo':grouped && ['cargo','seal'].includes(category)?'Photo':names[category];
  const paperFiles=grouped?relevant.filter(doc=>doc.kind==='bol'):[];
  const photos=grouped?relevant.filter(doc=>['cargo','seal'].includes(doc.attachment_kind)):[];
  const hasSavedBol = savedFiles.some(doc=>doc.kind==='bol' && (!doc.attachment_kind || doc.attachment_kind==='bol'));
  useEffect(()=>{
    mounted.current = true;
    const version=++generation.current;
    setRestoring(true);setPhotosToSave(0);
    scopePromise.current=null;
    void (async()=>{
      try {
        const scope=await getScope();
        const [rows,draft]=await Promise.all([stopDocumentStore.list(scope),stopDocumentStore.readDraft(scope)]);
        if (!active(version)) return;
        setRecoveryUnknown(false);
        const recovery=stopDocumentRecovery(rows,draft);
        setLocalCount(rows.filter(row=>!row.synced).length);setRetained(rows.filter(row=>row.deferred));
        setUnfinishedCount(recovery.pendingFiles);setScannerPages(recovery.scannerPages);
        for(const document of await localStopDocuments(client,load,stop,'pickup')) {
          if(!active(version))return;
          recent.current.set(document.id,document.file);onSaved(document,{recovering:true});
        }
        const scanIds=new Set(draft?.uploadBatch?.parts?.map(part=>part.id)||[]);
        const waiting=rows.filter(row=>!row.deferred&&!scanIds.has(row.id)&&!stopDocumentLocallyReady(row)&&
          (!temperature || arrivalPhotoName(row.file?.name)));
        if (stop.doneAt) {
          setFailed(waiting.map(row=>({...row,error:'This stop is already complete. Review these saved pages with the office.'})));
        } else {
          queue.current.push(...waiting);
          if (waiting.length) void drain(version);
        }
      } catch (cause) { if(active(version)){setRecoveryUnknown(true);setError(cause.message || 'Could not check this phone for saved pages. Try again before leaving.');} }
      finally { if(active(version))setRestoring(false); }
    })();
    return ()=>{ mounted.current = false; ++generation.current;queue.current = []; };
  },[client,load.id,stop.key]);
  useEffect(()=>{ onBusy(pending); },[onBusy,pending]);
  useEffect(()=>{pendingChangeRef.current?.({count:unfinishedCount+failed.filter(row=>!row.durable).length,
    retained:retained.length,scannerPages,recovering:restoring || !!persisting || recoveryUnknown});},[unfinishedCount,retained.length,failed,restoring,persisting,scannerPages,recoveryUnknown]);
  useEffect(()=>{
    const resume=()=>{if(mounted.current && !blocked && !running.current && !stop.doneAt && navigator.onLine!==false)void resumeFiles(failedRef.current.filter(row=>row.durable));};
    window.addEventListener('online',resume);
    return()=>window.removeEventListener('online',resume);
  },[blocked,stop.doneAt]);
  useEffect(()=>{
    if (!launchScan || launched.current || !['bol','all'].includes(kind) || process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER==='false') return;
    launched.current=true;
    void openScanner();
  },[launchScan,kind]);

  function active(version) {return mounted.current && version===generation.current;}
  async function getScope() {
    if (!scopePromise.current) scopePromise.current=documentQueueScope(client,load,stop,'pickup').then(scope=>{
      if(mounted.current)setDraftScope(scope);return scope;
    }).catch(error=>{scopePromise.current=null;throw error;});
    return scopePromise.current;
  }
  async function recount(scope,version=generation.current) {
    try {
      const [rows,draft]=await Promise.all([stopDocumentStore.list(scope),stopDocumentStore.readDraft(scope)]);
      if(active(version)){
        const recovery=stopDocumentRecovery(rows,draft);
        setRecoveryUnknown(false);setLocalCount(rows.filter(row=>!row.synced).length);setRetained(rows.filter(row=>row.deferred));
        setUnfinishedCount(recovery.pendingFiles);setScannerPages(recovery.scannerPages);
      }
      return true;
    }
    catch {if(active(version))setRecoveryUnknown(true);return false;}
  }
  async function upload(row,version=generation.current) {
    const scope=await getScope();
    await verifyDocumentQueueScope(client,scope);
    if(!active(version))return;
    const durableWorkflow=workflowFor(client);
    const doc = durableWorkflow ? await queueStopDocument(client,scope,row) :
      await filePickupAttachment(client,scope.loadId,scope.stopKey,row.file,row.id,row.category);
    if(!durableWorkflow) {
      try {await stopDocumentStore.remove(scope,row.id);}
      catch {if(active(version))setError('Saved to the load. A recovery copy remains on this phone; reopening will verify that same saved file.');}
    }
    await recount(scope,version);
    if (!active(version)) return doc;
    // Reuse freshly uploaded bytes for thumbnails. Older files remain available on the load.
    recent.current.set(doc.id,row.file);
    if (recent.current.size>8) recent.current.delete(recent.current.keys().next().value);
    onSaved(doc);
    return doc;
  }

  // Taking another photo can resume immediately. Only one file at a time
  // is resized, encoded and uploaded, even when the driver adds more.
  async function drain(version=generation.current) {
    if (running.current===version) return;
    running.current = version;
    let completed = 0;
    try {
      while (active(version) && queue.current.length) {
        const row = queue.current.shift();
        const count = (completed+1)+' of '+(completed+1+queue.current.length);
        try {
          const scope=await getScope();
          if (!workflowFor(client) && navigator.onLine===false) throw Error('Saved on this phone — waiting for connection.');
          if (!row.ready) {
            setProgress({category:row.category,label:'Preparing '+count+'…'});
            const parts = await prepareWizardFiles(row.file);
            if (!active(version)) return;
            // A split PDF needs one stable retry ID per part. Never re-upload
            // the successful pages when the connection fails halfway through.
            const prepared=await stopDocumentStore.replace(scope,row.id,parts.map((file,i)=>({
              file,category:row.category,id:i ? crypto.randomUUID() : row.id,ready:true,createdAt:row.createdAt+i/1000,
              ...(i===0 && file!==row.file && {originalFile:row.originalFile||row.file}),
            })));
            await recount(scope,version);
            if(!active(version))return;
            queue.current.unshift(...prepared);
            continue;
          }
          setProgress({category:row.category,label:(workflowFor(client)?'Saving ':'Uploading ')+fileLabel(row.category)+' · '+count+'…'});
          await upload(row,version);
        } catch (cause) {
          if (active(version)) setFailed(previous=>[...previous.filter(item=>item.id!==row.id),{...row,error:cause.message || 'Check your connection and retry.'}]);
        }
        completed++;
      }
    } finally {
      if(running.current===version)running.current = false;
      if (active(version)) setProgress(null);
    }
  }

  async function choose(files,category) {
    if (!files.length || disabled || readOnly) return;
    const version=generation.current;setError('');setPersisting(value=>value+1);
    const photoBatch=grouped && category==='cargo' && files.length>1;
    if(photoBatch)setPhotosToSave(n=>n+files.length);
    let savedScope;
    try {
      for(const file of files) {
        const id=crypto.randomUUID();
        let row={file,category,id,ready:false,createdAt:Date.now()};
        if(temperature){
          try {row.file=tagArrivalPhoto(file,id);row.category='cargo';}
          catch(e){setError(e.message);continue;}
        }
        try {
          const scope=await getScope();row=await stopDocumentStore.put(scope,row);
          // Persist each original before processing. Avoid rereading every
          // previous file between picks in a large photo-library selection.
          if(photoBatch)savedScope=scope;
          else await recount(scope,version);
          if(!active(version))return;
          queue.current.push(row);
          if(file===transportFile)onFilePicked?.();
        } catch(cause) {if(active(version))setFailed(previous=>[...previous,{...row,error:cause.message || 'This photo is still only in the open screen. Retry saving it.'}]);}
        if(photoBatch && active(version))setPhotosToSave(n=>Math.max(0,n-1));
      }
      if(savedScope && active(version))await recount(savedScope,version);
      if(active(version))void drain(version);
    } finally {if(active(version))setPersisting(value=>Math.max(0,value-1));}
  }

  async function useSample() {
    if (!client?.demoPickup || !demoSamples || blocked || progress) return;
    setOpening(true);setError('');
    try {
      const examples=kind==='all' ? (await Promise.all([demoSamples('bol'),demoSamples('photos')])).flat() : await demoSamples(kind);
      if (mounted.current) for (const {category,file} of examples) choose([file],category);
    } catch { if (mounted.current) setError('Try the sample again, or choose a local file.'); }
    finally { if (mounted.current) setOpening(false); }
  }

  async function resumeFiles(rows) {
    if(!rows.length || running.current || persisting || stop.doneAt)return;
    const version=generation.current;setPersisting(value=>value+1);setError('');
    try {
      const scope=await getScope();
      for(const row of rows) {
        const saved=await stopDocumentStore.put(scope,{...row,deferred:false});
        if(!active(version))return;
        setFailed(previous=>previous.filter(item=>item.id!==row.id));
        if(!queue.current.some(item=>item.id===row.id))queue.current.push(saved);
      }
      await recount(scope,version);
      if(active(version))void drain(version);
    } catch(cause) {if(active(version))setError(cause.message);}
    finally {if(active(version))setPersisting(value=>Math.max(0,value-1));}
  }
  async function resolveFailure(row,retry) {
    if(retry){await resumeFiles([row]);return;}
    setError('');
    try {
      const scope=await getScope();
      if(row.durable)await stopDocumentStore.remove(scope,row.id);
      setFailed(previous=>previous.filter(item=>item.id!==row.id));
      await recount(scope);
    } catch(cause){if(mounted.current)setError(cause.message);}
  }

  async function continueWithSavedFiles() {
    if (blocked || progress || running.current || queue.current.length || !hasSavedBol) return;
    setPersisting(value=>value+1);setError('');
    try {
      const scope=await getScope();
      // Retain excluded attempts locally. The next review uses only server-saved originals.
      for(const row of failedRef.current)await stopDocumentStore.put(scope,{...row,deferred:true});
      setFailed([]);await recount(scope);
    } catch(cause){if(mounted.current)setError(cause.message);}
    finally{if(mounted.current)setPersisting(value=>Math.max(0,value-1));}
  }

  async function openScanner() {
    if (!scannerLaunchVisible(root.current)) return;
    const version=generation.current;
    setOpening(true); setError('');
    try {
      await getScope();
      const {default:component} = await import('roadready-pod-scanner');
      if (!component) throw Error();
      if (active(version) && scannerLaunchVisible(root.current)) setScanner(()=>component);
    } catch { if (active(version)) setError(grouped?scannerUnavailable:'Scanner unavailable. Take a photo or choose a file.'); }
    finally { if (active(version)) setOpening(false); }
  }

  async function closeScanner() {
    scan.current=null;setScanner(null);setDiscardScan(false);setPersisting(value=>value+1);
    try {await recount(await getScope());}
    catch(cause){if(mounted.current){setRecoveryUnknown(true);setError(cause.message);}}
    finally{if(mounted.current)setPersisting(value=>Math.max(0,value-1));}
  }
  async function discardSavedScan() {
    setPersisting(value=>value+1);setError('');
    try {
      const scope=await getScope();await stopDocumentStore.discardDraft(scope);
      scan.current=null;setDiscardScan(false);await recount(scope);
    }catch(cause){if(mounted.current)setError(cause.message);}
    finally{if(mounted.current)setPersisting(value=>Math.max(0,value-1));}
  }

  async function saveScan(file,keepScanning,options) {
    const scope=await getScope();
    if (scan.current?.file!==file) scan.current = {file,category:'bol',id:options?.requestId || crypto.randomUUID(),ready:true};
    if(scan.current.acknowledged)return scan.current.acknowledged;
    if(!scan.current.durable)scan.current=await stopDocumentStore.put(scope,scan.current);
    await recount(scope);
    const doc=await upload(scan.current);
    if (!doc || !mounted.current) return;
    if(options?.scannerManagedClose){scan.current={...scan.current,acknowledged:doc};return doc;}
    scan.current = null;
    if (keepScanning) return doc;
    setScanner(null);
    return doc;
  }

  async function openSaved(doc) {
    setOpening(true); setError('');
    try {
      const blob = doc.file || await loadOriginal(client,doc);
      if (mounted.current) setPreview({blob,name:doc.file_name});
    } catch { if (mounted.current) setError('Could not open this file. Check your connection and try again.'); }
    finally { if (mounted.current) setOpening(false); }
  }

  const sectionGallery=(category,files)=><FileGallery kind={category} client={client} docs={files}
    recent={recent.current} excluded={excluded} onToggle={onToggle} onCategoryChange={onCategoryChange}
    disabled={previewBlocked} uploading={!!progress} onPreview={openSaved} compact/>;
  return <div ref={root} className={ui.files} data-operator-update-pending={pending}>
    {recoveryUnknown&&<div className={ui.failed} role="alert">
      <small>Could not verify this phone’s saved pages. Check again before continuing.</small>
      <button type="button" disabled={blocked||!!persisting} onClick={async()=>{setPersisting(value=>value+1);try{await recount(await getScope());}catch(cause){setError(cause.message);}finally{if(mounted.current)setPersisting(value=>Math.max(0,value-1));}}}>Retry saved-page check</button>
    </div>}
    {!temperature&&scannerPages>0&&!Scanner&&<div className={ui.failed} role="group" aria-label="Saved BOL scan">
      <strong>{scannerPages} scanned {scannerPages===1?'page saved':'pages saved'} on this phone</strong>
      <small>Resume this BOL scan to finish saving its pages to the load.</small>
      {discardScan?<>
        <p>Discard this saved scan and its unfinished uploads? Documents already saved to the load stay available.</p>
        <button type="button" disabled={blocked||!!persisting} onClick={discardSavedScan}>Yes, discard saved scan</button>
        <button type="button" disabled={blocked||!!persisting} onClick={()=>setDiscardScan(false)}>Keep saved scan</button>
      </>:<>
        <button type="button" disabled={blocked||!!progress||!!persisting} onClick={openScanner}>Resume saved BOL scan</button>
        <button type="button" disabled={blocked||!!progress||!!persisting} onClick={()=>setDiscardScan(true)}>Discard saved scan</button>
      </>}
    </div>}
    {temperature ? <FileSources compact category="temperature" choose={choose} picker={cargo}
      disabled={blocked||!!persisting||!!progress}/> : grouped ? <>
      <PickupActions choose={choose} disabled={blocked} picker={bol} scan={openScanner} uploading={!!progress}/>
      {error===scannerUnavailable && <button type="button" disabled={blocked} onClick={()=>bol.current.click()}>Import BOL</button>}
      {transportFile && <button type="button" disabled={blocked} onClick={()=>choose([transportFile],'bol')}>Use scanned BOL</button>}
      {paperFiles.length>0 && <DocumentCard category="bol" required>
        {sectionGallery('bol',paperFiles)}
      </DocumentCard>}
      {photos.length>0 && <DocumentCard category="photo">
        {sectionGallery('photo',photos)}
      </DocumentCard>}
      {client?.demoPickup && demoSamples && <button className={ui.sample} type="button" disabled={blocked||!!progress} onClick={useSample}>Use sample files</button>}
    </> : <>
    {['bol','all'].includes(kind) && <>
      {kind==='all' && <strong>BOL · Required for broker email</strong>}
      <FileSources category="bol" choose={choose} disabled={blocked} picker={bol} scan={openScanner} uploading={!!progress}/>
      {transportFile && <button type="button" disabled={blocked} onClick={()=>choose([transportFile],'bol')}>Use scanned BOL</button>}
    </>}
    {['photos','all'].includes(kind) && <>
      {kind==='all' && <small>Cargo and seal photos · Add every photo the broker needs.</small>}
      <FileSources category="cargo" choose={choose} disabled={blocked} picker={cargo}/>
      <FileSources category="seal" choose={choose} disabled={blocked} picker={seal}/>
    </>}
    </>}
    {photosToSave>0 && <small role="status">Saving photos on this phone · {photosToSave} left</small>}
    {(progress || opening || restoring || (persisting>0 && !photosToSave)) && <small role="status" data-pickup-queued={progress?.category}>{progress?.label || (restoring?'Checking this phone for saved pages…':persisting?'Saving a recovery copy on this phone…':'Opening…')}</small>}
    {!temperature&&!grouped&&localCount>0 && <small role="status">{localCount} {localCount===1?'file saved':'files saved'} · {workflowFor(client)?'Changes sync automatically.':Math.max(0,localCount-retained.length)+' waiting to upload'}</small>}
    {error && <small role="alert">{error}</small>}
    {!temperature&&failed.length>0 && <div className={ui.files} role="group" aria-label="Unsaved pickup files">
      <small role="status">{failed.length} {failed.length===1?'file was':'files were'} not saved. Retry or remove the failed uploads below.</small>
      <small>{savedFiles.length} saved {savedFiles.length===1?'file is':'files are'} selected on this pickup.</small>
      <small>{hasSavedBol ? 'You can continue with the saved files. The failed files will not be included.' : 'Add or retry a BOL before continuing with saved files.'}</small>
      <button type="button" disabled={blocked || !!progress || !!persisting || !!stop.doneAt} onClick={()=>resumeFiles(failed)}>Resume upload</button>
      <button type="button" disabled={blocked || !!progress || !!persisting || !hasSavedBol} onClick={continueWithSavedFiles}>Continue with saved files</button>
    </div>}
    {failed.map(row=><div className={ui.failed} key={row.id} data-pickup-queued={row.category}>
      <small role="alert">{fileLabel(row.category)} · {row.file.name} · {row.error}</small>
      <small>{row.durable?'Saved on this phone. The office will see it after upload.':'Recovery copy not saved. Keep this screen open and retry.'}</small>
      <button type="button" disabled={blocked || !!persisting || !!stop.doneAt} aria-label={'Retry '+row.file.name} onClick={()=>resolveFailure(row,true)}>Retry</button>
      <button type="button" disabled={blocked || !!persisting} aria-label={'Remove '+row.file.name} onClick={()=>resolveFailure(row,false)}>Remove</button>
    </div>)}
    {!temperature&&retained.length>0 && <div className={ui.failed}>
      <small>{retained.length} {retained.length===1?'file is':'files are'} saved on this phone outside the current review.</small>
      <button type="button" disabled={blocked || !!progress || !!persisting || !!stop.doneAt} onClick={()=>resumeFiles(retainedRef.current)}>Recover saved files</button>
    </div>}
    {!temperature&&!grouped&&<FileGallery kind={kind} client={client} docs={relevant} recent={recent.current} excluded={excluded} onToggle={onToggle}
      onCategoryChange={onCategoryChange}
      disabled={blocked} uploading={!!progress} onPreview={openSaved} onSample={client?.demoPickup && demoSamples ? useSample : null}/>}
    {preview && <FiledOriginalPreview {...preview} close={()=>setPreview(null)}/>}
    {Scanner && <Scanner purpose="bol" continuousBol draftScope={draftScope} loadLabel={load.load_number+' · Pickup'}
      onCancel={closeScanner}
      onChooseFile={()=>{scan.current=null; flushSync(()=>setScanner(null)); bol.current?.click();void recount(draftScope);}} onUpload={saveScan}/>}
  </div>;
}
