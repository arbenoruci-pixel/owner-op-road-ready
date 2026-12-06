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

async function drawPdf(canvas,blob) {
  const pdfjs=await import('pdfjs-dist/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdfjs-dist/build/pdf.worker.min.mjs',import.meta.url).toString();
  const task=pdfjs.getDocument({data:await blob.arrayBuffer(),isEvalSupported:false});
  try {
    const page=await (await task.promise).getPage(1);
    const size=page.getViewport({scale:1});
    const viewport=page.getViewport({scale:fit(size.width,size.height)});
    canvas.width=Math.ceil(viewport.width);
    canvas.height=Math.ceil(viewport.height);
    await page.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
  } finally {
    await task.destroy().catch(()=>{});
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

async function thumbnail(client,doc,file) {
  const blob=file || await loadOriginal(client,doc);
  const canvas=document.createElement('canvas');
  try {
    if (blob.type==='application/pdf' || doc?.mime_type==='application/pdf' || (!blob.type && /\.pdf$/i.test(blob.name))) {
      await drawPdf(canvas,blob);
    } else await drawPhoto(canvas,blob);
    return canvas.toDataURL('image/jpeg',.84);
  } finally {
    canvas.width=canvas.height=1;
  }
}

export default function PickupThumbnail({client,doc,file}) {
  const frame=useRef(null);
  const [result,setResult]=useState(null);
  const owner=doc?.id && client ? client : file;
  const key=doc?.id ? [doc.load_id,doc.id,doc.sha256,doc.revision].join(':') : 'local';
  const src=result?.owner===owner && result?.key===key ? result.src : null;

  useEffect(()=>{
    if (!owner || src) return;
    let active=true, visible=false, scheduled=false;
    let observer;
    function schedule() {
      if (!active || scheduled) return;
      scheduled=true;
      work=work.then(async()=>{
        if (!active || !visible) {scheduled=false;return;}
        observer?.disconnect();
        let cache=caches.get(owner);
        if (!cache) {cache=new Map();caches.set(owner,cache);}
        let entry=cache.get(key);
        if (!entry || (!entry.src && Date.now()-entry.at>30000)) {
          // The full-size preview remains available if rendering fails.
          const src=await thumbnail(client,doc,file).catch(()=>null);
          entry={src,at:Date.now()};
        }
        cache.delete(key);
        cache.set(key,entry);
        if (cache.size>64) cache.delete(cache.keys().next().value);
        if (active && entry.src) setResult({owner,key,src:entry.src});
      }).catch(()=>{});
    }
    if (typeof IntersectionObserver==='undefined') {
      visible=true;schedule();
    } else {
      observer=new IntersectionObserver(entries=>{
        visible=entries[entries.length-1].isIntersecting;
        if (visible) schedule();
      });
      observer.observe(frame.current);
    }
    return ()=>{active=false;observer?.disconnect();};
  },[owner,key,client,doc,file,src]);

  return <span ref={frame} className={css.thumb} aria-hidden="true">
    {src ? <img alt="" src={src} data-pickup-thumb="ready"/> :
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
        <path d="M5 2h9l5 5v15H5z M14 2v6h5 M8 12h8 M8 16h6"/>
      </svg>}
  </span>;
}
