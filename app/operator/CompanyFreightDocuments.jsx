'use client';
import React,{useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {docFields,OriginalLink,ReadState,useRead} from './Step3Workspace.jsx';
import {allRows,usd} from './portalData.js';
import {formatDay} from './financials.js';
import s from './freightWeek.module.css';

function LoadOriginals({operatorId,loads}){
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
        <OriginalLink id={doc.id} document={doc} label={doc.kind==='pod'?'Open POD':'Open rate confirmation'}/>
      </div>)}
      {!files.length&&<small>No rate confirmation or POD available.</small>}
    </div></div>;
  })}</ReadState>;
}

// Mounted only in the carrier owner's week. Opening files never changes the settlement.
export default function CompanyFreightDocuments({raw}){
  const [open,setOpen]=useState(false);
  if(!raw?.eligible||!raw.operator_id)return null;
  const belongs=row=>row?.id&&(!row.operator_id||row.operator_id===raw.operator_id);
  const loads=(raw.loads||[]).filter(belongs);
  const receipts=(raw.receipts||[]).filter(r=>belongs(r)&&r.is_current!==false);
  if(!loads.length&&!receipts.length)return null;
  return <details className={s.history} onToggle={event=>setOpen(event.currentTarget.open)}>
    <summary>View documents</summary>
    {open&&<div key={raw.operator_id+raw.week_start+raw.source_hash} className={s.once}>
      {receipts.map(receipt=>{
        const entry=(raw.ledger||[]).find(e=>belongs(e)&&raw.settlement_id&&e.settlement_id===raw.settlement_id&&
          e.status!=='VOID'&&e.entry_type==='FUEL'&&e.source_wallet_document_id===receipt.id);
        return <div key={receipt.id} className={s.row}><div>
          <b>{receipt.title||entry?.description||receipt.file_name||'Fuel receipt'}</b>
          <small>{formatDay(receipt.issued_on)}{entry?.amount_cents!=null&&' · '+usd(Math.abs(Number(entry.amount_cents)))}</small>
          {receipt.is_ready?<OriginalLink wallet id={receipt.id} operatorId={raw.operator_id} label="Open fuel receipt"/>:
            <small>Original unavailable.</small>}
        </div></div>;
      })}
      {loads.length>0&&<LoadOriginals operatorId={raw.operator_id} loads={loads}/>}
    </div>}
  </details>;
}
