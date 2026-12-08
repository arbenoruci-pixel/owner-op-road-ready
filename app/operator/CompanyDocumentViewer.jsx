'use client';

import React,{useEffect,useId,useMemo,useRef,useState} from 'react';
import {PdfDialog} from './PilotRateconReview.jsx';
import {getCompanyScan,saveCompanyScan} from './companyScanStore.js';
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

export async function companyDocument(client,source,original){
  if(!client||!source?.id||source.is_current===false||(source.kind&&!['pod','bol','ratecon','supporting'].includes(source.kind))||
    !(original.type==='application/pdf'||original.type.startsWith('image/')))return {file:original};
  const current=await getCompanyScan(client,source,original);
  return {...current,client,source,original};
}

// Choose the page nearest the middle of the reading area, including at 2× zoom.
// The editor reopens the verified file at full resolution, never these canvases.
function visiblePage(surface){
  if(!surface?.children.length)return 1;
  const viewport=surface.parentElement.getBoundingClientRect();
  const middle=(viewport.top+viewport.bottom)/2;
  let best=1, distance=Infinity;
  for(let i=0;i<surface.children.length;i++){
    const box=surface.children[i].getBoundingClientRect();
    const gap=Math.max(box.top-middle,middle-box.bottom,0);
    if(gap<distance){distance=gap;best=i+1;}
    if(box.bottom>=middle)break;
  }
  return best;
}

function Toolbar({file,url,onClose,title,toggleZoom,enlarged,onScan,corrected,notice,previewOnly,pages,reviewAction}){
  const [number,setNumber]=useState(null);
  useEffect(()=>{
    const surface=pages?.current;
    if(!surface||!onScan)return;
    const scroller=surface.parentElement;
    let frame;
    const update=()=>{
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(()=>setNumber(surface.children.length>1?visiblePage(surface):null));
    };
    const observer=new ResizeObserver(update);
    observer.observe(surface);
    observer.observe(scroller);
    scroller.addEventListener('scroll',update,{passive:true});
    update();
    return ()=>{observer.disconnect();scroller.removeEventListener('scroll',update);cancelAnimationFrame(frame);};
  },[pages,onScan]);
  const [opening,setOpening]=useState(false);
  const [scanError,setScanError]=useState('');
  async function scan(){
    setOpening(true);setScanError('');
    try{await onScan(visiblePage(pages?.current));}
    catch{setScanError('Could not open the scanner. Check your connection and try again.');}
    finally{setOpening(false);}
  }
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
      {!previewOnly&&url&&<a href={url} download={file.name}><DownloadIcon/>Download</a>}
      {onScan&&<button type="button" className={css.scan} aria-label="AI Scan" disabled={opening} onClick={scan}>
        {opening?'Opening…':'AI Scan'}
        {!opening&&number&&<small>Page {number}</small>}</button>}
      {!previewOnly&&canShare&&!failed&&<button type="button" onClick={share}>Share</button>}
      {toggleZoom&&<button type="button" onClick={toggleZoom}>{enlarged?'Fit width':'Zoom 2×'}</button>}
    </div>
    {reviewAction&&<div className={css.review}>{reviewAction}</div>}
    {(notice||corrected)&&<small className={css.saved} role="status">{notice||'Corrected copy · Original saved in AI Scan'}</small>}
    {scanError&&<small role="alert">{scanError}</small>}
    {failed&&<small role="status">Sharing is unavailable. Use Download to save a copy.</small>}
  </div>;
}

export default function CompanyDocumentViewer({file,client,source,original,revision,corrected,onClose,onChange,previewOnly=false,reviewAction}){
  const [current,setCurrent]=useState({file,revision,corrected});
  const [Editor,setEditor]=useState(null);
  const [page,setPage]=useState(1);
  async function save(next,number){
    const saved=await saveCompanyScan(client,source,current.revision,next);
    setPage(number);
    setCurrent({file:next||original,revision:saved,corrected:Boolean(next),
      notice:next?'Corrected copy saved · Original kept in AI Scan':'Original restored'});
    setEditor(null);
    onChange?.();
  }
  async function edit(number){
    if(process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER==='true'){
      const {default:Editor}=await import('./CompanyScanEditor.jsx');
      setPage(number);setEditor(()=>Editor);
    }
  }
  if(Editor)return <Editor file={current.file} original={original} corrected={current.corrected} onSave={save}
    kind={source.kind||'pod'} initialPage={page} onClose={number=>{setPage(number);setEditor(null);}}/>;
  return <DocumentPreview key={current.revision} {...current} initialPage={page} onClose={onClose}
    reviewAction={reviewAction} previewOnly={previewOnly} onScan={!previewOnly&&source&&client&&process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER==='true'?edit:null}/>;
}

function DocumentPreview({file,onClose,onScan,corrected,notice,previewOnly,initialPage,reviewAction}){
  const dialog=useRef(null),title=useId();
  const [url,setUrl]=useState('');
  useEffect(()=>{
    const link=URL.createObjectURL(file),element=dialog.current;
    setUrl(link);
    element?.showModal();
    return ()=>{element?.close();URL.revokeObjectURL(link);};
  },[file]);
  const toolbar=props=><Toolbar {...props} file={file} url={url} onClose={onClose} onScan={onScan} corrected={corrected} notice={notice} previewOnly={previewOnly} reviewAction={reviewAction}/>;
  if(file.type==='application/pdf')return <PdfDialog keepPinchZoom initialPage={initialPage} cachedBlob={file} onClose={onClose} renderToolbar={toolbar}/>;
  return <dialog ref={dialog} className={reader.pdfDialog} aria-labelledby={title}
    onCancel={e=>{e.preventDefault();onClose();}}>
    <header className={reader.pdfToolbar}>{toolbar({title})}</header>
    <div className={reader.pdfScroll}>
      {file.type.startsWith('image/')?url&&<img className={css.image} src={url} alt={file.name}/>:
        <p>Download this original to open it on your device.</p>}
    </div>
  </dialog>;
}
