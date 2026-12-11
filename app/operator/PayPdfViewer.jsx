'use client';

import React, {useEffect, useRef, useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {PdfDialog} from './PilotRateconReview.jsx';
import {loadSavedOriginal} from './portalData.js';
import css from './payWallet.module.css';

export async function loadPayPdf(client, operatorId, documentId) {
  const fields = 'id,operator_id,title,category,slot_key,issued_on,expires_on,is_current,revision,file_name,mime_type,byte_size,sha256,chunk_count,is_ready';
  const {data, error} = await client.from('rr_lease_wallet_documents').select(fields)
    .eq('operator_id', operatorId).eq('id', documentId).eq('is_ready', true)
    .eq('is_current', true).eq('category', 'other').eq('mime_type', 'application/pdf')
    .or('slot_key.like.relay.statement.%,slot_key.like.settlement.%').maybeSingle();
  if (error || !data) throw new Error('Could not open this settlement document. Refresh Pay and try again.');
  const blob = await loadSavedOriginal(client, {...data, storage_backend:'database'}, 'rr_lease_wallet_download_chunk');
  return new File([blob], data.file_name || 'Settlement.pdf', {type:blob.type});
}

export function SavePdf({file, heading}) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const next = URL.createObjectURL(file);
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [file]);
  return url ? <a href={url} download={file.name || heading + '.pdf'} aria-label="Save PDF"
    style={{display:'inline-flex', alignItems:'center', minHeight:44, paddingInline:6, color:'var(--accent)'}}>Save</a> : null;
}

export function PayStatementDialog({file, reader, onDetails}) {
  const [shareFailed,setShareFailed] = useState(false);
  const canShare = !shareFailed && typeof navigator.share === 'function' && navigator.canShare?.({files:[file]});
  async function share() {
    try { await navigator.share({files:[file],title:'Settlement · ' + reader.week}); }
    catch (error) { if (error.name !== 'AbortError') setShareFailed(true); }
  }
  return <PdfDialog cachedBlob={file} heading={reader.week} onClose={reader.back}
    renderToolbar={({title,enlarged,toggleZoom}) => <div className={css.readerToolbar}>
      <div><button type="button" autoFocus aria-label="Back to Pay" onClick={reader.back}>‹ Pay</button>
        <h3 id={title}>{reader.week}</h3>
        {canShare ? <button type="button" aria-label="Share PDF" onClick={share}>Share</button> : <SavePdf file={file} heading={reader.week}/>}
      </div>
      <div><button type="button" onClick={onDetails || reader.showDetails}>Week details</button>
        {reader.editDraftCosts && <button type="button" onClick={reader.editDraftCosts}>Edit draft costs</button>}
        {reader.officeDraft && canShare && <SavePdf file={file} heading={reader.week}/>}
        <button type="button" onClick={toggleZoom}>{enlarged ? 'Fit width' : 'Zoom 2×'}</button></div>
      {shareFailed && <small role="status">Sharing is unavailable. Use Save to download the PDF.</small>}
    </div>}/>;
}

export function DirectPayPdf({documentId, operatorId, reader}) {
  const client = usePortalClient();
  const [file,setFile] = useState(null);
  const [error,setError] = useState('');
  useEffect(() => {
    let active = true;
    loadPayPdf(client,operatorId,documentId).then(blob => { if (active) setFile(blob); })
      .catch(failure => { if (active) setError(failure.message || 'Could not open this statement.'); });
    return () => { active = false; };
  }, [client,operatorId,documentId]);
  if (file) return <PayStatementDialog file={file} reader={reader}/>;
  return <div className={css.screen}>
    <button type="button" className={css.payBack} aria-label="Back to Pay" onClick={reader.back}>‹ Pay</button>
    {error ? <p role="alert">{error}</p> : <p role="status">Opening statement…</p>}
    <button type="button" onClick={reader.showDetails}>Week details</button>
    {reader.editDraftCosts && <button type="button" onClick={reader.editDraftCosts}>Edit draft costs</button>}
  </div>;
}

function DocumentButton({operatorId, documentId, label, heading, className, cachedBlob,editDraftCosts}) {
  const client = usePortalClient();
  const opener = useRef(null);
  const [requested, setRequested] = useState(false);
  const [download, setDownload] = useState(null);
  const [error, setError] = useState('');
  const file = requested && (cachedBlob || download);

  useEffect(() => {
    if (!requested || cachedBlob) return;
    let active = true;
    loadPayPdf(client, operatorId, documentId).then(blob => {
      if (active) setDownload(blob);
    }).catch(failure => {
      if (active) {
        setError(failure.message || 'Could not open this PDF. Try again.');
        setRequested(false);
      }
    });
    return () => { active = false; };
  }, [requested, cachedBlob, client, operatorId, documentId]);

  function close() {
    setRequested(false);
    setDownload(null);
    requestAnimationFrame(() => opener.current?.focus({preventScroll:true}));
  }

  return <>
    <button type="button" ref={opener} className={className} aria-haspopup="dialog"
      disabled={requested && !file} onClick={() => { setError(''); setRequested(true); }}>
      {requested && !file ? 'Opening PDF…' : label}
    </button>
    {error && <p role="alert">{error}</p>}
    {file && <PdfDialog cachedBlob={file} heading={heading} onClose={close} toolbarAction={<SavePdf file={file} heading={heading}/>}
      renderToolbar={editDraftCosts?({title,enlarged,toggleZoom})=><div className={css.readerToolbar}>
        <div><h3 id={title}>{heading}</h3><SavePdf file={file} heading={heading}/>
          <button type="button" autoFocus onClick={close}>Close</button></div>
        <div><button type="button" onClick={()=>{close();editDraftCosts();}}>Edit draft costs</button>
          <button type="button" onClick={toggleZoom}>{enlarged?'Fit width':'Zoom 2×'}</button></div>
      </div>:undefined}/>}
  </>;
}

export default function PayPdfViewer({operatorId, documentId, cachedBlob, className, editDraftCosts,label = 'View settlement PDF', heading = 'Settlement PDF'}) {
  if (!operatorId || !documentId) return null;
  return <DocumentButton key={operatorId + '/' + documentId} operatorId={operatorId} documentId={documentId}
    cachedBlob={cachedBlob} label={label} heading={heading} className={className} editDraftCosts={editDraftCosts}/>;
}

export function WalletWeekFiles({rows,operatorId}) {
  return rows?.map(({doc}) => <section key={doc.id} aria-label="Saved settlement">
    <h3>{doc.title}</h3>
    <PayPdfViewer operatorId={operatorId} documentId={doc.id}/>
  </section>);
}
