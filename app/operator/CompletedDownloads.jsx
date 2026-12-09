'use client';

import React,{useEffect,useRef,useState} from 'react';
import {downloadOriginal,DownloadIcon} from './CompanyDocumentViewer.jsx';
import {loadCompletedFile,buildCompletedPODPacket} from './completedDownloads.js';
import css from './completedLoadDetail.module.css';

function DownloadAction({label,prepare,disabled=false,description}){
  const [busy,setBusy]=useState(false),[ready,setReady]=useState(null),[error,setError]=useState('');
  const operation=useRef(null),button=useRef(null),sharing=useRef(false);
  useEffect(()=>()=>{operation.current?.abort();},[]);
  async function download(){
    if(operation.current||disabled)return;
    const controller=new AbortController();
    operation.current=controller;
    setBusy(true);setError('');setReady(null);
    try{
      const result=await prepare(controller.signal);
      controller.signal.throwIfAborted();
      if(!button.current)return;
      setReady(result);
      downloadOriginal(result.file);
    }catch(err){
      if(button.current&&err.name!=='AbortError')setError(err.message||'Could not download this document. Try again.');
    }finally{
      if(operation.current===controller)operation.current=null;
      if(button.current)setBusy(false);
    }
  }
  let canShare=false;
  try{canShare=Boolean(ready?.file&&typeof navigator.share==='function'&&navigator.canShare?.({files:[ready.file]}));}catch{}
  async function share(){
    if(sharing.current||!ready?.file)return;
    sharing.current=true;
    try{await navigator.share({files:[ready.file]});}
    catch(err){if(button.current&&err.name!=='AbortError')setError('Sharing is unavailable. Tap Download to save the file.');}
    finally{sharing.current=false;}
  }
  return <div className={css.downloadArea}>
    <button ref={button} className={css.download} type="button" disabled={disabled||busy} onClick={download}>
      <DownloadIcon/>{busy?'Preparing…':label}
    </button>
    {busy&&<button className={css.saveAlternative} type="button" onClick={()=>operation.current?.abort()}>Cancel</button>}
    {ready&&<small role="status">Download ready{ready.pageCount?' · '+ready.documentCount+' PODs · '+ready.pageCount+' pages':''}.</small>}
    {canShare&&<button className={css.saveAlternative} type="button" onClick={share}>Save or share</button>}
    {description&&<small>{description}</small>}
    {error&&<p role="alert">{error}</p>}
  </div>;
}

export function CompletedFileDownload({client,loadId,file,driverPreview}){
  return <DownloadAction label={'Download '+file.kind.toUpperCase()} prepare={async signal=>({
    file:await loadCompletedFile(client,loadId,file,driverPreview,{signal}),
  })}/>;
}

export function CompletedPODDownload({client,load,entries,driverPreview,available}){
  if(!entries.length)return null;
  return <div className={css.allDownloads}>
    <DownloadAction label={'Download All PODs ('+entries.length+')'} disabled={!available}
      description={entries.some(entry=>entry.label==='Stop unassigned')?'PODs without a stop are included after the delivery stops.':undefined}
      prepare={signal=>buildCompletedPODPacket(client,load,entries,driverPreview,{signal})}/>
  </div>;
}
