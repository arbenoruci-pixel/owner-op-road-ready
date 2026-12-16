'use client';

import React from 'react';
import InvoiceDepositReview from './InvoiceDepositReview.jsx';
import {usd} from './portalData.js';
import {companyInvoiceOverview,invoiceGroups} from './companyInvoiceOverview.js';
import s from './companyControl.module.css';

const money=cents=>Number.isSafeInteger(cents)&&cents>0?usd(cents).replace(/\.00$/,''):'Check amount';
const tone={failed:s.danger,pending:s.warn,action:s.warn,paid:s.positive};
const date=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',month:'short',day:'numeric'});

export default function CompanyInvoiceOverview({today,data,query,compact=false,ownerScope=null,filter='all',onFilter,onSeeAll,onOpen,onReview}){
  const {rows,groups,partial,openCount,openCents}=companyInvoiceOverview(today,data,query);
  const active=compact?'all':filter;
  const visible=active==='all'?rows:rows.filter(row=>row.group===active);
  const scope=query?.trim()?'Matching recent loads':'Recent loads';
  return <section className={s.section} aria-label="Recent invoices">
    <div className={s.heading}>
      <h3>Invoices</h3>
      {compact?<button type="button" className={s.link} onClick={()=>onSeeAll('all')}>See invoices ›</button>:
        <span className={s.sub}>{scope}</span>}
    </div>
    {partial&&<p className={s.warn} role="status">Some invoice records are unavailable. Refresh to check again.</p>}
    {!compact&&openCount>0&&<div className={s.hero}>
      <span>{partial?'Known open invoice value':'Open invoice value'} · {openCount}</span>
      <strong className={s.amount}>{money(openCents)}</strong>
      <span className={s.sub}>Gross face value before fees. Receipt and payment are separate. Paid invoices are excluded.</span>
    </div>}
    {!compact&&ownerScope&&!query?.trim()&&active==='all'&&
      <InvoiceDepositReview key={ownerScope} rows={rows} partial={partial} onOpen={onOpen}/>}
    {compact&&rows.length>0&&<span className={s.sub}>{scope} · {partial?'Known invoice values':'Invoice values'}</span>}
    {groups.length>0?<div className={s.panel} role="group" aria-label="Invoice status">
      {groups.map(({key,count,cents})=>{
        const label=invoiceGroups[key],selected=active===key;
        const value=key==='action'?'':money(cents);
        return <button type="button" className={s.row} key={key}
          aria-label={'See '+label+' · '+count+(value?' · '+value:'')} aria-pressed={compact?undefined:selected}
          onClick={()=>compact?onSeeAll(key):onFilter(selected?'all':key)}>
          <span className={s.lines}><span className={tone[key]||s.title}>{selected?'✓ ':''}{count} · {label}</span></span>
          {value&&<strong className={s.money}>{value}</strong>}
          <span aria-hidden="true" className={s.muted}>›</span>
        </button>;
      })}
    </div>:!partial&&<p className={s.muted}>{query?.trim()?'No matching invoices.':'No invoices in recent loads.'}</p>}
    {!compact&&Boolean(rows.length||active!=='all')&&<>
      <div className={s.heading}>
        <h3 aria-live="polite">{invoiceGroups[active]||'All records'} · {visible.length}</h3>
        {active!=='all'&&<button type="button" className={s.link} onClick={()=>onFilter('all')}>All invoices</button>}
      </div>
      {visible.length>0&&<div className={s.panel}>
        {visible.map(row=><div key={row.load_id} data-return={'billing:'+row.load_id}>
          <button type="button" className={s.row} data-testid="company-invoice"
            onClick={()=>((row.review&&onReview)||onOpen)(row.operatorId,row.load_id)}>
            <span className={s.lines}>
              <b className={s.title}>#{row.load_number} · {row.broker}</b>
              <span className={s.sub}>{[row.driver,row.number,Number.isFinite(Date.parse(row.invoiceDate))&&date.format(new Date(row.invoiceDate))].filter(Boolean).join(' · ')}</span>
              <span className={tone[row.group]||s.sub}>{row.label}</span>
            </span>
            {row.group!=='action'&&<strong className={s.money}>{money(row.cents)}</strong>}
            <span className={s.muted} aria-hidden="true">›</span>
          </button>
        </div>)}
      </div>}
    </>}
  </section>;
}
