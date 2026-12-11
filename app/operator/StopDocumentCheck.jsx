'use client';

import React,{useEffect,useRef,useState} from 'react';
import {loadOriginal} from './portalData.js';
import {createStopDocumentCheck,prepareStopDocumentPage} from './stopDocumentCheck.js';
import ui from './stopDocumentCheck.module.css';

const fieldNames={bolNumber:'BOL number',poNumber:'PO number',trailerNumber:'Trailer',documentDate:'Document date',deliveryDate:'Delivery date',shipper:'Shipper',consignee:'Consignee'};
const typeNames={bol:'Bill of lading',pod:'Proof of delivery',delivery_receipt:'Delivery receipt',rate_confirmation:'Rate confirmation',unloading_receipt:'Unloading receipt',other:'Uncertain'};
const stamp=doc=>doc?doc.id+':'+(doc.sha256||''):'';
const checkPage=createStopDocumentCheck();

export default function StopDocumentCheck({client,load,stop,docs=[],kind='bol',disabled=false,onBusy}) {
  const options=docs.filter(doc=>doc.id&&doc.load_id===load.id&&doc.is_ready!==false&&doc.kind===kind);
  const [selected,setSelected]=useState(''),[source,setSource]=useState(null),[prepared,setPrepared]=useState(null);
  const [pageChoice,setPageChoice]=useState(1);
  const [busy,setBusy]=useState(''),[error,setError]=useState(''),[result,setResult]=useState(null),[cooldown,setCooldown]=useState(0),[clock,setClock]=useState(Date.now());
  const controller=useRef(null),version=useRef(0),mounted=useRef(true),busyRef=useRef(onBusy);busyRef.current=onBusy;
  const doc=options.find(row=>row.id===selected)||options[0],key=stamp(doc),ready=prepared?.stamp===key;
  const wait=Math.max(0,Math.ceil((cooldown-clock)/1000));
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;++version.current;controller.current?.abort();busyRef.current?.(false);};},[]);
  useEffect(()=>{controller.current?.abort();++version.current;setSource(null);setPrepared(null);setPageChoice(1);setResult(null);setError('');setBusy('');},[key,load.id,stop.key]);
  useEffect(()=>{busyRef.current?.(!!busy);},[busy]);
  useEffect(()=>{if(cooldown<=Date.now())return;const timer=setInterval(()=>setClock(Date.now()),1000);return()=>clearInterval(timer);},[cooldown]);

  async function run(label,work) {
    if(busy||disabled||!doc)return;
    controller.current?.abort();const request=new AbortController(),id=++version.current;controller.current=request;
    const timer=setTimeout(()=>request.abort(),60000);setBusy(label);setError('');setResult(null);
    try{await work(request.signal,id);}
    catch(cause){if(mounted.current&&id===version.current){
      setError(cause.name==='AbortError'?'The check was interrupted. Your saved original remains available.':cause.message||'Review the original manually.');
      if(cause.retryAfterMs){setCooldown(Date.now()+cause.retryAfterMs);setClock(Date.now());}
    }}
    finally{clearTimeout(timer);if(mounted.current&&id===version.current)setBusy('');}
  }
  function preview(pageNumber=1) {
    return run('Opening saved page…',async(signal,id)=>{
      let file=source?.stamp===key?source.file:null;
      if(!file){const blob=await loadOriginal(client,doc);file=new File([blob],doc.file_name||'document',{type:doc.mime_type||blob.type});}
      signal.throwIfAborted();const page=await prepareStopDocumentPage(file,pageNumber,{signal});
      if(mounted.current&&id===version.current){setSource({file,stamp:key});setPrepared({...page,stamp:key});setPageChoice(page.pageNumber);}
    });
  }
  function inspect() {
    if(!ready||wait||Number(pageChoice)!==prepared.pageNumber)return;
    return run('Checking this page…',async(signal,id)=>{
      const answer=await checkPage({client,prepared,kind,loadNumber:load.load_number,signal});
      if(mounted.current&&id===version.current)setResult({...answer,stamp:key,pageNumber:prepared.pageNumber});
    });
  }
  if(!options.length)return null;
  return <details className={ui.check}>
    <summary>Smart document check · optional</summary>
    <p>Check one saved page for document type, readability and possible missing details. Confirm the original before sending.</p>
    <label>Saved {kind==='pod'?'POD':'BOL'}
      <select value={doc?.id||''} disabled={disabled||!!busy} onChange={event=>setSelected(event.target.value)}>
        {options.map(row=><option key={row.id} value={row.id}>{row.file_name}</option>)}
      </select>
    </label>
    {!ready?<button type="button" disabled={disabled||!!busy} onClick={()=>preview()}>Open page for checking</button>:<>
      <strong>{doc.file_name} · Page {prepared.pageNumber} of {prepared.pageCount}</strong>
      {prepared.pageCount>1&&<label>Page to check
        <input type="number" min="1" max={prepared.pageCount} value={pageChoice}
          disabled={disabled||!!busy} onChange={event=>{setPageChoice(event.target.value);setResult(null);}}/>
        {Number(pageChoice)!==prepared.pageNumber&&<button type="button" disabled={disabled||!!busy||!Number.isInteger(Number(pageChoice))||Number(pageChoice)<1||Number(pageChoice)>prepared.pageCount}
          onClick={()=>preview(Number(pageChoice))}>View selected page</button>}
      </label>}
      <img className={ui.preview} src={prepared.image} alt={doc.file_name+', selected page '+prepared.pageNumber}/>
      <button type="button" disabled={disabled||!!busy||wait>0||Number(pageChoice)!==prepared.pageNumber} onClick={inspect}>{wait?'Try again in '+wait+' seconds':'Check this page'}</button>
      <small>This action uses the existing image reader for this selected page only.</small>
    </>}
    {busy&&<p role="status">{busy}</p>}
    {error&&<p className={ui.warning} role="alert">{error}</p>}
    {result?.stamp===key&&<section className={ui.result} aria-label="Document check result">
      <strong>Page {result.pageNumber} · Advisory result</strong>
      <p>Suggested type: {typeNames[result.kind]||String(result.kind).replaceAll('_',' ')} · Readability: {result.quality}</p>
      {result.acknowledgement&&<p>{result.acknowledgement}</p>}
      {result.warnings.map(message=><p key={message} className={ui.warning}>{message}</p>)}
      {result.fields.length>0&&<dl>{result.fields.map(row=><div key={row.field}>
        <dt>{fieldNames[row.field]}</dt><dd>{row.value}<small>Page {result.pageNumber}, {row.location||'printed text'} · “{row.quote}”</small></dd>
      </div>)}</dl>}
      <small>The original, file type and stop status remain under your control. Review any uncertain detail manually.</small>
    </section>}
  </details>;
}
