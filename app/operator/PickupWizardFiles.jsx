'use client';

import React, {useEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {FiledOriginalPreview} from './PickupBol.jsx';
import {fileLabels as names, FileSources, FileGallery} from './WizardDocuments.jsx';
import {usePortalClient} from './PortalSession.jsx';
import {loadOriginal} from './portalData.js';
import {filePickupAttachment, prepareWizardFiles} from './pickupBol.js';
import ui from './pickupWizardFiles.module.css';

export default function PickupWizardFiles({load, stop, kind, docs, onSaved, onBusy, excluded, onToggle,
  onCategoryChange,transportFile, onFilePicked, disabled=false, demoSamples, launchScan=false}) {
  const client = usePortalClient();
  const [progress,setProgress] = useState(null);
  const [failed,setFailed] = useState([]);
  const recent = useRef(new Map());
  const [error,setError] = useState('');
  const [Scanner,setScanner] = useState(null);
  const [preview,setPreview] = useState(null);
  const [opening,setOpening] = useState(false);
  const launched=useRef(false);
  const mounted = useRef(true), running = useRef(false), queue = useRef([]), scan = useRef(null);
  const bol = useRef(null), cargo = useRef(null), seal = useRef(null);
  const pending = !!(progress || failed.length || opening || Scanner || preview);
  const blocked = !!(disabled || opening || Scanner || preview);
  const relevant = (docs || []).filter(doc=>kind==='all' || (kind==='bol' ? doc.kind==='bol' : ['cargo','seal'].includes(doc.attachment_kind)));
  const savedFiles = relevant.filter(doc=>doc.id && doc.load_id===load.id && doc.is_ready===true && !excluded?.has(doc.id));
  const hasSavedBol = savedFiles.some(doc=>doc.kind==='bol' && (!doc.attachment_kind || doc.attachment_kind==='bol'));
  useEffect(()=>{
    mounted.current = true;
    return ()=>{ mounted.current = false; queue.current = []; };
  },[]);
  useEffect(()=>{ onBusy(pending); },[onBusy,pending]);
  useEffect(()=>{
    if (!launchScan || launched.current || !['bol','all'].includes(kind) || process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER==='false') return;
    launched.current=true;
    void openScanner();
  },[launchScan,kind]);

  async function upload(row) {
    const doc = await filePickupAttachment(client,load.id,stop.key,row.file,row.id,row.category);
    if (!mounted.current) return;
    // Reuse freshly uploaded bytes for thumbnails. Older files remain available on the load.
    recent.current.set(doc.id,row.file);
    if (recent.current.size>8) recent.current.delete(recent.current.keys().next().value);
    onSaved(doc);
    return doc;
  }

  // Taking another photo can resume immediately. Only one file at a time
  // is resized, encoded and uploaded, even when the driver adds more.
  async function drain() {
    if (running.current) return;
    running.current = true;
    let completed = 0;
    try {
      while (mounted.current && queue.current.length) {
        const row = queue.current.shift();
        const count = (completed+1)+' of '+(completed+1+queue.current.length);
        try {
          if (!row.ready) {
            setProgress({category:row.category,label:'Preparing '+count+'…'});
            const parts = await prepareWizardFiles(row.file);
            if (!mounted.current) return;
            // A split PDF needs one stable retry ID per part. Never re-upload
            // the successful pages when the connection fails halfway through.
            queue.current.unshift(...parts.map((file,i)=>({
              file,category:row.category,id:i ? crypto.randomUUID() : row.id,ready:true,
            })));
            continue;
          }
          setProgress({category:row.category,label:'Saving '+names[row.category]+' · '+count+'…'});
          await upload(row);
        } catch (cause) {
          if (mounted.current) setFailed(previous=>[...previous,{...row,error:cause.message || 'Check your connection and retry.'}]);
        }
        completed++;
      }
    } finally {
      running.current = false;
      if (mounted.current) setProgress(null);
    }
  }

  function choose(files,category) {
    if (!files.length || disabled) return;
    setError('');
    for (const file of files) queue.current.push({file,category,id:crypto.randomUUID()});
    void drain();
    if (transportFile && files.includes(transportFile)) onFilePicked?.();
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

  function resolveFailure(row,retry) {
    setFailed(previous=>previous.filter(item=>item.id!==row.id));
    if (retry) { queue.current.push(row); void drain(); }
  }

  function continueWithSavedFiles() {
    if (blocked || progress || running.current || queue.current.length || !hasSavedBol) return;
    // Dismiss only unsuccessful local attempts. Saved originals and the
    // driver's existing file selection remain available for review.
    setFailed([]);
  }

  async function openScanner() {
    setOpening(true); setError('');
    try {
      const {default:component} = await import('roadready-pod-scanner');
      if (!component) throw Error();
      if (mounted.current) setScanner(()=>component);
    } catch { if (mounted.current) setError('Scanner unavailable. Take a photo or choose a file.'); }
    finally { if (mounted.current) setOpening(false); }
  }

  async function saveScan(file,keepScanning) {
    if (scan.current?.file!==file) scan.current = {file,category:'bol',id:crypto.randomUUID()};
    const doc=await upload(scan.current);
    if (!doc || !mounted.current) return;
    scan.current = null;
    if (keepScanning) return;
    setScanner(null);
  }

  async function openSaved(doc) {
    setOpening(true); setError('');
    try {
      const blob = await loadOriginal(client,doc);
      if (mounted.current) setPreview({blob,name:doc.file_name});
    } catch { if (mounted.current) setError('Could not open this file. Check your connection and try again.'); }
    finally { if (mounted.current) setOpening(false); }
  }

  return <div className={ui.files} data-operator-update-pending={pending}>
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
    {(progress || opening) && <small role="status" data-pickup-queued={progress?.category}>{progress?.label || 'Opening…'}</small>}
    {error && <small role="alert">{error}</small>}
    {failed.length>0 && <div className={ui.files} role="group" aria-label="Unsaved pickup files">
      <small role="status">{failed.length} {failed.length===1?'file was':'files were'} not saved. Retry or remove the failed uploads below.</small>
      <small>{savedFiles.length} saved {savedFiles.length===1?'file is':'files are'} selected on this pickup.</small>
      <small>{hasSavedBol ? 'You can continue with the saved files. The failed files will not be included.' : 'Add or retry a BOL before continuing with saved files.'}</small>
      <button type="button" disabled={blocked || !!progress || !hasSavedBol} onClick={continueWithSavedFiles}>Continue with saved files</button>
    </div>}
    {failed.map(row=><div className={ui.failed} key={row.id} data-pickup-queued={row.category}>
      <small role="alert">{names[row.category]} · {row.file.name} · {row.error}</small>
      <button type="button" disabled={blocked} aria-label={'Retry '+row.file.name} onClick={()=>resolveFailure(row,true)}>Retry</button>
      <button type="button" disabled={blocked} aria-label={'Remove '+row.file.name} onClick={()=>resolveFailure(row,false)}>Remove</button>
    </div>)}
    <FileGallery kind={kind} client={client} docs={relevant} recent={recent.current} excluded={excluded} onToggle={onToggle}
      onCategoryChange={onCategoryChange}
      disabled={blocked} uploading={!!progress} onPreview={openSaved} onSample={client?.demoPickup && demoSamples ? useSample : null}/>
    {preview && <FiledOriginalPreview {...preview} close={()=>setPreview(null)}/>}
    {Scanner && <Scanner purpose="bol" continuousBol loadLabel={load.load_number+' · Pickup'}
      onCancel={()=>{scan.current=null; setScanner(null);}}
      onChooseFile={()=>{scan.current=null; flushSync(()=>setScanner(null)); bol.current?.click();}} onUpload={saveScan}/>}
  </div>;
}
