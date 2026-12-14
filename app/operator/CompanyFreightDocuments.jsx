'use client';
import React,{useEffect,useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {docFields,OriginalLink,ReadState,rpc,useRead} from './Step3Workspace.jsx';
import {allRows,usd} from './portalData.js';
import {formatDay} from './financials.js';
import {driverFuelAmount,driverFuelNote} from './freightWeek.js';
import s from './freightWeek.module.css';

const reviewKey=(kind,id)=>kind+':'+id;
async function reviewMarks(client,operatorId,week,change){
  const rows=await rpc(client.networkClient||client,'rr_company_freight_document_reviews',{
    p_operator_id:operatorId,p_week:week,...change,
  });
  if(!Array.isArray(rows)||rows.some(r=>!r?.document_id||!['fuel','ratecon','pod'].includes(r.kind)))throw Error();
  return new Set(rows.map(r=>reviewKey(r.kind,r.document_id)));
}

function ReviewableFile({kind,id,name,review,children}){
  const key=reviewKey(kind,id),checked=review.marks?.has(key)??false;
  return <div className={s.fileActions}>
    {children}
    <button type="button" role="checkbox" aria-checked={checked} aria-label={'Reviewed · '+name}
      className={s.reviewMark} disabled={!review.marks||!!review.saving}
      onClick={()=>review.save(kind,id,!checked)}>
      {review.saving===key?'Saving…':checked?'✓ Reviewed':'Mark reviewed'}
    </button>
    {review.failed===key&&<small role="alert">Could not confirm this change. Check the saved mark before retrying.</small>}
  </div>;
}

function LoadOriginals({operatorId,loads,review}){
  const client=usePortalClient(),ids=loads.map(load=>load.id);
  const state=useRead(()=>allRows(()=>client.from('rr_lease_documents')
    .select(docFields+',rr_lease_loads!rr_lease_documents_load_id_fkey!inner(operator_id)')
    .eq('rr_lease_loads.operator_id',operatorId).in('load_id',ids)
    .in('kind',['ratecon','pod']).eq('is_ready',true).eq('is_current',true)
    .order('kind',{ascending:false}).order('id')),[client,operatorId,ids.join(',')]);
  return <ReadState state={state}>{documents=>loads.map(load=>{
    const files=documents.filter(doc=>doc.id&&doc.load_id===load.id&&doc.rr_lease_loads?.operator_id===operatorId&&
      doc.is_ready&&doc.is_current&&['ratecon','pod'].includes(doc.kind));
    return <div key={load.id} className={s.row}><div>
      <b>Load #{load.load_number}</b>{load.broker_name&&<small>{load.broker_name}</small>}
      {files.map(doc=><div key={doc.id}>
        <small>{doc.file_name}</small>
        <ReviewableFile review={review} kind={doc.kind} id={doc.id} name={'Load #'+load.load_number+' · '+doc.file_name}>
          <OriginalLink id={doc.id} document={doc} label={doc.kind==='pod'?'Open POD':'Open rate confirmation'}/>
        </ReviewableFile>
      </div>)}
      {!files.length&&<small>No rate confirmation or POD available.</small>}
    </div></div>;
  })}</ReadState>;
}

// Mounted only in the carrier owner's week. Opening files never changes the settlement.
export default function CompanyFreightDocuments({raw}){
  if(!raw?.eligible||!raw.operator_id)return null;
  const belongs=row=>row?.id&&(!row.operator_id||row.operator_id===raw.operator_id);
  const loads=(raw.loads||[]).filter(belongs);
  const receipts=(raw.receipts||[]).filter(r=>belongs(r)&&r.is_current!==false);
  if(!loads.length&&!receipts.length)return null;
  return <DocumentList key={raw.operator_id+raw.week_start+raw.source_hash} raw={raw} loads={loads} receipts={receipts}/>;
}

function DocumentList({raw,loads,receipts}){
  const client=usePortalClient(),{operator_id:operatorId,week_start:week}=raw;
  const [open,setOpen]=useState(false),[marks,setMarks]=useState(null),[error,setError]=useState(false);
  const [saving,setSaving]=useState(''),[failed,setFailed]=useState(''),[retry,reload]=useState(0);
  const pending=useRef(false);
  useEffect(()=>{
    if(!open||pending.current)return;
    let active=true;
    setError(false);setMarks(null);
    reviewMarks(client,operatorId,week).then(value=>{if(active)setMarks(value);})
      .catch(()=>{if(active)setError(true);});
    return ()=>{active=false;};
  },[client,operatorId,week,open,retry]);
  async function save(kind,id,checked){
    if(pending.current||!marks)return;
    const key=reviewKey(kind,id);
    pending.current=true;setSaving(key);setFailed('');
    try{
      const next=await reviewMarks(client,operatorId,week,{p_kind:kind,p_document_id:id,p_reviewed:checked});
      if(next.has(key)!==checked)throw Error();
      setMarks(next);
    }catch{
      // A lost reply can follow a successful write. Read back before offering another change.
      setFailed(key);reload(n=>n+1);
    }finally{pending.current=false;setSaving('');}
  }
  const review={marks,saving,failed,save};
  const ready=receipts.filter(r=>r.is_ready);
  const count=ready.filter(r=>marks?.has(reviewKey('fuel',r.id))).length;
  return <details className={s.history} onToggle={event=>setOpen(event.currentTarget.open)}
    data-operator-update-pending={saving?true:undefined}>
    <summary>View documents</summary>
    {open&&<div className={s.once}>
      <div className={s.reviewSummary}>
        {error?<div role="alert">Could not load checkmarks. <button type="button" onClick={()=>reload(n=>n+1)}>Retry</button></div>:
          !marks?<small role="status">Loading checkmarks…</small>:
          ready.length>0&&<b role="status">{count} of {ready.length} {ready.length===1?'receipt':'receipts'} reviewed</b>}
        <small>Optional. You can mark the week paid without reviewing documents.</small>
      </div>
      {receipts.map(receipt=>{
        const matching=(raw.ledger||[]).filter(e=>(!e.operator_id||e.operator_id===operatorId)&&raw.settlement_id&&e.settlement_id===raw.settlement_id&&
          e.status!=='VOID'&&e.entry_type==='FUEL'&&e.source_wallet_document_id===receipt.id);
        const entry=matching.length===1?matching[0]:null;
        const personal=driverFuelAmount(entry);
        const title=receipt.title||entry?.description||receipt.file_name||'Fuel receipt';
        return <div key={receipt.id} className={s.row}><div>
          <b>{title}</b>
          <small>{formatDay(receipt.issued_on)}{personal?' · '+driverFuelNote(personal,'Driver paid'):
            entry?.paid_by==='carrier'&&entry.amount_cents!=null?' · '+usd(Math.abs(Number(entry.amount_cents))):' · Check fuel payment'}</small>
          {receipt.is_ready?<ReviewableFile review={review} kind="fuel" id={receipt.id} name={title}>
            <OriginalLink wallet id={receipt.id} operatorId={operatorId} label="Open fuel receipt"/>
          </ReviewableFile>:
            <small>Original unavailable.</small>}
        </div></div>;
      })}
      {loads.length>0&&<LoadOriginals operatorId={operatorId} loads={loads} review={review}/>}
    </div>}
  </details>;
}
