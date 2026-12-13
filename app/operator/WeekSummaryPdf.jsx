'use client';

import React, {useEffect, useRef, useState} from 'react';
import {PdfDialog} from './PilotRateconReview.jsx';
import {PayStatementDialog, SavePdf} from './PayPdfViewer.jsx';

export default function WeekSummaryPdf({title, heading='Settlement PDF', label='View settlement PDF', operatorName,
  week, status, amountLabel, amount, rows, className, reader, ready=true, statementSnapshot=null, requireStatement=false}) {
  const opener = useRef(null);
  const lock = useRef(false);
  const [file,setFile] = useState(null);
  const [busy,setBusy] = useState(false);
  const [error,setError] = useState('');
  async function open() {
    if (lock.current || !ready) return;
    // Settlement PDFs may never silently fall back to the generic activity PDF.
    if(requireStatement&&!statementSnapshot){setError('The complete settlement is required. Refresh Pay.');return;}
    lock.current=true;
    setBusy(true);
    setError('');
    try {
      if(statementSnapshot){
        const {buildWeeklyStatement}=await import('./weeklyStatement.js');
        setFile(await buildWeeklyStatement(statementSnapshot));
      }else{
        const {buildWeeklySummaryPdf} = await import('./weeklySummaryPdf.js');
        const bytes = await buildWeeklySummaryPdf({title,operatorName,week,status,amountLabel,amount,rows});
        const filename = (title+' '+week).replace(/[/\\:*?"<>|]/g,'-');
        setFile(new File([bytes],filename+'.pdf',{type:'application/pdf'}));
      }
    } catch { setError('Could not open the weekly PDF. Try again.'); }
    finally { lock.current=false; setBusy(false); }
  }
  const opened = useRef(false);
  useEffect(() => {
    if (!reader || !ready || opened.current) return;
    opened.current = true;
    void open();
  });
  function close() {
    setFile(null);
    requestAnimationFrame(()=>opener.current?.focus({preventScroll:true}));
  }
  return <>
    <button type="button" ref={opener} disabled={busy || !ready} className={className} aria-haspopup="dialog" onClick={open}>
      {busy ? 'Opening PDF…' : label}
    </button>
    {error && <p role="alert">{error}</p>}
    {file && reader && <PayStatementDialog file={file} reader={reader} onDetails={() => {setFile(null); reader.showDetails();}}/>}
    {file && !reader && <PdfDialog cachedBlob={file} heading={heading} onClose={close} toolbarAction={<SavePdf file={file} heading={heading}/>}/>}
  </>;
}
