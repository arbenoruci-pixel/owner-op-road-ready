'use client';

import React, {useRef, useState} from 'react';
import {PdfDialog} from './PilotRateconReview.jsx';
import {SavePdf} from './PayPdfViewer.jsx';

export default function WeekSummaryPdf({title, heading='Settlement PDF', label='View settlement PDF', operatorName,
  week, status, amountLabel, amount, rows, className}) {
  const opener = useRef(null);
  const lock = useRef(false);
  const [file,setFile] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  async function open() {
    if (lock.current) return;
    lock.current=true;
    setBusy(true);
    setError('');
    try {
      const {buildWeeklySummaryPdf} = await import('./weeklySummaryPdf.js');
      const bytes = await buildWeeklySummaryPdf({title,operatorName,week,status,amountLabel,amount,rows});
      const filename = (title+' '+week).replace(/[/\\:*?"<>|]/g,'-');
      setFile(new File([bytes],filename+'.pdf',{type:'application/pdf'}));
    } catch { setError('Could not open the weekly PDF. Try again.'); }
    finally { lock.current=false; setBusy(false); }
  }
  function close() {
    setFile(null);
    requestAnimationFrame(()=>opener.current?.focus({preventScroll:true}));
  }
  return <>
    <button type="button" ref={opener} disabled={busy} className={className} aria-haspopup="dialog" onClick={open}>
      {busy ? 'Opening PDF…' : label}
    </button>
    {error && <p role="alert">{error}</p>}
    {file && <PdfDialog cachedBlob={file} heading={heading} onClose={close} toolbarAction={<SavePdf file={file} heading={heading}/>}/>}
  </>;
}
