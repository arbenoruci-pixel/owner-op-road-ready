'use client';

import React,{useState} from 'react';
import {compareDeposits} from './invoiceReconciliation.js';
import {usd} from './portalData.js';
import s from './companyControl.module.css';
import css from './invoiceDepositReview.module.css';

function DepositForm({rows,onOpen}){
  const [input,setInput]=useState(''),[error,setError]=useState(''),[source,setSource]=useState(null);
  const output=source!==null?compareDeposits(source,rows):null;
  const count=output?.filter(x=>x.match).length;
  function clear(){
    setInput('');setSource(null);setError('');
  }
  function compare(){
    try{
      compareDeposits(input,rows);
      setError('');setSource(input);
    }catch(e){setSource(null);setError(e.message);}
  }
  return <div className={css.form}>
    <small>Paste one line per posted deposit from the factor and bank. Only include invoice, net deposit, fee and date. Leave out account details.</small>
    <label>Invoice, Deposit, Fee, Date
      <textarea value={input} rows={3} autoComplete="off" spellCheck={false} autoCorrect="off" autoCapitalize="off"
        onChange={e=>{setSource(null);setError('');setInput(e.target.value);}}
        placeholder="NEX-12345,1940.00,60.00,2026-12-10"/>
    </label>
    <small>Use commas or tabs and YYYY-MM-DD. Use 0 for no fee. Split deposits and pooled payments need manual review.</small>
    <div className={css.buttons}>
      <button type="button" disabled={!input.trim()} onClick={compare}>Compare</button>
      <button type="button" onClick={clear}>Clear</button>
    </div>
    {error&&<small role="alert" className={s.warn}>{error}</small>}
    {output&&<>
      <strong role="status">{count} of {output.length} possible matches</strong>
      <small>Verify the statement, invoice and bank entry before marking Paid. This comparison runs on this device and saves nothing.</small>
      <div className={css.results}>
        {output.map(r=>r.match?
          <button type="button" className={s.row} key={r.index} onClick={()=>onOpen(r.operatorId,r.loadId)}>
            <span className={s.lines}><b>Row {r.index} · {r.number}</b>
              <span>{r.day} · {usd(r.net)} net + {usd(r.fee)} fee</span><small>Review invoice ›</small>
            </span>
          </button>:<p key={r.index}>Row {r.index}{r.number?' · '+r.number:''} · {r.reason}</p>)}
      </div>
    </>}
  </div>;
}

export default function InvoiceDepositReview({rows,onOpen,partial}){
  const [open,setOpen]=useState(false);
  if(!rows.some(row=>row.reconciliation))return null;
  return <details className={s.panel} onToggle={e=>setOpen(e.currentTarget.open)}>
    <summary className={s.shortcut}>Compare posted deposits</summary>
    {open&&(partial?<p className={css.form}>Refresh to load all available invoice records before comparing.</p>
      :<DepositForm rows={rows} onOpen={onOpen}/>)}
  </details>;
}
