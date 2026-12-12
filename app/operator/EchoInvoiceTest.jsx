'use client';
import React,{useRef,useState} from 'react';
import {chicagoDay} from './financials.js';
import {usd} from './portalData.js';
import {invoiceSource,mailLimit} from './invoiceWizard.js';
import {sha256} from './driverRecordUpload.js';
import CompanyDocumentViewer from './CompanyDocumentViewer.jsx';
import css from './invoiceReview.module.css';

const recipient='arbenoruci@gmail.com';
const echo='55de9a3c-c09c-4712-8e46-4133dbc36e7a';
export default function EchoInvoiceTest({client,load,draft,ratecon,documents}){
  const [packet,setPacket]=useState(null),[viewing,view]=useState(false),[reviewed,review]=useState(false);
  const [busy,working]=useState(''),[outcome,setOutcome]=useState(''),[error,setError]=useState('');
  const lock=useRef(false);
  if(load.id!==echo||load.gross_cents!==200000||draft.officeBilling?.firstlineDelivery!=='failed')return null;
  async function generate(){
    if(lock.current||packet)return;
    lock.current=true;working('Preparing…');setError('');
    try{
      // Only a local shadow of the verified source. Never save the test as an
      // invoice, overwrite the failed attempt, or allocate a settlement.
      const billing={load_id:load.id,status:'none',revision:0,can_edit:true};
      const copy={...draft,status:'ready',invoice_number:null,invoice_pdf_saved:false,packet_status:'none',officeBilling:billing};
      const sources=[],date=chicagoDay();
      const {buildCompanyInvoicePacket}=await import('./companyInvoicePacket.js');
      const result=await buildCompanyInvoicePacket({load,draft:copy,billing,ratecon,
        documents:documents.filter(d=>d.kind!=='invoice'),date,testOnly:true,
        charges:{freightCents:load.gross_cents,receipts:[]},
        readFile:async doc=>{const source=await invoiceSource(client,doc);sources.push({doc,revision:source.revision});return source;}});
      let file=result.file;
      if(file.size>mailLimit){
        working('Optimizing PDF…');
        const {compactInvoicePacket}=await import('./compactInvoicePacket.js');
        file=await compactInvoicePacket(file,{maxBytes:mailLimit});
      }
      setPacket({...result,file,date,sources});view(true);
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
      else if(error?.context?.status===409||error?.context?.status===400)setError('The source changed or the test is unavailable. Reopen the load.');
      else setOutcome('review');
    }catch{setOutcome('review');}
    finally{lock.current=false;working('');}
  }
  return <section className={css.savedEmail} aria-label="Invoice test" data-operator-update-pending={busy||undefined}>
    <strong data-tone="amber">TEST · Ready to invoice</strong>
    <div className={css.hero}><div><small>Echo · #70299718</small><strong>{usd(load.gross_cents)}</strong></div><span data-tone="green">Delivered</span></div>
    <small>Rate confirmation + signed POD · same invoice generator</small>
    <small>To: {recipient} only · FirstLine disabled for this test</small>
    {!packet?<button type="button" className={css.primary} disabled={!!busy} onClick={generate}>{busy||'Generate test invoice'}</button>:<>
      <div className={css.actions}><button type="button" disabled={!!busy} onClick={()=>view(true)}>View test invoice · {packet.pageCount} pages</button></div>
      {!outcome&&<button type="button" className={css.primary} disabled={!!busy||!reviewed} onClick={send}>{busy||'Send test to Gmail'}</button>}
    </>}
    {viewing&&packet&&<CompanyDocumentViewer previewOnly file={packet.file} onClose={()=>{view(false);review(true);}}/>}
    {outcome==='submitted'&&<strong data-tone="green" role="status">Test submitted · Check Gmail for receipt.</strong>}
    {outcome==='review'&&<p role="alert">Submission not confirmed. Check Gmail before another attempt.</p>}
    {error&&<p role="alert">{error}</p>}
    <small>Original invoice, billing and settlement remain unchanged.</small>
  </section>;
}
