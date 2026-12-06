'use client';

import React, {useCallback, useEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {PdfDialog} from './PilotRateconReview.jsx';
import {usePortalClient} from './PortalSession.jsx';
import {loadOriginal} from './portalData.js';
import {Icon,savedLabel,usePickupPages} from './PickupFileUI.jsx';
import PickupThumbnail from './PickupThumbnail.jsx';
import {bolMime, filePickupAttachment, preparePickupFiles} from './pickupBol.js';
import BolReviewEmail from './BolReviewEmail.jsx';
import {prepareBolReview} from './bolReviewEmail.js';
import {StopDocumentComposer} from './StopBrokerUpdate.jsx';
import css from './step3.module.css';
import ui from './pickupAttachments.module.css';

export function FiledOriginalPreview({blob, name, close}) {
  const dialog = useRef(null);
  const [imageUrl, setImageUrl] = useState('');
  useEffect(() => {
    if (!dialog.current) return;
    const element = dialog.current;
    const url = URL.createObjectURL(blob);
    setImageUrl(url);
    element.showModal();
    return () => { element.close(); URL.revokeObjectURL(url); };
  }, [blob]);
  if (blob.type === 'application/pdf') return <PdfDialog heading={name} cachedBlob={blob} onClose={close}/>;
  return <dialog className={css.bolImage} ref={dialog} aria-label={name} onCancel={e => { e.preventDefault(); close(); }}>
    <button type="button" autoFocus onClick={close}>Close</button>
    {imageUrl && <img src={imageUrl} alt={name}/>}
  </dialog>;
}

const types = {bol:'BOL',cargo:'Cargo',seal:'Seal'};
const addDocs = (previous, added) => [...new Map([...(previous || []),...added].map(doc=>[doc.id,doc])).values()];

export default function PickupBol({load,stop,label,transportFile,onFilePicked,requestApi,onSaved,office=false,autoOpen=false}) {
  const client = usePortalClient();
  const [open,setOpen] = useState(false);
  const [openedOnce,setOpenedOnce] = useState(false);
  const [docs,setDocs] = useState(null);
  const {pageCounts,onPageCount}=usePickupPages();
  const recent=useRef(new Map());
  const [kind,setKind] = useState('bol');
  const [queue,setQueue] = useState([]);
  const [Scanner,setScanner] = useState(null);
  const [preview,setPreview] = useState(null);
  const [busy,setBusy] = useState('');
  const [review,setReview] = useState(null);
  const [mail,setMail] = useState(false);
  const [error,setError] = useState('');
  const [listError,setListError] = useState(false);
  const [notice,setNotice] = useState('');
  const panel = useRef(null), input = useRef(null), camera = useRef(null), reviewButton = useRef(null);
  const scanIntent = useRef(null), dirty = useRef(false), lock = useRef(false);
  const mounted = useRef(true), listRequest = useRef(0);
  const bols = (docs || []).filter(d=>d.kind==='bol' && (!d.attachment_kind || d.attachment_kind==='bol'));
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++listRequest.current; };
  }, []);
  useEffect(() => { if (autoOpen && panel.current) panel.current.open = true; },[autoOpen]);
  const reload = useCallback(async () => {
    const version = ++listRequest.current;
    setListError(false);
    try {
      const {data,error} = await client.rpc('rr_pickup_attachments',{p_load_id:load.id,p_stop_key:stop.key});
      if (error || !Array.isArray(data)) throw Error();
      if (!mounted.current || listRequest.current !== version) return;
      // A list started before a save can finish afterwards. Keep the new receipts, too.
      setDocs(previous=>addDocs(data,previous || []));
    } catch {
      if (mounted.current && listRequest.current === version) setListError(true);
    }
  }, [client,load.id,stop.key]);
  useEffect(() => { if (open) void reload(); }, [open,reload]);
  // Route refreshes can remount the guide. Defer until every outstanding file is safe.
  useEffect(()=>{
    if (dirty.current && !busy && !queue.length && !Scanner) {
      dirty.current = false;
      onSaved?.();
    }
  },[queue,busy,Scanner,onSaved]);

  async function choose(files, category=kind) {
    if (!files.length || lock.current) return;
    lock.current = true;
    setError(''); setNotice('');
    const failed = [];
    try {
      for (const [i,file] of files.entries()) {
        if (!mounted.current) return;
        setBusy('Preparing '+(i+1)+' of '+files.length+'…');
        try {
          const parts = await preparePickupFiles(file);
          if (!mounted.current) return;
          const rows = parts.map(part => ({file:part,kind:category,id:crypto.randomUUID(),converted:part!==file}));
          setQueue(previous=>[...previous,...rows]);
          if (file === transportFile) onFilePicked?.();
        } catch (cause) { failed.push(file.name+': '+cause.message); }
      }
    } finally {
      lock.current = false;
      if (mounted.current) { setBusy(''); setError(failed.join(' ')); }
    }
  }
  function pick(event) {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = '';
    void choose(files);
  }
  async function upload(row) {
    const result = await filePickupAttachment(client,load.id,stop.key,row.file,row.id,row.kind);
    if (mounted.current) {
      dirty.current = true;
      recent.current.set(result.id,row.file);
      if (recent.current.size>8) recent.current.delete(recent.current.keys().next().value);
      setDocs(previous=>addDocs(previous,[result]));
    }
  }
  async function saveQueue() {
    if (lock.current || !queue.length) return;
    lock.current = true; setNotice(''); setError('');
    let saved = 0;
    try {
      for (const [i,row] of queue.entries()) {
        if (!mounted.current) return;
        setBusy('Uploading '+(i+1)+' of '+queue.length+'…');
        try {
          await upload(row);
          if (!mounted.current) return;
          saved++;
          setQueue(previous=>previous.filter(item=>item.id!==row.id));
        } catch (cause) {
          if (mounted.current) setQueue(previous=>previous.map(item=>item.id===row.id ? {...row,error:cause.message} : item));
        }
      }
      if (mounted.current) {
        if (saved) setNotice(saved+' of '+queue.length+' saved to this pickup.');
        if (saved < queue.length) setError('Only unsaved files remain. Retry or remove them.');
      }
    } finally { lock.current = false; if (mounted.current) setBusy(''); }
  }
  async function saveScan(file,continueScanning=false) {
    if (lock.current) throw Error('Wait for this upload to finish.');
    lock.current = true; setBusy('Saving BOL…'); setError('');
    if (scanIntent.current?.file !== file) scanIntent.current = {file,id:crypto.randomUUID(),kind:'bol'};
    try {
      await upload(scanIntent.current);
      if (!mounted.current) return;
      scanIntent.current = null;
      if (!continueScanning) setScanner(null);
      setNotice('BOL saved to this pickup. You can scan more pages.');
    } finally { lock.current = false; if (mounted.current) setBusy(''); }
  }
  async function finishPickup() {
    if (lock.current || queue.length || Scanner || !stop.pickupReopened) return;
    lock.current = true;
    setBusy('Finishing pickup documents…'); setNotice(''); setError('');
    try {
      const {data,error} = await client.rpc('rr_pickup_loading',{p_load_id:load.id,p_stop_key:stop.key,p_open:false});
      if (error || data !== true) throw Error();
      if (!mounted.current) return;
      setNotice('Pickup documents complete. You can still add files anytime.');
      dirty.current = true;
    } catch {
      if (mounted.current) setError('Could not finish pickup documents. Your saved files are safe. Try again.');
    } finally { lock.current = false; if (mounted.current) setBusy(''); }
  }
  function openReview(document,original=null) {
    const promise = prepareBolReview({client,requestApi,loadId:load.id,stopKey:stop.key,documentId:document.id,origin:window.location.origin});
    setReview({doc:document,original,promise});
  }
  function closeReview() {
    setReview(null); setMail(false);
    if (mail) onSaved?.();
    requestAnimationFrame(() => reviewButton.current?.focus({preventScroll:true}));
  }
  async function showPreview({file,doc}) {
    if (lock.current) return;
    lock.current = true; setBusy('Opening…'); setError('');
    try {
      const blob = file ? file.slice(0,file.size,bolMime(file)) : await loadOriginal(client,doc);
      if (mounted.current) setPreview({blob,name:file?.name || doc.file_name});
    } catch { if (mounted.current) setError('Could not open this file. Check your connection and try again.'); }
    finally { lock.current = false; if (mounted.current) setBusy(''); }
  }
  async function openScanner() {
    if (lock.current) return;
    lock.current = true; setBusy('Opening scanner…'); setError('');
    try {
      const {default:component} = await import('roadready-pod-scanner');
      if (!component) throw Error();
      if (mounted.current) setScanner(() => component);
    } catch { if (mounted.current) setError('Scanner unavailable. Choose a PDF or photo.'); }
    finally { lock.current = false; if (mounted.current) setBusy(''); }
  }
  const disabled = Boolean(busy || review || mail || Scanner || preview);
  const uploadLabel = queue.length === 1 ? (queue[0].kind === 'bol' ? 'Save BOL' : 'Upload 1 file') : 'Upload '+queue.length+' files';
  return <details ref={panel} id={'rr-pickup-bol-'+load.id+'-'+stop.key} className={css.uploadControl}
    onToggle={e=>{setOpen(e.currentTarget.open); if(e.currentTarget.open) setOpenedOnce(true);}}>
    <summary>{office ? label+' · Add BOL & photos' : 'Pickup documents'}</summary>
    {openedOnce && <div className={css.form+' '+ui.uploader} data-operator-update-pending={Boolean(queue.length || disabled)}>
      <small>Load #{load.load_number} · {label}</small>
      {stop.pickupReopened && <div className={ui.reopened}>
        <strong>Loading in progress</strong>
        <small>Add the remaining pages and photos. Your original check-in and loaded times are saved.</small>
      </div>}
      <div className={ui.kinds} role="group" aria-label="Document type">
        {Object.entries(types).map(([key,title])=><button type="button" key={key} aria-pressed={kind===key}
          disabled={disabled} onClick={()=>setKind(key)}><Icon name={key==='bol'?'scan':key}/>{title}</button>)}
      </div>
      <div className={ui.sources}>
        {kind==='bol' && process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER !== 'false' &&
          <button type="button" className={ui.scan} disabled={disabled} onClick={openScanner}><Icon name="scan"/>Smart Scan</button>}
        <button type="button" disabled={disabled} onClick={()=>camera.current.click()}><Icon name="camera"/>Take Photo</button>
        <button type="button" disabled={disabled} onClick={()=>input.current.click()}><Icon name="folder"/>Import File</button>
      </div>
      <input ref={input} type="file" hidden multiple accept="image/*,application/pdf,.pdf" aria-label={'Choose pickup '+types[kind]+' file'} onChange={pick}/>
      <input ref={camera} type="file" hidden accept="image/*" capture="environment" aria-label={'Take '+types[kind]+' photo'} onChange={pick}/>
      <small>{kind==='bol' ? 'Scan several pages into one PDF or add more files anytime.' : 'Saved separately from the BOL.'} Large photos resize automatically. Large PDFs split by page when possible (2.9 MB per file).</small>
      {transportFile && <button type="button" disabled={disabled} onClick={()=>void choose([transportFile],'bol')}>Use scanned BOL for {label.toLowerCase()}</button>}
      {!!queue.length && <section className={ui.group} aria-label="Waiting to upload">
        <strong>Ready to upload · {queue.length}</strong>
        {queue.map(row=><div key={row.id} data-pickup-queued={row.kind} className={ui.row}>
          <button type="button" className={ui.file} disabled={disabled} onClick={()=>showPreview(row)}>
            <span>{types[row.kind]} · Preview</span>{row.file.name}
            {row.converted && <small>{row.file.type==='application/pdf' ? 'PDF part' : 'Resized photo'}</small>}
          </button>
          <button type="button" aria-label={'Remove '+row.file.name} disabled={disabled} onClick={()=>{
            setQueue(previous=>previous.filter(item=>item.id!==row.id)); setError(''); setNotice('');
          }}>Remove</button>
          {row.error && <small role="alert">{row.error}</small>}
        </div>)}
        <button type="button" className={ui.upload} disabled={disabled} onClick={saveQueue}>{uploadLabel}</button>
      </section>}
      {(busy || notice) && <small role="status" className={ui.status}>{busy || notice}</small>}
      {error && <small role="alert">{error}</small>}
      {docs===null && !listError && <small role="status">Loading saved files…</small>}
      {listError && <div role="alert">Could not load all saved files. <button type="button" onClick={reload}>Retry</button></div>}
      {!!docs?.length && <section className={ui.group} aria-label="Saved pickup files">
        <strong role="status">✓ {savedLabel(docs,pageCounts)}</strong>
        {docs.map(doc=><div key={doc.id} className={ui.row} data-pickup-saved={doc.attachment_kind || doc.kind}>
          <button type="button" disabled={disabled} className={ui.file} title={doc.file_name} onClick={()=>showPreview({doc})}>
            <PickupThumbnail client={client} doc={doc} file={recent.current.get(doc.id)} onPageCount={onPageCount}/>
            <span>{types[doc.attachment_kind || doc.kind]} · Preview{pageCounts.get(doc.id)>1 && ' · '+pageCounts.get(doc.id)+' pages'}</span>{doc.file_name}
          </button>
          {!office && doc.kind==='bol' && requestApi && <button type="button" disabled={disabled}
            aria-label={'Share BOL by secure link'+(bols.length>1 ? ' · '+doc.file_name : '')} onClick={()=>openReview(doc)}>Share link</button>}
        </div>)}
        {!office && !!bols.length && <button ref={reviewButton} type="button" className={css.primary} disabled={disabled || !!queue.length}
          onClick={()=>setMail(true)}>Email BOL to broker</button>}
      </section>}
      {stop.pickupReopened && <button type="button" className={ui.upload} disabled={disabled || !!queue.length}
        onClick={finishPickup}>Finish pickup documents</button>}
    </div>}
    {!office && mail && <StopDocumentComposer client={client} load={load} stop={stop} label={label}
      files={bols.map(doc=>({id:doc.id,name:doc.file_name,stopKey:stop.key}))} onClose={closeReview}/>}
    {!office && review && <BolReviewEmail client={client} load={load} stop={stop} label={label} review={review} close={closeReview}
      retry={()=>openReview(review.doc,review.original)}/>}
    {preview && <FiledOriginalPreview {...preview} close={()=>setPreview(null)}/>}
    {Scanner && <Scanner purpose="bol" loadLabel={load.load_number+' · '+label} onCancel={()=>{scanIntent.current=null;setScanner(null);}}
      onChooseFile={()=>{flushSync(()=>setScanner(null));input.current?.click();}} onUpload={saveScan}/>}
  </details>;
}
