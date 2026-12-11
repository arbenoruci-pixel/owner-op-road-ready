'use client';

import React from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {useSaveOfflineSnapshot} from './OperatorOfflineContext.jsx';
import {allRows} from './portalData.js';
import {weekStart} from './financials.js';
import {payWeek} from './payPresentation.js';
import {money, useRead} from './Step3Workspace.jsx';
import {PayInboxRows, usePayInboxNavigation, useRelayPayPeriods} from './PayInboxNavigation.jsx';
import {DirectPayPdf, WalletWeekFiles} from './PayPdfViewer.jsx';
import RelayWeekDetail from './RelayWeekDetail.jsx';
import WeeklyActivity from './WeeklyActivity.jsx';
import WeekSummaryPdf from './WeekSummaryPdf.jsx';
import {ownPayWeeks} from './ownPayWeeks.js';
import css from './payWallet.module.css';
import detail from './relayWeekDetail.module.css';

function OwnTruckMargin({operator, activity}) {
  const amount = money(activity.margin_cents);
  const rows = [
    ['Verified truck revenue',money(activity.gross_cents)],
    ['Carrier ledger expenses',money(activity.expense_cents)],
  ];
  return <section className={detail.detail} aria-label="Weekly truck earnings">
    <p className={detail.source}>Own truck</p>
    <div className={detail.hero}><span>Recorded margin</span><strong>{amount}</strong></div>
    <dl className={detail.breakdown}>{rows.map(([label,value]) =>
      <div key={label}><dt>{label}</dt><dd>{value}</dd></div>
    )}</dl>
    <WeekSummaryPdf title="Weekly truck earnings" heading="Weekly earnings PDF" label="View earnings PDF"
      operatorName={operator.company_name || operator.driver_name} week={payWeek(activity.week_start)} status="Recorded"
      amountLabel="Recorded margin" amount={amount} rows={rows} className={detail.primary}/>
  </section>;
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
      {active?.activity?.has_recorded_amounts && <OwnTruckMargin operator={operator} activity={active.activity}/>}
      <WalletWeekFiles rows={active?.walletStatements} operatorId={operator.id}/>
    {active?.periods.map(period => <RelayWeekDetail key={period.report.id} operatorId={operator.id} period={period}/>)}
      {dated && !loading && !weeks.error && !active?.activity?.has_recorded_amounts && !active?.periods.length && !active?.walletStatements?.length &&
        <p>No verified truck revenue or recorded expenses for this week.</p>}
      {workOnly && <WeeklyActivity key={selectedWeek} operator={operator} week={selectedWeek} refresh={refresh} activityPdf/>}
      {dated && !workOnly && <details className={css.disclosure}><summary>Work &amp; fuel</summary>
        <WeeklyActivity key={selectedWeek} operator={operator} week={selectedWeek} refresh={refresh}/>
      </details>}
    </div>;
  }
  return <div className={css.screen}>
    <h2 className={css.inboxTitle}>Weekly pay</h2>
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
