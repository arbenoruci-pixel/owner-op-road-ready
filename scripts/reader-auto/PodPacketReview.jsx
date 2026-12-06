'use client';
import React,{useEffect,useRef,useState} from 'react';
import {checkedPodPacket,confirmPodPacket} from '../../../../lib/reader-ai/podPacket.js';

function Original({file,number}){
  const [src,setSrc]=useState('');
  useEffect(()=>{
    const url=URL.createObjectURL(file);
    setSrc(url);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  return src?<img src={src} alt={'Original page '+number} style={{width:'100%',height:'auto',maxHeight:'70vh',objectFit:'contain'}}/>:null;
}

export default function PodPacketReview({result,analysis,rows,sources,disabled,onConfirm}){
  const [date,setDate]=useState(''),[error,setError]=useState('');
  const verified=checkedPodPacket(result,analysis);
  const previous=useRef(null);
  function confirm(){
    try{
      const next=confirmPodPacket(result,{analysis,sources,documentId:result.documentId,expectedRevision:result.reviewRevision,
        deliveryDate:date,userConfirmed:true});
      previous.current={result,proof:next.podPacket};
      onConfirm(next);
      setError('');
    }catch(e){setError(e.message);}
  }
  return <section className="rr-reader-index" aria-label="Signed delivery pages">
    <h3>{verified?rows.length+' signed PODs confirmed':rows.length+' possible PODs'}</h3>
    <p>{verified?'One original. Each page keeps its shipper number.':'Check the receiver mark on each original. Confirm together only if all pages are signed for the same load and delivery date.'}</p>
    {rows.map(({group,page,number,sourceImageId})=>{
      const f=group.fields;
      return <details key={page.id} style={{paddingBlock:8}}>
        <summary><strong>Page {page.number} · Shipper #{number}</strong><br/>{f.printedDestination?.value}
          {f.poNumber?.value?' · PO '+f.poNumber.value:''}</summary>
        <p>{[f.shipper?.value,f.documentDate?.value&&'Shipped '+f.documentDate.value,
          f.totalUnits?.value&&f.totalUnits.value+' packages',f.weight?.value].filter(Boolean).join(' · ')}</p>
        <Original file={sources[sourceImageId]} number={page.number}/>
      </details>;
    })}
    {verified?<><p role="status">Delivered {verified.deliveryDate}. Confirm the load below.</p>
      {previous.current?.proof===verified&&<button type="button" disabled={disabled} onClick={()=>{
        const original=previous.current.result;
        previous.current=null;
        onConfirm({...original,reviewRevision:result.reviewRevision+1});
      }}>Review pages or change date</button>}</>:<>
      <label className="rr-reader-name">Shared delivery date
        <input aria-label="Shared delivery date" type="date" value={date} disabled={disabled}
          onChange={e=>{setDate(e.target.value);setError('');}}/>
      </label>
      <button type="button" className="scan-save-v105" disabled={disabled||!date} onClick={confirm}>Confirm {rows.length} signed PODs for one load</button>
      <p>For separate loads or dates, keep the original for review.</p>
      {error&&<p role="alert">{error}</p>}
    </>}
  </section>;
}
