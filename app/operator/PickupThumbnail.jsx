'use client';

import {useEffect,useRef,useState} from 'react';
import {loadOriginal} from './portalData.js';
import css from './pickupThumbnail.module.css';

// Only tiny JPEGs are cached. Never persist a driver's thumbnails or keep
// full-size originals here. One decoder at a time keeps long lists usable.
const caches=new WeakMap();
let work=Promise.resolve();

function fit(width,height) {
  return Math.min(132/width,162/height);
}

// Keep the visible strip and a few neighbors mounted. A long scan can be
// swiped from first to last page without allocating a canvas for every page.
const stride=49;
const groupSize=4;
const windowSize=10;

function remember(cache,key,value) {
  cache.delete(key);
  cache.set(key,value);
  if (cache.size>96) cache.delete(cache.keys().next().value);
}

async function drawPage(canvas,pdf,number) {
  const page=await pdf.getPage(number);
  try {
    const size=page.getViewport({scale:1});
    const viewport=page.getViewport({scale:fit(size.width,size.height)});
    canvas.width=Math.ceil(viewport.width);
    canvas.height=Math.ceil(viewport.height);
    await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
  } finally {
    page.cleanup();
  }
}

async function drawPhoto(canvas,blob) {
  const image=new Image();
  const url=URL.createObjectURL(blob);
  try {
    image.src=url;
    await image.decode();
    const scale=Math.min(1,fit(image.naturalWidth,image.naturalHeight));
    canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));
    canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
    const ctx=canvas.getContext('2d',{alpha:false});
    ctx.fillStyle='#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export default function PickupThumbnail({client,doc,file,onPageCount}) {
  const frame=useRef(null);
  const [visible,setVisible]=useState(null);
  const [group,setGroup]=useState(0);
  const [result,setResult]=useState(null);
  const owner=doc?.id && client ? client : file;
  const key=doc?.id ? [doc.load_id,doc.id,doc.sha256,doc.revision].join(':') : 'local';
  const isPdf=file?.type==='application/pdf' || doc?.mime_type==='application/pdf' ||
    /\.pdf$/i.test(doc?.file_name || file?.name || '');
  const current=result?.owner===owner && result?.key===key ? result : null;
  const count=current?.count || 1;
  const start=Math.max(0,group*groupSize-1);

  useEffect(()=>{
    if (typeof IntersectionObserver==='undefined') { setVisible(true); return; }
    const observer=new IntersectionObserver(entries=>setVisible(entries.at(-1).isIntersecting));
    observer.observe(frame.current);
    return ()=>observer.disconnect();
  },[]);

  useEffect(()=>{
    if (!owner || visible===null) return;
    let active=true;
    // Read page counts even for PDFs below the fold. Only decode images
    // for visible rows, one page at a time, and release the PDF worker.
    work=work.then(async()=>{
      if (!active) return;
      let cache=caches.get(owner);
      if (!cache) { cache=new Map(); caches.set(owner,cache); }
      const countKey=key+'#count';
      let total=isPdf ? cache.get(countKey) : 1;
      const pages={};
      let task, opening;
      const canvas=document.createElement('canvas');
      async function openPdf() {
        const pdfjs=await import('pdfjs-dist/build/pdf.mjs');
        pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdfjs-dist/build/pdf.worker.min.mjs',import.meta.url).toString();
        const blob=file || await loadOriginal(client,doc);
        task=pdfjs.getDocument({data:await blob.arrayBuffer(),isEvalSupported:false});
        return task.promise;
      }
      try {
        if (!total) {
          opening=openPdf();
          total=(await opening).numPages;
          remember(cache,countKey,total);
        }
        if (!active) return;
        onPageCount?.(doc.id,total);
        if (!visible) {
          setResult({owner,key,count:total,pages:{}});
          return;
        }
        for (let i=start; active && i<Math.min(start+windowSize,total); i++) {
          const pageKey=key+'#'+i;
          let entry=cache.get(pageKey);
          if (!entry || (!entry.src && Date.now()-entry.at>30000)) {
            try {
              if (isPdf) {
                opening ||= openPdf();
                await drawPage(canvas,await opening,i+1);
              }
              else await drawPhoto(canvas,file || await loadOriginal(client,doc));
              entry={src:canvas.toDataURL('image/jpeg',.84)};
            } catch {
              // Keep the real page count and original preview on decode failure.
              entry={src:null,at:Date.now()};
            }
          }
          remember(cache,pageKey,entry);
          pages[i]=entry.src;
          if (active && i===start && total>2) setResult({owner,key,count:total,pages:{...pages}});
        }
        if (active) setResult({owner,key,count:total,pages});
      } catch {
        if (active && !total) onPageCount?.(doc.id,null);
      } finally {
        canvas.width=canvas.height=1;
        await task?.destroy().catch(()=>{});
      }
    }).catch(()=>{});
    return ()=>{active=false;};
  },[owner,key,client,doc,file,isPdf,onPageCount,visible,start]);

  return <span ref={frame} className={css.strip} aria-hidden="true"
    onScroll={event=>setGroup(Math.floor(event.currentTarget.scrollLeft/(stride*groupSize)))}>
    <span className={css.track} style={{width:count*stride-5}}>
      {Array.from({length:Math.min(windowSize,Math.max(0,count-start))},(_,offset)=>{
        const i=start+offset;
        const src=current?.pages[i];
        return <span key={i} className={css.thumb} style={{left:i*stride}} data-pickup-page={i+1}>
          {src ? <img alt="" src={src} data-pickup-thumb="ready"/> :
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
              <path d="M5 2h9l5 5v15H5z M14 2v6h5 M8 12h8 M8 16h6"/>
            </svg>}
          {count>1 && <span className={css.number}>{i+1}</span>}
        </span>;
      })}
    </span>
  </span>;
}
