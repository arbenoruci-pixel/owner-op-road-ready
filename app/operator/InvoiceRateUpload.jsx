'use client';

import React,{useEffect,useRef,useState} from 'react';
import {sha256} from './driverRecordUpload.js';
import {packetStatus,canStart} from './invoiceWizard.js';
import CompanyDocumentViewer from './CompanyDocumentViewer.jsx';
import {usd} from './portalData.js';
import css from './invoiceReview.module.css';

// Filing the original and confirming the agreed rate are separate decisions.
export default function InvoiceRateUpload({client,load,total,onAttached,onStage}){
  const picker=useRef(null),lock=useRef(false),reading=useRef(null);
  const [access,setAccess]=useState('checking'),[busy,working]=useState(''),[problem,warn]=useState('');
  const [choice,choose]=useState(null),[preview,view]=useState(false),[confirmed,check]=useState(false);
  useEffect(()=>{
    let live=true;
    packetStatus(client,load.id).then(state=>{
      if(live)setAccess(!state.owner?'owner':canStart(state)?'ready':'check');
    }).catch(()=>{if(live)setAccess('check');});
    return ()=>{live=false;reading.current?.abort();};
  },[client,load.id]);
  useEffect(()=>{
    onStage(busy|| (choice?'PDF selected':''));
    return ()=>onStage('');
  },[busy,choice,onStage]);
  function clear(){choose(null);check(false);warn('');}
  async function select(e){
    const file=e.currentTarget.files?.[0];
    e.currentTarget.value='';
    if(!file||lock.current)return;
    clear();
    if(!file.size||file.size>12*1024*1024||!/\.pdf$/i.test(file.name)||file.name.length>255){
      warn('Choose a signed PDF up to 12 MB.');return;
    }
    const controller=new AbortController(),signal=controller.signal;
    reading.current=controller;
    lock.current=true;working('Reading PDF…');
    try{
      const bytes=new Uint8Array(await file.arrayBuffer());
      const text=new TextDecoder();
      if(text.decode(bytes.slice(0,5))!=='%PDF-'||!text.decode(bytes.slice(-1024)).trimEnd().endsWith('%%EOF'))
        throw Error('Choose the complete rate confirmation PDF.');
      const {readInvoiceDocument}=await import('./companyInvoiceReader.js');
      const source=file.type==='application/pdf'?file:new File([file],file.name,{type:'application/pdf'});
      const result=await readInvoiceDocument(source,'ratecon',{signal,loadNumber:load.load_number,requireIdentity:true});
      if(result.loadMismatch)throw Error('Load number mismatch. Choose the rate confirmation for #'+load.load_number+'.');
      if(result.reason==='Check that this is the current rate confirmation.'||result.reason==='Could not read the whole document. Check the original.')
        throw Error('Open a readable signed rate confirmation for this load.');
      if(result.cents&&result.cents!==load.gross_cents)
        throw Error('This PDF shows '+usd(result.cents)+'. Check the agreed '+usd(load.gross_cents)+' in Intake before filing.');
      const hash=await sha256(bytes);
      if(!signal.aborted)choose({file:source,hash,result,manual:!result.cents||result.source!=='pdf'||!result.identityMatched});
    }catch(err){if(!signal.aborted)warn(err.message||'Choose a readable rate confirmation PDF.');}
    finally{lock.current=false;reading.current=null;working('');}
  }
  async function attach(){
    if(!choice||access!=='ready'||lock.current||(choice.manual&&!confirmed))return;
    lock.current=true;working('Saving PDF…');warn('');
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),60000);
    try{
      const bytes=new Uint8Array(await choice.file.arrayBuffer()),parts=[];
      for(let i=0;i<bytes.length;i+=16384)parts.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
      const {data,error}=await client.rpc('rr_company_attach_ratecon',{p_load_id:load.id,p_load_number:load.load_number,
        p_gross_cents:load.gross_cents,p_total:total,p_file_name:choice.file.name,p_sha256:choice.hash,p_base64:btoa(parts.join(''))}).abortSignal(controller.signal);
      if(error||typeof data!=='string'||!/^[a-f0-9-]{36}$/.test(data)){
        if(error?.code==='42501')throw Error('Open this load as the carrier owner.');
        if(error?.code==='22023'||error?.code==='40001')throw Error(error.message);
        throw Error('Could not verify the attachment. Refresh this load before trying again.');
      }
      working('Checking saved PDF…');
      onAttached(data,choice.hash);
    }catch(err){warn(err.message||'Refresh and check the load documents.');}
    finally{clearTimeout(timeout);lock.current=false;working('');}
  }
  if(access!=='ready')return <small role="status">{access==='checking'?'Checking invoice status…':
    access==='owner'?'The carrier owner can attach this signed PDF.':'Refresh and check the previous submission before attaching a PDF.'}</small>;
  return <div className={css.upload} data-operator-update-pending={busy||choice?'true':undefined}>
    <input hidden type="file" ref={picker} aria-label="Rate confirmation PDF" accept="application/pdf,.pdf" onChange={select}/>
    {choice&&<>
      <b>{choice.file.name}</b>
      <small>#{load.load_number} · {load.broker_name} · {usd(load.gross_cents)}</small>
      <button type="button" disabled={!!busy} onClick={()=>view(true)}>Preview rate con</button>
      {choice.manual&&<label className={css.check}>
        <input type="checkbox" checked={confirmed} disabled={!!busy} onChange={e=>check(e.target.checked)}/>
        I checked the load number and rate on this signed PDF.
      </label>}
      <button type="button" className={css.primary} disabled={!!busy||(choice.manual&&!confirmed)} onClick={attach}>Attach rate con</button>
      {!busy&&<small>{choice.manual&&!confirmed?'Check the box above to enable Attach rate con.':
        'Tap Attach rate con to save this PDF to the load.'}</small>}
      {preview&&<CompanyDocumentViewer previewOnly file={choice.file} onClose={()=>view(false)}/>}
    </>}
    <button type="button" className={choice?'':css.primary} disabled={!!busy} onClick={()=>picker.current?.click()}>
      {busy|| (choice?'Choose a different PDF':'Add rate con')}
    </button>
    {problem&&<p role="alert">{problem}</p>}
  </div>;
}
