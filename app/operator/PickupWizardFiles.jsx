'use client';

import React, {useEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {FiledOriginalPreview} from './PickupBol.jsx';
import PickupThumbnail from './PickupThumbnail.jsx';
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
    {name==='folder' && <path d="M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v1M3 19l3-9h16l-3 9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/>}
    {name==='preview' && <><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></>}
    {name==='remove' && <path d="m6 6 12 12M6 18 18 6"/>}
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
  return <div className={bol ? ui.paperSources : ui.photoSources}>
    <button type="button" disabled={disabled} onClick={()=>camera.current.click()}>
      <Icon name="camera"/>{bol ? 'Take Photo' : 'Add '+category+' photo'}
    </button>
    <button type="button" disabled={disabled} aria-label={bol ? undefined : 'Choose '+category+' photos'}
      onClick={()=>picker.current.click()}>
      <Icon name={bol?'folder':'gallery'}/>{bol ? 'Import File' : 'Photos'}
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
  const recent = useRef(new Map());
  const [error,setError] = useState('');
  const [Scanner,setScanner] = useState(null);
  const [preview,setPreview] = useState(null);
  const [opening,setOpening] = useState(false);
  const mounted = useRef(true), running = useRef(false), queue = useRef([]), scan = useRef(null);
  const bol = useRef(null), cargo = useRef(null), seal = useRef(null);
  const pending = !!(progress || failed.length || opening || Scanner || preview);
  const blocked = !!(disabled || opening || Scanner || preview);
  const relevant = (docs || []).filter(doc=>kind==='bol' ? doc.kind==='bol' : ['cargo','seal'].includes(doc.attachment_kind));
  const ids = new Set(relevant.map(doc=>doc.id));
  const removed = [...excluded].filter(id=>ids.has(id));
  const saved = relevant.filter(doc=>!excluded.has(doc.id));
  const numbers = {bol:0,cargo:0,seal:0};

  useEffect(()=>{
    mounted.current = true;
    return ()=>{ mounted.current = false; queue.current = []; };
  },[]);
  useEffect(()=>{ onBusy(pending); },[onBusy,pending]);

  async function upload(row) {
    const doc = await filePickupAttachment(client,load.id,stop.key,row.file,row.id,row.category);
    if (!mounted.current) return;
    // Reuse freshly uploaded bytes for thumbnails. Older files remain available on the load.
    recent.current.set(doc.id,row.file);
    if (recent.current.size>8) recent.current.delete(recent.current.keys().next().value);
    onSaved(doc);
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
    {kind==='bol' ? <>
      {process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER!=='false' &&
        <button type="button" className={ui.smartScan} disabled={blocked || !!progress} onClick={openScanner}>
          <Icon name="scan"/>Smart Scan
        </button>}
      <Sources category="bol" choose={choose} disabled={blocked} picker={bol}/>
      {transportFile && <button type="button" disabled={blocked} onClick={()=>choose([transportFile],'bol')}>Use scanned BOL</button>}
    </> : <>
      <Sources category="cargo" choose={choose} disabled={blocked} picker={cargo}/>
      <Sources category="seal" choose={choose} disabled={blocked} picker={seal}/>
    </>}
    {(progress || opening) && <small role="status" data-pickup-queued={progress?.category}>{progress?.label || 'Opening…'}</small>}
    {error && <small role="alert">{error}</small>}
    {failed.map(row=><div className={ui.failed} key={row.id} data-pickup-queued={row.category}>
      <small role="alert">{names[row.category]} · {row.file.name} · {row.error}</small>
      <button type="button" disabled={blocked} aria-label={'Retry '+row.file.name} onClick={()=>resolveFailure(row,true)}>Retry</button>
      <button type="button" disabled={blocked} aria-label={'Remove '+row.file.name} onClick={()=>resolveFailure(row,false)}>Remove</button>
    </div>)}
    {(!!relevant.length || (client?.demoPickup && demoSamples)) && <section className={ui.gallery} aria-label="Saved pickup files">
      <div className={ui.count}>
        {!!relevant.length && <strong role="status">✓ {saved.length} saved</strong>}
        {client?.demoPickup && demoSamples && <button className={ui.example} type="button" disabled={blocked || !!progress} onClick={useSample}>
          {kind==='bol'?'Use sample BOL':'Use sample photos'}
        </button>}
      </div>
      {onToggle && removed.length>0 && <div className={ui.undo}>
        <small role="status">{removed.length} removed from email</small>
        <button type="button" disabled={blocked} onClick={()=>onToggle(removed.at(-1))}>Undo</button>
      </div>}
      {!!saved.length && <div className={ui.thumbs}>{saved.map(doc=>{
        const category = doc.attachment_kind || doc.kind;
        const label = names[category]+' '+(++numbers[category]);
        return <div key={doc.id} className={ui.document} data-pickup-saved={category}>
          <button type="button" className={ui.view} aria-label={'Preview '+label} title={doc.file_name}
            disabled={blocked || !!progress} onClick={()=>openSaved(doc)}>
            <PickupThumbnail client={client} doc={doc} file={recent.current.get(doc.id)}/>
            <span>{label}</span><Icon name="preview"/>
          </button>
          {onToggle && <button type="button" className={ui.remove} disabled={blocked}
            aria-label={'Remove '+label} title="Remove from email" onClick={()=>onToggle(doc.id)}><Icon name="remove"/></button>}
        </div>;
      })}</div>}
    </section>}
    {preview && <FiledOriginalPreview {...preview} close={()=>setPreview(null)}/>}
    {Scanner && <Scanner purpose="bol" continuousBol loadLabel={load.load_number+' · Pickup'}
      onCancel={()=>{scan.current=null; setScanner(null);}}
      onChooseFile={()=>{scan.current=null; flushSync(()=>setScanner(null)); bol.current?.click();}} onUpload={saveScan}/>}
  </div>;
}
