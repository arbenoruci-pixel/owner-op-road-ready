'use client';

import React,{useEffect,useId,useMemo,useRef,useState} from 'react';
import {PdfDialog} from './PilotRateconReview.jsx';
import reader from './operator.module.css';
import css from './companyDocument.module.css';

const suffix={'application/pdf':'.pdf','image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp'};

// Use the verified original, including every page. Preview canvases never
// become the source of the saved file.
export function namedOriginal(blob,name){
  if(blob instanceof File&&blob.name)return blob;
  const filename=name||'Document'+(suffix[blob.type]||'');
  return new File([blob],filename,{type:blob.type});
}

export function downloadOriginal(file){
  const link=document.createElement('a');
  const url=URL.createObjectURL(file);
  link.href=url;
  link.download=file.name;
  link.hidden=true;
  document.body.append(link);
  try{link.click();}
  finally{
    link.remove();
    // Safari may start consuming the URL after this event has returned.
    setTimeout(()=>URL.revokeObjectURL(url),30000);
  }
}

export function DownloadIcon(){
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>
  </svg>;
}

function Toolbar({file,url,onClose,title,toggleZoom,enlarged}){
  const [failed,setFailed]=useState(false);
  const sharing=useRef(false);
  const canShare=useMemo(()=>{
    try{return typeof navigator.share==='function'&&navigator.canShare?.({files:[file]});}
    catch{return false;}
  },[file]);
  async function share(){
    if(sharing.current)return;
    sharing.current=true;
    try{await navigator.share({files:[file]});}
    catch(e){if(e.name!=='AbortError')setFailed(true);}
    finally{sharing.current=false;}
  }
  return <div className={css.toolbar}>
    <div><h3 id={title} title={file.name}>{file.name}</h3>
      <button type="button" autoFocus onClick={onClose}>Close</button>
    </div>
    <div>
      {url&&<a href={url} download={file.name}><DownloadIcon/>Download</a>}
      {canShare&&!failed&&<button type="button" onClick={share}>Share</button>}
      {toggleZoom&&<button type="button" onClick={toggleZoom}>{enlarged?'Fit width':'Zoom 2×'}</button>}
    </div>
    {failed&&<small role="status">Sharing is unavailable. Use Download to save the original.</small>}
  </div>;
}

export default function CompanyDocumentViewer({file,onClose}){
  const dialog=useRef(null),title=useId();
  const [url,setUrl]=useState('');
  useEffect(()=>{
    const link=URL.createObjectURL(file),element=dialog.current;
    setUrl(link);
    element?.showModal();
    return ()=>{element?.close();URL.revokeObjectURL(link);};
  },[file]);
  const toolbar=props=><Toolbar {...props} file={file} url={url} onClose={onClose}/>;
  if(file.type==='application/pdf')return <PdfDialog keepPinchZoom cachedBlob={file} onClose={onClose} renderToolbar={toolbar}/>;
  return <dialog ref={dialog} className={reader.pdfDialog} aria-labelledby={title}
    onCancel={e=>{e.preventDefault();onClose();}}>
    <header className={reader.pdfToolbar}>{toolbar({title})}</header>
    <div className={reader.pdfScroll}>
      {file.type.startsWith('image/')?url&&<img className={css.image} src={url} alt={file.name}/>:
        <p>Download this original to open it on your device.</p>}
    </div>
  </dialog>;
}
