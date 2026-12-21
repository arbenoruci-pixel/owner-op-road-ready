'use client';
import React from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {useSaveOfflineSnapshot} from './OperatorOfflineContext.jsx';
import {allRows} from './portalData.js';
import {chicagoDay, formatDay, weekStart} from './financials.js';
import {settlementDisplay} from '../../lib/rr-lease/intake-contract.js';
import {payWeek, payoutLabel, loadPayLines, deductionLabel} from './payPresentation.js';
import {money, OriginalLink, ReadState, rpc, useRead} from './Step3Workspace.jsx';
import {DirectPayPdf, WalletWeekFiles} from './PayPdfViewer.jsx';
import WeeklyActivity from './WeeklyActivity.jsx';
import WeekSummaryPdf from './WeekSummaryPdf.jsx';
import PaidFreightStatement from './PaidFreightStatement.jsx';
import {driverSettlementSnapshot} from './driverSettlementSnapshot.js';
import detailCss from './relayWeekDetail.module.css';
import {PayInboxRows, usePayInboxNavigation, useRelayPayPeriods} from './PayInboxNavigation.jsx';
import {settlementInbox} from './payInbox.js';
import RelayImport from './RelayImport.jsx';
import {useRelayReviews} from './RelayReview.jsx';
import RelayWeekDetail from './RelayWeekDetail.jsx';
import {WalletProof} from './OperatorWallet.jsx';
import css from './payWallet.module.css';

function AmountRow({label, value}) {
  return <div className={css.amountRow}><dt>{label}</dt><dd>{value}</dd></div>;
}

function Settlement({operator, statement, refresh, driverPreview, reader}) {
  const operatorId = operator.id;
  const client = usePortalClient();
  const id = statement.settlement_id;
  const deps = [client, operatorId, id, refresh];
  const ledger = useRead(() => allRows(() => client.from('v_driver_ledger_entries').select('*')
    .eq('operator_id', operatorId).eq('settlement_id', id).order('created_at').order('id')), deps);
  const locked=statement.status==='issued'||statement.status==='paid';
  const statementEntries=(ledger.value||[]).filter(row=>row.status==='POSTED'||(!locked&&row.status==='DRAFT'));
  const receiptIds = [...new Set(statementEntries.map(row=>row.source_wallet_document_id).filter(Boolean))].sort();
  const receiptKey = receiptIds.join(',');
  const receipts = useRead(() => receiptIds.length ? allRows(() => client.from('rr_lease_wallet_documents')
    .select('id,title,issued_on').eq('operator_id',operatorId).in('id',receiptIds).order('id')) : Promise.resolve([]),
    [...deps,receiptKey]);
  const routes = useRead(() => allRows(() => {
    const query = client.from('rr_lease_loads')
      .select('id,load_number,broker_name,pickup_address,delivery_address,actual_delivery_date')
      .eq('operator_id', operatorId).eq('settlement_id', id);
    return (driverPreview ? query.neq('status','staging') : query).order('id');
  }), [...deps, driverPreview]);
  const payment = useRead(() => allRows(() => client.from('rr_lease_settlements')
    .select('id,status,paid_at,payment_reference,payment_amount_cents,expected_pay_date')
    .eq('operator_id', operatorId).eq('id', id).order('id')), deps);
  const costReviews = useRead(() => allRows(() => client.from('rr_lease_cost_reviews')
    .select('kind,outcome').eq('settlement_id', id).order('kind')), deps);
  let totals;
  try { totals = settlementDisplay(statement); }
  catch { return <p role="alert">Totals require reconciliation.</p>; }
  const paymentRow = payment.value?.[0];
  const [label, status] = payoutLabel(statement.status, totals, paymentRow);
  let breakdown;
  try { breakdown = loadPayLines(ledger.value || []); }
  catch { breakdown = null; }
  const loads = breakdown?.loads || [];
  function charge(cents) {
    const value = money(cents);
    return value.startsWith('$') && value !== '$0.00' ? '−' + value : value;
  }
  function costLabel(kind) {
    const review = costReviews.value?.find(row => row.kind === kind)?.outcome;
    return deductionLabel(ledger.value && breakdown, kind, review, money);
  }
  const amount = money(statement.status === 'draft' && !totals.isConfirmed ? totals.estimatedNetCents : totals.netCents);
  const paidDate = status === 'Paid' && formatDay(chicagoDay(new Date(paymentRow.paid_at)));
  const expectedDate = statement.status !== 'paid' && paymentRow?.expected_pay_date && formatDay(paymentRow.expected_pay_date);
  const rows = [
    ['Gross load revenue', money(totals.feeEligibleGrossCents)],
    ['Carrier fee', charge(statement.carrier_share_cents)],
    ['Fuel deducted from pay', costLabel('fuel')],
    ['Weekly insurance deduction', costLabel('insurance')],
    ['ELD deduction', costLabel('eld')],
  ];
  if (breakdown && (breakdown.posted.other > 0n || breakdown.draft.other > 0n)) rows.push(['Other deductions',costLabel('other')]);
  const hasDraftCosts = breakdown && Object.values(breakdown.draft).some(value => value > 0n);
  const totalDeductions = [hasDraftCosts ? 'Total deductions including drafts' : 'Total deductions',charge(statement.carrier_deduction_cents)];
  if (totals.lumperCents) rows.push(['Lumper reimbursement · 0% fee',money(totals.lumperCents)]);
  if (totals.otherCreditsCents) rows.push(['Other credits',money(totals.otherCreditsCents)]);
  if (totals.negativeBalanceCents) rows.push(['Negative balance',money(totals.negativeBalanceCents)]);
  const pdfLoads = loads.map(line => {
    const load = routes.value?.find(row => row.id === line.id);
    return [load?.load_number ? 'Load #' + load.load_number : line.description || 'Load revenue', money(String(line.gross))];
  });
  const pdfRows = [...pdfLoads, ...rows,totalDeductions];
  let statementSnapshot=null, snapshotError=null;
  const snapshotInputsReady=Boolean(ledger.value && costReviews.value && payment.value && routes.value && breakdown && receipts.value &&
    receiptIds.every(id=>receipts.value.some(row=>row.id===id)));
  if(snapshotInputsReady){
    try{statementSnapshot=driverSettlementSnapshot({operator,statement,totals,status,entries:statementEntries,routes:routes.value,
      receipts:receipts.value,paidDate,expectedDate,costReviews:costReviews.value});}
    catch(error){snapshotError=error;}
  }
  const pdfReady = Boolean(snapshotInputsReady && statementSnapshot);
  const pdfError = ledger.error || costReviews.error || payment.error || routes.error || receipts.error || snapshotError ||
    (ledger.value && !breakdown);
  const markedPaid=paymentRow?.payment_reference?.startsWith('Owner confirmed in MyLoad · ');
  if (paidDate) pdfRows.push([markedPaid?'Marked paid':'Paid on',paidDate]);
  if (expectedDate) pdfRows.push(['Expected payment',expectedDate]);
  return <>
    <section className={detailCss.detail} aria-label="RoadReady settlement">
      <p className={detailCss.source}>RoadReady</p>
      <div className={detailCss.hero}>
        <span>{label}</span><strong>{amount}</strong><small>{status}</small>
      </div>
      {paidDate && <p>{markedPaid?'Marked paid':'Paid'} {paidDate}</p>}
      {expectedDate && <p>Expected payment {expectedDate}</p>}
      <h3>Weekly breakdown</h3>
      <dl className={detailCss.breakdown}>{rows.map(([label,value]) => <AmountRow key={label} label={label} value={value}/>)}</dl>
      {!pdfReady && <p role={pdfError ? 'alert' : 'status'}>{pdfError
        ? 'The complete statement could not be loaded. Refresh Pay to try again.'
        : 'Preparing the statement from saved RoadReady records…'}</p>}
      <WeekSummaryPdf reader={reader} ready={pdfReady} statementSnapshot={statementSnapshot} requireStatement
        title="Driver settlement" operatorName={[operator.driver_name,operator.company_name].filter(Boolean).join(' / ')}
        week={payWeek(statement.week_start)} status={status + ' · Generated from RoadReady records'} amountLabel={label} amount={amount} rows={pdfRows} className={detailCss.primary}/>
    </section>
    <details open={statement.week_start===weekStart(chicagoDay())} className={css.disclosure}><summary>Work &amp; fuel · current week details</summary>
      <WeeklyActivity operator={operator} week={statement.week_start} settlementId={id} refresh={refresh}/>
    </details>
    <details className={css.disclosure}><summary>Pay by load · {statement.load_count ?? '—'}</summary>
      <ReadState state={ledger}>{() => loads.length ? <div className={css.cards}>{loads.map(line => {
        const load = routes.value?.find(row => row.id === line.id);
        const place = address => address?.match(/,\s*([^,]+),\s*([A-Z]{2})\s+\d{5}(?:-\d{4})?\s*$/)?.slice(1).join(', ') || address;
        const route = [place(load?.pickup_address), place(load?.delivery_address)].filter(Boolean).join(' → ');
        return <article className={css.trip} key={line.id}>
          <small>{[load?.actual_delivery_date && formatDay(load.actual_delivery_date), load?.load_number && '#' + load.load_number].filter(Boolean).join(' · ')}</small>
          <div className={css.sectionHead}><strong>{route || load?.broker_name || line.description || 'Load revenue'}</strong><b>{money(String(line.net))}</b></div>
          <small>{money(String(line.gross))} gross · {money(String(line.gross - line.net))} carrier fee</small>
        </article>;
      })}</div> : breakdown ? <p>No load revenue entries for this week.</p> : <p role="alert">Load amounts require reconciliation.</p>}</ReadState>
    </details>
    <details className={css.disclosure}><summary>Calculation details</summary>
      <dl className={css.card}>
        <AmountRow label={totalDeductions[0]} value={totalDeductions[1]}/>
        <AmountRow label="Verified so far" value={money(totals.verifiedNetCents)}/>
        <AmountRow label="Invoice gross" value={money(totals.invoiceGrossCents)}/>
        <AmountRow label="Fee-eligible gross" value={money(totals.feeEligibleGrossCents)}/>
        <AmountRow label="Driver-paid costs · tax records" value={money(statement.operator_paid_cents)}/>
      </dl>
      {payment.error && <p role="alert">Payment details could not be loaded.</p>}
      <h3>Ledger entries</h3>
      <ReadState state={ledger}>{entries => entries.length ? entries.map(row => <article className={css.trip} key={row.id}>
        <strong>{row.entry_type.replaceAll('_', ' ')} · {money(row.amount_cents)}</strong><p>{row.description}</p>
        <small>{row.status} · Driver effect {money(row.driver_effect_cents)}</small>
        {row.source_document_id ? <OriginalLink id={row.source_document_id} driverPreview={driverPreview}/> : row.source_wallet_document_id
          ? <OriginalLink id={row.source_wallet_document_id} operatorId={operatorId} wallet/> : <small>Carrier report or schedule</small>}
      </article>) : <p>No ledger entries.</p>}</ReadState>
    </details>
  </>;
}

export {default as RelaySettlement} from './RelayWeekDetail.jsx';

export default function DriverPay({operator, refresh, driverPreview=false, viewerId, company=false}) {
  const client = usePortalClient();
  const {selectedWeek,seen,openWeek,document,back,showDetails} = usePayInboxNavigation(viewerId,operator.id);
  const weeks = useRead(() => allRows(() => client.from('rr_lease_settlement_totals').select('*')
    .eq('operator_id', operator.id).order('week_start', {ascending:false}).order('settlement_id')), [client, operator.id, refresh]);
  const payments = useRead(() => allRows(() => client.from('rr_lease_settlements')
    .select('id,status,paid_at,payment_reference,payment_amount_cents').eq('operator_id', operator.id)
    .eq('status','paid').order('id')), [client, operator.id, refresh]);
  const receipts = useRead(() => operator.workspace_kind!=='leased' ? Promise.resolve([]) :
    allRows(() => client.from('rr_lease_freight_payments').select('operator_id,week_start,paid_at,payment_amount_cents')
      .eq('operator_id',operator.id).order('week_start',{ascending:false})), [client,operator.id,operator.workspace_kind,refresh]);
  const [importRevision,bumpImport] = React.useReducer(n=>n+1,0);
  const [editReport,setEditReport] = React.useState(null);
  const [costReceipt,setCostReceipt] = React.useState(null);
  const relayReports = useRelayPayPeriods(client,operator.id,refresh+'-'+importRevision);
  const transfers = useRead(() => allRows(() => client.from('rr_lease_wallet_documents')
    .select('id,title,issued_on').eq('operator_id', operator.id).eq('category', 'expense_receipt')
    .like('slot_key', 'payment.%').eq('is_current', true).eq('is_ready', true)
    .order('issued_on', {ascending:false}).order('id')), [client, operator.id, refresh]);
  const taxes = useRead(() => allRows(() => client.from('rr_lease_adjustments')
    .select('id,description,amount_cents,intake_status,wallet_document_id').eq('operator_id', operator.id)
    .eq('paid_by','operator').order('id')), [client, operator.id, refresh]);
  const work = useRead(async () => {
    // Pending/in-transit loads belong in the driver's visible work week as
    // soon as assigned; settlement revenue is still confirmed separately.
    if (operator.workspace_kind === 'leased') {
      // Also index the carrier's Company Control view before the first
      // settlement exists. New operators use the same own week automatically.
      return rpc(client,'rr_lease_week_work_index',{p_operator_id:operator.id});
    }
    const [loads,receipts] = await Promise.all([
      allRows(() => client.from('rr_lease_loads').select('id,actual_delivery_date').eq('operator_id',operator.id)
        .eq('load_type','FREIGHT').in('status',['delivered','closed']).not('actual_delivery_date','is',null).order('id')),
      allRows(() => client.from('rr_lease_wallet_documents').select('id,issued_on').eq('operator_id',operator.id)
        .eq('category','fuel_receipt').eq('is_current',true).eq('is_ready',true).not('issued_on','is',null).order('id')),
    ]);
    return [...loads.map(row => ({id:row.id,date:row.actual_delivery_date})),
      ...receipts.map(row => ({id:row.id,date:row.issued_on}))];
  }, [client, operator.id, refresh, company]);
  const rows = settlementInbox(relayReports.value?.periods || [],weeks.value || [],work.value || [],payments.value || [],
    relayReports.value?.originals || [],(receipts.value||[]).filter(r=>r.operator_id===operator.id));
  const reviews=useRelayReviews(client,operator.id,
    !!relayReports.value?.periods.some(p=>p.draft && p.periodStart>='2026-12-06' && p.netCents!=null),
    refresh+'-'+importRevision);
  const active = rows.find(row => row.key === selectedWeek);
  const loading = (!work.value && !work.error) || (!weeks.value && !weeks.error) || (!relayReports.value && !relayReports.error) ||
    (!receipts.value && !receipts.error) || (!payments.value && !payments.error);
  const savedPay=React.useMemo(()=>!company&&!loading&&!weeks.error&&!relayReports.error&&!work.error&&!receipts.error&&payments.value&&!payments.error
    ? {kind:'driver',weeks:weeks.value||[],payments:payments.value||[],rows,relayReports:relayReports.value}:null,
    [company,loading,weeks.value,weeks.error,payments.value,payments.error,receipts.value,receipts.error,relayReports.value,relayReports.error,work.value,work.error]);
  useSaveOfflineSnapshot('pay',savedPay);
  const errors = <>{work.error && <p role="alert">Could not load all activity weeks. Tap Refresh to try again.</p>}
    {(receipts.error||payments.error) && <p role="alert">Payment status may be out of date. Refresh before recording a payment.</p>}
    {weeks.error && <p role="alert">Could not load RoadReady settlements. Tap Refresh to try again.</p>}
    {relayReports.error && <p role="alert">Could not load Amazon settlements. Tap Refresh to try again.</p>}</>;
  const companyCosts=company && !!viewerId && operator.workspace_kind==='leased';
  function editCosts(period){setEditReport(period.report.id);showDetails();}
  function costsSaved(result){
    setCostReceipt({reportId:result.reportId,netCents:result.netCents});setEditReport(null);bumpImport();
  }
  const editablePeriod=companyCosts && active?.periods.length===1 && active.periods[0].draft ? active.periods[0] : null;
  const reader = document && {back,showDetails,week:active?.date || selectedWeek,officeDraft:active?.officeDraft,
    ...(editablePeriod?{editDraftCosts:()=>editCosts(editablePeriod)}:{})};
  if (document?.walletId && active?.openDocument?.walletId === document.walletId) return <DirectPayPdf
    key={operator.id + '/' + document.walletId} operatorId={operator.id} documentId={document.walletId} reader={reader}/>;
  if (selectedWeek) return <div className={css.screen}>
    <button type="button" className={css.payBack} aria-label="Back to Pay" onClick={back}>‹ Pay</button>
    {errors}
    <h2 className={css.weekTitle}>{active?.date || (selectedWeek.startsWith('report-') ? 'Settlement' : payWeek(selectedWeek))}</h2>
    {costReceipt && active?.periods.some(period=>period.report.id===costReceipt.reportId) &&
      <p role="status">✓ Draft costs saved · Driver pay {money(costReceipt.netCents)} · Settlement PDF updated.</p>}
    {loading && <p role="status">Loading pay…</p>}
    {active?.officePayment ? <>
      <div className={css.card} role="status">
        <strong>✓ Marked paid {active.paidDate} · {money(active.amount)}</strong>
      </div>
      <PaidFreightStatement key={[operator.id,active.key,active.officePayment.paid_at,active.amount].join('/')}
        operatorId={operator.id} receipt={active.officePayment} refresh={refresh}
        reader={document?.paidWeek===active.key ? reader : null}/>
      {!!active.walletStatements?.length && <details className={css.disclosure}>
        <summary>Original statement before payment</summary>
        <WalletWeekFiles rows={active.walletStatements} operatorId={operator.id}/>
      </details>}
    </> : <WalletWeekFiles rows={active?.walletStatements} operatorId={operator.id}/>}
    {active?.periods.map(period => <RelayWeekDetail key={period.report.id} period={period} operatorId={operator.id}
      review={reviews.find(period)} companyCosts={companyCosts} driverName={operator.driver_name} editCosts={editReport===period.report.id} onCostsSaved={costsSaved}/>)}
    {active?.statements.map(statement => <Settlement key={statement.settlement_id} operator={operator} statement={statement}
      refresh={refresh} driverPreview={driverPreview} reader={document?.statementId === statement.settlement_id ? reader : null}/>)}
    {!loading && !active?.officePayment && active?.activity && !active.periods.length && !active.statements.length && !active.walletStatements?.length &&
      <><p>Awaiting settlement</p><WeeklyActivity operator={operator} week={selectedWeek} refresh={refresh} activityPdf/></>}
    {!loading && (active?.officePayment || !active?.activity || active?.periods.length > 0) && !active?.statements.length && !selectedWeek.startsWith('report-') && <details open={selectedWeek===weekStart(chicagoDay())} className={css.disclosure}>
      <summary>Work &amp; fuel</summary><WeeklyActivity operator={operator} week={selectedWeek} refresh={refresh}/>
    </details>}
  </div>;
  return <div className={css.screen}>{!company && <h2 className={css.inboxTitle}>Weekly pay</h2>}
    {company && viewerId && viewerId===operator.carrier_user_id && operator.workspace_kind==='leased' &&
      (relayReports.value?.periods.length>0 || importRevision>0) &&
      <RelayImport key={operator.id} operator={operator} onSaved={bumpImport} rows={rows} openWeek={openWeek}/>}
    <section><PayInboxRows quickPaid={!company && operator.workspace_kind==='leased'}
      showCount={company && !loading && !weeks.error && !relayReports.error} rows={loading ? [] : rows.map(reviews.inbox)} seen={seen} openWeek={openWeek}>{errors}
      {loading && <p role="status">Loading pay…</p>}
      {!loading && !rows.length && !work.error && !weeks.error && !relayReports.error && <p>No settlements yet.</p>}
      </PayInboxRows>
    </section>
    <details className={css.disclosure}><summary>More pay options</summary>
      <label>Work &amp; fuel by week<input type="date" aria-label="Week starting" onChange={event => {
        if (event.target.value) {
          const key = weekStart(event.target.value);
          openWeek(rows.find(row => row.key === key) || {key});
        }
      }}/></label>
    {transfers.error && <p role="alert">Could not load payment history. Tap Refresh to try again.</p>}
    {transfers.value?.length > 0 && <details className={css.disclosure}><summary>Payment history · all weeks</summary>
      <div className={css.cards}>{transfers.value.map(transfer => <article key={transfer.id} className={css.trip}>
        <div className={css.sectionHead}><strong>{transfer.title}</strong><time dateTime={transfer.issued_on}>{formatDay(transfer.issued_on)}</time></div>
        <WalletProof documentId={transfer.id} operatorId={operator.id}/>
      </article>)}</div>
    </details>}
    {(taxes.error || taxes.value?.length > 0) && <details className={css.disclosure}><summary>Driver-paid adjustments · all weeks</summary>
      <ReadState state={taxes}>{entries => entries.length ? entries.map(row => <article className={css.trip} key={row.id}>
        <strong>{row.description} · {money(row.amount_cents)}</strong><small>{row.intake_status} · No settlement deduction</small>
        {row.wallet_document_id && <WalletProof documentId={row.wallet_document_id} operatorId={operator.id}/>}
      </article>) : <p>No driver-paid adjustments recorded.</p>}</ReadState>
    </details>}
    </details>
  </div>;
}

export {default as OwnPay} from './OwnPay.jsx';
