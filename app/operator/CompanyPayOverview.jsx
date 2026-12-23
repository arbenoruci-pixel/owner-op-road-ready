'use client';
import React,{useMemo} from 'react';
import {money} from './Step3Workspace.jsx';
import {useInboxRead} from './useInboxRead.js';
import {chicagoDay,currentWeek,formatDay,moveDay} from './financials.js';
import {payWeek} from './payPresentation.js';
import {companyPayOverview,draftWithDeliveries,newestPaidDriver,readPayTotals} from './companyPayOverview.js';
import s from './companyControl.module.css';

export function useCompanyPayOverview(client,operators,now,snapshot,queue,enabled){
  const ids=operators.filter(o=>o.workspace_kind==='leased').map(o=>o.id);
  const scope=JSON.stringify(ids),week=currentWeek(new Date(now));
  // Wait for the refreshed statement list instead of reading twice per refresh.
  const totals=useInboxRead(queue,signal=>queue(()=>readPayTotals(client,ids,snapshot.payStatements,week,signal),signal),
    [client,scope,week,snapshot?.payStatements],{enabled:enabled&&Boolean(snapshot),keep:false,timeoutMs:15000});
  return useMemo(()=>{
    const pending=Boolean(snapshot&&!totals.error&&!totals.value);
    return {...companyPayOverview(ids,snapshot||{},totals.value,now),pending};
  },[scope,snapshot,totals.value,totals.error,now]);
}

export function driverPaySummary(state,operatorId){
  return state?.byDriver.get(operatorId)||{};
}

const recordedDate=row=>formatDay(chicagoDay(new Date(row.paidAt)));
const labels={paid:'Paid',issued:'Issued',draft:'Draft',check:'Check payment',unknown:'View week'};
function WeekRow({id,row,label,onOpen}){
  return <div data-return={'week:'+id+':'+row.weekStart}>
    <button type="button" className={s.row} data-pay-week={row.weekStart} data-pay-driver={id}
      onClick={()=>onOpen(id,row.weekStart)}>
      <span className={s.lines}>
        <b className={s.title}>{label||payWeek(row.weekStart)}</b>
        {label&&<span className={s.sub}>{payWeek(row.weekStart)}</span>}
        {row.paidAt&&<span className={s.positive}>Recorded {recordedDate(row)}</span>}
        {row.deliveredCents!=null?<span className={s.sub}>Delivered gross {money(row.deliveredCents)}</span>:
          row.grossCents!=null&&<span className={s.sub}>Gross {money(row.grossCents)}</span>}
      </span>
      <span className={s.lines}>
        {row.amountCents!=null&&<b className={s.money}>{money(row.amountCents)}</b>}
        <span className={row.status==='paid'?s.positive:row.status==='check'?s.warn:s.link}>{labels[row.status]} ›</span>
      </span>
    </button>
  </div>;
}

export default function CompanyPayOverview({state,drivers,now,snapshot,compact=false,onOpen,onSeeAll}){
  const week=currentWeek(new Date(now));
  const team=drivers.filter(driver=>driver.operator.workspace_kind==='leased');
  const records=team.map(d=>({d,...driverPaySummary(state,d.operatorId)}));
  const last=newestPaidDriver(records);
  const warning=state.pending?'Checking payments…':state.incomplete?'Some payments could not be verified. Refresh to check again.':
    state.check?'Some payment records need checking. Open the week for details.':
    state.limited?'Recent records only. Open a driver for earlier weeks.':'';
  if(compact&&!team.length)return null;
  return <section className={s.section} aria-label="Driver payments">
    <div className={s.heading}>
      <h3>Driver pay</h3>
      {compact?<button className={s.link} type="button" onClick={onSeeAll}>View all ›</button>:
        <span className={s.sub}>Mon – Sun · Chicago</span>}
    </div>
    {!team.length?<p className={s.muted}>No leased drivers in this company.</p>:<>
      {warning&&<p className={state.pending||(!state.check&&!state.incomplete)?s.muted:s.warn} role="status">{warning}</p>}
      {compact?<div className={s.panel} data-return={last?'week:'+last.d.operatorId+':'+last.latest.weekStart:undefined}>
        {last?<button type="button" className={s.row} onClick={()=>onOpen(last.d.operatorId,last.latest.weekStart)}>
          <span className={s.lines}>
            <span className={s.sub}>Latest paid week</span>
            <b className={s.title}>{last.d.name}</b>
            <span className={s.sub}>{payWeek(last.latest.weekStart)}</span>
            <span className={s.positive}>Recorded {recordedDate(last.latest)}</span>
          </span>
          <b className={s.money}>{money(last.latest.amountCents)}</b>
          <span className={s.muted} aria-hidden="true">›</span>
        </button>:<button className={s.row} type="button" onClick={onSeeAll}>
          <span className={s.lines}><b className={s.title}>Weekly settlements</b>
          <span className={s.sub}>{payWeek(week)}</span></span><span className={s.link}>Open ›</span>
        </button>}
      </div>:records.map(({d,current,previous,history=[]})=>{
        const older=history.filter(row=>row.weekStart<moveDay(week,-7));
        const openWeek=(weekStart)=>({weekStart,status:'unknown'});
        return <section className={s.section} key={d.operatorId} aria-label={d.name+' settlements'}>
          <div className={s.lines}><b className={s.title}>{d.name}</b><span className={s.sub}>{d.operator.company_name}</span></div>
          <div className={s.panel}>
            <WeekRow id={d.operatorId} label="This week" row={draftWithDeliveries(current,d,snapshot,now)||openWeek(week)} onOpen={onOpen}/>
            <WeekRow id={d.operatorId} label="Last week" row={previous||openWeek(moveDay(week,-7))} onOpen={onOpen}/>
            {older.length>0&&<details>
              <summary className={s.shortcut}>{older.some(row=>row.status==='check')?'Check earlier weeks':'Earlier payments'} · {older.length}</summary>
              {older.map(row=><WeekRow key={row.weekStart} id={d.operatorId} row={row} onOpen={onOpen}/>)}
            </details>}
          </div>
        </section>;
      })}
    </>}
  </section>;
}
