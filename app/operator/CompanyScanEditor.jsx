'use client';

import React,{useEffect,useRef,useState} from 'react';
import ReviewScreenV3 from '../../source/src/modules/scan/v3/ReviewScreenV3.jsx';
import {scannerEngineV3} from '../../source/src/modules/scan/v3/ScannerEngineV3.js';
import {decodeImageFileV3,imageDataToFileV3} from '../../source/src/modules/scan/v3/imageUtilsV3.js';
import {finalizePodCrop,findPodEdges,preparePodCrop} from './podPageClient.js';
import {buildScanCopy,openScanPages} from './companyScanPages.js';
import {MAX_SCAN_BYTES} from './companyScanStore.js';
import css from './companyScanEditor.module.css';

const full=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
const pageName=i=>'Page '+(i+1);

function useUrl(file){
  const [url,setUrl]=useState('');
  useEffect(()=>{
    if(!file){setUrl('');return;}
    const url=URL.createObjectURL(file);
    setUrl(url);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  return url;
}

async function monochrome(file){
  const image=await decodeImageFileV3(file,{maxDimension:scannerEngineV3.maxFinalInputDimension});
  const data=image.data;
  // Retain grey levels in faint ink, stamps and signatures.
  for(let i=0;i<data.length;i+=4){
    const grey=0.299*data[i]+0.587*data[i+1]+0.114*data[i+2];
    data[i]=data[i+1]=data[i+2]=grey;
  }
  return imageDataToFileV3(image,'grey-page.jpg',.97);
}

export default function CompanyScanEditor({file,original,corrected,onSave,onClose}){
  const dialog=useRef(null),work=useRef(false);
  const [pages,setPages]=useState(null),[index,setIndex]=useState(0),[photo,setPhoto]=useState(null);
  const [edits,setEdits]=useState(new Map()),[crop,setCrop]=useState(null);
  const [busy,setBusy]=useState('Opening document…'),[error,setError]=useState('');
  const [before,setBefore]=useState(false),[zoom,setZoom]=useState(false),[restore,setRestore]=useState(false);
  const edit=edits.get(index),count=pages?.count;
  const url=useUrl(before||!edit?photo:edit.preview);
  const backup=useUrl(corrected?original:null);
  useEffect(()=>{
    const element=dialog.current;
    element.showModal();
    let active=true,opened;
    openScanPages(file).then(async source=>{
      if(!active)return source.close();
      opened=source;
      setPages(source);
      const first=await source.page(0);
      if(active)setPhoto(first);
    }).catch(err=>{if(active)setError(err.message||'Could not open this document.');})
      .finally(()=>{if(active)setBusy('');});
    return ()=>{active=false;void opened?.close();element.close();};
  },[file]);

  async function run(label,action){
    if(work.current)return;
    work.current=true;setBusy(label);setError('');
    try{await action();}
    catch(err){setError(err.message||'Could not complete this change. Try again.');}
    finally{work.current=false;setBusy('');}
  }

  function leave(){
    if(work.current)return;
    if(crop){setCrop(null);setError('');return;}
    if(restore)return setRestore(false);
    if(zoom)return setZoom(false);
    if(!edits.size||window.confirm('Discard your unsaved page edits?'))onClose();
  }

  function select(i){
    if(i===index&&photo)return;
    void run('Opening '+pageName(i).toLowerCase()+'…',async()=>{
      const next=await pages.page(i);
      setPhoto(next);setIndex(i);setBefore(false);setZoom(false);
    });
  }

  function adjust(){
    void run(edit?.framed?'Opening edges…':'Finding paper edges…',async()=>{
      const prepared=await preparePodCrop(photo,edit?.rotation||0,edit?.corners||full);
      // Suggest a crop once. Only 'Use page' applies it. A second visit
      // always starts with the four corners the reviewer already accepted.
      const suggestion=edit?.framed?null:await findPodEdges(prepared,'document').catch(()=>null);
      setCrop(suggestion?{...prepared,corners:suggestion}:prepared);
    });
  }

  function apply(grey,session,corners){
    const rotation=session?.rotation??edit?.rotation??0;
    const points=corners||edit?.corners||full;
    void run('Cleaning shadows and straightening…',async()=>{
      const result=await finalizePodCrop(session||{originalFile:photo,rotation},points,'document');
      const preview=grey?await monochrome(result.displayFile):result.displayFile;
      setEdits(new Map(edits).set(index,{preview,corners:points,rotation,grey,framed:!!session||edit?.framed}));
      setCrop(null);setBefore(false);setZoom(false);
    });
  }

  function upload(){
    void run('Preparing complete PDF…',async()=>{
      const next=await buildScanCopy(file,count,edits);
      if(next.size>MAX_SCAN_BYTES)throw Error('The corrected PDF exceeds '+(MAX_SCAN_BYTES/1048576)+' MB. Undo some edits and try again.');
      setBusy('Uploading complete PDF…');
      await onSave(next);
    });
  }

  return <dialog aria-label="AI Scan" ref={dialog} className={css.editor} data-operator-update-pending="true"
    onCancel={e=>{e.preventDefault();leave();}}>
    {crop?<ReviewScreenV3 session={crop} contextLabel={pageName(index)+' · Crop & rotate'}
      processing={!!busy} status={busy} error={error} onRetake={leave}
      onDone={corners=>apply(edit?.grey,crop,corners)}
      onFindEdges={()=>run('Finding paper edges…',async()=>{
        const corners=await findPodEdges(crop,'document');
        if(!corners)throw Error('Drag the four corners around the page. Keep all text and signatures inside.');
        setCrop({...crop,corners});
      })}
      onRotate={corners=>run('Rotating page…',async()=>setCrop(await scannerEngineV3.rotate({...crop,corners})))}/>
    :<div className={css.layout}>
      <header>
        <div><small>AI Scan{count?'  ·  '+pageName(index)+' of '+count:''}</small>
          <strong title={file.name}>{file.name}</strong></div>
        <button type="button" disabled={!!busy&&!!photo} onClick={leave}>{restore||zoom?'Back':'Cancel'}</button>
      </header>
      {restore?<section className={css.restore}>
        <h3>Restore the original?</h3>
        <p>The driver’s original will replace the corrected copy for this load. Any unsaved edits will be discarded.</p>
        <a href={backup} download={original.name}>Download original</a>
        <button type="button" className={css.primary} disabled={!!busy}
          onClick={()=>run('Restoring…',()=>onSave(null))}>Confirm restore</button>
        <button type="button" disabled={!!busy} onClick={leave}>Keep corrected copy</button>
        {error&&<p role="alert">{error}</p>}{busy&&<p role="status">{busy}</p>}
      </section>:<>
        <div className={css.preview} data-zoom={zoom||undefined} key={index+'-'+zoom}>
          {url&&<button type="button" disabled={!!busy} aria-label={zoom?'Fit page':'Zoom page'} onClick={()=>setZoom(!zoom)}>
            <img alt={pageName(index)+(edit&&!before?' after edit':' before edit')} src={url}/>
          </button>}
          {busy&&<span role="status">{busy}</span>}
        </div>
        {error&&<p role="alert">{error}</p>}
        {!zoom&&<footer>
          {count>1&&<div className={css.strip} aria-label="Document pages">
            {Array.from({length:count},(_,i)=><button type="button" key={i} disabled={!!busy}
              aria-label={'Select page '+(i+1)+(edits.has(i)?', edited':'')} aria-pressed={index===i} onClick={()=>select(i)}>
              {edits.has(i)&&<span aria-hidden="true">✓ </span>}{i+1}</button>)}
          </div>}
          {photo&&<>
            <div className={css.actions}>
              <button type="button" disabled={!!busy} data-mode={edit&&!edit.grey?'selected':undefined} onClick={()=>apply(false)}>Enhance</button>
              <button type="button" disabled={!!busy} data-mode={edit?.grey?'selected':undefined} onClick={()=>apply(true)}>B&amp;W</button>
              <button type="button" disabled={!!busy} onClick={adjust}>Crop &amp; rotate</button>
            </div>
            {edit?<div className={css.compare}>
              <button type="button" disabled={!!busy} onClick={()=>setBefore(!before)}>{before?'Show edited':'Show before'}</button>
              <button type="button" disabled={!!busy} onClick={()=>{
                const next=new Map(edits);next.delete(index);setEdits(next);setBefore(false);setError('');
              }}>Undo page</button>
            </div>:<p>Pick a page to clean up. Check the edges and signature.</p>}
            {edits.size>0&&<><p>{edits.size} edited · {count} {count===1?'page':'pages'} saved together · Original kept</p>
              <button type="button" disabled={!!busy||before} className={css.primary} onClick={upload}>Upload &amp; Replace</button></>}
          </>}
          {corrected&&<button type="button" className={css.backup} disabled={!!busy}
            onClick={()=>{setError('');setRestore(true);}}>Original &amp; restore</button>}
        </footer>}
      </>}
    </div>}
  </dialog>;
}
