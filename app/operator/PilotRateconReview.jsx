'use client';

import {useEffect, useId, useRef, useState} from 'react';
import {driverSharedDocuments,loadSavedOriginal} from './portalData.js';
import {enablePdfPinchZoom} from './pdfPinchZoom.js';
import {createPdfPageWindow} from './pdfPageWindow.js';
import {readDeadline} from './operatorRead.js';
import styles from './operator.module.css';

export function PdfDialog({client, doc, cachedBlob, onReviewed, onClose, heading = "Rate confirmation", driverPreview=false, toolbarAction, renderToolbar, keepPinchZoom=false, initialPage=1, offerOriginal=false}) {
  const dialog = useRef(null);
  const pages = useRef(null);
  const scroll = useRef(null);
  const reviewed = useRef(onReviewed);
  reviewed.current=onReviewed;
  const title = useId();
  const [attempt, setAttempt] = useState(0);
  const [scale, setScale] = useState(1);
  const enlarged = scale > 1;
  const toggleZoom = () => setScale(enlarged ? 1 : 2);
  useEffect(() => {
    if (keepPinchZoom) return enablePdfPinchZoom(pages.current, setScale);
  }, [keepPinchZoom]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [fileUrl,setFileUrl] = useState('');
  // Keep the original across render retries. The caller keys the viewer to a document revision.
  const original = useRef(cachedBlob);
  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  useEffect(() => {
    let active = true;
    let task;
    let pageWindow;
    let originalUrl;
    const container = pages.current;
    container.replaceChildren();
    setMessage('Opening PDF…');
    setError('');
    setFileUrl('');
    async function render() {
      if (driverPreview) {
        const {data,error} = await driverSharedDocuments(client,'id').eq('id',doc.id).eq('is_current',true).maybeSingle();
        if (error || !data) throw Error('Rate confirmation unavailable.');
      }
      // The driver can open or save the verified PDF even if the phone can't
      // load the renderer or its worker. Viewing alone never confirms a load.
      const renderer = import('pdfjs-dist/build/pdf.mjs').catch(()=>null);
      const source = original.current || loadSavedOriginal(client, doc);
      const blob = await (offerOriginal ? readDeadline(source,30000) : source);
      if (!active) return;
      original.current = blob;
      if (offerOriginal && blob.type==='application/pdf') {
        originalUrl=URL.createObjectURL(blob);
        setFileUrl(originalUrl);
      }
      const pdfjs = await renderer;
      if (!active) return;
      if (!pdfjs) throw Error('PDF viewer unavailable.');
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
      const data = await blob.arrayBuffer();
      if (!active) return;
      task = pdfjs.getDocument({data, isEvalSupported: false});
      const pdf = await task.promise;
      if(!active)return;
      pageWindow=createPdfPageWindow({pdf,container,scrollRoot:scroll.current,initialPage,
        onReady:()=>{if(active){setMessage('');reviewed.current?.({blob});}},
        onError:()=>{if(active){setMessage('');setError('Could not open the PDF. Try again.');}},
      });
      await pageWindow.ready;
    }
    render().catch(e => {
      if (active) {
        setMessage('');
        setError(e.message?.startsWith('The downloaded') ? e.message : originalUrl
          ? 'Preview unavailable. Tap Open PDF or Save PDF below.'
          : offerOriginal ? 'Could not load the rate confirmation. Check your connection and try again.'
          : 'Could not open the PDF. Try again.');
      }
    });
    return () => {
      active = false;
      if(originalUrl)URL.revokeObjectURL(originalUrl);
      pageWindow?.destroy();
      if (task) void task.destroy().catch(() => {});
    };
  }, [client, doc, attempt, driverPreview, initialPage, offerOriginal]);

  return <dialog ref={dialog} className={styles.pdfDialog} data-rate-original={offerOriginal || undefined} aria-labelledby={title}
    onCancel={event => { event.preventDefault(); onClose(); }}>
    <header className={styles.pdfToolbar}>
      {renderToolbar ? renderToolbar({title, enlarged, toggleZoom, pages}) : <>
      <h3 id={title}>{heading}</h3>
      <div className={styles.pdfActions}>
        {toolbarAction}
        <button type="button" onClick={toggleZoom}>{enlarged ? 'Fit width' : 'Zoom 2×'}</button>
        <button type="button" autoFocus onClick={onClose}>Close</button>
      </div></>}
    </header>
    <div ref={scroll} className={styles.pdfScroll} style={keepPinchZoom ? {touchAction:"pan-x pan-y"} : undefined}>
      {message && <p role="status">{message}</p>}
      {error && <div role="alert"><p>{error}</p><button type="button" onClick={() => setAttempt(n => n + 1)}>Try again</button></div>}
      <div ref={pages} data-reading-surface={keepPinchZoom ? undefined : ''} className={styles.pdfPages} style={{width: (scale*100)+'%'}}/>
    </div>
    {fileUrl && <footer className={styles.rateFileActions}>
      <a href={fileUrl} target="_blank" rel="noopener noreferrer">Open PDF</a>
      <a href={fileUrl} download={doc.file_name || 'Rate-confirmation.pdf'}>Save PDF</a>
    </footer>}
  </dialog>;
}

export default function PilotRateconReview({client, doc, review, onReviewed, accepted, label, className, ariaLabel, driverPreview=false, offerOriginal=false}) {
  // The load card keys this viewer by ID + checksum. Keep the same document
  // while reading, even if a refresh returns a new object for that revision.
  const [openedDoc, setOpenedDoc] = useState(null);
  const opener = useRef(null);
  function close() {
    setOpenedDoc(null);
    requestAnimationFrame(() => opener.current?.focus({preventScroll: true}));
  }
  return <>
    <button ref={opener} type="button" className={className || styles.pilotReviewButton} aria-label={ariaLabel}
      aria-haspopup="dialog" onClick={() => setOpenedDoc(doc)}>
      {label || (accepted || review ? 'View rate confirmation' : 'Review rate confirmation')}
    </button>
    {openedDoc && <PdfDialog keepPinchZoom client={client} doc={offerOriginal ? openedDoc : doc} offerOriginal={offerOriginal}
      cachedBlob={review?.blob} driverPreview={driverPreview} onReviewed={onReviewed} onClose={close}/>}
  </>;
}
