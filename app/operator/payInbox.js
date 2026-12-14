import {chicagoDay, formatDay, moveDay, weekStart} from './financials.js';
import {settlementDisplay} from '../../lib/rr-lease/intake-contract.js';
import {payoutLabel} from './payPresentation.js';
import {isSettlementDraft,settlementFileDetails} from './relayPayPeriod.js';

export function settlementInbox(periods, statements, activity = [], payments = [], originals = [], receipts = []) {
  const paymentById = new Map(payments.map(payment => [payment.id, payment]));
  const statementFiles = new Map(originals.map(doc => [doc.slot_key, doc]));
  const groups = new Map();
  function group(key) {
    if (!groups.has(key)) groups.set(key, {key, periods:[], statements:[]});
    return groups.get(key);
  }
  for (const period of periods) {
    const week = period.periodEnd && weekStart(period.periodEnd);
    group(week || 'report-' + period.invoiceId).periods.push(period);
  }
  for (const statement of statements) group(statement.week_start).statements.push(statement);
  for (const receipt of receipts) {
    const week = receipt.week_start;
    const stamp = Date.parse(receipt.paid_at);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(week) || !Number.isFinite(Date.parse(week)) || weekStart(week)!==week ||
        !Number.isSafeInteger(receipt.payment_amount_cents) || receipt.payment_amount_cents<=0 ||
        !Number.isFinite(stamp) || stamp>Date.now() || chicagoDay(new Date(stamp))<week) continue;
    const row = group(week);
    // Issued statements still need matching ledger evidence. The receipt
    // distinguishes confirmation time from a bank settlement date.
    if (row.statements.some(s=>s.status!=='draft')) row.ownerConfirmation=receipt;
    else row.officePayment=receipt;
  }
  const invoices = new Set(periods.map(period => period.invoiceId.toLowerCase()));
  const statementIds = new Set(statements.map(statement => statement.settlement_id));
  for (const doc of originals) {
    const match = /^settlement\.\d{4}-\d{2}-\d{2}\.([a-z\d-]+)$/i.exec(doc.slot_key);
    if (!match || doc.is_current === false || doc.is_ready === false) continue;
    const office = match[1].toLowerCase() === 'freight-office';
    if (!office && (invoices.has(match[1].toLowerCase()) || statementIds.has(match[1]))) continue;
    const info = settlementFileDetails(doc.title);
    const [start,end] = info.period?.split('/') || [];
    if (office) {
      // The office sends one complete draft per Monday. The driver's live
      // ledger may still contain only expenses for that week.
      if (!start || !doc.id || !isSettlementDraft(doc) || !Number.isSafeInteger(info.netCents) ||
          start !== weekStart(start) || end !== moveDay(start,6) ||
          doc.slot_key !== 'settlement.' + start + '.freight-office') continue;
      const week = group(start);
      if (week.statements.some(s => s.status !== 'draft')) continue;
      week.statements = [];
      (week.walletStatements ||= []).push({doc,start,end,amount:info.netCents,office:true});
      continue;
    }
    const row = group(end ? weekStart(end) : 'report-wallet-' + doc.id);
    (row.walletStatements ||= []).push({doc,start,end,amount:info.netCents});
  }
  for (const {date,id} of activity) {
    if (!date) continue;
    const row = group(weekStart(date));
    if (!row.activity) row.activity = [];
    row.activity.push(id);
  }
  const rows = [...groups.values()];
  for (const row of rows) {
    const {periods, statements} = row;
    const files = row.walletStatements || [];
    const single = periods.length + statements.length + files.length === 1;
    const relay = periods[0];
    const statement = statements[0];
    const dated = !row.key.startsWith('report-');
    const walletPeriod = single ? files[0] : null;
    const commonPeriod = !statement && !files.length && relay && periods.every(p => p.periodStart === relay.periodStart && p.periodEnd === relay.periodEnd);
    row.start = commonPeriod ? relay.periodStart : walletPeriod?.start || row.key;
    row.end = commonPeriod ? relay.periodEnd : walletPeriod?.end || (dated ? moveDay(row.key,6) : null);
    row.date = dated ? new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'UTC'})
      .formatRange(new Date(row.start+'T12:00:00Z'),new Date(row.end+'T12:00:00Z')) : relay?.report.title || files[0].doc.title;
    row.source = statements.length && periods.length ? 'Amazon Relay · RoadReady' : relay ? 'Amazon Relay' : 'RoadReady';
    row.status = '';
    const wallet = single && (relay?.draft || walletPeriod?.doc);
    if (wallet) {
      row.status = isSettlementDraft(wallet) ? 'Draft' : 'Statement ready';
      if (row.status === 'Statement ready') row.openDocument = {walletId:wallet.id};
      row.amountLabel = row.status === 'Draft' ? 'Estimated payout' : 'Statement amount';
    }
    if (single && relay) row.amount = relay.netCents;
    if (single && statement) {
      try {
        const totals = settlementDisplay(statement);
        const payment = paymentById.get(statement.settlement_id);
        const [label,status] = payoutLabel(statement.status,totals,payment);
        row.amountLabel = label;
        row.status = status === 'Issued' ? 'Statement ready' : status;
        if (status === 'Paid') row.paidDate = formatDay(chicagoDay(new Date(payment.paid_at)));
        row.loadCount = statement.load_count;
        if (['issued','paid'].includes(statement.status) && totals.isConfirmed) {
          const matches = [row.start,row.end].map(date =>
            statementFiles.get('settlement.' + date + '.' + statement.settlement_id)
          ).filter(doc => doc && !isSettlementDraft(doc));
          row.openDocument = matches.length === 1 ? {walletId:matches[0].id} : {statementId:statement.settlement_id};
        }
        row.amount = statement.status === 'draft' && !totals.isConfirmed ? totals.estimatedNetCents : totals.netCents;
      } catch { /* The original statement shows its reconciliation error. */ }
    }
    if (walletPeriod) row.amount = walletPeriod.amount;
    if (walletPeriod?.office) {
      row.officeDraft = true;
      row.status = 'Draft from office';
      row.openDocument = {walletId:walletPeriod.doc.id};
    }
    const activityOnly = !relay && !statement && !files.length && !row.officePayment;
    if (activityOnly) {
      row.source = 'Work & fuel';
      row.status = 'Awaiting settlement';
    }
    if (row.officePayment && !periods.length) {
      // The original office PDF remains available as historical evidence, but
      // opening a paid week must show its receipt before any earlier draft.
      row.officeDraft = false;
      row.openDocument = null;
      row.statements = [];
      row.amount = row.officePayment.payment_amount_cents;
      row.amountLabel = 'Paid amount';
      row.status = 'Paid';
      row.paidDate = formatDay(chicagoDay(new Date(row.officePayment.paid_at)));
    } else delete row.officePayment;
    const confirmation=row.ownerConfirmation||row.officePayment;
    row.markedPaid=Boolean(row.paidDate&&confirmation&&confirmation.payment_amount_cents===row.amount&&
      formatDay(chicagoDay(new Date(confirmation.paid_at)))===row.paidDate);
    delete row.ownerConfirmation;
    row.version = JSON.stringify([
      ...(activityOnly ? row.activity.sort() : []),
      ...periods.map(p => [p.report.id,p.draft?.id]).sort(),
      ...statements.map(s => [s.settlement_id,s.status,s.estimated_net_cents,s.net_cents,s.verified_net_cents]).sort(),
      ...files.map(file => file.doc.id).sort(), ...(row.paidDate ? [row.paidDate] : []),
      ...(row.officePayment ? [row.amount] : []),
      ...(single && statement && row.openDocument?.walletId ? [row.openDocument.walletId] : []),
    ]);
  }
  return rows.sort((a,b) => Number(a.key.startsWith('report-')) - Number(b.key.startsWith('report-')) || b.key.localeCompare(a.key));
}
