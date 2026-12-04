'use client';

import React, {useEffect, useRef, useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {PdfDialog} from './PilotRateconReview.jsx';
import {loadOriginal} from './portalData.js';

export async function loadPayPdf(client, operatorId, documentId) {
  const fields = 'id,file_name,mime_type,byte_size,sha256,chunk_count,is_ready';
  const {data, error} = await client.from('rr_lease_wallet_documents').select(fields)
    .eq('operator_id', operatorId).eq('id', documentId).eq('is_ready', true)
    .eq('is_current', true).eq('category', 'other').eq('mime_type', 'application/pdf')
    .or('slot_key.like.relay.statement.%,slot_key.like.settlement.%').maybeSingle();
  if (error || !data) throw new Error('Could not open this settlement document. Refresh Pay and try again.');
  const blob = await loadOriginal(client, {...data, storage_backend:'database'}, 'rr_lease_wallet_download_chunk');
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

function DocumentButton({operatorId, documentId, label, heading, className, cachedBlob}) {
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
    {file && <PdfDialog cachedBlob={file} heading={heading} onClose={close} toolbarAction={<SavePdf file={file} heading={heading}/>}/>}
  </>;
}

export default function PayPdfViewer({operatorId, documentId, cachedBlob, className, label = 'View settlement PDF', heading = 'Settlement PDF'}) {
  if (!operatorId || !documentId) return null;
  return <DocumentButton key={operatorId + '/' + documentId} operatorId={operatorId} documentId={documentId}
    cachedBlob={cachedBlob} label={label} heading={heading} className={className}/>;
}
