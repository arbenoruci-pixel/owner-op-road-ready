import {databaseCents} from '../../lib/rr-lease/intake-contract.js';

const volumePattern = /(?<![\w.,+$€£/−-])([+−-]?(?:\d{1,3}(?:,\d{3})+|\d{1,6})(?:\.\d{1,3})?)\s*(?:US\s+)?gal(?:lon)?s?\b/gi;

// Older receipts store quantities beside the product and unit in their description.
// A financial refund may quote the original gallons. Only an explicitly negative
// quantity on a correction changes the documented volume.
export function receiptGallons(description, {correction = false} = {}) {
  const text = typeof description === 'string' ? description : '';
  const quantities = [...text.matchAll(volumePattern)];
  let fuel = 0;
  let def = 0;
  let known = correction || quantities.length > 0;
  for (const item of quantities) {
    const number = item[1].replaceAll(',', '').replace('−','-');
    if (correction && !number.startsWith('-')) continue;
    const before = text.slice(0, item.index);
    const after = text.slice(item.index + item[0].length);
    const preceding = before.match(/\b(diesel|gasoline|def)\s*[:=]?\s*$/i)?.[1];
    const following = after.match(/^\s*(diesel|gasoline|def)\b/i)?.[1];
    const nextQuantity = /^\s*(?:diesel|gasoline|def)\s*[:=]?\s*[+−-]?[\d.,]+\s*(?:US\s+)?gal/i.test(after);
    const type = (!nextQuantity && following) || preceding || (!/^\s*(?:diesel|gasoline|def)\s*[:=]/i.test(after) && following)
      || (quantities.length === 1 && !/\bdef\b/i.test(text) && /\b(?:diesel|gasoline)\b/i.test(text) ? 'fuel' : '');
    const thousandths = Math.round(Number(number) * 1000);
    if (!type) known = false;
    else if (type.toLowerCase() === 'def') def += thousandths;
    else fuel += thousandths;
  }
  return {fuel, def, known};
}

// Inputs are the current fuel receipts and unique financial entries for this week.
// Carrier-paid adjustments use the opposite sign from expense amounts in the owner ledger.
export function fuelSummary(expenses, documents) {
  const documentIds = new Set(documents.filter(doc => doc.id && (!doc.category || doc.category === 'fuel_receipt')).map(doc => doc.id));
  const linked = new Set();
  const seen = new Set();
  let purchaseCents = 0n;
  let fuel = 0;
  let def = 0;
  let purchases = 0;
  let refunds = 0;
  let priced = 0;
  let missingAmounts = 0;
  let incompleteVolumes = 0;
  for (const row of expenses) {
    const fuelCredit = row.kind === 'credit' && (documentIds.has(row.wallet_document_id) ||
      row.rr_lease_wallet_documents?.category === 'fuel_receipt' || /^mudflap:/i.test(row.evidence_reference?.trim() || ''));
    if (row.kind !== 'fuel' && !fuelCredit) continue;
    if (row.id && seen.has(row.id)) continue;
    if (row.id) seen.add(row.id);
    if (row.wallet_document_id) linked.add(row.wallet_document_id);
    if (row.intake_status && row.intake_status !== 'POSTED') {
      missingAmounts++;
      continue;
    }
    const refund = Boolean(row.reverses_id || fuelCredit);
    if (refund) refunds++;
    else purchases++;
    if (row.amount_cents == null || row.amount_cents === '') missingAmounts++;
    else {
      const cents = BigInt(databaseCents(row.amount_cents, 'fuel charge'));
      if (row.paid_by === 'carrier') purchaseCents -= cents;
      else if (row.paid_by === 'operator' || Object.hasOwn(row,'reverses_id')) purchaseCents += cents;
      else {
        // Legacy projections omitted the payer and selected fuel purchases and evidenced credits.
        const magnitude = cents < 0n ? -cents : cents;
        purchaseCents += refund ? -magnitude : magnitude;
      }
      priced++;
    }
    const volume = receiptGallons(row.description, {correction:refund});
    fuel += volume.fuel;
    def += volume.def;
    if (!volume.known) incompleteVolumes++;
  }
  const unmatched = [...documentIds].filter(id => !linked.has(id)).length;
  return {purchaseCents, fuel, def, purchases, refunds, priced, missingAmounts, incompleteVolumes, unmatched};
}
