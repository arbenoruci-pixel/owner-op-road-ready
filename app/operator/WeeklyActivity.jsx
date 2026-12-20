'use client';
import React from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {allRows} from './portalData.js';
import {moveDay} from './financials.js';
import {databaseCents} from '../../lib/rr-lease/intake-contract.js';
import {fuelSummary} from './weeklyFuel.js';
import {payWeek} from './payPresentation.js';
import WeekSummaryPdf from './WeekSummaryPdf.jsx';
import detail from './relayWeekDetail.module.css';
import {money, ReadState, rpc, useRead} from './Step3Workspace.jsx';
import {WalletProof} from './OperatorWallet.jsx';
import css from './payWallet.module.css';

const gallons = thousandths => (thousandths / 1000).toLocaleString('en-US', {maximumFractionDigits:3}) + ' gal';

async function readPurchases(client, operator, week, end, settlementId) {
  if (operator.workspace_kind === 'carrier') {
    return allRows(() => client.from('rr_lease_owner_expenses')
      .select('id,kind,description,amount_cents,wallet_document_id,reverses_id')
      .eq('operator_id', operator.id).in('kind', ['fuel','insurance','eld'])
      .gte('purchased_on', week).lt('purchased_on', end).order('id'));
  }
  const fields = 'id,settlement_id,kind,description,amount_cents,paid_by,evidence_reference,intake_status,wallet_document_id';
  const dated = allRows(() => client.from('rr_lease_adjustments')
    .select(fields + ',rr_lease_wallet_documents!inner(category,issued_on)')
    .eq('operator_id', operator.id).eq('kind', 'fuel')
    .gte('rr_lease_wallet_documents.issued_on', week).lt('rr_lease_wallet_documents.issued_on', end).order('id'));
  // Dated fuel normally stays in its purchase week. A receipt explicitly
  // booked to a different draft settlement (e.g. Dec 6 carried to Dec 7)
  // remains in that settlement only; never count it twice.
  const statement = settlementId ? allRows(() => client.from('rr_lease_adjustments')
    .select(fields + ',rr_lease_wallet_documents(category,issued_on)')
    .eq('operator_id', operator.id).eq('settlement_id', settlementId)
    .in('kind', ['fuel','credit']).order('id')) : Promise.resolve([]);
  const [purchases, entries] = await Promise.all([dated, statement]);
  // A booked Monday morning purchase appears via the prior statement.
  // Keep it out of the following week's provisional totals.
  const inPeriod=purchases.filter(row=>!(week>='2026-12-21'&&row.rr_lease_wallet_documents?.issued_on===week&&
    row.settlement_id&&row.settlement_id!==settlementId));
  return [...inPeriod, ...entries.filter(row => {
    const purchased=row.rr_lease_wallet_documents?.issued_on;
    return row.kind==='credit'||!purchased||purchased<week||purchased>=end;
  })];
}

export default function WeeklyActivity({operator, week, settlementId, refresh, activityPdf = false, ownerDeliveryCount}) {
  const client = usePortalClient();
  const state = useRead(async () => {
    const end = moveDay(week, 7);
    const [loadRows, calendarDocs, expenses, workIndex] = await Promise.all([
      operator.workspace_kind==='leased'
        ? rpc(client,'rr_lease_week_load_preview',{p_operator_id:operator.id,p_week:week})
        : allRows(() => client.from('rr_lease_loads').select('id').eq('operator_id', operator.id)
            .in('status',['delivered','closed']).eq('load_type','FREIGHT')
            .gte('actual_delivery_date',week).lt('actual_delivery_date',end).order('id'))
          .then(rows=>rows.map(row=>({...row,week_stage:'delivered'}))),
      allRows(() => client.from('rr_lease_wallet_documents').select('id,title,issued_on')
        .eq('operator_id', operator.id).eq('category','fuel_receipt').eq('is_ready',true).eq('is_current',true)
        .gte('issued_on',week).lt('issued_on',end).order('issued_on').order('id')),
      readPurchases(client,operator,week,end,settlementId),
      operator.workspace_kind==='leased'&&week>='2026-12-21'
        ? rpc(client,'rr_lease_week_work_index',{p_operator_id:operator.id}) : Promise.resolve([]),
    ]);
    const dates=new Map((workIndex||[]).map(r=>[r.id,r.date]));
    const datedDocs=calendarDocs.filter(d=>!dates.has(d.id)||dates.get(d.id)>=week&&dates.get(d.id)<end);
    // Include prior-Sunday fuel only when the expense was explicitly attached
    // to this settlement. Its original purchase date remains unchanged.
    const existingIds=new Set(datedDocs.map(doc=>doc.id));
    const carriedIds=[...new Set(expenses.filter(e=>e.kind==='fuel'&&e.wallet_document_id&&!existingIds.has(e.wallet_document_id))
      .map(e=>e.wallet_document_id))];
    const carriedDocs=carriedIds.length?await allRows(()=>client.from('rr_lease_wallet_documents')
      .select('id,title,issued_on').eq('operator_id',operator.id).eq('category','fuel_receipt')
      .eq('is_current',true).eq('is_ready',true).in('id',carriedIds).order('issued_on').order('id')):[];
    const docs=[...datedDocs,...carriedDocs];
    // Pending verified-source fuel entries are visible as provisional
    // deductions even before the office posts/approves the settlement.
    const seenFuel=new Set();
    let provisionalFuelCents=0n;
    for(const e of expenses){
      if(e.kind!=='fuel'||e.intake_status!=='DRAFT'||e.paid_by!=='carrier'||
          (e.id&&seenFuel.has(e.id)))continue;
      if(e.id)seenFuel.add(e.id);
      const cents=BigInt(databaseCents(e.amount_cents,'provisional fuel charge'));
      provisionalFuelCents+=cents<0n?-cents:cents;
    }
    const ownerCosts = {};
    if (operator.workspace_kind === 'carrier') {
      for (const row of expenses.filter(row => row.kind === 'insurance' || row.kind === 'eld')) {
        ownerCosts[row.kind] = (ownerCosts[row.kind] || 0n) + BigInt(databaseCents(row.amount_cents, row.kind));
      }
    }
    const work=Array.isArray(loadRows)?loadRows:[];
    return {week,loads:work.filter(l=>l.week_stage==='delivered').length,
      pendingLoads:work.filter(l=>l.week_stage!=='delivered'),docs,
      fuel:fuelSummary(expenses,docs),ownerCosts,provisionalFuelCents:String(provisionalFuelCents)};
  }, [client, operator.id, operator.workspace_kind, week, settlementId, refresh]);
  const rates = useRead(() => operator.workspace_kind === 'leased'
    ? rpc(client, 'rr_lease_driver_weekly_cost_rates', {p_operator_id:operator.id, p_week:week})
    : Promise.resolve([]), [client, operator.id, operator.workspace_kind, week, refresh]);
  return <section><h3>Work &amp; fuel</h3><ReadState state={state}>{summary =>
    <WeeklyWorkSummary summary={operator.workspace_kind==='carrier'&&ownerDeliveryCount!=null
      ? {...summary,loads:ownerDeliveryCount} : summary} rates={rates} operatorId={operator.id}
      report={activityPdf ? {name:[operator.driver_name,operator.company_name].filter(Boolean).join(' / '),week} : null}/>}</ReadState></section>;
}

export function WeeklyWorkSummary({summary, rates, operatorId, report}) {
  const {loads,docs,fuel,ownerCosts,pendingLoads=[],week,provisionalFuelCents='0'} = summary;
  const pending = fuel.unmatched + fuel.missingAmounts;
  const fuelRows = [
    [fuel.refunds ? 'Fuel & DEF after refunds' : 'Fuel & DEF purchases',
      fuel.priced ? money(String(fuel.purchaseCents)) + (pending ? ' verified' : '') : pending ? 'Pending review' : 'None recorded'],
  ];
  if(BigInt(provisionalFuelCents)>0n)fuelRows.push([
    'Fuel deductions recorded in this settlement',
    money(provisionalFuelCents)+' · Draft / awaiting approval',
  ]);
  if (fuel.fuel !== 0 || fuel.incompleteVolumes > 0) {
    fuelRows.push(['Documented fuel volume',fuel.fuel !== 0 ? gallons(fuel.fuel) : 'Quantity pending']);
  }
  if (fuel.def !== 0) fuelRows.push(['Documented DEF',gallons(fuel.def)]);
  for (const [kind,cents] of Object.entries(ownerCosts)) {
    fuelRows.push([kind === 'eld' ? 'ELD expense' : 'Insurance expense',money(String(cents))]);
  }
  return <>
    <dl className={css.card}>
      <div className={css.amountRow}><dt>Deliveries recorded in RoadReady</dt><dd>{loads}</dd></div>
      {fuelRows.map(([label,value]) => <div key={label} className={css.amountRow}><dt>{label}</dt><dd>{value}</dd></div>)}
      {rates.value?.map(rate => <div key={rate.kind} className={css.amountRow}>
        <dt>Scheduled {rate.kind === 'eld' ? 'ELD' : 'insurance'} rate</dt><dd>{money(rate.weekly_cents)} / week{rate.paid_by === 'operator' && ' · driver-paid'}</dd></div>)}
    </dl>
    {!!pendingLoads.length&&<section className={css.card} aria-label="Assigned and in-transit loads">
      <h4>Assigned &amp; in transit · {pendingLoads.length}</h4>
      <small>These loads belong to your weekly work history. Their gross amounts are pending until verified delivery; they are not included in payable net.</small>
      {pendingLoads.map(load=><article className={css.pendingLoad} key={load.id}>
        <div className={css.pendingLoadHead}><div><strong>#{load.load_number}</strong><small>{load.week_stage==='in_transit'?'In transit':
          load.week_stage==='needs_review'?'Delivery needs review':'Assigned'}</small></div>
          <div className={css.pendingLoadAmount}><strong>{money(String(load.gross_cents))}</strong><small>Pending</small></div></div>
        <small className={css.pendingLoadRoute}>{load.broker_name} · {load.pickup_address} → {load.delivery_address}</small>
      </article>)}
    </section>}
    {rates.error && <small role="status">Scheduled rates unavailable.</small>}
    {pending > 0 && <p>{pending} fuel {pending === 1 ? 'record awaits' : 'records await'} amount verification.</p>}
    {fuel.incompleteVolumes > 0 && <small>Gallons are incomplete on {fuel.incompleteVolumes} {fuel.incompleteVolumes === 1 ? 'purchase' : 'purchases'}.</small>}
    {report && <div className={detail.detail}><WeekSummaryPdf title="Weekly activity" heading="Weekly activity PDF"
      label="View activity PDF" operatorName={report.name} week={payWeek(report.week)} amountLabel="Deliveries recorded in RoadReady"
      amount={String(loads)} rows={[...fuelRows,['Fuel receipts',String(docs.length)],
        ...(pending ? [['Fuel records awaiting amount verification',String(pending)]] : []),
        ...(fuel.incompleteVolumes ? [['Purchases with incomplete gallons',String(fuel.incompleteVolumes)]] : []),
      ]} className={detail.primary}/></div>}
    {docs.length > 0 && <details className={css.disclosure}><summary>Fuel receipts ({docs.length})</summary>
      {docs.map(doc => <article key={doc.id} className={css.trip}><strong>{doc.title}</strong>
        {doc.issued_on&&doc.issued_on<week&&<small>Carried from {doc.issued_on} into this settlement</small>}
        <WalletProof documentId={doc.id} operatorId={operatorId}/></article>)}
    </details>}
  </>;
}
