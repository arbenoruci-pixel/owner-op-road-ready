'use client';
import React,{useEffect,useRef,useState} from 'react';
import styles from './operator.module.css';
import css from './rateSignature.module.css';

const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
const keyFor=id=>'rr.invoice.signature.v1:'+id;
function stored(id){
  try{
    const s=JSON.parse(localStorage.getItem(keyFor(id))||'null');
    if(s&&typeof s.png==='string'&&s.png.startsWith('data:image/png;base64,')&&s.png.length<=500000&&
      Number.isFinite(s.ratio)&&s.ratio>0&&s.ratio<=50)return s;
  }catch{}
  return null;
}
function signatureImage(canvas,points){
  if(!points||points.right-points.left<4||points.bottom-points.top<3)return null;
  const x=Math.max(0,Math.floor(points.left)-10),y=Math.max(0,Math.floor(points.top)-10);
  const w=Math.min(canvas.width-x,Math.ceil(points.right)+10-x),h=Math.min(canvas.height-y,Math.ceil(points.bottom)+10-y);
  const cropped=document.createElement('canvas');cropped.width=w;cropped.height=h;
  cropped.getContext('2d').drawImage(canvas,x,y,w,h,0,0,w,h);
  const png=cropped.toDataURL('image/png');cropped.width=cropped.height=1;
  return {png,ratio:w/h};
}
export default function RateSignatureEditor({file,ownerId,onClose,onApply}){
  const dialog=useRef(null),pad=useRef(null),paper=useRef(null),bounds=useRef(null),drawing=useRef(null);
  const pdf=useRef(null);
  const [sig,setSig]=useState(null),[creating,setCreating]=useState(true),[ink,setInk]=useState(false);
  const [remember,setRemember]=useState(true),[page,setPage]=useState(1),[count,setCount]=useState(0);
  const [aspect,setAspect]=useState(0),[position,setPosition]=useState(null),[width,setWidth]=useState(.25);
  const [ready,setReady]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false);
  useEffect(()=>{
    const el=dialog.current;el.showModal();
    const saved=stored(ownerId);if(saved){setSig(saved);setCreating(false);}
    return()=>el.close();
  },[ownerId]);
  useEffect(()=>{
    let active=true,task;
    async function open(){
      const js=await import('pdfjs-dist/build/pdf.mjs');
      js.GlobalWorkerOptions.workerSrc=new URL('pdfjs-dist/build/pdf.worker.min.mjs',import.meta.url).toString();
      if(!active)return;
      task=js.getDocument({data:await file.arrayBuffer(),isEvalSupported:false,stopAtErrors:true});
      const doc=await task.promise;if(!active)return;
      pdf.current=doc;setCount(doc.numPages);
    }
    open().catch(()=>{if(active)setError('Could not open the RateCon PDF.');});
    return()=>{active=false;pdf.current=null;if(task)void task.destroy().catch(()=>{});};
  },[file]);
  useEffect(()=>{
    if(creating||!count||!pdf.current)return;
    let active=true,render;
    setReady(false);setPosition(null);setError('');
    async function show(){
      const p=await pdf.current.getPage(page);if(!active)return;
      const original=p.getViewport({scale:1});
      const v=p.getViewport({scale:Math.min(1400/original.width,1800/original.height)});
      const canvas=paper.current;if(!canvas)return;
      canvas.width=Math.ceil(v.width);canvas.height=Math.ceil(v.height);
      setAspect(v.width/v.height);
      render=p.render({canvasContext:canvas.getContext('2d'),viewport:v});
      await render.promise;if(active)setReady(true);
    }
    show().catch(e=>{if(active&&e?.name!=='RenderingCancelledException')setError('Could not display this page.');});
    return()=>{active=false;render?.cancel();};
  },[count,page,creating]);
  function point(e,el){const r=el.getBoundingClientRect();return {x:clamp((e.clientX-r.left)/r.width*el.width,0,el.width),y:clamp((e.clientY-r.top)/r.height*el.height,0,el.height)};}
  function extend(p){
    const b=bounds.current;
    bounds.current=b?{left:Math.min(b.left,p.x),top:Math.min(b.top,p.y),right:Math.max(b.right,p.x),bottom:Math.max(b.bottom,p.y)}:{left:p.x,right:p.x,top:p.y,bottom:p.y};
  }
  function start(e){
    if(drawing.current!==null)return;
    const el=pad.current,p=point(e,el),ctx=el.getContext('2d');
    el.setPointerCapture(e.pointerId);drawing.current=e.pointerId;
    ctx.strokeStyle='#101827';ctx.lineWidth=5;ctx.lineCap='round';ctx.lineJoin='round';
    ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.lineTo(p.x+.1,p.y);ctx.stroke();extend(p);setInk(true);
  }
  function move(e){
    if(drawing.current!==e.pointerId)return;
    const el=pad.current,p=point(e,el),ctx=el.getContext('2d');ctx.lineTo(p.x,p.y);ctx.stroke();extend(p);
  }
  function finish(e){if(drawing.current===e.pointerId)drawing.current=null;}
  function clear(){const el=pad.current;el?.getContext('2d').clearRect(0,0,el.width,el.height);bounds.current=null;drawing.current=null;setInk(false);}
  function saveInk(){
    const next=signatureImage(pad.current,bounds.current);
    if(!next){setError('Draw your signature first.');return;}
    if(remember){try{localStorage.setItem(keyFor(ownerId),JSON.stringify(next));}catch{/* optional device storage */}}
    else{try{localStorage.removeItem(keyFor(ownerId));}catch{}}
    setSig(next);setCreating(false);setPosition(null);setError('');
  }
  const h=sig&&aspect?Math.min(.35,width*aspect/sig.ratio):0;
  const w=h&&sig?Math.min(width,h*sig.ratio/aspect):0;
  const rect=position&&w&&h?{left:clamp(position.x-w/2,0,1-w),top:clamp(position.y-h/2,0,1-h),width:w,height:h}:null;
  function place(e){
    if(!ready||creating||!sig||e.button>0)return;
    const el=e.currentTarget,r=el.getBoundingClientRect();
    setPosition({x:clamp((e.clientX-r.left)/r.width,0,1),y:clamp((e.clientY-r.top)/r.height,0,1)});
  }
  async function apply(){
    if(!rect||!ready||busy)return;
    setBusy(true);setError('');
    try{await onApply({page,rect,png:sig.png},count);}
    catch(e){setError(e.message||'Could not add the signature.');setBusy(false);}
  }
  return <dialog ref={dialog} className={styles.pdfDialog} aria-label="Add signature" onCancel={e=>{e.preventDefault();if(!busy)onClose();}}>
    <header className={css.toolbar}><b>Add signature</b><button type="button" disabled={busy} onClick={onClose}>Close</button></header>
    <div className={css.scroll}>
      {creating?<section className={css.panel}>
        <b>Draw your signature</b>
        <canvas ref={pad} width={900} height={280} aria-label="Signature drawing area" className={css.pad}
          onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}/>
        <label className={css.remember}><input type="checkbox" checked={remember} onChange={e=>setRemember(e.target.checked)}/>Save signature on this device</label>
        <div className={css.row}><button type="button" onClick={clear}>Clear</button><button type="button" disabled={!ink} className={css.primary} onClick={saveInk}>Use signature</button></div>
        {sig&&<button type="button" onClick={()=>{setCreating(false);setError('');}}>Use saved signature</button>}
      </section>:<section className={css.panel}>
        <div className={css.row}><img className={css.sample} src={sig.png} alt="Your signature"/><button type="button" onClick={()=>{bounds.current=null;setInk(false);setCreating(true);setPosition(null);}}>Change</button></div>
        <b>Tap the signature line on the PDF</b>
        <div className={css.row}><button type="button" disabled={page<=1||busy} onClick={()=>setPage(n=>n-1)}>‹ Previous</button><small>Page {page} / {count||'…'}</small><button type="button" disabled={!count||page>=count||busy} onClick={()=>setPage(n=>n+1)}>Next ›</button></div>
        {!ready&&<p role="status">Opening page…</p>}
        <div className={css.paper} onClick={place} aria-label="Tap the PDF to position your signature">
          <canvas ref={paper} style={{display:ready?'block':'none'}} aria-label={'Rate confirmation page '+page}/>
          {ready&&rect&&<img className={css.stamp} src={sig.png} alt="Signature placement" style={{left:rect.left*100+'%',top:rect.top*100+'%',width:rect.width*100+'%',height:rect.height*100+'%'}}/>}
        </div>
        <label>Signature size<input type="range" min=".10" max=".45" step=".01" value={width} onChange={e=>setWidth(Number(e.target.value))} disabled={busy}/></label>
        <button type="button" className={css.primary} disabled={!rect||!ready||busy} onClick={apply}>{busy?'Saving…':'Apply signature'}</button>
        <small>Your signature is applied to the reviewed RateCon copy. The original remains unchanged.</small>
      </section>}
      {error&&<p role="alert">{error}</p>}
    </div>
  </dialog>;
}
