'use client';

import React from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {useSaveOfflineSnapshot} from './OperatorOfflineContext.jsx';
import {allRows} from './portalData.js';
import {weekStart,currentWeek} from './financials.js';
import {payWeek} from './payPresentation.js';
import {money, rpc, useRead, ReadState} from './Step3Workspace.jsx';
import {PayInboxRows, usePayInboxNavigation, useRelayPayPeriods} from './PayInboxNavigation.jsx';
import {DirectPayPdf, WalletWeekFiles} from './PayPdfViewer.jsx';
import RelayWeekDetail from './RelayWeekDetail.jsx';
import WeeklyActivity from './WeeklyActivity.jsx';
import WeekSummaryPdf from './WeekSummaryPdf.jsx';
import {ownPayWeeks} from './ownPayWeeks.js';
import {ownTruckOverview} from './ownTruckOverview.js';
import {WalletProof} from './OperatorWallet.jsx';
import sheet from './freightWeek.module.css';
import css from './payWallet.module.css';
import detail from './relayWeekDetail.module.css';

const usdCents=cents=>new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'})
  .format(cents/100);
const showCents=value=>value>0?'+'+usdCents(value):usdCents(value);

function OwnTruckMargin({operator,state,week,compact=false}){
  return <ReadState state={state}>{m=>{
    const current=week===currentWeek();
    const pdfRows=m.rows.map(r=>[r.label,showCents(r.cents)]);
    return <section className={sheet.week} aria-label="Own truck weekly earnings">
      <div className={sheet.net} data-hold={m.netCents<=0||undefined}>
        <div><b>Truck margin · recorded costs</b>
          <small>{current?'Week open':'Week recorded'} · Own truck</small></div>
        <strong>{usdCents(m.netCents)}</strong>
        <p>{operator.company_name||operator.driver_name} · {payWeek(week)}</p>
        <p>Mon–Sun · Chicago time · accounting closes next Monday at 12:00 AM CT</p>
      </div>
      <section className={sheet.calculation} aria-label="How own-truck margin is calculated">
        <header><h4>How your truck earnings are calculated</h4>
          <small>Gross freight {usdCents(m.grossCents)} · Less recorded truck expenses</small></header>
        <div className={sheet.calculationRows}>{m.rows.map(item=>
          <div className={sheet.calcRow} key={item.id}>
            <div><b>{item.label}</b><small>{item.note}</small></div>
            <strong data-sign={item.cents>0?'plus':item.cents<0?'minus':'zero'}>{showCents(item.cents)}</strong>
          </div>)}
        </div>
        <div className={sheet.finalRow}><div><b>Recorded truck margin</b>
          <small>Additional business expenses may still be missing</small></div>
          <strong>{usdCents(m.netCents)}</strong></div>
      </section>
      {!!m.unmatchedReceipts.length&&<p className={sheet.caption} role="status">
        {m.unmatchedReceipts.length} fuel {m.unmatchedReceipts.length===1?'receipt needs':'receipts need'} an amount or matching expense before deduction.
      </p>}
      <details className={sheet.fullDetails}>
        <summary><span><b>View load and fuel details</b>
          <small>{m.loadCount} recorded loads · {m.fuelCount} fuel charges · tap to expand</small></span>
          <span className={sheet.chevron} aria-hidden="true">⌄</span></summary>
        <div className={sheet.breakdown}>
          <h4>Document-verified loads</h4>
          {m.verifiedLoads.length?m.verifiedLoads.map(load=><div className={sheet.row} key={load.id}>
            <div><b>#{load.load_number} · {load.broker_name}</b>
              <small>{load.service_date} · {load.pickup_address} → {load.delivery_address}</small></div>
            <span>{usdCents(Number(load.gross_cents))}</span>
          </div>):<p>No verified completed loads recorded in this week.</p>}
          {!!m.officeLoads.length&&<>
            <h4>Office-recorded loads</h4>
            <p className={sheet.caption}>Marked paid by the office. Included in gross for the delivery week. Funding and document verification remain separate.</p>
            {m.officeLoads.map(load=><div className={sheet.row} key={load.id}>
              <div><b>#{load.load_number} · {load.broker_name}</b>
                <small>{load.service_date} · Invoice {load.invoice_number}</small>
                <small>{load.pickup_address} → {load.delivery_address}</small></div>
              <span>{usdCents(Number(load.gross_cents))}</span>
            </div>)}
          </>}
          {!!m.pendingLoads.length&&<div className={sheet.once}>
            <h4>Assigned / In transit / Needs review</h4>
            <p className={sheet.caption}>Visible for tracking only. Excluded from recorded revenue.</p>
            {m.pendingLoads.map(load=><div className={sheet.row} key={load.id}>
              <div><b>#{load.load_number} · {load.stage==='in_transit'?'In transit':
                load.stage==='needs_review'?'Delivery needs review':'Assigned'}</b>
                <small>{load.broker_name} · {load.pickup_address} → {load.delivery_address}</small></div>
              <span>{load.gross_cents==null?'Pending':usdCents(Number(load.gross_cents))+' pending'}</span>
            </div>)}
          </div>}
          <h4>Recorded expenses</h4>
          {m.expenses.length?m.expenses.map(cost=><div className={sheet.row} key={cost.id}>
            <div><b>{cost.kind==='fuel'?'Fuel':cost.kind==='eld'?'ELD':
              cost.kind==='insurance'?'Insurance':cost.kind||'Other expense'}</b>
              <small>{cost.date} · {cost.description}</small></div>
            <span>{usdCents(-cost.amountCents)}</span>
          </div>):<p>No expenses recorded for this week.</p>}
          {!!m.unmatchedReceipts.length&&<div className={sheet.once}>
            <h4>Fuel receipts awaiting expense matching</h4>
            {m.unmatchedReceipts.map(receipt=><div key={receipt.id} className={sheet.row}>
              <div><b>{receipt.title}</b><small>{receipt.issued_on} · Awaiting verification</small></div>
              <WalletProof operatorId={operator.id} documentId={receipt.id}/>
            </div>)}
          </div>}
        </div>
      </details>
      {!compact&&<WeekSummaryPdf title="Weekly truck earnings" heading="Weekly earnings PDF"
        label="View earnings PDF" operatorName={operator.company_name||operator.driver_name}
        week={payWeek(week)} status="Recorded own-truck expenses · Not a pay settlement"
        amountLabel="Recorded truck margin" amount={usdCents(m.netCents)}
        rows={pdfRows} className={detail.primary}/>}
    </section>;
  }}</ReadState>;
}

export default function OwnPay({operator, refresh, viewerId}) {
  const client = usePortalClient();
  const {selectedWeek,seen,openWeek,document,back,showDetails} = usePayInboxNavigation(viewerId,operator.id);
  const weeks = useRead(() => allRows(() => client.rpc('rr_lease_own_pay_weeks', {p_operator_id:operator.id})
    .order('week_start', {ascending:false})), [client, operator.id, refresh]);
  const reports = useRelayPayPeriods(client,operator.id,refresh);
  const rows = ownPayWeeks(weeks.value || [],reports.value?.periods || [],reports.value?.originals || []);
  const active = rows.find(row => row.key === selectedWeek);
  const loading = (!weeks.value && !weeks.error) || (!reports.value && !reports.error);
  const week=selectedWeek||currentWeek();
  const activity=weeks.value?.find(row=>row.week_start===week);
  const detailState=useRead(async()=>{
    const data=await rpc(client,'rr_lease_owner_week_detail',{p_operator_id:operator.id,p_week:week});
    try{
      if(data.week_start!==week)throw Error();
      return ownTruckOverview(data,activity,operator.id);
    }catch{throw Error('The truck revenue and expense records changed. Refresh PAY to check the correct week.');}
  },[client,operator.id,week,activity,refresh],{enabled:!loading&&!week.startsWith('report-')&&
    !(document?.walletId&&active?.openDocument?.walletId===document.walletId)&&Boolean(selectedWeek||!weeks.error)});
  const state=detailState.value&&(detailState.value.week!==week||detailState.value.operatorId!==operator.id)
    ?{value:null,error:''}:detailState;
  const savedPay=React.useMemo(()=>!loading&&!weeks.error&&!reports.error
    ? {kind:'owner',weeks:weeks.value||[],rows,reports:reports.value}:null,
    [loading,weeks.value,weeks.error,reports.value,reports.error]);
  useSaveOfflineSnapshot('pay',savedPay);
  const alerts = <>{weeks.error && <p role="alert">Could not load truck earnings. Tap Refresh to try again.</p>}
    {reports.error && <p role="alert">Could not load Amazon settlements. Tap Refresh to try again.</p>}</>;
  if (document?.walletId && active?.openDocument?.walletId === document.walletId) return <DirectPayPdf
    key={operator.id + '/' + document.walletId} operatorId={operator.id} documentId={document.walletId}
    reader={{back,showDetails,week:active.date}}/>;
  if (selectedWeek) {
    const dated = !selectedWeek.startsWith('report-');
    const workOnly = active?.activity && !active.activity.has_recorded_amounts && !active.periods.length;
    return <div className={css.screen}>
      <button type="button" className={css.payBack} aria-label="Back to Pay" onClick={back}>‹ Pay</button>
      <h2 className={css.weekTitle}>{active?.date || (dated ? payWeek(selectedWeek) : 'Settlement')}</h2>
      {alerts}
      {loading && <p role="status">Loading pay…</p>}
      {dated && !loading && <OwnTruckMargin operator={operator} state={state} week={week}/>}
      <WalletWeekFiles rows={active?.walletStatements} operatorId={operator.id}/>
    {active?.periods.map(period => <RelayWeekDetail key={period.report.id} operatorId={operator.id} period={period}/>)}
      {dated && !loading && !weeks.error && !active?.activity?.has_recorded_amounts && !active?.periods.length && !active?.walletStatements?.length &&
        <p>No recorded truck revenue or expenses for this week.</p>}
      {workOnly && <WeeklyActivity key={selectedWeek} operator={operator} week={selectedWeek} refresh={refresh} activityPdf/>}
      {dated && !workOnly && <details className={css.disclosure}><summary>Work &amp; fuel</summary>
        <WeeklyActivity key={selectedWeek} operator={operator} week={selectedWeek} refresh={refresh}
          ownerDeliveryCount={state.value?.deliveryCount}/>
      </details>}
    </div>;
  }
  return <div className={css.screen}>
    <h2 className={css.inboxTitle}>My truck · Weekly earnings</h2>
    {!loading&&!weeks.error&&<OwnTruckMargin operator={operator} week={week} state={state} compact/>}
    <h3>Earlier weeks</h3>
    <section><PayInboxRows rows={loading ? [] : rows} seen={seen} openWeek={openWeek}>{alerts}
      {loading && <p role="status">Loading pay…</p>}
      {!loading && !rows.length && !weeks.error && !reports.error && <p>No weekly earnings recorded yet.</p>}
      </PayInboxRows>
    </section>
    <details className={css.disclosure}><summary>More pay options</summary>
      <label>Work &amp; fuel by week<input type="date" aria-label="Week starting" onChange={event => {
        if (event.target.value) {
          const key = weekStart(event.target.value);
          openWeek(rows.find(row => row.key === key) || {key});
        }
      }}/></label>
    </details>
  </div>;
}
