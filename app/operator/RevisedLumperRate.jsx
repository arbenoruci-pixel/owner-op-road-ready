'use client';
import {useRef,useState} from 'react';
import {invoiceCents,decimal} from './invoiceWizard.js';
import {usd} from './portalData.js';
import {requestLumperRate,requestText,revisedMode,saveRevisedRate} from './lumperRate.js';
import CompanyDocumentViewer from './CompanyDocumentViewer.jsx';
import css from './invoiceWizard.module.css';
export default function RevisedLumperRate({client,load,status,owner,onRefresh,reload,approvalDoc,onView,otherReceipts=[]}){
  const [busy,setBusy]=useState(''),[problem,setProblem]=useState(''),[file,setFile]=useState(null),[amount,setAmount]=useState('');
  const [read,setRead]=useState(null),[preview,setPreview]=useState(false),[viewed,setViewed]=useState(false),[confirmed,confirm]=useState(false);
  const picker=useRef(null),lock=useRef(false);
  if(!status?.paid_cents)return null;
  const other=otherReceipts.reduce((sum,r)=>sum+r.cents,0);
  const approval=status.approval,mode=revisedMode(invoiceCents(amount),status.base_cents,status.paid_cents,other);
  async function retry(r){
    if(lock.current)return;lock.current=true;setBusy('Requesting revised RateCon…');setProblem('');
    try{const result=await requestLumperRate(client,load.id,r.stop_key);if(result!=='accepted')setProblem(requestText[result]||'Check request status.');reload();}
    finally{lock.current=false;setBusy('');}
  }
  async function select(e){
    const selected=e.currentTarget.files?.[0];e.currentTarget.value='';
    if(!selected||lock.current)return;
    setProblem('');setFile(null);setAmount('');setRead(null);setViewed(false);confirm(false);
    if(selected.size<10||selected.size>12*1024*1024||!/\.pdf$/i.test(selected.name)){setProblem('Choose a revised broker PDF up to 12 MB.');return;}
    lock.current=true;setBusy('Reading revised rate…');
    try{
      const source=selected.type==='application/pdf'?selected:new File([selected],selected.name,{type:'application/pdf'});
      const {readInvoiceDocument}=await import('./companyInvoiceReader.js');
      const result=await readInvoiceDocument(source,'ratecon',{loadNumber:load.load_number,requireIdentity:true});
      if(result.loadMismatch||result.reason==='Check that this is the current rate confirmation.'||result.error)throw Error('Choose the readable revised rate confirmation for this load.');
      setFile(source);setRead(result);setAmount(decimal(result.cents));setPreview(true);
    }catch(e){setProblem(e.message||'Could not read revised rate confirmation.');}
    finally{lock.current=false;setBusy('');}
  }
  async function save(){
    if(lock.current||!file||!viewed||!confirmed||!mode||!owner)return;
    lock.current=true;setBusy('Saving revised rate…');setProblem('');
    try{await saveRevisedRate(client,load.id,file,amount,mode,otherReceipts);onRefresh?.();}
    catch(e){setProblem(e.message||'Could not confirm revised rate.');}
    finally{lock.current=false;setBusy('');}
  }
  return <div className={css.receipt} aria-label="Revised lumper rate confirmation">
    <b>{approval&&approvalDoc?'✓ Revised rate verified':'Waiting for revised RateCon'}</b>
    <small>Driver-paid lumper · {usd(status.paid_cents)}</small>
    {other>0&&<small>Other reviewed reimbursements · {usd(other)}</small>}
    {status.requests.map(r=><div key={r.stop_key}>
      <small>{usd(r.amount_cents)} · {requestText[r.status]||'Check request'}{r.recipient?' · '+r.recipient:''}</small>
      {owner&&['pending','retry'].includes(r.status)&&<button type="button" disabled={!!busy} onClick={()=>retry(r)}>Request revised RateCon</button>}
      {r.status==='review'&&<small>Check the office mailbox before sending another request.</small>}
    </div>)}
    {approval&&approvalDoc?<><strong data-tone="green">Approved total · {usd(approval.total_cents)}</strong>
      <small>{approval.mode==='added'?'Lumper reimbursed separately; freight/settlement unchanged.':'Lumper already included; no additional charge.'}</small>
      <button type="button" onClick={()=>onView(approvalDoc)}>View revised RateCon</button>
    </>:<>
      <small>Import the broker's revised PDF before billing FirstLine. Expected total with reimbursement: {usd(status.base_cents+status.paid_cents+other)}.</small>
      {owner&&<>
        <input type="file" hidden ref={picker} accept="application/pdf,.pdf" onChange={select}/>
        <button type="button" disabled={!!busy} onClick={()=>picker.current?.click()}>{busy|| (file?'Choose another PDF':'Add revised RateCon')}</button>
        {file&&<>
          <small>{file.name}</small><button type="button" disabled={!!busy} onClick={()=>setPreview(true)}>Preview revised RateCon</button>
          <label>Broker revised total ($)<input inputMode="decimal" value={amount} disabled={!!busy||Boolean(read?.cents)} onChange={e=>{setAmount(e.target.value);confirm(false);}}/></label>
          {mode?<small data-tone="green">{mode==='added'?'Lumper added once as reimbursement.':'Revised total equals freight; only approve if all lumper is already included.'}</small>:
            <small data-tone="amber">Review the other expense receipts below. Total must match freight, reported lumper and those reimbursements.</small>}
          <label className={css.check}><input type="checkbox" checked={confirmed} disabled={!viewed||!!busy||!mode} onChange={e=>confirm(e.target.checked)}/>
            I verified the load, broker, revised total, lumper and other reimbursements on this PDF.</label>
          <button type="button" className={css.primary} disabled={!!busy||!viewed||!confirmed||!mode} onClick={save}>Approve revised RateCon</button>
        </>}
      </>}
    </>}
    {problem&&<small role="alert" data-tone="amber">{problem}</small>}
    {preview&&file&&<CompanyDocumentViewer previewOnly file={file} onClose={()=>{setPreview(false);setViewed(true);}}/>}
  </div>;
}
