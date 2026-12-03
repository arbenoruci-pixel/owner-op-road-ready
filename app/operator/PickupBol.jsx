'use client';

import React, {useCallback, useEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {PdfDialog} from './PilotRateconReview.jsx';
import {usePortalClient} from './PortalSession.jsx';
import {loadOriginal} from './portalData.js';
import {bolFileTypes, bolMime, filePickupBol, MAX_BOL_BYTES} from './pickupBol.js';
import BolReviewEmail from './BolReviewEmail.jsx';
import {bolReviewDraft, captureBolMailGesture, prepareBolReview} from './bolReviewEmail.js';
import {openDriverMail} from './driverMail.js';
import css from './step3.module.css';

function BolPreview({blob, name, close}) {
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

export default function PickupBol({load, stop, label, transportFile, onFilePicked, requestApi}) {
  const client = usePortalClient();
  const [open,setOpen] = useState(false);
  const [openedOnce,setOpenedOnce] = useState(false);
  const [docs,setDocs] = useState(null);
  const [selected,setSelected] = useState('');
  const [file,setFile] = useState(null);
  const [Scanner,setScanner] = useState(null);
  const [preview,setPreview] = useState(null);
  const [busy,setBusy] = useState('');
  const [review,setReview] = useState(null);
  const reviewButton = useRef(null);
  const mailGesture = useRef(null);
  const [error,setError] = useState('');
  const [listError,setListError] = useState(false);
  const [saved,setSaved] = useState(false);
  const input = useRef(null);
  const intent = useRef(null);
  const lock = useRef(false);
  const mounted = useRef(true);
  const listRequest = useRef(0);
  const doc = docs?.find(d => d.id === selected);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; ++listRequest.current; mailGesture.current?.cancel(); };
  }, []);
  const reload = useCallback(async () => {
    const version = ++listRequest.current;
    setListError(false);
    try {
      const {data,error} = await client.rpc('rr_pickup_bol_list',{p_load_id:load.id,p_stop_key:stop.key});
      if (error || !Array.isArray(data)) throw Error();
      if (!mounted.current || listRequest.current !== version) return;
      setDocs(data);
      setSelected(previous => data.some(d => d.id === previous) ? previous : data.length === 1 ? data[0].id : '');
    } catch {
      if (mounted.current && listRequest.current === version) { setListError(true); setDocs(null); setSelected(''); }
    }
  }, [client,load.id,stop.key]);
  useEffect(() => { if (open) void reload(); }, [open,reload]);
  function choose(next) {
    if (!next) return false;
    try {
      bolMime(next);
      intent.current = {file:next,id:crypto.randomUUID()};
      setFile(next); setSaved(false); setError(''); return true;
    } catch (e) { setError(e.message); return false; }
  }
  function openReview(document, original=null, gesture=null) {
    const promise = prepareBolReview({client,requestApi,loadId:load.id,stopKey:stop.key,documentId:document.id,origin:window.location.origin});
    setReview({doc:document,original,promise});
    if (gesture) void promise.then(result => {
      if (!gesture.take() || !mounted.current || !result.url) return;
      const draft = bolReviewDraft({...result,loadNumber:load.load_number,stopLabel:label,place:stop.place});
      if (draft) openDriverMail(draft.href);
    });
  }
  function closeReview() {
    mailGesture.current?.cancel();
    setReview(null);
    requestAnimationFrame(() => reviewButton.current?.focus({preventScroll:true}));
  }
  async function save(original) {
    if (lock.current) return;
    mailGesture.current?.cancel();
    const gesture = captureBolMailGesture();
    mailGesture.current = gesture;
    lock.current = true; setBusy('saving'); setError('');
    if (intent.current?.file !== original) intent.current = {file:original,id:crypto.randomUUID()};
    try {
      const result = await filePickupBol(client,load.id,stop.key,original,intent.current.id);
      if (!mounted.current) return;
      ++listRequest.current;
      setDocs(previous => [result,...(previous || []).filter(item => item.id !== result.id)]);
      setSelected(result.id); setFile(null); setScanner(null); setSaved(true); setListError(false); intent.current = null;
      openReview(result,original,gesture);
    } catch (cause) {
      gesture?.cancel();
      if (mounted.current) setError(cause.message);
      throw cause;
    } finally {
      lock.current = false;
      if (mounted.current) setBusy('');
    }
  }
  async function showPreview() {
    if (lock.current || (!file && !doc)) return;
    lock.current = true; setBusy('preview'); setError('');
    try {
      const blob = file ? file.slice(0,file.size,bolMime(file)) : await loadOriginal(client,doc);
      if (mounted.current) setPreview({blob,name:file?.name || doc.file_name});
    } catch { if (mounted.current) setError('Could not open this BOL. Check your connection and try again.'); }
    finally { lock.current = false; if (mounted.current) setBusy(''); }
  }
  async function openScanner() {
    if (lock.current) return;
    lock.current = true; setBusy('scanner'); setError('');
    try {
      const {default:component} = await import('roadready-pod-scanner');
      if (!component) throw Error();
      if (mounted.current) setScanner(() => component);
    } catch { if (mounted.current) setError('Scanner unavailable. Choose a PDF or photo.'); }
    finally { lock.current = false; if (mounted.current) setBusy(''); }
  }
  const disabled = Boolean(busy || review);
  return <details id={'rr-pickup-bol-'+load.id+'-'+stop.key} className={css.uploadControl} onToggle={e => {setOpen(e.currentTarget.open); if (e.currentTarget.open) setOpenedOnce(true);}}>
    <summary>Pickup BOL</summary>
    {openedOnce && <div className={css.form} data-operator-update-pending={Boolean(file || Scanner || preview || disabled)}>
      {docs === null && !listError && <small role="status">Loading saved BOLs…</small>}
      {listError && <div role="alert">Could not load saved BOLs. <button type="button" onClick={reload}>Retry</button></div>}
      {docs?.length > 1 && !file && <label>Saved BOL<select value={selected} disabled={disabled} onChange={e => {
        setSelected(e.target.value); setSaved(false); setError('');
      }}><option value="">Choose the file to send</option>{docs.map(d => <option key={d.id} value={d.id}>{d.file_name} · {new Date(d.created_at).toLocaleString()}</option>)}</select></label>}
      {(doc || file) && <div className={css.bolRecipient}>
        <small>{file ? 'Selected file' : 'Saved BOL'} · Load #{load.load_number} · {label}</small>
        <strong>{file?.name || doc.file_name}</strong>
      </div>}
      {(file || doc) && <button type="button" disabled={disabled} onClick={showPreview}>{busy === 'preview' ? 'Opening…' : 'Preview BOL'}</button>}
      {file ? <div className={css.podSources}>
        <button className={css.primary} type="button" disabled={disabled} onClick={() => {void save(file).catch(() => {});}}>{busy === 'saving' ? 'Saving…' : 'Save BOL'}</button>
        <button type="button" disabled={disabled} onClick={() => {setFile(null); setError('');}}>Cancel</button>
      </div> : doc && <button ref={reviewButton} type="button" className={css.primary} disabled={disabled} onClick={() => openReview(doc)}>Email BOL to broker</button>}
      {saved && <small role="status">BOL saved to this pickup.</small>}
      <input ref={input} type="file" hidden accept={bolFileTypes.join(',')} aria-label="Choose pickup BOL file" onChange={e => {
        const next = e.target.files?.[0]; e.target.value = ''; choose(next);
      }}/>
      {!file && <div className={css.podSources}>
        {process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER !== 'false' && <button type="button" disabled={disabled} onClick={openScanner}>{busy === 'scanner' ? 'Opening…' : 'Scan BOL'}</button>}
        <button type="button" disabled={disabled} onClick={() => input.current.click()}>Choose file</button>
      </div>}
      {!file && transportFile && <button type="button" disabled={disabled} onClick={() => {
        if (choose(transportFile)) onFilePicked?.();
      }}>Use scanned BOL for {label.toLowerCase()}</button>}
      {!doc && !file && <small>PDF, JPEG, PNG, or WebP · Up to 2.9 MB</small>}
      {error && <small role="alert">{error}</small>}
    </div>}
    {review && <BolReviewEmail client={client} load={load} stop={stop} label={label} review={review} close={closeReview}
      retry={() => openReview(review.doc,review.original)}/>}
    {preview && <BolPreview {...preview} close={() => setPreview(null)}/>}
    {Scanner && <Scanner purpose="bol" loadLabel={load.load_number+' · '+label} onCancel={() => setScanner(null)}
      onChooseFile={() => {flushSync(() => setScanner(null)); input.current?.click();}} onUpload={save}/>}
  </details>;
}
