'use client';

import React, {useCallback,useState} from 'react';

export function usePickupPages() {
  const [pageCounts,setPageCounts] = useState(()=>new Map());
  const onPageCount=useCallback((id,count)=>{
    setPageCounts(previous=>previous.get(id)===count ? previous : new Map(previous).set(id,count));
  },[]);
  return {pageCounts,onPageCount};
}

export function savedLabel(files,counts) {
  if (!files.length) return '0 saved';
  const pdfs=files.filter(doc=>doc.mime_type==='application/pdf' || /\.pdf$/i.test(doc.file_name));
  const photos=files.length-pdfs.length;
  if (!pdfs.length) return photos+(photos===1?' photo':' photos')+' saved';
  const types=pdfs.length+(pdfs.length===1?' PDF':' PDFs')+
    (photos?' + '+photos+(photos===1?' photo':' photos'):'');
  if (pdfs.some(doc=>!counts.has(doc.id))) return types+' · Counting pages…';
  if (pdfs.some(doc=>!counts.get(doc.id))) return types+' saved · Page count unavailable';
  const pages=pdfs.reduce((sum,doc)=>sum+counts.get(doc.id),photos);
  return pages+(pages===1?' page':' pages')+' saved · '+types;
}

export function Icon({name}) {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    data-photo-icon={name==='cargo' || name==='seal' ? name : undefined}
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {(name==='bol'||name==='pod') && <path d="M7 3h8l4 4v14H5V3h2m8 0v5h4M8 12h8m-8 4h6"/>}
    {name==='cargo' && <path d="m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5v4"/>}
    {name==='seal' && <><rect x="4" y="10" width="16" height="12" rx="3"/><path d="M7 10V7a5 5 0 0 1 10 0v3m-7 6 1.5 1.5L15 14"/></>}
    {name==='camera' && <><path d="M3 7h4l2-3h6l2 3h4v13H3z"/><circle cx="12" cy="13" r="3.5"/></>}
    {name==='gallery' && <><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1.3"/><path d="m4 18 5-5 3 3 4-5 5 6"/></>}
    {name==='scan' && <path d="M4 8V4h4m8 0h4v4M4 16v4h4m8 0h4v-4M7 12h10M9 8h6m-6 8h6"/>}
    {name==='folder' && <path d="M3 18V6a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v1M3 19l3-9h16l-3 9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/>}
    {name==='preview' && <><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></>}
    {name==='remove' && <path d="m6 6 12 12M6 18 18 6"/>}
  </svg>;
}
