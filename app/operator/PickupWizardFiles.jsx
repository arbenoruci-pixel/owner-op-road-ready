'use client';

import React, {useEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {FiledOriginalPreview} from './PickupBol.jsx';
import {usePortalClient} from './PortalSession.jsx';
import {loadOriginal} from './portalData.js';
import {filePickupAttachment, prepareWizardFiles} from './pickupBol.js';
import ui from './pickupWizardFiles.module.css';

const names = {bol:'BOL', cargo:'Cargo', seal:'Seal'};

function Icon({name}) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {name==='camera' && <><path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="3.5"/></>}
    {name==='gallery' && <><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.3"/><path d="m4 18 5-5 3 3 4-5 5 6"/></>}
    {name==='scan' && <path d="M4 8V4h4m8 0h4v4M4 16v4h4m8 0h4v-4M7 12h10M9 8h6m-6 8h6"/>}
    {name==='preview' && <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></>}
  </svg>;
}

function Sources({category, disabled, choose, picker}) {
  const camera = useRef(null);
  const bol = category==='bol';
  function pick(event) {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = '';
    choose(files,category);
  }
  return <div className={bol ? ui.bolSources : ui.photoSources}>
    <button type="button" disabled={disabled} onClick={()=>camera.current.click()}>
      <Icon name="camera"/>{bol ? 'Take photo' : 'Add '+category+' photo'}
    </button>
    <button type="button" disabled={disabled} aria-label={bol ? undefined : 'Choose '+category+' photos'}
      onClick={()=>picker.current.click()}>
      <Icon name="gallery"/>{bol ? 'Photos or files' : 'Photos'}
    </button>
    <input type="file" hidden ref={camera} accept="image/*" capture="environment"
      aria-label={'Take '+names[category]+' photo'} onChange={pick}/>
    <input type="file" hidden ref={picker} multiple accept={bol ? 'image/*,application/pdf,.pdf' : 'image/*'}
      aria-label={'Choose pickup '+names[category]+' file'} onChange={pick}/>
  </div>;
}

export default function PickupWizardFiles({load, stop, kind, docs, onSaved, onBusy, excluded, onToggle,
  transportFile, onFilePicked, disabled=false, demoSamples}) {
  const client = usePortalClient();
  const [progress,setProgress] = useState(null);
  const [failed,setFailed] = useState([]);
  const [optimized,setOptimized] = useState(false);
  const [error,setError] = useState('');
  const [Scanner,setScanner] = useState(null);
  const [preview,setPreview] = useState(null);
  const [opening,setOpening] = useState(false);
  const mounted = useRef(true), running = useRef(false), queue = useRef([]), scan = useRef(null);
  const bol = useRef(null), cargo = useRef(null), seal = useRef(null);
  const pending = !!(progress || failed.length || opening || Scanner || preview);
  const blocked = !!(disabled || opening || Scanner || preview);
  const saved = (docs || []).filter(doc=>kind==='bol' ? doc.kind==='bol' : ['cargo','seal'].includes(doc.attachment_kind));

  useEffect(()=>{
    mounted.current = true;
    return ()=>{ mounted.current = false; queue.current = []; };
  },[]);
  useEffect(()=>{ onBusy(pending); },[onBusy,pending]);

  async function upload(row) {
    const doc = await filePickupAttachment(client,load.id,stop.key,row.file,row.id,row.category);
    if (mounted.current) onSaved(doc);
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
              optimized:file!==row.file && file.type==='image/jpeg',
            })));
            continue;
          }
          setProgress({category:row.category,label:'Saving '+names[row.category]+' · '+count+'…'});
          await upload(row);
          if (mounted.current && row.optimized) setOptimized(true);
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
      const examples=await demoSamples(kind);
      if (mounted.current) for (const {category,file} of examples) choose([file],category);
    } catch { if (mounted.current) setError('Try the sample again, or choose a local file.'); }
    finally { if (mounted.current) setOpening(false); }
  }

  function resolveFailure(row,retry) {
    setFailed(previous=>previous.filter(item=>item.id!==row.id));
    if (retry) { queue.current.push(row); void drain(); }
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
    await upload(scan.current);
    scan.current = null;
    if (mounted.current && !keepScanning) setScanner(null);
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
    {client?.demoPickup && demoSamples && <button className={ui.sample} type="button" disabled={blocked || !!progress} onClick={useSample}>
      {kind==='bol'?'Use sample BOL':'Use sample photos'}
    </button>}
    {kind==='bol' ? <>
      {process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER!=='false' &&
        <button type="button" className={ui.scan} disabled={blocked || !!progress} onClick={openScanner}>
          <Icon name="scan"/>Scan BOL
        </button>}
      <Sources category="bol" choose={choose} disabled={blocked} picker={bol}/>
      {transportFile && <button type="button" disabled={blocked} onClick={()=>choose([transportFile],'bol')}>Use scanned BOL</button>}
      <small>Each file saves automatically. Add as many pages as you need.</small>
    </> : <>
      <Sources category="cargo" choose={choose} disabled={blocked} picker={cargo}/>
      <Sources category="seal" choose={choose} disabled={blocked} picker={seal}/>
    </>}
    {(progress || opening) && <small role="status" data-pickup-queued={progress?.category}>{progress?.label || 'Opening…'}</small>}
    {optimized && <small>Large photos optimized for email. Full frame kept.</small>}
    {error && <small role="alert">{error}</small>}
    {failed.map(row=><div className={ui.failed} key={row.id} data-pickup-queued={row.category}>
      <small role="alert">{names[row.category]} · {row.file.name} · {row.error}</small>
      <button type="button" disabled={blocked} aria-label={'Retry '+row.file.name} onClick={()=>resolveFailure(row,true)}>Retry</button>
      <button type="button" disabled={blocked} aria-label={'Remove '+row.file.name} onClick={()=>resolveFailure(row,false)}>Remove</button>
    </div>)}
    {!!saved.length && <section className={ui.saved} aria-label="Saved pickup files">
      <strong role="status">✓ Saved · {saved.length}</strong>
      {saved.map(doc=>{
        const category = doc.attachment_kind || doc.kind;
        const skip = excluded.has(doc.id);
        const action = skip ? 'Include' : 'Exclude';
        return <div key={doc.id} className={ui.row} data-pickup-saved={category}>
          <button type="button" className={ui.preview} disabled={blocked || !!progress} onClick={()=>openSaved(doc)}>
            <Icon name="preview"/><span>{names[category]} · Preview<small>{doc.file_name}</small></span>
          </button>
          {onToggle && <button type="button" className={ui.toggle} disabled={blocked}
            aria-label={action+' '+doc.file_name} onClick={()=>onToggle(doc.id)}>{action}<small>{skip ? 'in email' : 'from email'}</small></button>}
          {skip && <small>Saved on load · Excluded from email</small>}
        </div>;
      })}
    </section>}
    {preview && <FiledOriginalPreview {...preview} close={()=>setPreview(null)}/>}
    {Scanner && <Scanner purpose="bol" continuousBol loadLabel={load.load_number+' · Pickup'}
      onCancel={()=>{scan.current=null; setScanner(null);}}
      onChooseFile={()=>{scan.current=null; flushSync(()=>setScanner(null)); bol.current?.click();}} onUpload={saveScan}/>}
  </div>;
}
