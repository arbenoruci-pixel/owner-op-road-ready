'use client';

import {useEffect, useId, useRef, useState} from 'react';
import {driverSharedDocuments,loadOriginal} from './portalData.js';
import {enablePdfPinchZoom} from './pdfPinchZoom.js';
import styles from './operator.module.css';

export function PdfDialog({client, doc, cachedBlob, onReviewed, onClose, heading = "Rate confirmation", driverPreview=false, toolbarAction, renderToolbar, keepPinchZoom=false, initialPage=1}) {
  const dialog = useRef(null);
  const pages = useRef(null);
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
    const container = pages.current;
    container.replaceChildren();
    setMessage('Opening PDF…');
    setError('');
    async function render() {
      if (driverPreview) {
        const {data,error} = await driverSharedDocuments(client,'id').eq('id',doc.id).eq('is_current',true).maybeSingle();
        if (error || !data) throw Error('Rate confirmation unavailable.');
      }
      const [pdfjs, blob] = await Promise.all([
        import('pdfjs-dist/build/pdf.mjs'),
        original.current || loadOriginal(client, doc),
      ]);
      if (!active) return;
      original.current = blob;
      pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
      const data = await blob.arrayBuffer();
      if (!active) return;
      task = pdfjs.getDocument({data, isEvalSupported: false});
      const pdf = await task.promise;
      for (let n = 1; active && n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n);
        if (!active) return;
        const width = Math.min(1400, Math.max(800, container.clientWidth * (window.devicePixelRatio || 1)));
        const viewport = page.getViewport({scale: width / page.getViewport({scale: 1}).width});
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        canvas.setAttribute('role', 'img');
        canvas.setAttribute('aria-label', 'Page ' + n + ' of ' + pdf.numPages);
        await page.render({canvasContext: canvas.getContext('2d'), viewport}).promise;
        if (!active) return;
        container.append(canvas);
        // Include the following page in layout so a short corrected page can be centered.
        if (initialPage > 1 && n === Math.min(initialPage+1,pdf.numPages)) {
          container.children[initialPage-1]?.scrollIntoView({block:'center',behavior:'instant'});
        }
        page.cleanup();
      }
      if (active) {
        setMessage('');
        onReviewed?.({blob});
      }
    }
    render().catch(e => {
      if (active) {
        setMessage('');
        setError(e.message?.startsWith('The downloaded') ? e.message : 'Could not open the PDF. Try again.');
      }
    });
    return () => {
      active = false;
      if (task) void task.destroy().catch(() => {});
    };
  }, [client, doc, attempt, onReviewed, driverPreview, initialPage]);

  return <dialog ref={dialog} className={styles.pdfDialog} aria-labelledby={title}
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
    <div className={styles.pdfScroll} style={keepPinchZoom ? {touchAction:"pan-x pan-y"} : undefined}>
      {message && <p role="status">{message}</p>}
      {error && <div role="alert"><p>{error}</p><button type="button" onClick={() => setAttempt(n => n + 1)}>Try again</button></div>}
      <div ref={pages} data-reading-surface={keepPinchZoom ? undefined : ''} className={styles.pdfPages} style={{width: (scale*100)+'%'}}/>
    </div>
  </dialog>;
}

export default function PilotRateconReview({client, doc, review, onReviewed, accepted, label, driverPreview=false}) {
  const [open, setOpen] = useState(false);
  const opener = useRef(null);
  function close() {
    setOpen(false);
    requestAnimationFrame(() => opener.current?.focus({preventScroll: true}));
  }
  return <>
    <button ref={opener} type="button" className={styles.pilotReviewButton}
      aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {label || (accepted || review ? 'View rate confirmation' : 'Review rate confirmation')}
    </button>
    {open && <PdfDialog keepPinchZoom client={client} doc={doc} cachedBlob={review?.blob} driverPreview={driverPreview} onReviewed={onReviewed} onClose={close}/>}
  </>;
}
