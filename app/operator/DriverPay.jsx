'use client';
import React, {useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {allRows} from './portalData.js';
import {chicagoDay, currentWeek, formatDay, weekStart} from './financials.js';
import {settlementDisplay} from '../../lib/rr-lease/intake-contract.js';
import {payWeek, payoutLabel, loadPayLines, deductionLabel} from './payPresentation.js';
import {money, OriginalLink, ReadState, rpc, useRead} from './Step3Workspace.jsx';
import WeeklyActivity from './WeeklyActivity.jsx';
import {relayPayPeriods} from './relayPayPeriod.js';
import {settlementInbox} from './payInbox.js';
import RelayWeekDetail from './RelayWeekDetail.jsx';
import {WalletProof} from './OperatorWallet.jsx';
import css from './payWallet.module.css';

function AmountRow({label, value}) {
  return <div className={css.amountRow}><dt>{label}</dt><dd>{value}</dd></div>;
}

function PayHero({label, amount, status, week, count}) {
  const [dollars, cents] = money(amount).split('.');
  return <div className={css.payHero}>
    <div className={css.heroTop}><span>{label}</span><strong>{status}</strong></div>
    <div className={css.sum}>{dollars}{cents && <span>.{cents}</span>}</div>
    <div className={css.heroBottom}><span>{payWeek(week)}</span>{count != null && <b>{count} {Number(count) === 1 ? 'load on statement' : 'loads on statement'}</b>}</div>
  </div>;
}

function Settlement({operator, statement, refresh, driverPreview}) {
  const operatorId = operator.id;
  const client = usePortalClient();
  const id = statement.settlement_id;
  const deps = [client, operatorId, id, refresh];
  const ledger = useRead(() => allRows(() => client.from('v_driver_ledger_entries').select('*')
    .eq('operator_id', operatorId).eq('settlement_id', id).order('created_at').order('id')), deps);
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
  return <>
    <PayHero label={label} status={status} amount={statement.status === 'draft' && !totals.isConfirmed ? totals.estimatedNetCents : totals.netCents} week={statement.week_start} count={statement.load_count}/>
    {totals.negativeBalanceCents > 0 && <p>Negative balance <strong>{money(totals.negativeBalanceCents)}</strong></p>}
    {status === 'Paid' && <p>Paid {formatDay(chicagoDay(new Date(paymentRow.paid_at)))}</p>}
    {paymentRow?.expected_pay_date && statement.status !== 'paid' && <p>Expected payment {formatDay(paymentRow.expected_pay_date)}</p>}
    <WeeklyActivity operator={operator} week={statement.week_start} settlementId={id} refresh={refresh}/>
    <section><h3>Weekly breakdown</h3><dl className={css.card}>
      <AmountRow label="Gross load revenue" value={money(totals.feeEligibleGrossCents)}/>
      <AmountRow label="Carrier fee" value={charge(statement.carrier_share_cents)}/>
      <AmountRow label="Fuel deducted from pay" value={costLabel('fuel')}/>
      <AmountRow label="Weekly insurance deduction" value={costLabel('insurance')}/>
      <AmountRow label="ELD deduction" value={costLabel('eld')}/>
      {breakdown && (breakdown.posted.other > 0n || breakdown.draft.other > 0n) && <AmountRow label="Other deductions" value={costLabel('other')}/>}
      <AmountRow label={breakdown && Object.values(breakdown.draft).some(value => value > 0n) ? 'Total deductions including drafts' : 'Total deductions'} value={charge(statement.carrier_deduction_cents)}/>
      {totals.lumperCents !== 0 && <AmountRow label="Lumper reimbursement · 0% fee" value={money(totals.lumperCents)}/>}
      {totals.otherCreditsCents !== 0 && <AmountRow label="Other credits" value={money(totals.otherCreditsCents)}/>}
    </dl></section>
    <section><div className={css.sectionHead}><h3>Pay by load</h3><small>After carrier fee</small></div>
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
    </section>
    <details className={css.disclosure}><summary>Calculation details</summary>
      <dl className={css.card}>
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

function readMarkers(storageKey) {
  try { return JSON.parse(localStorage.getItem(storageKey)) || {}; }
  catch { return {}; }
}

export default function DriverPay({operator, refresh, driverPreview=false, viewerId}) {
  const client = usePortalClient();
  const [selectedWeek, setWeek] = useState(null);
  const storageKey = 'roadready.pay.read.' + viewerId + '.' + operator.id;
  const [seen, setSeen] = useState(() => readMarkers(storageKey));
  function openWeek(row) {
    if (row.version) {
      const next = {...readMarkers(storageKey), ...seen, [row.key]:row.version};
      setSeen(next);
      try { localStorage.setItem(storageKey,JSON.stringify(next)); } catch { /* Keep session read marks. */ }
    }
    setWeek(row.key);
    window.scrollTo(0,0);
  }
  const weeks = useRead(() => allRows(() => client.from('rr_lease_settlement_totals').select('*')
    .eq('operator_id', operator.id).order('week_start', {ascending:false}).order('settlement_id')), [client, operator.id, refresh]);
  const relayReports = useRead(async () => {
    const docs = await allRows(() => client.from('rr_lease_wallet_documents')
      .select('id,title,slot_key,revision').eq('operator_id', operator.id).eq('category', 'other')
      .or('slot_key.like.relay.statement.%,slot_key.like.settlement.%')
      .eq('is_current', true).eq('is_ready', true).order('issued_on', {ascending:false}).order('id'));
    return relayPayPeriods(docs);
  }, [client, operator.id, refresh]);
  const transfers = useRead(() => allRows(() => client.from('rr_lease_wallet_documents')
    .select('id,title,issued_on').eq('operator_id', operator.id).eq('category', 'expense_receipt')
    .like('slot_key', 'payment.%').eq('is_current', true).eq('is_ready', true)
    .order('issued_on', {ascending:false}).order('id')), [client, operator.id, refresh]);
  const taxes = useRead(() => allRows(() => client.from('rr_lease_adjustments')
    .select('id,description,amount_cents,intake_status,wallet_document_id').eq('operator_id', operator.id)
    .eq('paid_by','operator').order('id')), [client, operator.id, refresh]);
  const rows = settlementInbox(relayReports.value || [],weeks.value || []);
  const active = rows.find(row => row.key === selectedWeek);
  const loading = (!weeks.value && !weeks.error) || (!relayReports.value && !relayReports.error);
  const errors = <>{weeks.error && <p role="alert">Could not load RoadReady settlements. Tap Refresh to try again.</p>}
    {relayReports.error && <p role="alert">Could not load Amazon settlements. Tap Refresh to try again.</p>}</>;
  if (selectedWeek) return <div className={css.screen}>
    <button type="button" className={css.payBack} aria-label="Back to Pay" onClick={() => setWeek(null)}>‹ Pay</button>
    {errors}
    <h2 className={css.weekTitle}>{active?.date || (selectedWeek.startsWith('report-') ? 'Settlement' : payWeek(selectedWeek))}</h2>
    {loading && <p role="status">Loading pay…</p>}
    {active?.periods.map(period => <RelayWeekDetail key={period.report.id} period={period} operatorId={operator.id}/>)}
    {active?.statements.map(statement => <Settlement key={statement.settlement_id} operator={operator} statement={statement}
      refresh={refresh} driverPreview={driverPreview}/>)}
    {!loading && !active?.statements.length && !selectedWeek.startsWith('report-') && <details className={css.disclosure}>
      <summary>Work &amp; fuel</summary><WeeklyActivity operator={operator} week={selectedWeek} refresh={refresh}/>
    </details>}
  </div>;
  return <div className={css.screen}><h2 className={css.inboxTitle}>Pay</h2>
    <section><h3>Settlements</h3>{errors}
      {loading && <p role="status">Loading pay…</p>}
      {!loading && !rows.length && !weeks.error && !relayReports.error && <p>No settlements yet.</p>}
      <div className={css.inbox}>{rows.map(row => {
        const unread = seen[row.key] !== row.version;
        return <button type="button" className={css.inboxRow} key={row.key} data-unread={unread}
          aria-label={[unread && 'Unread',row.date,row.source,row.status,row.amount != null && money(row.amount)].filter(Boolean).join(', ')}
          onClick={() => openWeek(row)}>
          <span className={css.dot} aria-hidden="true">{unread ? '●' : ''}</span>
          <span className={css.rowText}><strong>{row.date}</strong><small>{[row.source,row.status].filter(Boolean).join(' · ')}</small></span>
          {row.amount != null && <b>{money(row.amount)}</b>}<span aria-hidden="true" className={css.chevron}>›</span>
        </button>;
      })}</div>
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

export function OwnPay({operator, refresh}) {
  const client = usePortalClient();
  const [week, setWeek] = useState(() => currentWeek());
  const amounts = useRead(() => rpc(client, 'rr_lease_step3_company_summary', {p_week:week}), [client, week, refresh]);
  return <div className={css.screen}><h2>Weekly truck earnings</h2>
    <label>Week starting<input type="date" value={week} onChange={event => {
      if (event.target.value) setWeek(weekStart(event.target.value));
    }}/></label>
    <ReadState state={amounts}>{summary => <>
      <PayHero label="Recorded margin" status="Own truck" amount={summary.ownRecordedMarginCents} week={week}/>
      {operator && <WeeklyActivity key={week} operator={operator} week={week} refresh={refresh}/>}
      <section><h3>Weekly breakdown</h3><dl className={css.card}>
        <AmountRow label="Verified truck revenue" value={money(summary.ownGrossCents)}/>
        <AmountRow label="Carrier ledger expenses" value={money(summary.recordedOwnExpensesCents)}/>
      </dl></section>
    </>}</ReadState>
  </div>;
}
