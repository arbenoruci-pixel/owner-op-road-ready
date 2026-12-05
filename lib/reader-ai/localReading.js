import {AUTOMATIC_REQUIRED} from './automatic.js';
import {aiClassificationReason} from './policy.js';

// A local decision only controls whether to request paid image assistance.
// It does not authorize a transaction, a folder match, or automatic filing.
function reliableEvidence(evidence) {
  if (!evidence?.quote?.trim()) return false;
  if (evidence.source === 'pdf-text-layer') return evidence.recognizerConfidence == null || evidence.recognizerConfidence >= .8;
  return evidence.source === 'existing-phone-ocr' && evidence.recognizerConfidence >= .85;
}

function reliableField(field) {
  return field?.status === 'supported' && field.value != null && field.candidates?.some(candidate =>
    candidate.value === field.value && candidate.evidence?.some(reliableEvidence));
}

export function localReadingReason(analysis, review, page) {
  const group = review.documents?.find(item => item.pageIds.includes(page.id));
  if (!group || group.boundaryReview) return null;
  const pdfCoverage = analysis.pageReadingV110328;
  if (['unreadablePages','partialPages','reviewPages','cappedPages'].some(key => pdfCoverage?.[key]?.includes(page.number))) return null;

  const identity = review.pageIdentities?.find(item => item.pageId === page.id);
  if (!identity || identity.status === 'conflicting' || group.identityStatus === 'conflicting') return null;
  const description = group.description;
  if (group.kind === 'unknown') {
    // A generic transaction heading may be legible while its key values are
    // still missing. Give the visual reader a chance to recover those values.
    if (/\b(?:receipt|invoice|bill of lading|proof of delivery|rate confirmation)\b/i.test(description?.title || '')) return null;
    return group.pageIds.length === 1 && description?.legibility === 'readable' && reliableEvidence(description.titleEvidence)
      ? 'document_heading_read_locally' : null;
  }
  if (identity.status !== 'supported' || identity.kind !== group.kind ||
      !identity.evidence?.some(vote => reliableEvidence(vote.evidence))) return null;
  // An acknowledgement or signature can change the meaning of a BOL even
  // when all its printed shipment details are readable.
  const text = (page.observations || []).flatMap(o => (o.lines || []).map(line => line.text)).join('\n');
  if (group.kind === 'bol' && aiClassificationReason(identity, text)) return null;
  if (group.kind === 'pod') return null;

  const keys = AUTOMATIC_REQUIRED[group.kind] ||
    (group.fields?.merchant && group.fields?.total && group.fields?.amountPaid ? AUTOMATIC_REQUIRED.receipt : null);
  if (!keys) return 'specialized_heading_read_locally';
  if (group.pageIds.length !== 1 || group.checks?.some(check => check.status === 'needs_review') ||
      Object.values(group.fields || {}).some(field => field.status === 'needs_review')) return null;
  const dated = ['date','documentDate','receiptDate','invoiceDate','pickupDate','deliveryDate'].some(key => reliableField(group.fields?.[key]));
  return dated && keys.every(key => reliableField(group.fields?.[key])) ? 'key_fields_read_locally' : null;
}
