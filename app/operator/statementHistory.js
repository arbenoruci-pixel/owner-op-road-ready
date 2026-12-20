import {moveDay, weekStart} from './financials.js';
import {settlementInbox} from './payInbox.js';
import {relayPayPeriods, settlementFileDetails} from './relayPayPeriod.js';

// A PDF is a snapshot. Only an office statement with an unambiguous week
// and net can be linked to that operator's live PAY entry.
export function officeStatement(doc, operatorId) {
  if (!operatorId || doc?.operator_id !== operatorId || !doc.id || !doc.is_ready ||
      !doc.is_current || doc.category !== 'other' || doc.mime_type !== 'application/pdf' ||
      !/^settlement\.\d{4}-\d{2}-\d{2}\.freight-office$/.test(doc.slot_key)) return null;
  const {period, netCents} = settlementFileDetails(doc.title);
  const [start, end] = period?.split('/') || [];
  if (!start || start !== weekStart(start) || end !== moveDay(start, 6) ||
      doc.slot_key !== 'settlement.' + start + '.freight-office' ||
      !Number.isSafeInteger(netCents) || netCents <= 0) return null;
  return {start, end, netCents};
}

export function paidStatementLabels(operatorId, docs, totals, payments, receipts) {
  const mine = row => row.operator_id === operatorId;
  const originals = docs.filter(doc => mine(doc) && doc.is_current && doc.is_ready);
  const weeks = totals.filter(mine);
  const paid = payments.filter(mine).filter(payment => payment.status === 'paid' && weeks.some(week =>
    week.week_start === payment.week_start && week.settlement_id === payment.id));
  const freight = receipts.filter(mine);
  const inbox = settlementInbox(relayPayPeriods(originals), weeks, [], paid, originals, freight);
  const labels = new Map();
  for (const doc of originals) {
    const match = officeStatement(doc, operatorId);
    if (!match) continue;
    const row = inbox.find(item => item.key === match.start);
    if (row?.status !== 'Paid' || !row.paidDate || row.start !== match.start ||
        row.end !== match.end || row.amount !== match.netCents || row.periods.length ||
        originals.filter(item => item.slot_key === doc.slot_key).length !== 1 ||
        weeks.filter(item => item.week_start === match.start).length > 1 ||
        paid.filter(item => item.week_start === match.start).length > 1) continue;
    const confirmations = freight.filter(item => item.week_start === match.start);
    if (confirmations.length > 1 || (confirmations.length && !row.markedPaid)) continue;
    const amount = new Intl.NumberFormat('en-US', {style:'currency',currency:'USD'}).format(row.amount / 100);
    labels.set(doc.id, {title:'Original statement · ' + row.date + ' · ' + amount, paidDate:row.paidDate});
  }
  return labels;
}
