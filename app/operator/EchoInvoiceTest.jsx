'use client';
import React,{useRef,useState} from 'react';
import {chicagoDay} from './financials.js';
import {usd} from './portalData.js';
import {invoiceSource,mailLimit} from './invoiceWizard.js';
import {sha256} from './driverRecordUpload.js';
import {isEchoInvoicePreview} from './officeInvoices.js';
import CompanyDocumentViewer from './CompanyDocumentViewer.jsx';
import {stampRateSignature} from './rateInvoiceSignature.js';
import RateSignatureEditor from './RateSignatureEditor.jsx';
import css from './invoiceReview.module.css';

const recipient='arbenoruci@gmail.com';
export default function EchoInvoiceTest({client,load,draft,ratecon,documents}){
  const [packet,setPacket]=useState(null),[viewing,view]=useState(null),[reviewed,review]=useState(false);
  const [busy,working]=useState(''),[outcome,setOutcome]=useState(''),[error,setError]=useState('');
  const lock=useRef(false);
  const [ratePreview,setRatePreview]=useState(null),[editingSignature,setEditingSignature]=useState(null);
  const [signature,setSignature]=useState(null);
  async function beginSignature(source){
    if(lock.current)return;
    lock.current=true;working('Opening…');setError('');
    try{
      const {data,error}=await client.auth.getUser();
      if(error||data?.user?.id!=='adfe5868-3256-4fc4-80a3-27acb7c77404')throw Error('Sign in as the company owner to use a signature.');
      const current=source||await invoiceSource(client,ratecon);
      if(current.file.type!=='application/pdf')throw Error('Open a PDF rate confirmation to add a signature.');
      const hash=await sha256(await current.file.arrayBuffer());
      setRatePreview(null);setEditingSignature({...current,hash,ownerId:data.user.id});
    }catch(e){setError(e.message||'Could not open the signature editor.');}
    finally{lock.current=false;working('');}
  }
  async function applySignature(stamp,pageCount){
    const source=editingSignature;
    if(!source)throw Error('Reopen the RateCon.');
    const file=await stampRateSignature(source.file,stamp,{pageCount});
    setSignature({stamp,pageCount,hash:source.hash,revision:source.revision,file});
    setEditingSignature(null);setRatePreview({...source,original:source.file,file});
  }
  if(!isEchoInvoicePreview(load,draft.officeBilling))return null;
  const pods=(draft.deliveries?.covered||[]).map(stop=>documents.find(d=>d.id===stop.document_id)).filter(Boolean);
  async function openDocument(doc){
    if(lock.current)return;
    lock.current=true;working('Opening…');setError('');
    try{
      const source=await invoiceSource(client,doc);
      if(doc.id===ratecon.id){
        const hash=await sha256(await source.file.arrayBuffer());
        const signed=signature&&signature.hash===hash&&signature.revision===source.revision;
        if(signature&&!signed)setSignature(null);
        setRatePreview({...source,original:source.file,file:signed?signature.file:source.file});
      }else view(source.file);
    }
    catch(e){setError(e.message||'Could not open the document. Try again.');}
    finally{lock.current=false;working('');}
  }
  async function generate(){
    if(lock.current||packet)return;
    lock.current=true;working('Preparing…');setError('');
    try{
      // Only a local shadow of the verified source. Never save the test as an
      // invoice, overwrite the failed attempt, or allocate a settlement.
      const billing={load_id:load.id,status:'none',revision:0,can_edit:true};
      const copy={...draft,status:'ready',invoice_number:null,invoice_pdf_saved:false,packet_status:'none',officeBilling:billing};
      const sources=[],date=chicagoDay();
      let rateHash=null,rateRevision=null;
      const {buildCompanyInvoicePacket}=await import('./companyInvoicePacket.js');
      const result=await buildCompanyInvoicePacket({load,draft:copy,billing,ratecon,
        documents:documents.filter(d=>d.kind!=='invoice'),date,testOnly:true,
        charges:{freightCents:load.gross_cents,receipts:[]},
        readFile:async doc=>{
          const source=await invoiceSource(client,doc);sources.push({doc,revision:source.revision});
          if(doc.id===ratecon.id){rateHash=await sha256(await source.file.arrayBuffer());rateRevision=source.revision;}
          return source;
        }});
      let file=result.file;
      if(signature){
        const rate=result.attachments.find(item=>item.id===ratecon.id);
        if(!rate||rateHash!==signature.hash||rateRevision!==signature.revision||rate.pageCount!==signature.pageCount)
          throw Error('The RateCon changed. Review it and add your signature again.');
        // The verified invoice generator orders invoice, rate confirmation, POD.
        // Stamp only the selected rate page in the test packet, after source validation.
        file=await stampRateSignature(file,signature.stamp,{firstPage:result.attachments[0].pageCount,pageCount:rate.pageCount});
      }
      if(file.size>mailLimit){
        working('Optimizing PDF…');
        const {compactInvoicePacket}=await import('./compactInvoicePacket.js');
        file=await compactInvoicePacket(file,{maxBytes:mailLimit});
      }
      setPacket({...result,file,date,sources});review(false);view('packet');
    }catch(e){setError(e.message||'Could not prepare the test invoice.');}
    finally{lock.current=false;working('');}
  }
  async function send(){
    if(lock.current||!packet||!reviewed||outcome)return;
    lock.current=true;working('Sending test…');setError('');
    try{
      const bytes=new Uint8Array(await packet.file.arrayBuffer()),parts=[];
      for(let i=0;i<bytes.length;i+=16384)parts.push(String.fromCharCode(...bytes.subarray(i,i+16384)));
      const body={testOnly:true,loadId:load.id,revision:draft.officeBilling.revision,grossCents:load.gross_cents,
        number:packet.number,date:packet.date,totalCents:packet.totalCents,freightCents:load.gross_cents,receipts:[],
        sources:packet.sources.map(({doc,revision})=>({id:doc.id,sha256:doc.sha256,revision})),
        sha256:await sha256(bytes),pdf:btoa(parts.join('')),approved:true};
      const {data,error}=await client.functions.invoke('rr-company-packet-send',{body,timeout:65000});
      if(!error&&data?.status==='test_submitted'&&data.recipient===recipient)setOutcome('submitted');
      else if(error?.context?.status===409||error?.context?.status===400)setError('The documents changed. Reopen the load and try again.');
      else setOutcome('review');
    }catch{setOutcome('review');}
    finally{lock.current=false;working('');}
  }
  return <section className={css.savedEmail} aria-label="Invoice test" data-operator-update-pending={busy||undefined}>
    <div className={css.hero}><div><small>Freight total</small><strong>{usd(load.gross_cents)}</strong></div><span data-tone="green">Delivered</span></div>
    {load.actual_delivery_date&&<small>Delivered · {load.actual_delivery_date}</small>}
    {!packet?<>
      <div className={css.proofs}><b>1 · Review documents</b></div>
      <div className={css.file}><button type="button" disabled={!!busy} onClick={()=>openDocument(ratecon)}>
        <span>Rate confirmation{signature?' · Signed copy':''}</span><span>View ›</span></button></div>
      <button type="button" className={css.primary} disabled={!!busy} onClick={()=>beginSignature()}>{signature?'Change signature':'Add Signature'}</button>
      {signature&&<button type="button" disabled={!!busy} onClick={()=>setSignature(null)}>Remove signature</button>}
      {pods.map((doc,i)=><div className={css.file} key={doc.id}><button type="button" disabled={!!busy} onClick={()=>openDocument(doc)}>
        <span>Signed POD{pods.length>1?' '+(i+1):''}</span><span>View ›</span></button></div>)}
      <div className={css.line}><span>Lumper · No receipt</span><b>{usd(0)}</b></div>
      <button type="button" className={css.primary} disabled={!!busy||!pods.length} onClick={generate}>{busy||'Generate invoice'}</button>
    </>:<>
      <div className={css.proofs}><b>2 · Review invoice</b>{reviewed&&<small data-tone="green">Reviewed</small>}</div>
      <div className={css.line}><b>{packet.number}</b><b>{usd(packet.totalCents)}</b></div>
      <small>Invoice · Rate confirmation · Signed POD · {packet.pageCount} pages</small>
      <div className={css.file}><button type="button" disabled={!!busy} onClick={()=>view('packet')}>
        <span>Preview invoice &amp; documents</span><span>View ›</span></button></div>
      <div className={css.line}><small>To (test)</small><b>{recipient}</b></div>
      {!reviewed&&<small>Approve the PDF in the preview to send.</small>}
      {!outcome&&<button type="button" className={css.primary} disabled={!!busy||!reviewed} onClick={send}>{busy||'Send invoice'}</button>}
    </>}
    {ratePreview&&<CompanyDocumentViewer previewOnly file={ratePreview.file} onClose={()=>setRatePreview(null)}
      reviewAction={<button type="button" disabled={!!busy} onClick={()=>beginSignature({...ratePreview,file:ratePreview.original||ratePreview.file})}>{signature?'Change signature':'Add Signature'}</button>}/>}
    {editingSignature&&<RateSignatureEditor file={editingSignature.file} ownerId={editingSignature.ownerId} onClose={()=>setEditingSignature(null)} onApply={applySignature}/>}
    {viewing&&<CompanyDocumentViewer previewOnly file={viewing==='packet'?packet.file:viewing}
      onClose={()=>view(null)} reviewAction={viewing==='packet'?<button type="button" onClick={()=>{review(true);view(null);}}>Approve invoice</button>:null}/>}
    {outcome==='submitted'&&<strong data-tone="green" role="status">Test submitted · Check Gmail for receipt.</strong>}
    {outcome==='review'&&<p role="alert">Submission not confirmed. Check Gmail before another attempt.</p>}
    {error&&<p role="alert">{error}</p>}
  </section>;
}
