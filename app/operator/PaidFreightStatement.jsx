'use client';
import React from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {money,rpc,useRead} from './Step3Workspace.jsx';
import WeekSummaryPdf from './WeekSummaryPdf.jsx';
import {paidFreightSnapshot} from './paidFreightSnapshot.js';
import detailCss from './relayWeekDetail.module.css';
import css from './payWallet.module.css';

export default function PaidFreightStatement({operatorId,receipt,reader,refresh}){
  const client=usePortalClient();
  const [attempt,retry]=React.useReducer(n=>n+1,0);
  const {value:statement,error}=useRead(async()=>{
    const week=await rpc(client,'rr_lease_paid_freight_statement',{
      p_operator_id:operatorId,p_week:receipt.week_start,
    });
    return paidFreightSnapshot(operatorId,receipt,week);
  },[client,operatorId,receipt.week_start,receipt.paid_at,receipt.payment_amount_cents,refresh,attempt],
  {keepWhileRefreshing:true});
  if(!statement && error)return <div role="alert" className={css.trip}>
    <p>Could not verify this paid statement. Check your connection and try again.</p>
    <button type="button" onClick={retry}>Retry statement</button>
  </div>;
  if(!statement)return <p role="status">Opening paid statement…</p>;
  return <section className={detailCss.detail} aria-label="Paid weekly settlement">
    <WeekSummaryPdf reader={reader} statementSnapshot={statement} requireStatement className={detailCss.primary}/>
    <h3>Weekly breakdown</h3>
    <dl className={detailCss.breakdown}>
      {statement.lines.map((line,index)=><div className={css.amountRow} key={index}>
        <dt>{line.label}<small className={css.lineDetail}>{line.detail}</small></dt>
        <dd>{money(line.amountCents)}</dd>
      </div>)}
      <div className={css.amountRow}><dt>Net settlement</dt><dd>{money(statement.netCents)}</dd></div>
    </dl>
  </section>;
}
