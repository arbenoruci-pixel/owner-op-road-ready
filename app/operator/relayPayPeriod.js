import {weekStart} from './financials.js';

const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const monthNumbers = new Map(months.flatMap((month, i) => [[month.toLowerCase(),i + 1],[month.slice(0,3).toLowerCase(),i + 1]]));
const dateRange = /^([A-Za-z]+)\s+(\d{1,2})(?:,\s*(\d{4}))?\s*[–—-]\s*(?:([A-Za-z]+)\s+)?(\d{1,2}),\s*(\d{4})$/;
const labeledAmount = /^(-?)\$((?:\d{1,3}(?:,\d{3})+|\d+))\.(\d{2})\s+(gross|net after insurance|after insurance|net)$/i;

function dayKey(year, month, day) {
  if (!month) return null;
  const date = new Date(Date.UTC(year, month - 1, Number(day)));
  return date.getUTCFullYear() === Number(year) && date.getUTCDate() === Number(day) ? date.toISOString().slice(0,10) : null;
}

export function settlementFileDetails(title) {
  const periods = new Set(), gross = new Set(), net = new Set();
  for (const section of String(title || '').split(/[|·]/).map(part => part.trim())) {
    const range = dateRange.exec(section);
    if (range) {
      const [,firstMonth,firstDay,firstYear,lastMonth,lastDay,lastYear] = range;
      const start = dayKey(firstYear || lastYear,monthNumbers.get(firstMonth.toLowerCase()),firstDay);
      const end = dayKey(lastYear,monthNumbers.get((lastMonth || firstMonth).toLowerCase()),lastDay);
      if (start && end && start <= end) periods.add(start + '/' + end);
    }
    const amount = labeledAmount.exec(section);
    if (amount) {
      const [,sign,dollars,fraction,label] = amount;
      const cents = Number(sign + dollars.replaceAll(',','') + fraction);
      if (Number.isSafeInteger(cents)) (label.toLowerCase() === 'gross' ? gross : net).add(cents);
    }
  }
  return {
    period:periods.size === 1 ? [...periods][0] : null,
    grossCents:gross.size > 1 ? null : [...gross][0],
    netCents:net.size > 1 ? null : [...net][0],
  };
}

export function isSettlementDraft(doc) {
  const description = [doc?.title,doc?.file_name].filter(Boolean).join(' ');
  return !description || /(?:^|[^a-z])draft(?:[^a-z]|$)/i.test(description);
}

function draftPriority(doc) {
  if (!isSettlementDraft(doc)) return 2;
  return /^corrected draft\b/i.test(doc.title) ? 1 : 0;
}

// The input is the current, ready wallet documents for one authorized operator.
export function relayPayPeriods(documents) {
  const reports = [], drafts = new Map();
  for (const doc of documents) {
    if (doc.is_current === false || doc.is_ready === false) continue;
    const report = /^relay\.statement\.([a-z\d-]+)$/i.exec(doc.slot_key);
    const draft = /^settlement\.\d{4}-\d{2}-\d{2}\.([a-z\d-]+)$/i.exec(doc.slot_key);
    if (report) reports.push({report:doc,invoiceId:report[1].toLowerCase()});
    if (draft && draft[1].toLowerCase() !== 'freight-office') {
      const invoice = draft[1].toLowerCase();
      if (!drafts.has(invoice)) drafts.set(invoice,[]);
      drafts.get(invoice).push(doc);
    }
  }
  return reports.map(({report,invoiceId}) => {
    const original = settlementFileDetails(report.title);
    const candidates = (drafts.get(invoiceId) || []).map(doc => ({doc,info:settlementFileDetails(doc.title)}))
      .filter(({info}) => !original.period || !info.period || info.period === original.period)
      .sort((a,b) => draftPriority(b.doc) - draftPriority(a.doc) || (b.doc.revision || 0) - (a.doc.revision || 0));
    // A tied set of current drafts cannot be ordered by their publication date.
    const best = candidates[0], next = candidates[1];
    const unique = best && (!next || draftPriority(best.doc) !== draftPriority(next.doc) || best.doc.revision !== next.doc.revision);
    const draft = unique ? best.doc : null;
    const preferred = unique ? best.info : null;
    const [periodStart=null,periodEnd=null] = (original.period || preferred?.period)?.split('/') || [];
    const [primary,secondary] = draft && draftPriority(draft) ? [preferred,original] : [original,preferred];
    const amount = key => primary[key] === undefined ? secondary?.[key] ?? null : primary[key];
    return {report,draft,invoiceId,periodStart,periodEnd,grossCents:amount('grossCents'),netCents:amount('netCents')};
  });
}

// A Sun–Sat Relay week appears once in the Monday-based ledger week containing
// its stated ending date. Publication and wallet upload dates do not place it.
export function relayReportsForWeek(periods, monday) {
  return periods.filter(period => period.periodEnd && weekStart(period.periodEnd) === monday);
}
